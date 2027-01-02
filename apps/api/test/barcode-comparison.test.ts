import { buildLibrary, isA, pinLabel } from "@honestonions/engines/core";
import { localReferenceId, Bundle, FORMAT, Pin } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";

// Synthetic experiment only. The separate feed models the ADR-011
// attribution boundary. No real barcode records or identifiers are used.
const lib = buildLibrary([
  Bundle.parse({
    format: FORMAT,
    products: [
      { id: localReferenceId("p", "oats"), slug: "oats", name: "Oats" },
      { id: localReferenceId("p", "rice"), slug: "rice", name: "Rice" },
    ],
    implementations: [],
  }),
]);

interface Pack {
  readonly sku: string;
  readonly product: string;
  readonly quantity: string;
}
interface Listing {
  readonly barcode: string;
  readonly pack: Pack;
}
const external = {
  source: "Synthetic barcode catalog",
  attribution: "https://catalog.example.invalid/attribution",
  records: [
    { barcode: "001", pack: { sku: "shared-small", product: localReferenceId("p", "oats"), quantity: "250 g" } },
    { barcode: "002", pack: { sku: "shared-large", product: localReferenceId("p", "oats"), quantity: "1 kg" } },
    { barcode: "003", pack: { sku: "shared-mixed-1", product: localReferenceId("p", "oats"), quantity: "500 g" } },
    { barcode: "003", pack: { sku: "shared-mixed-2", product: localReferenceId("p", "oats"), quantity: "600 g" } },
    { barcode: "004", pack: { sku: "shared-rice", product: localReferenceId("p", "rice"), quantity: "1 kg" } },
  ] satisfies Listing[],
};
const household = new Map<string, Pack>([
  ["001", { sku: "home-a", product: localReferenceId("p", "oats"), quantity: "250 g" }],
  ["002", { sku: "home-b", product: localReferenceId("p", "oats"), quantity: "1 kg" }],
]);

type Model = "registry" | "household";
const empty = new Map<string, Pack>();
function compare(
  model: Model,
  barcode: string,
  corrections: ReadonlyMap<string, Pack> = empty,
  records: readonly Listing[] = external.records,
  mappings: ReadonlyMap<string, Pack> = household,
) {
  const matches = records.filter((row) => row.barcode === barcode);
  const correction = corrections.get(barcode);
  const local = mappings.get(barcode);
  const candidates = matches.filter((row) => isA(lib, row.pack.product, localReferenceId("p", "oats")));
  const pack =
    correction ?? (model === "household" ? local : candidates.length === 1 ? candidates[0]?.pack : undefined);
  // A scan is evidence for one explicit buy pin. Never rank ambiguous
  // matches. Only a compatible Product can supply a package identity.
  const accepted = pack && isA(lib, pack.product, localReferenceId("p", "oats")) ? pack : undefined;
  const status = accepted
    ? correction
      ? "corrected"
      : "matched"
    : pack || (matches.length > 0 && candidates.length === 0)
      ? "wrong-product"
      : candidates.length > 1
        ? "ambiguous"
        : matches.length
          ? "needs-mapping"
          : "unknown";
  const pin = Pin.parse({ buy: accepted ? { sku: accepted.sku } : {} });
  return {
    status,
    pin,
    quantity: accepted?.quantity,
    attribution: matches.length ? { source: external.source, link: external.attribution } : undefined,
    householdMapping: correction ?? (model === "household" ? local : undefined),
  };
}
describe("synthetic barcode comparison for an oats purchase", () => {
  it("keeps ordinary mappings local to the supplied household", () => {
    const neighbor = compare("household", "001", empty, external.records, empty);
    expect(neighbor.status).toBe("needs-mapping");
    expect(pinLabel(neighbor.pin)).toBe("buy");
    expect(neighbor.householdMapping).toBeUndefined();
    expect(pinLabel(compare("household", "001").pin)).toBe("buy:home-a");
  });
  it("keeps both package sizes distinguishable in either model", () => {
    expect(lib.issues).toEqual([]);
    for (const [code, qty, shared, local] of [
      ["001", "250 g", "shared-small", "home-a"],
      ["002", "1 kg", "shared-large", "home-b"],
    ] as const) {
      for (const model of ["registry", "household"] as const) {
        const result = compare(model, code);
        expect(result.status).toBe("matched");
        expect(result.quantity).toBe(qty);
        expect(pinLabel(result.pin)).toBe("buy:" + (model === "registry" ? shared : local));
        expect(result.attribution).toEqual({ source: external.source, link: external.attribution });
        expect(result.householdMapping).toEqual(model === "household" ? household.get(code) : undefined);
        expect(result.pin).toEqual({ buy: { sku: model === "registry" ? shared : local } });
      }
    }
  });
  it.each(["registry", "household"] as const)("keeps uncertain scans generic under %s", (model) => {
    for (const [code, status] of [
      ["003", "ambiguous"],
      ["004", "wrong-product"],
      ["999", "unknown"],
    ] as const) {
      const result = compare(model, code);
      expect(result.status).toBe(status);
      expect(pinLabel(result.pin)).toBe("buy");
      expect(result.quantity).toBeUndefined();
    }
    expect(compare(model, "999").attribution).toBeUndefined();
  });
  it.each(["registry", "household"] as const)("keeps a private correction through refresh under %s", (model) => {
    const pack = { sku: "home-c", product: localReferenceId("p", "oats"), quantity: "600 g" };
    const corrections = new Map([["003", pack]]);
    const refreshed = [
      { barcode: "003", pack: { sku: "shared-new", product: localReferenceId("p", "oats"), quantity: "400 g" } },
    ];
    for (const feed of [external.records, refreshed, []]) {
      const result = compare(model, "003", corrections, feed);
      expect(result.status).toBe("corrected");
      expect(pinLabel(result.pin)).toBe("buy:home-c");
      expect(result.householdMapping).toEqual(pack);
      expect(result.quantity).toBe("600 g");
      expect(result.attribution?.link).toBe(feed.length ? external.attribution : undefined);
    }
    const other = compare(model, "003", empty, refreshed);
    expect(other.status).toBe(model === "registry" ? "matched" : "needs-mapping");
    expect(other.householdMapping).toBeUndefined();
  });
});
