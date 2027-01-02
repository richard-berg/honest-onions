import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  Bundle,
  EquipmentSnapshot,
  EquipmentTypes,
  FORMAT,
  Implementation,
  parseStrictJson,
  parseQuantity,
  formatQuantity,
} from "@honestonions/recipe-schema";
import {
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  graphIssues,
  resolveEquipment,
  wrapLibrary,
} from "../src/core/index.ts";
import { schedule, scheduleProblem, validateTimeline } from "../src/schedule/index.ts";
import { shoppingList, shoppingListForCooks } from "../src/scale/index.ts";
import { focusSteps } from "../src/render/index.ts";
import { equipmentId, productId, techniqueId } from "./references.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);
function composed(...implementations: Implementation[]) {
  for (const impl of implementations) expect(graphIssues(impl)).toEqual([]);
  const library = buildLibrary([...bundles, Bundle.parse({ format: FORMAT, implementations })]);
  expect(library.issues).toEqual([]);
  return library;
}

it("pins parcooked roots independently of steaming and seasoning", () => {
  const library = lib,
    prep = lib.implementations.get("baby-roots-parcooked")!,
    standalone = lib.implementations.get("baby-root-vegetables-chefsteps")!,
    stew = lib.implementations.get("boeuf-bourguignon-chefsteps")!;
  const versions = wrapLibrary(library).versions;
  expect(versions.get(standalone.id)?.version.lock["shock"]).toBe(versions.get(prep.id)?.id);
  expect(versions.get(stew.id)?.version.lock["roots"]).toBe(versions.get(prep.id)?.id);
  for (const id of [stew.id, standalone.id]) {
    const exp = expand(
      library,
      id,
      id === stew.id
        ? { prefs: { choices: { [standalone.id + "/lemon"]: "include" } } }
        : { choose: { mushrooms: "include", lemon: "include", oil: "include" } },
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

const registry = buildEquipmentRegistry(
  EquipmentTypes.parse(
    parseStrictJson(readFileSync(join(import.meta.dirname, "../../reference-data/equipment-types.json"), "utf8")),
  ).equipment_types,
);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse({
    format: FORMAT,
    id: "cream",
    name: "Cream",
    items: ["bowl", "hand-mixer"].map((slug) => ({ type: equipmentId(slug), count: 1 })),
  }),
  registry,
);
const equipment = { kitchen, registry };
const mixerId = "whipped-cream-electric-mixer";

it("continues at high speed without washing the bowl or mixer holding the cream", () => {
  const exp = expand(lib, mixerId);
  const timeline = schedule(exp, lib, { equipment });
  expect(timeline.issues).toEqual([]);
  expect(timeline.tasks.map((t) => t.node)).toEqual(["medium/low", "medium/medium", "high"]);
  const tasks = scheduleProblem(exp, lib, { equipment }).tasks;
  const shared = tasks.find((t) => t.node === "medium/medium")!.needs;
  expect(shared).toHaveLength(2);
  expect(tasks.find((t) => t.node === "high")!.needs).toEqual(shared);
  expect(validateTimeline(exp, lib, timeline, { equipment })).toEqual([]);
});

const prepId = "whipped-cream-pourable";
const afterAmounts = { pourable: "3/2", soft: "19/10", stiff: "2" };
type Peak = keyof typeof afterAmounts;
const product = productId("whipped-cream");
function creamMenu(peaks: Peak[], after = false, raw = "1", finish = mixerId) {
  return Implementation.parse({
    id: "cream-menu",
    params: {},
    produces: [{ port: "out", product }],
    nodes: [
      ...peaks.map((peak) => ({
        id: peak,
        kind: "use",
        product,
        state: { peak },
        qty: (after ? afterAmounts[peak] : raw) + " [cup_us]",
        measured: after ? "after" : "before",
        select: { implementation: peak === "pourable" ? prepId : finish },
      })),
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
}

const all: Peak[] = ["stiff", "soft", "pourable"];
for (const peaks of [all, ...all.map((p) => all.filter((v) => v !== p)), ...all.map((p) => [p])]) {
  it("whips one batch for " + peaks.join(", "), () => {
    const menu = creamMenu(peaks);
    const library = composed(menu);
    const exp = expand(library, menu.id);
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.filter((n) => n.node.id === "cream").map((n) => formatQuantity(n.qty!))).toEqual([
      String(peaks.length) + " [cup_us]",
    ]);
    const timeline = schedule(exp, library, { equipment });
    const text = focusSteps(timeline, exp, library).map((s) => s.text);
    if (peaks.length === 3) {
      expect(exp.batches.map((b) => [b.impl, formatQuantity(b.made)])).toEqual(
        expect.arrayContaining([
          [prepId, "3 [cup_us]"],
          [mixerId, "2 [cup_us]"],
        ]),
      );
      expect(text[1]).toMatch(/Take out 33⅓% .*pourable.*Use all the remaining/);
      expect(text[2]).toMatch(/Take out 50% .*soft peaks/);
      expect(text[3]).toMatch(/Continue with the rest.*remaining whipped cream at stiff peaks/);
    }
    expect(timeline.issues).toEqual([]);
    expect(validateTimeline(exp, library, timeline, { equipment })).toEqual([]);
    const steps = timeline.tasks.filter((t) => t.node !== "serve");
    for (const step of ["low", "medium"]) expect(steps.filter((t) => t.node.endsWith("/" + step))).toHaveLength(1);
    expect(steps.map((t) => t.end - t.start)).toEqual([
      38,
      38,
      ...(peaks.includes("soft") ? [38] : []),
      ...(peaks.includes("stiff") ? [peaks.includes("soft") ? 30 : 68] : []),
    ]);
    const needs = scheduleProblem(exp, library, { equipment })
      .tasks.filter((t) => t.node !== "serve")
      .map((t) => t.needs);
    expect(needs).toEqual(steps.map(() => needs[0]));
  });
}

for (const peak of all)
  it("measures " + peak + " cream after whipping only with a declared output param", () => {
    const menu = creamMenu([peak], true);
    const id = peak === "pourable" ? prepId : mixerId;
    const original = lib.implementations.get(id)!;
    expect(original.outputs["out"]!.yield).toMatchObject({ by: "peak", [peak]: afterAmounts[peak] });
    // Yield is open metadata. §8.2 requires an output parameter for measured: after.
    expect(expand(composed(menu), menu.id).issues).toEqual([peak + ": " + id + ": no param measuring the output"]);
    const measured = Implementation.parse({
      ...original,
      id: "measured-cream",
      params: {
        ...original.params,
        cream: { kind: "quantity", default: "1 [cup_us]" },
        finished: { kind: "quantity", measures: "output", default: afterAmounts[peak] + " [cup_us]" },
      },
    });
    const use = menu.nodes[0]!;
    if (use.kind !== "use") throw new Error("Missing demand");
    use.select = { implementation: measured.id };
    use.qty = { pourable: "3", soft: "19/5", stiff: "4" }[peak] + " [cup_us]";
    const exp = expand(composed(menu, measured), menu.id);
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.filter((n) => n.node.id === "cream").map((n) => formatQuantity(n.qty!))).toEqual(["2 [cup_us]"]);
  });
it("checks the minimum on the combined batch", () => {
  const one = creamMenu(["soft"], false, "1/4");
  expect(expand(composed(one), one.id).issues).toContain(
    "soft: " + mixerId + ": 1/4 [cup_us] is below its min 1/2 [cup_us]",
  );
  const pair = creamMenu(["soft", "stiff"], false, "1/4");
  expect(expand(composed(pair), pair.id).issues).toEqual([]);
});

it("keeps separate equipment when the cook splits both stages", () => {
  const menu = creamMenu(all);
  const exp = expand(composed(menu), menu.id, {
    choose: { ["batch:" + mixerId]: "separate", ["batch:" + prepId]: "separate" },
  });
  expect(exp.issues).toEqual([]);
  expect(exp.batches).toEqual([]);
  expect(
    exp.nodes
      .filter((n) => n.node.id === "high")
      .map((n) => n.equipmentFrom)
      .sort(),
  ).toEqual(["soft/medium/medium", "stiff/medium/medium"]);
});

it("separates finishes with a sweetener binding and preserves the unbound portion", () => {
  const menu = creamMenu(["soft", "stiff"]);
  const use = menu.nodes[0]!;
  if (use.kind !== "use") throw new Error("Missing demand");
  use.bind = { sweetener: { product: productId("sugar-granulated"), qty: "1 [tbs_us]" } };
  const library = composed(menu);
  const exp = expand(library, menu.id);
  expect(exp.issues).toEqual([]);
  expect(exp.batches.map((b) => b.impl)).toEqual([prepId]);
  expect(exp.nodes.filter((n) => n.node.id === "high").map((n) => n.equipmentFrom)).toEqual([undefined, undefined]);
  expect(exp.nodes.filter((n) => n.node.id === "sweetener").map((n) => n.path)).toEqual(["soft/sweetener"]);
});

it("shares only the parcooked roots across the stew and side", () => {
  const side = lib.implementations.get("baby-root-vegetables-chefsteps")!;
  const stew = lib.implementations.get("boeuf-bourguignon-chefsteps")!;
  const menu = Implementation.parse({
    id: "roots-menu",
    params: {},
    produces: [{ port: "out", product: stew.produces[0]!.product }],
    nodes: [
      ...[side, stew].map((i) => ({
        id: i === side ? "side" : "stew",
        kind: "use",
        product: i.produces[0]!.product,
        qty: "4 {serving}",
        measured: "after",
        select: { implementation: i.id },
      })),
      { id: "serve", kind: "op", in: ["side", "stew"], technique: techniqueId("combine"), text: "Serve." },
    ],
    outputs: { out: { from: "serve" } },
  });
  const library = composed(menu);
  const options = ["side/lemon", "side/mushrooms", "side/oil", "stew/greens"];
  for (let mask = 0; mask < 16; mask++) {
    const choose = Object.fromEntries(options.map((path, i) => [path, mask & (1 << i) ? "include" : "omit"]));
    const exp = expand(library, menu.id, { choose, prefs: { choices: { [side.id + "/lemon"]: "include" } } });
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.filter((n) => n.node.id === "shock" && n.node.kind === "op")).toHaveLength(1);
    expect(exp.nodes.filter((n) => n.path === "side/steam" || n.path === "side/season")).toHaveLength(2);
    expect(exp.nodes.find((n) => n.path === "stew/finish_roots")!.inputs.map((i) => i.from)).toEqual([
      "stew/roots",
      "stew/steam_water",
    ]);
    const paths = shoppingList(exp, library).lines.flatMap((l) => [...l.parts, ...l.unquantified].map((p) => p.path));
    for (const path of options) expect(paths.includes(path + ":include")).toBe(choose[path] === "include");
    expect(paths.filter((p) => p.startsWith("stew/roots/"))).toEqual([]);
  }
});

it("requires an explicit continuation and matching slot declarations", () => {
  for (const choice of ["unmarked", "mismatch", "wrong-source"]) {
    const recipe = structuredClone(lib.implementations.get(mixerId)!);
    recipe.id = "custom-cream";
    const bowl = recipe.equipment!["bowl"]!;
    if (choice === "unmarked") delete bowl["continue_from"];
    else if (choice === "mismatch") bowl["type"] = equipmentId("pot");
    else bowl["continue_from"] = "unrelated";
    const exp = expand(composed(recipe), recipe.id);
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.find((n) => n.path === "high")!.equipmentFrom).toBeUndefined();
  }
});

it("keeps finishes with different ingredient choices separate", () => {
  const recipe = structuredClone(lib.implementations.get(mixerId)!);
  recipe.id = "flavored-cream";
  recipe.nodes.push({
    kind: "choice",
    id: "addition",
    default: "plain",
    options: {
      plain: { inline: [], result: { absent: true } },
      sweet: { product: productId("sugar-granulated"), qty: "1 [tbs_us]" },
    },
  });
  const high = recipe.nodes.find((n) => n.id === "high")!;
  if (high.kind !== "op") throw new Error("Missing finish");
  high.in!.push({ from: "addition", accepts_absence: true });
  const menu = creamMenu(["soft", "stiff"], false, "1", recipe.id);
  const exp = expand(composed(recipe, menu), menu.id, { choose: { "stiff/addition": "sweet" } });
  expect(exp.issues).toEqual([]);
  expect(exp.batches.map((b) => b.impl)).toEqual([prepId]);
  expect(exp.nodes.filter((n) => n.node.id === "high").map((n) => n.path)).toEqual(["soft/high", "stiff/high"]);
});

it("counts consumables against the amount reaching each finishing stage", () => {
  const recipe = structuredClone(lib.implementations.get(mixerId)!);
  recipe.id = "lined-cream";
  const liner = productId("liner");
  recipe.nodes.push({
    id: "liner",
    kind: "input",
    product: liner,
    qty: "1 {liner}",
    per_batch: "bowl",
    scaling: "fixed",
  });
  const high = recipe.nodes.find((n) => n.id === "high")!;
  if (high.kind !== "op") throw new Error("Missing finish");
  high.in!.push("liner");
  const menu = creamMenu(all, false, "1", recipe.id);
  const library = buildLibrary([
    ...bundles,
    Bundle.parse({
      format: FORMAT,
      implementations: [recipe, menu],
      products: [{ id: liner, name: "Liner", slug: "liner" }],
    }),
  ]);
  const exp = expand(library, menu.id);
  expect([...library.issues, ...exp.issues]).toEqual([]);
  const path = "batch:" + recipe.id + "/high";
  const req = {
    product,
    perBatch: [],
    measured: "before" as const,
    items: ["bowl-1"],
    usableCapacity: parseQuantity("1 [cup_us]"),
  };
  const capacity = new Map([
    [path + "@soft", { ...req, demand: parseQuantity("2 [cup_us]") }],
    [path, { ...req, demand: parseQuantity("1 [cup_us]") }],
  ]);
  const result = shoppingListForCooks([{ cook: "dessert", exp, capacity }], library);
  expect(result.issues).toBeUndefined();
  expect(result.list.lines.find((l) => l.product === liner)?.totals).toEqual(["3 liners"]);
});

it("withdraws a lower progressive share before finishing the rest in the original vessel", () => {
  const prep = structuredClone(lib.implementations.get(prepId)!);
  prep.id = "progressive-prep";
  prep.produces[0]!.state = { peak: "$peak" };
  const medium = prep.nodes.find((n) => n.id === "medium")!;
  if (medium.kind !== "op") throw new Error("Missing medium step");
  medium.text = "Beat to {peak} peaks.";
  const finish = structuredClone(lib.implementations.get(mixerId)!);
  finish.id = "finish-soft";
  const draw = finish.nodes.find((n) => n.id === "medium")!;
  if (draw.kind !== "use") throw new Error("Missing preparation");
  draw.select = { implementation: prep.id };
  draw.state = { peak: "soft" };
  const menu = creamMenu(["soft", "stiff"], false, "1", finish.id);
  const stiff = menu.nodes[1]!;
  if (stiff.kind !== "use") throw new Error("Missing demand");
  stiff.select = { implementation: prep.id };
  const exp = expand(composed(menu, prep, finish), menu.id);
  expect(exp.issues).toEqual([]);
  expect(exp.batches).toHaveLength(1);
  expect(exp.batches[0]!.continuing).toBeUndefined();
  expect(exp.nodes.find((n) => n.path === "soft/high")!.equipmentFrom).toBeUndefined();
  const order = exp.nodes.map((n) => n.path);
  expect(order.indexOf("soft/medium")).toBeLessThan(order.indexOf("batch:" + prep.id + "/medium"));
});

it("leaves the measured output for the continuing finish in its vessel", () => {
  const original = lib.implementations.get(prepId)!;
  const prep = Implementation.parse({
    ...original,
    id: "measured-pourable",
    params: { ...original.params, finished: { kind: "quantity", measures: "output", default: "3/4 [cup_us]" } },
  });
  const finish = structuredClone(lib.implementations.get(mixerId)!);
  finish.id = "finish-measured";
  const draw = finish.nodes.find((n) => n.id === "medium")!;
  if (draw.kind !== "use") throw new Error("Missing preparation");
  draw.select = { implementation: prep.id };
  draw.measured = "after";
  draw.qty = "3/4 [cup_us]";
  const menu = creamMenu(["soft", "pourable"], false, "1", finish.id);
  const direct = menu.nodes[1]!;
  if (direct.kind !== "use") throw new Error("Missing demand");
  direct.select = { implementation: prep.id };
  direct.measured = "after";
  const library = composed(menu, prep, finish);
  const exp = expand(library, menu.id);
  expect(exp.issues).toEqual([]);
  expect(exp.batches[0]!.continuing).toBe("soft/medium");
  const steps = focusSteps(schedule(exp, library), exp, library);
  expect(steps[1]!.text).toMatch(/Take out 1 cup .*Leave 1½ cups .* in the vessel/);
});

it("declines continuation when a rounded preparation leaves surplus", () => {
  const menu = creamMenu(["soft", "pourable"]);
  const direct = menu.nodes[1]!;
  if (direct.kind !== "use") throw new Error("Missing demand");
  direct.step = "3 [cup_us]";
  const exp = expand(composed(menu), menu.id);
  expect(exp.issues).toEqual([]);
  expect(formatQuantity(exp.batches[0]!.made)).toBe("3 [cup_us]");
  expect(exp.batches[0]!.continuing).toBeUndefined();
  expect(exp.nodes.find((n) => n.path === "soft/high")!.equipmentFrom).toBeUndefined();
});
