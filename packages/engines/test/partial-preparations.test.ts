import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson, formatQuantity } from "@honestonions/recipe-schema";
import { buildLibrary, expand, graphIssues, wrapLibrary } from "../src/core/index.ts";
import { schedule } from "../src/schedule/index.ts";
import { shoppingList } from "../src/scale/index.ts";
import { techniqueId } from "./references.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);
function composed(...implementations: Implementation[]) {
  for (const impl of implementations) expect(graphIssues(impl)).toEqual([]);
  const library = buildLibrary([...bundles, Bundle.parse({ format: "recipe-graph/2.0", implementations })]);
  expect(library.issues).toEqual([]);
  return library;
}

it("pins parcooked roots independently of steaming and seasoning", () => {
  const library = lib,
    prep = lib.implementations.get("baby-roots-parcooked")!,
    standalone = lib.implementations.get("baby-root-vegetables-chefsteps")!,
    stew = lib.implementations.get("boeuf-bourguignon-chefsteps")!;
  const versions = wrapLibrary(library).versions;
  expect(versions.get(stew.id)?.version.lock["roots"]).toBe(versions.get(prep.id)?.id);
  for (const id of [stew.id, standalone.id]) {
    const exp = expand(
      library,
      id,
      id === stew.id ? {} : { choose: { mushrooms: "include", lemon: "include", oil: "include" } },
    );
    expect(exp.issues).toEqual([]);
    const tasks = schedule(exp, library).tasks.map((t) => t.node);
    const paths = shoppingList(exp, library).lines.flatMap((l) => [...l.parts, ...l.unquantified].map((p) => p.path));
    expect(tasks.filter((p) => p.endsWith("/shock"))).toHaveLength(1);
    if (id === stew.id) {
      expect(tasks).toContain("finish_roots");
      expect(paths.filter((p) => /^roots\/(lemon|oil|salt|pepper|mushrooms|steam_water)$/.test(p))).toEqual([]);
    } else {
      expect(tasks.filter((p) => p === "season" || p === "steam")).toHaveLength(2);
      expect(paths).toEqual(
        expect.arrayContaining(["mushrooms:include", "lemon:include", "oil:include", "salt", "pepper"]),
      );
    }
  }
});

it("shares medium speed across a direct pourable use and nested progressive uses", () => {
  const mixer = lib.implementations.get("whipped-cream-electric-mixer")!;
  const product = mixer.produces[0]!.product;
  const prep = lib.implementations.get("whipped-cream-pourable")!;
  const use = (id: string, peak: string, qty: string) => ({
    id,
    kind: "use",
    product,
    state: { peak },
    qty,
    measured: "before",
    select: { implementation: peak === "pourable" ? prep.id : mixer.id },
  });
  const finish = mixer;
  const peaks = ["pourable", "soft", "stiff"];
  const menu = Implementation.parse({
    id: "three-peaks",
    params: {},
    produces: [{ port: "out", product }],
    nodes: [
      ...peaks.map((p) => use(p, p, "1 [cup_us]")),
      {
        id: "serve",
        kind: "op",
        in: peaks,
        technique: techniqueId("combine"),
        text: "Serve.",
        time: { attention: "active", duration: "1 min" },
      },
    ],
    outputs: { out: { from: "serve" } },
  });
  const library = composed(menu);
  const exp = expand(library, menu.id);
  expect(exp.issues).toEqual([]);
  expect(exp.batches.map((b) => [b.impl, formatQuantity(b.made)])).toEqual(
    expect.arrayContaining([
      [prep.id, "3 [cup_us]"],
      [finish.id, "2 [cup_us]"],
    ]),
  );
  const tasks = schedule(exp, library).tasks;
  for (const step of ["low", "medium"]) expect(tasks.filter((t) => t.node.endsWith("/" + step))).toHaveLength(1);
  expect(tasks.filter((t) => t.node.includes("/high")).map((t) => t.end - t.start)).toEqual([38, 30]);
});
