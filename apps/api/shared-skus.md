# Maintaining shared packages (#106)

Maintainers change [shared-skus.json](shared-skus.json) through reviewed pull
requests. The [API](src/shared-sku-registry.ts) loads that file once at startup
from the shipped revision. It accepts no alternate path or shared writes.
The initial file is empty because no packages have been reviewed. The
[test examples](test/shared-sku-registry.test.ts) are synthetic.

## Add a package

1. Establish the source of the Product, package quantity and each barcode.
   Describe how to verify them in the pull request. Use independently authored
   facts and review redistribution and database rights under
   [ADR-016](../../docs/technical-design.md#adr-016-one-way-borrowing-policy).
   For any permitted borrowing, record the source URL, version and license in
   `apps/api/THIRD_PARTY.md`. Exclude unlicensed, NC and ND material.
2. Check for an existing package. For a new one, add a row to `packages`.
   Give `sku` a fresh opaque ID such as a generated UUID. Keep it independent
   of barcodes and Product names. Check both `packages` and `retired` for
   conflicts. Use the current [shared Product ID](../../registry/README.md)
   in `product`. A slug or household Product ID cannot establish that link.
3. Set `quantity` to one positive exact quantity such as `1/2 L`, `250 g`,
   `6` or `4 {stick}` for a Product measured in sticks. Give `barcodes` at
   least one distinct string. Preserve leading zeros and case. When several
   packages share a code, verify each match and keep the ambiguity visible.

## Update or retire a package

For a barcode change, edit only the aliases in `barcodes`. A different Product
or package size needs a new SKU. To retire a package, remove its row and add
its ID to `retired` in the same change. Leave retired IDs reserved permanently.
After the last package for a Product retires, households must drop links to
that Product when saving [private corrections](sku-registry.md).

## Verify the change

Run `pnpm exec vitest run apps/api/test/shared-sku-registry.test.ts scripts/reference-ids.test.ts`
from the root. The checks validate the file and resolve active Products against
current definitions and the shared ID ledger. Pull request and merge group CI
also compare identities and retirements with the base revision. Have an
independent reviewer check the evidence, rights, package identity and alias
changes on the revision that passes CI.

Keep household scans, links and overrides out of this file and its review.
Keep Open Food Facts records and joins in a separate linked dataset under
[ADR-011](../../docs/technical-design.md#adr-011-nutrition-and-food-data).
The [ODbL review](../../docs/legal-posture.md#6-open-food-facts-next-to-cc0-data)
remains open. This source reads no external catalog.
