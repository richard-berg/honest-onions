# R6: sync for mutable household state

A desk evaluation for [#344](https://github.com/richard-berg/honest-onions/issues/344), ahead of the prototype in [#105](https://github.com/richard-berg/honest-onions/issues/105) ([ADR-005](../technical-design.md#adr-005-two-sync-models-recipes-settled-by-use-2026-12-20-household-state-proposed-spike-in-r6)). All claims were read on 2026-12-21: ✅ means an official page or repository says it, ⚠️ means it is unverified or our own inference. Nothing was run.

**Recommendation (*Proposed*):** prototype **PowerSync** and **hand-rolled LWW per field**.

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

Build the same grocery list both ways and compare:

1. Two to four devices edit offline and reconnect: nothing lost, and one tick never undoes another.
2. A second household never receives the first one's rows.
3. The code we own for one more kind of state (a pantry table).
4. What must run, and what it costs a month, on Cloud Run and Neon.

## Prototype: hand-rolled ([#478](https://github.com/richard-berg/honest-onions/issues/478), 2026-12-23)

`packages/household-sync` is the grocery list on hand-rolled LWW per field. No app imports it. PowerSync is not yet prototyped ([#479](https://github.com/richard-berg/honest-onions/issues/479)).

**The design.** A device queues operations, `put` (the fields it changed) and `delete`, with ids it chose. One request pushes the queue and pulls the rows changed since the device's cursor, in one transaction under RLS. A list, such as the recipes that added an item, is one field per entry.

**What the tests show,** against a real Postgres:

1. Three devices editing offline, syncing in any order, lose nothing, and end up equal. A tick does not undo a rename. A resent request is applied once.
2. A second household gets none of the first one's rows, even when it reuses a row id.
3. A pantry needed no code of its own, because every kind of state shares one table of JSON fields.
4. It needs only the API and Postgres: no replication and no extra service, so ⚠️ (inference) no new monthly cost.

**Findings.**

- A household's syncs must be serialized (a row lock on its sequence number). Without it, a test with concurrent writers loses rows: a reader's cursor passes a sequence number that is not yet committed.
- "Last" means last to arrive. A device that comes back after a day overwrites a newer edit to the same field.
- A delete wins over a concurrent edit.
- Two devices that add the same Product offline make two items. The list would have to merge them when it shows them, or derive an item's id from its Product.
- One generic table is not the current `grocery_items` table. Adopting this means either moving household state into it, losing typed columns, or giving each real table a sequence number and delete markers, which makes item 3 no longer free.

**Not built:** an HTTP route, a device store (SQLite), telling devices to sync, checking field values at the boundary, pruning delete markers and operation ids, and versioning the fields between old and new clients.
