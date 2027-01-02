import { buildLibrary, expand, pinLabel, usesIn } from "@honestonions/engines/core";
import { shoppingList } from "@honestonions/engines/scale";
import { Bundle, FORMAT, localReferenceId, privateProductId, Version, versionId } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import {
  buildSkuRegistry,
  type BarcodeResult,
  type HouseholdSkus,
  type PackageConfirmation,
  type SharedSku,
} from "../src/sku-registry.ts";

// Synthetic packages and linked evidence from the barcode comparison scenarios. Nothing comes from a live catalog.
const sharedOats = localReferenceId("p", "oats");
const oats = privateProductId("oats");
const rolled = privateProductId("rolled");
const rice = localReferenceId("p", "rice");
const missing = privateProductId("gone");
const bowl = privateProductId("bowl");
const bundle = Bundle.parse({
  format: FORMAT,
  products: [
    { id: oats, slug: "oats", name: "Oats" },
    { id: rolled, slug: "rolled", name: "Rolled oats", is_a: [oats] },
    { id: rice, slug: "rice", name: "Rice" },
    { id: bowl, slug: "bowl", name: "Breakfast" },
  ],
  implementations: [],
});
const lib = buildLibrary([bundle]);
const small = { sku: "small", product: sharedOats, quantity: "250 g", barcodes: ["001", "BOX-A"] };
const packages: SharedSku[] = [
  small,
  { sku: "large", product: sharedOats, quantity: "1 kg", barcodes: ["002"] },
  { sku: "mixed-1", product: sharedOats, quantity: "500 g", barcodes: [] },
  { sku: "mixed-2", product: sharedOats, quantity: "600 g", barcodes: [] },
  { sku: "rice", product: rice, quantity: "1 kg", barcodes: [] },
];
const attribution = { source: "Synthetic barcode catalog", link: "https://catalog.example.invalid/attribution" };
const catalog = {
  ...attribution,
  links: [
    { barcode: "001", sku: "small" },
    { barcode: "002", sku: "large" },
    { barcode: "003", sku: "mixed-2" },
    { barcode: "003", sku: "mixed-1" },
    { barcode: "004", sku: "rice" },
  ],
};
const { lookup } = buildSkuRegistry(packages, catalog);
const correction = { sku: "home-c", product: oats, quantity: "600 g", barcodes: ["003"], householdId: "a" };
function view(householdId = "a", product = oats): HouseholdSkus {
  return {
    links: [
      { householdId, sharedProduct: sharedOats, product },
      { householdId, sharedProduct: rice, product: rice },
    ],
    overrides: [],
  };
}
const scan = (barcode: string, requestedProduct = oats) => ({ scanId: "current", barcode, requestedProduct });
function choose(review: BarcodeResult, sku: string, scope: "shared" | "household" = "shared"): PackageConfirmation {
  if (!("revision" in review)) throw new Error("Expected a package review");
  return { confirmed: true, revision: review.revision, scope, sku };
}

describe("shared SKU registry", () => {
  it("requires explicit confirmation for each size and treats barcodes as exact aliases", () => {
    expect(lib.issues).toEqual([]);
    for (const [code, sku, quantity] of [
      ["001", "small", "250 g"],
      ["002", "large", "1 kg"],
    ] as const) {
      const input = scan(code);
      const candidate = { scope: "shared", sku, sharedProduct: sharedOats, product: oats, quantity };
      const review = lookup("a", lib, view(), input);
      expect(review).toMatchObject({ status: "review", scan: input, candidates: [candidate], attribution });
      expect(review).not.toHaveProperty("pack");
      const action = choose(review, sku);
      expect(lookup("a", lib, view(), input, action)).toEqual({
        status: "confirmed",
        scan: input,
        householdId: "a",
        pack: candidate,
        attribution,
      });
      for (const confirmed of [false, undefined, 1, "yes"]) {
        const invalid = { ...action, confirmed } as unknown as PackageConfirmation;
        expect(lookup("a", lib, view(), input, invalid)).toEqual({ status: "unconfirmed", attribution });
      }
    }
    expect(lookup("a", lib, view(), scan("BOX-A"))).toMatchObject({ candidates: [{ sku: "small" }] });
    expect(lookup("a", lib, view(), scan("BOX-A"))).not.toHaveProperty("attribution");
    for (const code of ["1", "box-a", "small", "999"]) {
      expect(lookup("a", lib, view(), scan(code))).toEqual({ status: "unknown" });
    }
    for (const code of ["", " 001", "001\0", 1]) {
      expect(lookup("a", lib, view(), scan(code as string))).toEqual({ status: "invalid-scan" });
    }
  });

  it("lists ambiguous packages in stable order and confirms only the chosen one", () => {
    const input = scan("003");
    const review = lookup("a", lib, view(), input);
    expect(review).toMatchObject({
      status: "ambiguous",
      attribution,
      candidates: [
        { sku: "mixed-1", quantity: "500 g" },
        { sku: "mixed-2", quantity: "600 g" },
      ],
    });
    expect(review).not.toHaveProperty("pack");
    const reversed = buildSkuRegistry(packages.toReversed(), { ...catalog, links: catalog.links.toReversed() });
    expect(reversed.lookup("a", lib, view(), input)).toEqual(review);
    expect(lookup("a", lib, view(), input, choose(review, "mixed-2"))).toMatchObject({
      status: "confirmed",
      pack: { sku: "mixed-2", quantity: "600 g" },
      attribution,
    });
    expect(lookup("a", lib, view(), input, choose(review, "large"))).toEqual({ status: "stale", attribution });
  });

  it("requires explicit Product links even for equal IDs, then checks the actual household subtype", () => {
    const unlinked = { links: [], overrides: [] };
    expect(lookup("a", lib, unlinked, scan("004", rice))).toEqual({ status: "needs-mapping", attribution });
    expect(lookup("a", lib, view(), scan("004"))).toEqual({ status: "wrong-product", attribution });
    expect(lookup("a", lib, view(), scan("001", rolled))).toEqual({ status: "wrong-product", attribution });
    expect(lookup("a", lib, view("a", rolled), scan("001"))).toMatchObject({
      status: "review",
      candidates: [{ product: rolled, sharedProduct: sharedOats }],
    });
    expect(lookup("a", lib, view("a", missing), scan("001", missing))).toEqual({ status: "stale", attribution });
    expect(lookup("a", lib, view("a", missing), scan("001"))).toEqual({ status: "stale", attribution });
  });

  it("keeps private corrections through refresh or disappearance, with attribution only for current evidence", () => {
    const home = { ...view(), overrides: [correction] };
    const refreshed = { ...attribution, links: [{ barcode: "003", sku: "small" }] };
    for (const evidence of [catalog, refreshed, undefined]) {
      const registry = buildSkuRegistry(packages, evidence);
      const input = scan("003");
      const review = registry.lookup("a", lib, home, input);
      const result = registry.lookup("a", lib, home, input, choose(review, correction.sku, "household"));
      expect(result).toMatchObject({
        status: "confirmed",
        pack: { scope: "household", sku: "home-c", product: oats, quantity: "600 g" },
      });
      expect(result.attribution).toEqual(evidence ? attribution : undefined);
    }
    const after = buildSkuRegistry(packages, refreshed);
    expect(after.lookup("b", lib, view("b"), scan("003"))).toMatchObject({ candidates: [{ sku: "small" }] });
    expect(after.lookup("a", lib, view(), scan("003"))).toMatchObject({ candidates: [{ sku: "small" }] });
    expect(() => after.lookup("b", lib, { ...view("b"), overrides: [correction] }, scan("003"))).toThrow("Invalid SKU");
    expect(() => after.lookup("b", lib, view("a"), scan("001"))).toThrow("Invalid SKU");
  });

  it("can correct an unknown code privately and rejects approval after a correction changes or disappears", () => {
    const home = { links: [], overrides: [{ ...correction, barcodes: ["new", "alias"] }] };
    const input = scan("new");
    const review = lookup("a", lib, home, input);
    const action = choose(review, correction.sku, "household");
    expect(lookup("a", lib, home, input, action)).toMatchObject({
      status: "confirmed",
      pack: { scope: "household", quantity: "600 g" },
    });
    expect(lookup("a", lib, home, scan("alias"))).toMatchObject({ candidates: [{ sku: "home-c" }] });
    expect(lookup("b", lib, view("b"), input)).toEqual({ status: "unknown" });
    const edited = { links: [], overrides: [{ ...correction, sku: "replacement", barcodes: ["new"] }] };
    expect(lookup("a", lib, edited, input, action)).toEqual({ status: "stale" });
    expect(lookup("a", lib, view(), input, action)).toEqual({ status: "stale" });
    expect(lookup("a", lib, view(), input)).toEqual({ status: "unknown" });
  });

  it("shadows only corrected codes, even when the correction is stale or incompatible", () => {
    for (const [product, status] of [
      [rice, "wrong-product"],
      [missing, "stale"],
    ] as const) {
      const home = { ...view(), overrides: [{ ...correction, product, barcodes: ["001"] }] };
      expect(lookup("a", lib, home, scan("001"))).toEqual({ status, attribution });
      expect(lookup("a", lib, home, scan("BOX-A"))).toMatchObject({ candidates: [{ sku: "small" }] });
    }
  });

  it("rejects replay across scans, households, Products, namespaces or changed candidates", () => {
    const input = scan("001");
    const action = choose(lookup("a", lib, view(), input), "small");
    const sameId = { ...view(), overrides: [{ ...small, householdId: "a", product: oats }] };
    const resized = buildSkuRegistry([{ ...small, quantity: "251 g" }], catalog);
    const added = buildSkuRegistry([small, { ...small, sku: "second" }], catalog);
    for (const result of [
      lookup("a", lib, view(), { ...input, scanId: "later" }, action),
      lookup("a", lib, view(), scan("BOX-A"), action),
      lookup("b", lib, view("b"), input, action),
      lookup("a", lib, view("a", rolled), input, action),
      lookup("a", lib, sameId, input, action),
      lookup("a", lib, sameId, input, { ...action, scope: "household" }),
      resized.lookup("a", lib, view(), input, action),
      added.lookup("a", lib, view(), input, action),
      buildSkuRegistry([]).lookup("a", lib, view(), input, action),
    ])
      expect(result.status).toBe("stale");
    const subtype = view("a", rolled);
    const review = lookup("a", lib, subtype, input);
    expect(lookup("a", lib, subtype, scan("001", rolled), choose(review, "small")).status).toBe("stale");
  });

  it("keeps linked rows separate and refuses unreviewable or conflicting snapshots", () => {
    const unknown = buildSkuRegistry([], catalog);
    expect(unknown.lookup("a", lib, view(), scan("001"))).toEqual({ status: "stale", attribution });
    const extra = { ...small, rawRecord: "catalog record" };
    const foreign = { ...catalog, links: [{ barcode: "001", sku: "small", quantity: "3 g" }] };
    const home = view();
    for (const invalid of [
      () => buildSkuRegistry([extra]),
      () => buildSkuRegistry([small], foreign),
      () => buildSkuRegistry([small], { ...catalog, link: "javascript:void(0)" }),
      () => buildSkuRegistry([small, { ...small, quantity: "3 g" }]),
      () => buildSkuRegistry([{ ...small, product: "oats" }]),
      () => lookup("a", lib, { ...home, links: [...home.links, ...home.links] }, scan("001")),
      () => lookup("a", lib, { ...home, overrides: [correction, { ...correction, sku: "other" }] }, scan("003")),
      () => lookup("a", lib, { ...home, overrides: [{ ...correction, quantity: "0 g" }] }, scan("003")),
    ])
      expect(invalid).toThrow("Invalid SKU");
  });

  it("accepts one exact positive measure of food per package", () => {
    for (const quantity of [
      "0 g",
      "~1 g",
      "2-3 g",
      "<=1 g",
      "2/4 g",
      "0.5 kg",
      "1 g + 2 g",
      "2 Cel",
      "2 s",
      "1 %",
      "2 mm",
      "1".repeat(257),
    ]) {
      expect(() => buildSkuRegistry([{ ...small, quantity }])).toThrow("Invalid SKU");
    }
    for (const quantity of ["17/13 g", "1/2 L", "6", "4 {stick}"]) {
      const registry = buildSkuRegistry([{ ...small, quantity }]);
      expect(registry.lookup("a", lib, view(), scan("001"))).toMatchObject({ candidates: [{ quantity }] });
    }
  });

  it("leaves authored buy pins, Version IDs and the shopping list unchanged", () => {
    const version = Version.parse({
      format: FORMAT,
      parents: [],
      lock: {},
      meta: {},
      implementation: {
        id: "breakfast",
        params: {},
        produces: [{ port: "out", product: bowl }],
        nodes: [
          {
            id: "oats",
            kind: "use",
            measured: "after",
            product: oats,
            qty: "125 g",
            select: { buy: { sku: "legacy" } },
          },
          { id: "serve", kind: "op", technique: localReferenceId("t", "serve"), in: ["oats"], text: "Serve." },
        ],
        outputs: { out: { from: "serve" } },
      },
    });
    const library = buildLibrary([{ ...bundle, implementations: [version.implementation] }]);
    expect(library.issues).toEqual([]);
    const hash = versionId(version);
    const list = () => shoppingList(expand(library, "breakfast"), library);
    const before = list();
    expect(before.lines).toMatchObject([{ product: oats, totals: ["125 g"] }]);
    const review = lookup("a", library, view(), scan("001"));
    expect(lookup("a", library, view(), scan("001"), choose(review, "small")).status).toBe("confirmed");
    expect(usesIn(version.implementation).map(({ use }) => pinLabel(use.select))).toEqual(["buy:legacy"]);
    expect(versionId(version)).toBe(hash);
    expect(list()).toEqual(before);
  });
});
