# Object sync protocol

How a client (a CLI, the later offline apps, another app, or a self-hosted instance) copies a household's recipes and history (technical-design ADR-005, ADR-013 #5). The exact request and response schemas are in the API's OpenAPI document (`GET /api/v1/openapi.json`, tag `sync`). It covers **Versions and refs only**: Products, grocery lists, and Cooks are ordinary server state.

## Model
- An **object** is an immutable Version, identified by its content id: the hash of its canonical form (ADR-002).
- A Version **needs** its `parents` and every Version its `lock` names.
- A **ref** is a named head that points at one object. It moves only by compare-and-swap; `seq` counts its moves.
- Both endpoints are `POST`, take `application/json`, need a signed-in session, and act on the caller's household. Errors are RFC 9457 problems.

## `POST /api/v1/sync/fetch`
```json
{ "want": ["sha-256:…"], "have": ["sha-256:…"] }
```
- `have` lists objects the client holds **along with everything they need**. The server ignores ids it doesn't know, so a client with unpushed commits also lists older ones.
- `want` is optional; without it the server takes every ref's target.

```json
{ "refs": [{ "name": "soup", "target": "sha-256:…", "seq": 2 }], "objects": [{ "id": "sha-256:…", "body": {} }], "more": false }
```
- `refs` is every ref the household has.
- `objects` is what `want` reaches and `have` doesn't, **dependencies first**, at most 100 a response. So after storing a batch, the client holds everything each object in it needs.
- While `more` is true, add the received ids to `have` and fetch again.
- A client should check each `body` against its `id`.

## `POST /api/v1/sync/push`
```json
{ "objects": [{ "id": "sha-256:…", "body": {} }], "refs": [{ "name": "soup", "expected": null, "target": "sha-256:…" }] }
```
- **Objects first, all or none.** Each body must be a Version under its own id, and whatever it needs must be in the same request or already on the server. Otherwise the answer is `422` with a pointer to each refused object, and no ref moves.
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
- `want` and `have` take at most 10,000 ids each.
- Objects and refs are never deleted.
