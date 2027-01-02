# R6: sync for mutable household state

**Decision** ([ADR-005](../technical-design.md#adr-005-two-sync-models), [#105](https://github.com/richard-berg/honest-onions/issues/105)). Start offline household work from the server-ordered grocery prototype. M0 stays online-only. The operator [chose free hosting](https://github.com/richard-berg/honest-onions/issues/479) on 2026-12-25 and dropped the second prototype.

PowerSync, ElectricSQL and Zero would need a continuously connected replication service. The list does not require character-level merging, and a document CRDT such as Automerge or Loro would need a design for server queries and isolation. The existing prototype keeps household isolation in Postgres and can be self-hosted with the AGPL app.

The [desk evaluation](https://github.com/richard-berg/honest-onions/issues/344) below describes the options as of 2026-12-21. ✅ marks a claim from an official page or repository and ⚠️ marks an inference or unverified claim. Only the in-house prototype was tested.

## What the choice has to do

From #105: a shared grocery list on 2 to 4 devices that works offline; self-hostable under the AGPL; Expo and web; fits Postgres. Two constraints come from what M0 runs on:

- **Row-level security.** Household rows are namespaced and forced under RLS (ADR-001).
- **Hosting.** The API is on Cloud Run and Postgres is on Neon's free plan, both of which scale to zero.

## The hosting constraint

It rules on every engine that reads Postgres through logical replication (PowerSync, Electric, Zero):

- ✅ While a replication subscriber is connected, a Neon compute does not scale to zero ([Neon](https://neon.com/docs/guides/logical-replication-neon)). Enabling logical replication cannot be undone.
- ✅ The free plan gives 100 CU-hours per project per month, and data sent by replication counts against its 5 GB of transfer ([plans](https://neon.com/docs/introduction/plans)).
- ⚠️ At 0.25 CU, a compute that never sleeps uses about 180 CU-hours a month, so these engines do not fit the free plan.
- ⚠️ Each also adds a service that has to stay running beside the API.

Adopting one therefore means spending money, which is the operator's call.

## Candidates

| Candidate | License | Offline writes | Expo and web | Postgres | RLS |
|---|---|---|---|---|---|
| PowerSync | ✅ Apache-2.0 (service and SDKs) | ✅ yes, queued on the device | ✅ React Native and web SDKs (React Native Web is beta) | ✅ logical replication, plus a second database for its own storage | ✅ reads bypass it |
| Electric | ✅ Apache-2.0 (repository badge) | ✅ none: it syncs reads only | ✅ the client runs in Expo; no on-device database there | ✅ logical replication, and a persistent disk | ⚠️ authorization is a proxy in front of it |
| Zero | ✅ Apache-2.0 | ✅ **no**: writes are rejected when disconnected | ✅ both | ✅ logical replication, and a local replica disk | ⚠️ not covered; permissions are in our endpoints |
| Automerge | ✅ MIT | by design | ⚠️ web only as documented: it needs WASM, and no React Native support is stated | stored as documents | stored as documents |
| Loro | ✅ MIT | by design | ⚠️ as Automerge | ⚠️ no server or Postgres adapter found | stored as documents |
| Yjs | ✅ MIT | by design | ⚠️ no official React Native statement; third-party storage adapters exist | ⚠️ third-party adapters only | stored as documents |
| Hand-rolled LWW per field | ours | we build it | we build it | plain tables | unchanged |

### PowerSync

- ✅ The device holds SQLite. Local writes go into an upload queue that our code sends to our own API ([write path](https://docs.powersync.com/handling-writes/write-path/concepts.md)), so validation and authorization stay where they are. The default conflict rule is last write wins per field, and deletes win.
- ✅ Which rows a device receives is set by "Sync Streams", SQL-like queries in its own configuration. Its replication role needs `BYPASSRLS` ([Neon guide](https://docs.powersync.com/integrations/neon.md)), so read isolation between households would be written a second time, outside RLS.
- ✅ The self-hosted Open Edition is free ([pricing](https://www.powersync.com/pricing)). Its storage database is Postgres or MongoDB ([architecture](https://docs.powersync.com/maintenance-ops/self-hosting/deployment-architecture.md)).
- ⚠️ We have not checked whether the service can run without Docker, which the devcontainer lacks. #105 has to settle that first.

### Electric

- ✅ It is a read-path engine ([writes guide](https://electric.ax/docs/sync/guides/writes)). Persisted offline writes are ours to build, or need PGlite, which does not yet run in React Native ([Expo](https://electric.ax/docs/sync/integrations/expo)). On our platforms it would replace only the download half of the hand-rolled option.

### Zero

- ✅ It does not support offline writes ([connection](https://zero.rocicorp.dev/docs/connection)). That fails the first criterion, a list edited in a shop with no signal.

### CRDT libraries

- The grocery list needs no merging inside a text field. ⚠️ Storing it as a CRDT document would give up rows that the API queries (an item's amounts are computed from its recipes) and per-row RLS, and we would have to run and persist a sync server.

### Hand-rolled LWW per field, ordered by the server

- ⚠️ Each device keeps a local copy and a queue of operations (add, tick, delete) with client-made ids. The API applies them in arrival order, and devices refetch. RLS, the current tables, and scale-to-zero all stay.
- ⚠️ The cost is ours to build and test: the local store on two platforms, idempotent operations, delete markers, and retry. The grocery list is small; the pantry, meal plan, and Cook progress would each add to it.

## For the prototype (#105)

The original comparison asked four questions about a shared grocery list. The hosting decision limits the experiment to the in-house implementation.

1. Two to four devices edit offline and reconnect: nothing lost, and one tick never undoes another.
2. A second household never receives the first one's rows.
3. The code we own for one more kind of state (a pantry table).
4. What must run, and what it costs a month, on Cloud Run and Neon.

## Prototype: hand-rolled ([#478](https://github.com/richard-berg/honest-onions/issues/478), 2026-12-23)

`packages/household-sync` is the grocery list on hand-rolled LWW per field. The mobile prototype imports its device code through `@honestonions/household-sync/client`.

**The design.** A device queues operations, `put` (the fields it changed) and `delete`, with ids it chose. One request pushes the queue and pulls the rows changed since the device's cursor, in one transaction under RLS. A list, such as the recipes that added an item, is one field per entry.

**What the tests show,** against a real Postgres:

1. Three devices editing different fields offline converge in any sync order. A tick does not undo a rename. A resent request is applied once.
2. A second household gets none of the first one's rows, even when it reuses a row id.
3. A pantry needed no code of its own, because every kind of state shares one table of JSON fields.
4. It needs only the API and Postgres: no replication and no extra service, so ⚠️ (inference) no new monthly cost.

**Findings.**

- A household's syncs must be serialized (a row lock on its sequence number). Without it, a test with concurrent writers loses rows: a reader's cursor passes a sequence number that is not yet committed.
- "Last" means last to arrive. A device that comes back after a day overwrites a newer edit to the same field.
- A delete wins over a concurrent edit.
- Two devices that add the same Product offline make two items. The list would have to merge them when it shows them, or derive an item's id from its Product.
- Sharing one sync table gives up the grocery-specific columns in `grocery_items`. The application has to validate the fields for each kind of state.

## Two-device replay ([#644](https://github.com/richard-berg/honest-onions/issues/644))

The [replay tests](../../packages/household-sync/test/offline-grocery.test.ts) compare both replicas against Postgres after reconnecting in each order. A phone changes “milk” to “oat milk” while a tablet changes it to “soy milk”. When the tablet reconnects last, both replicas end up with “soy milk”. Reverse the order and both show “oat milk”. A lost reply and a retry of the earlier operation do not reverse that outcome. The server records each operation ID within its household, so another household can reuse the same IDs without seeing these rows.

A stale tick cannot revive a deleted item. Two new rows with different IDs for the same milk survive as two items. Retrying one add with the same operation ID leaves just that add.

## Four devices with local storage ([#104](https://github.com/richard-berg/honest-onions/issues/104))

The [mobile tests](../../apps/mobile/test/groceries.test.ts) reopen four separate SQLite files and replay synthetic edits against the same temporary Postgres database. One device loses a reply and retries after another has renamed the item. All four converge on the later name and a concurrent tick. They keep both independent adds and the delete marker that prevents a stale edit from reviving a row.

The [mobile adapter](../../apps/mobile/README.md#offline-grocery-tests) saves pending operations with confirmed rows and the cursor in one write. Tests cover failed writes, edits during sync, account and household changes, sign-out with pending edits and damaged local data.

## Grocery storage ([#104](https://github.com/richard-berg/honest-onions/issues/104))

**Decision.** Move grocery state to the generic sync table. The web client stays online-only.

[Migration 0019](../../packages/db/migrations/0019_household_sync.sql) creates the household clock, the latest rows and the operation IDs. Each table references a namespace. [Migration 0020](../../packages/db/migrations/0020_protect_household_sync.sql) forces row-level security on all three. The app role retains operation IDs and records deletions as empty markers.

The [server](../../packages/household-sync/src/server.ts) locks the clock before reading state for a write. All kinds in a household share one integer cursor. An edit preserves the row’s original creation time. A retry or a change to a deleted row consumes no sequence number. A failed batch rolls back its operation IDs, rows and cursor together.

[Migration 0021](../../packages/db/migrations/0021_sync_groceries.sql) copies the existing lists into `household_sync_rows` and retires `grocery_items` in one transaction. It preserves IDs, creation times, checked state, Product IDs and item text. The [runbook](../runbook.md#grocery-maintenance-for-104) covers the maintenance window and recovery.

Web grocery writes and device exchanges recheck household membership and the signed-in session after acquiring the clock lock. They hold both rows through commit. If the shopper moves households or signs out while waiting for the clock, the request returns 404 and records no changes or operation IDs.

The [online grocery routes](../../apps/api/src/routes/grocery.ts) use live `grocery` rows ordered by creation time and then row ID. Only the server appends [recipe sources](../../apps/api/src/groceries.ts). Each addition gets its own numbered field (`source:1`, `source:2`, …) containing the ref, pinned Version, params and choices as a JSON string. Reading the fields by number preserves order and repeated additions. An untick folds other unchecked items for that Product into the selected item and leaves a delete marker for each absorbed row.

## Authenticated grocery exchange

[POST `/api/v1/grocery/sync`](../../apps/api/src/routes/grocery-sync.ts) accepts JSON with `account`, `household`, `cursor` and `ops`. Get the account and household together from [`GET /api/v1/sync/scope`](../sync-protocol.md#get-apiv1syncscope) at sign-in. Send the queue’s original pair on every request. The session and current membership determine access. A missing session returns 401. A mismatch or missing membership returns 404, even after switching to another account in the same household.

- Start at cursor 0. Send an empty array to pull, or up to 256 operations in queue order within the API’s 1 MiB request limit. Each operation carries `kind: "grocery"`, a `type` of `put` or `delete`, a row UUID in `rowId` and a distinct operation UUID in `opId`. Retry a lost reply with the original IDs and cursor.
- A `put` supplies `fields` with a nonblank `text` (up to 1,024 UTF-16 code units, without NUL or unpaired surrogates), a boolean `checked`, or both. Creating a manual item requires text. Only manual items can be renamed. Unticking a recipe item combines open demand just as on the web. A `delete` has no `fields`.
- Invalid operations or a cursor ahead of the household clock return 422. The transaction rolls back the entire queue, including operation IDs and any merged items.

The reply contains `cursor` and `rows`. Each changed grocery appears once, ordered by its latest sequence. A live row carries `kind`, `rowId`, `deleted: false` and `fields` with text and the stored checked flag, if present. An absent flag means unchecked. A deletion has `deleted: true` and empty fields. Product IDs, recipe sources and other kinds of household state stay on the server.

The cursor advances to the last returned sequence. Other kinds can leave gaps. An empty reply keeps the previous cursor so the [mobile queue](../../apps/mobile/src/groceries.ts) can verify that every advance includes visible changes. The [integration tests](../../apps/web/test/grocery-sync.test.ts) exchange edits alongside the web client against a temporary database. The Expo demo still uses its synthetic server.

The [mobile adapter](../../apps/mobile/README.md#opting-into-the-grocery-api) accepts an authorized transport. It sends the largest ordered batch that fits both limits. Each verified reply commits its rows, cursor and remaining queue together before the next request. A lost reply leaves the unacknowledged batch at the front of the queue for retry with its original IDs. New edits wait for the next sync. A refused batch stops the exchange and stays on the device.

The [rename review](../../apps/mobile/README.md#review-a-refused-rename) uses a 422 validation problem with a single `custom` issue at `/body/ops/{index}/fields`. The route stops at the first refused operation. For a validated text-only change to a confirmed live item this means the server refused a recipe rename. The cook may discard that one edit locally and sync again. A checkmark sent in a separate operation keeps its original ID. A combined rename and checkmark stays queued.

## Online household pantry (#106)

On the grocery page, **Check pantry** still starts with empty fields. **Load household pantry** replaces the entries with the last saved usable amounts for the current unchecked Products. Review the amounts before using **Preview purchases**. A preview, a purchase and a new grocery item all leave stored balances unchanged. A replacement item starts blank until someone explicitly loads the pantry again.

After loading, **Save household pantry** shares changed amounts with other members. Enter an exact quantity such as `1/3 [cup_us]` or `0 g` for none. A blank leaves the saved amount alone. The household decides what is usable. Saving makes no reservations and sets no expiry.

The [online API](../../apps/api/src/routes/pantry.ts) takes the `household` from the displayed grocery list as a query parameter on `GET` and `PATCH /api/v1/household/pantry`. It checks membership again after locking the household clock. Each `pantry` row holds a Product ID and the canonical quantity text. The mobile grocery exchange skips these rows.

The load returns each unchecked grocery item's ID, Product ID, quantity (null if unknown) and revision. The revision is the latest sequence of the grocery item and the Product's balance. Send up to 256 changed entries in `stock` with those same IDs and revisions. A stale revision returns 409. A missing, checked or mismatched item returns 404. Either failure leaves the entire batch unchanged. After an interrupted save, load again to check what was recorded.

## Before shipping offline support

Revisit how to present stale overwrites, deletions and duplicate adds. Decide how long to retain operation IDs and delete markers and how to handle older clients. Add a way to notify devices of changes and let people review rejected batches.

The SQLite tests run under Node. Check storage, restart recovery, account isolation and sign-out on native Expo devices. Decide how to handle unsent edits and storage errors in the app. The web client has no offline store. Test browser persistence separately if offline web support is adopted.
