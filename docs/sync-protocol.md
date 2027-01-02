# Object sync protocol

How a client (a CLI, the later offline apps, another app, or a self-hosted instance) copies a household's recipes and history (technical-design ADR-005, ADR-013 #5). The exact request and response schemas are in the API's OpenAPI document (`GET /api/v1/openapi.json`, tag `sync`). It covers **Versions and refs only**: Products, grocery lists, and Cooks are ordinary server state.

## Model
- An **object** is an immutable Version, identified by its content id: the hash of its canonical form (ADR-002).
- A Version **needs** its `parents` and every Version its `lock` names.
- A **ref** is a named head that points at one object. It moves by compare-and-swap. Its `seq` starts at 1 and increases with each move.
- A conversion awaiting review has a temporary `draft/<ref>` head. Rejecting it with `DELETE /api/v1/recipes/{ref}/draft` removes that head. The saved recipe head stays in place and the server keeps the Version. A later conversion can recreate the same draft name at `seq: 1` with a different target.
- All endpoints need a signed-in session and act on the caller's household. Fetch and push take `application/json`. Errors are RFC 9457 problems.

## `GET /api/v1/sync/scope`

To open a [device cache](../apps/mobile/README.md#opting-into-native-storage), read the account and household together in one fresh request. The API waits for any pending membership change and rechecks the same session before returning both IDs. A missing or revoked session returns `401` and missing membership returns `404`. Responses carry `Cache-Control: no-store`.

```json
{ "account": "<user ID>", "household": "<household UUID>" }
```

Keep these IDs with the cache for this server. Send them on each fetch page and [grocery exchange](research/household-sync.md#authenticated-grocery-exchange). Each request checks access again. A change of login or household requires fresh verification.

## `POST /api/v1/sync/fetch`
```json
{ "want": ["sha-256:…"], "have": ["sha-256:…"] }
```
- `have` lists objects the client holds **along with everything they need**. The server walks their parents and Lock entries. It ignores unknown ids. For an unpushed change, list its latest server-known ancestors instead.
- `want` is optional; without it the server takes every ref's target.
- A client with a per-account cache can add `"scope": { "account": "<user ID>", "household": "<household UUID>" }` on **every page**. Both fields are required together. The server selects the household from the authenticated session and current membership. The scope adds a precondition. A missing session returns `401`, a different account or household or missing membership returns `404`, and a malformed scope returns `422`.
- An older server with a strict fetch schema rejects `scope` with `422`. The [mobile reader](../apps/mobile/README.md#opting-into-the-recipe-api) keeps the previous snapshot on any failure. Never retry a scoped fetch without its precondition.

```json
{ "refs": [{ "name": "soup", "target": "sha-256:…", "seq": 2 }], "objects": [{ "id": "sha-256:…", "body": {} }], "more": false }
```
- `refs` lists all household refs, including temporary `draft/` heads. A client assembling a single snapshot across pages should retry if any name, target or sequence changes during the fetch.
- `objects` is what `want` reaches and `have` doesn't, **dependencies first**, at most 100 a response. So after storing a batch, the client holds everything each object in it needs.
- Check each `body` against its `id` and store the batch before updating `have`.
- While `more` is true, fetch again with the same `want`. Keep only the tips of the stored history in `have`. For each received object in order, add its id and remove its parents and locked ids. Keep the tips of unrelated branches. A linear history needs just the last id, even after 10,000 saves.
- If the library has many independent histories, split the ref targets into smaller `want` lists. Send just the tips relevant to the current list. For example, fetch 5,000 unrelated single-object targets at a time. Keep the whole request within the [limits](#limits).

## `POST /api/v1/sync/push`
```json
{ "objects": [{ "id": "sha-256:…", "body": {} }], "refs": [{ "name": "soup", "expected": null, "target": "sha-256:…" }] }
```
- **Objects first, all or none.** Each body must be a Version under its own id. Its [Lock](spec/recipe-graph-2.md#18-versions-locks-and-refs) must resolve every recipe pin, including unselected options, and contain no other entries. Each dependency must be in the same request or already held by the household. Otherwise the answer is `422` with a pointer to each refused object, and no ref moves.
- Storing an object the household already has is not an error.
- At most 100 objects and 100 ref moves a request, and the API's 1 MiB body limit applies. Send a long history oldest first, in several requests.
- **Then each ref move, on its own, in order.** `expected` is the target the client last saw; `null` creates the ref. There's no fast-forward check: the compare-and-swap is what protects another writer.

```json
{ "refs": [{ "name": "soup", "status": "moved", "seq": 3 }] }
```
`status` is `moved` (with `seq`), `conflict` (with `current`, the target now, or `null`), or `missing-object` (the server doesn't hold `target`).

## A concurrent edit
On `conflict` the client keeps the other writer's ref, pushes its own head under a new ref name (`expected: null`), and lets the user merge the two (ADR-005).

## Limits
- `want` and `have` take at most 10,000 ids each. The entire JSON request, including both lists, must fit in 1 MiB.
- Splitting ref targets cannot help a single target with too many independent dependencies. For example, if it locks 10,100 unrelated objects, even 10,000 stored tips leave a full batch of dependencies ahead of the target.
- Sync has no delete operation. The server keeps objects and ordinary refs. A discarded draft ref can disappear between fetches.
