# Reviewing a scanned package (#106)

The operator chose a shared SKU registry with private household overrides.
The shopper confirms the barcode and package on every scan.
Maintainers add, update and retire [shared packages](shared-skus.md) through
reviewed pull requests. The [API](src/shared-sku-registry.ts) validates the
shipped [repository snapshot](shared-skus.json) once at startup and keeps it
in memory. The [household store](src/sku-store.ts) persists private corrections
and reviewed Product links in PostgreSQL. The [household routes](src/routes/skus.ts)
cannot edit shared packages or download a catalog.

The [examples](test/sku-registry.test.ts) use synthetic data from the
[#647 comparison](test/barcode-comparison.test.ts). Tests can supply
`createApp` with a `skuRegistry` function that returns a synthetic snapshot
from `buildSkuRegistry`.

## Identity and corrections

A SKU identifies one package of one Product within its scope. Keep it stable
when a barcode changes. Give a different size or Product its own SKU.
A snapshot requires unique SKU IDs and one positive exact quantity per package
(mass, volume, count or a Product-scoped named unit). A barcode is an opaque
string. `001` and `1` differ. Several aliases may identify the same package,
and one code may lead to several packages.

Call `buildSkuRegistry` with independently authored shared packages. For each
`lookup`, supply the authorized household ID, its current Product library and
its private view. Each shared Product needs an explicit, reviewed link to a
household Product, even when the IDs match. Slugs and names never establish
identity. The actual household Product must satisfy the requested Product
through the existing `isA` rule.

A correction is a separately entered household package with its own SKU,
Product, quantity and exact barcode aliases. It shadows only those codes,
survives catalog refreshes and can cover an unknown code. An incompatible or
stale correction blocks the match until the household fixes or removes it.
Removal restores ordinary lookup. Foreign rows, duplicate links and competing
private corrections invalidate the supplied view.

## Review and confirmation

1. Give each scan a fresh server-side `scanId`, the exact barcode and the
   requested household Product. Show the shopper the code, Product, package
   quantity and attribution when present. Both `review` and `ambiguous`
   require an explicit choice. Candidate order has no priority.
2. On confirmation, repeat lookup against current snapshots with the same
   scan and `{ confirmed: true, revision, scope, sku }`. The revision covers
   the household, scan, eligible packages and displayed attribution. A changed
   review returns `stale`. Unknown codes, absent links, missing Products and
   incompatible packages offer no selection. Correct them or enter amounts
   manually.
3. A confirmed package can suggest an amount for **its own household Product**.
   The shopper still enters or accepts the usable amount and explicitly saves
   that Product's balance through the existing pantry flow. Never credit an
   ancestor, deduct stock, match a grocery row or change a recipe automatically.
   An existing `buy.sku` remains opaque. Lookup leaves pins, locks and Version
   hashes untouched.

## Household API

All four operations require a signed-in household member and return
`Cache-Control: private, no-store`. Use JSON bodies so barcodes stay out of
URLs. The server derives the account and household from the current session
and membership, then checks both again inside the database transaction.

1. `GET /api/v1/household/skus` loads `accountId`, `householdId`, `binding`,
   `revision` and `snapshot`. Check the account and household against the
   open view. Keep the opaque binding with that view.
2. To save a reviewed edit, `PUT /api/v1/household/skus` with
   `{ binding, reviewed: true, expected, snapshot }`. Set `expected` to the
   loaded revision, including null on first use. Send the whole private
   snapshot as described below. The response contains the new `revision`
   and `snapshot` with assigned IDs. A request can include up to 256 links
   and 256 overrides, with up to 16 aliases per override. Both the request
   and the complete next edit must fit in 1 MiB. Before saving, the server
   measures the next edit as compact UTF-8 JSON, including escaped characters,
   the binding, all assigned private SKU IDs and the new revision. If either
   body exceeds the limit, the server returns 413 and leaves the snapshot
   unchanged.
3. `POST /api/v1/household/skus/lookup` with
   `{ binding, barcode, requestedProduct }`. The response contains the
   current storage `revision` and `result`. Only `review` and `ambiguous`
   include `scan`, `scanBinding`, a package review `revision` and
   `candidates`. Each lookup receives a fresh server-generated scan ID.
4. After an explicit selection, `POST /api/v1/household/skus/confirm` with
   `{ scan, scanBinding, expected, choice }`. Return the exact scan and
   scan binding from that result. Use the outer storage revision for
   `expected` and the package revision in `choice` as described above.
   The scan binding ties both revisions to this session. Tabs may review
   different scans independently. Confirmation repeats the lookup with
   current data and returns the confirmed `pack`, scan, household ID and
   any attribution. It never changes the pantry or records a scan history.

If a binding, session or review has changed, a conflict (409) requires a
fresh review. A missing session returns 401. A missing membership or
sign-out while waiting for the household returns 404. Invalid input or an
unusable snapshot returns 422. See the [HTTP tests](test/sku-routes.test.ts).

## Private storage

Pass the authenticated account and the household the action was prepared for
as `actor`. HTTP requests also supply the current session ID internally.
The [membership check](src/household-member.ts) holds the membership,
household and any supplied session through commit. All three operations
return `undefined` if membership or the supplied session is no longer current.
The `household_skus` table enforces tenant isolation, including
for the table owner. It keeps one snapshot per household so that an alias
can move between packages in a single checked edit.

- `loadHouseholdSkus(db, actor)` returns `{ revision, snapshot }`. The first
  read returns a null revision and empty `links` and `overrides` arrays.
  A missing Product leaves its correction visible for repair.
- `saveHouseholdSkus(db, actor, registry, { reviewed: true, expected, snapshot })`
  replaces the whole snapshot after review. Pass the loaded revision as
  `expected`. Include the household ID on every row. Omit `sku` on a new
  override and keep the returned private ID when changing aliases. To change
  Product or quantity, replace the package with a new one. Omit a row to
  remove it. Each successful save returns a fresh revision and the saved
  snapshot, even when clearing the last entry. Reload and review after a
  conflict. Missing household Products, shared Products absent from the
  supplied registry, and malformed or competing rows refuse the entire edit.
- `lookupHouseholdSku(db, actor, registry, scan)` returns `{ revision, result }`.
  To confirm, repeat with a fifth argument `{ expected, choice }`. Use the
  outer storage revision for `expected` and the displayed package revision
  from `result` in the explicit `choice` above. A change to either invalidates
  the review. Supply the current shared registry each time. A lookup and a
  confirmation both leave the private snapshot and pantry balances alone.

See the [storage tests](test/sku-store.test.ts) for concurrent edits, changed
membership, exact aliases and a catalog refresh.

## Saving the usable amount

The [web client](../web/src/ui/pantry-barcode.tsx) offers an explicit package
review in **Check pantry**. Accepting a suggested total fills the amount for
the package’s own Product. Saving remains a separate shopper action.

For an editable balance, request `GET /api/v1/household/pantry` with the
displayed `household` and `session=true`. The response includes `session`
with the same account, household and binding as a package read. Check these
against the open visit. Send that binding alongside `stock` in the
[pantry PATCH](src/routes/pantry.ts). A bound edit returns 403 if the
session or membership changed. A stale balance revision returns 409.
The server holds membership and the session through commit. Earlier clients
can still load and save with the original stock-only format.

## Boundaries for follow-up work

Under [ADR-011](../../docs/technical-design.md#adr-011-nutrition-and-food-data),
linked evidence stays separate. The optional input carries only reviewed
barcode-to-shared-SKU links and a source with its attribution URL. Even a
corrected or unresolved scan retains attribution when that source has a hit.
Keep external records and joins out of household data and CC0 reference data.
A live Open Food Facts integration and its [ODbL review](../../docs/legal-posture.md#6-open-food-facts-next-to-cc0-data)
remain open.
