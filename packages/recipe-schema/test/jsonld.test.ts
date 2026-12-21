import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import jsonld, { type ContextDefinition, type JsonLdDocument } from "jsonld";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { UNITS, Version, parseStrictJson } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const contextFile = join(import.meta.dirname, "../context/recipe-graph-0.jsonld");
const Doc = z.record(z.string(), z.unknown());
const { "@context": context } = z
  .object({ "@context": z.custom<ContextDefinition>((c) => Doc.safeParse(c).success) })
  .parse(JSON.parse(readFileSync(contextFile, "utf8")));

const BASE = "https://example.org/doc";
const HON = "https://honestonions.org/ns/recipe-graph/0#";
const PROV = "http://www.w3.org/ns/prov#";
const UNIT = "http://qudt.org/vocab/unit/";

const fixtureFiles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .sort();
const load = (f: string) => Doc.parse(parseStrictJson(readFileSync(join(fixtures, f), "utf8")));

/** Expands to RDF; safe mode throws where JSON-LD would silently drop or mangle something. */
const toQuads = async (doc: Record<string, unknown>): Promise<string> => {
  const projected: JsonLdDocument = { ...doc, "@context": context };
  // `safe` isn't in @types/jsonld; a variable passes it through.
  const options = { format: "application/n-quads", base: BASE, safe: true } as const;
  const quads = await jsonld.toRDF(projected, options);
  return z.string().parse(quads);
};

describe("the JSON-LD context (a projection only)", () => {
  it("is JSON-LD 1.1 and @protected", () => {
    expect(context).toMatchObject({ "@version": 1.1, "@protected": true });
  });

  it.each(fixtureFiles)("expands %s to RDF without dropping anything", async (f) => {
    const quads = await toQuads(load(f));
    expect(quads).toContain("<https://schema.org/identifier>");
    if (f !== "staples.json") expect(quads).toContain(`<${HON}nodes>`);
  });

  it("maps a fixture's sources to PROV-O and schema.org", async () => {
    const quads = await toQuads(load("baking.json"));
    expect(quads).toContain(`<${PROV}hadPrimarySource> <https://example.org/src-`);
    expect(quads).toContain("<https://schema.org/url>");
  });

  it("maps a Version's parents and author to PROV-O", async () => {
    const [implementation] = z.array(Doc).parse(load("whipped-cream.json")["implementations"]);
    const parents = [`sha-256:${"a".repeat(64)}`, `sha-256:${"b".repeat(64)}`];
    const version = {
      format: "recipe-graph/0.1",
      implementation,
      parents,
      lock: {},
      meta: { author: "A. Cook", created: "2026-12-20T10:00:00Z", message: "Less sugar" },
    };
    expect(Version.safeParse(version).success).toBe(true);
    const quads = await toQuads(version);
    for (const parent of parents) expect(quads).toContain(`<${PROV}wasRevisionOf> <${parent}>`);
    expect(quads).toContain(`<${PROV}wasAttributedTo> "A. Cook"`);
    expect(quads).toContain(`<${PROV}generatedAtTime>`);
  });

  it("maps wasDerivedFrom to PROV-O", async () => {
    const quads = await toQuads({ provenance: { wasDerivedFrom: "https://example.org/original" } });
    expect(quads).toContain(`<${PROV}wasDerivedFrom> <https://example.org/original>`);
  });

  it("maps every unit code to an IRI: QUDT's, or ours where QUDT has none", async () => {
    for (const code of UNITS.keys()) {
      const quads = await toQuads({ unit: code });
      const metric = /^\[(cup|tbs|tsp)_m\]$/.test(code);
      expect(quads, code).toContain(`<http://qudt.org/schema/qudt/hasUnit> <${metric ? HON : UNIT}`);
    }
    expect(await toQuads({ unit: "[cup_us]" })).toContain(`<${UNIT}CUP_US>`);
  });
});
