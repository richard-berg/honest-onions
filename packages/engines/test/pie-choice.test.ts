import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  EquipmentSnapshot,
  EquipmentTypes,
  FORMAT,
  Implementation,
  parseStrictJson,
  versionId,
} from "@honestonions/recipe-schema";
import {
  buildLibrary,
  buildEquipmentRegistry,
  expand,
  extractSubRecipe,
  graphIssues,
  inlineAlternative,
  inlineWithLineage,
  lockIssues,
  resolveEquipment,
  wrapLibrary,
} from "../src/core/index.ts";
import { schedule } from "../src/schedule/index.ts";
import { shoppingList } from "../src/scale/index.ts";
import { lintImplementation } from "../src/lint/index.ts";
import { equipmentId, productId, techniqueId } from "./references.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);
const reference = (path: string) =>
  parseStrictJson(readFileSync(join(import.meta.dirname, "../../reference-data", path), "utf8"));
const registry = buildEquipmentRegistry(EquipmentTypes.parse(reference("equipment-types.json")).equipment_types);
const kitchen = resolveEquipment(EquipmentSnapshot.parse(reference("kitchens/typical-us-apartment.json")), registry);
const equipment = { registry, kitchen };
const pie = lib.implementations.get("apple-pie-gooey")!;
const versions = wrapLibrary(lib).versions;
const methods = [
  { key: "stovetop", steps: ["warm", "steep"], result: "steep", other: ["bag_apples", "cook_apples", "empty_bag"] },
  {
    key: "sous-vide",
    steps: ["bag_apples", "cook_apples", "empty_bag"],
    result: "empty_bag",
    other: ["warm", "steep"],
  },
];
const run = (key: string) => expand(lib, pie.id, key === "stovetop" ? {} : { choose: { "filling-method": key } });
describe("apple pie filling methods", () => {
  it.each(methods)("runs just the $key method between the shared steps", ({ key, steps, result, other }) => {
    const exp = run(key);
    expect(exp.issues).toEqual([]);
    expect(exp.decisions).toContainEqual(
      expect.objectContaining({ path: "filling-method", option: key, by: key === "stovetop" ? "default" : "cook" }),
    );
    expect(exp.nodes.find((n) => n.path === "thicken")?.inputs).toEqual([{ from: result }]);
    const tasks = schedule(exp, lib, { equipment }).tasks;
    for (const step of ["slice_apples", "macerate", ...steps, "thicken", "fill", "bake_hot", "bake_low"])
      expect(
        tasks.filter((t) => t.node === step),
        step,
      ).toHaveLength(1);
    expect(tasks.filter((t) => other.includes(t.node))).toEqual([]);
    const bath = equipmentId("sous-vide-circulator");
    expect(tasks.some((t) => t.resources.includes(bath))).toBe(key === "sous-vide");
    if (key === "sous-vide") {
      const cook = tasks.find((t) => t.node === "cook_apples")!;
      expect(cook.settings?.[bath]).toBe("160 [degF]");
      expect(cook.end - cook.start).toBe(3600);
    }
    expect(versions.get(pie.id)?.version.lock).toEqual({ dough: versions.get("pie-dough-easy")!.id });
  });
  it.each(methods)("hashes even the unselected $key method", ({ result }) => {
    const { id, version } = versions.get(pie.id)!;
    const next = structuredClone(version);
    next.implementation.nodes.find((n) => n.id === result)!.note = "Handle the filling gently.";
    expect(versionId(next)).not.toBe(id);
    expect(versionId(version)).toBe(id);
  });
  it.each(methods)("extracts and inlines $key without moving shared preparation", ({ key, steps, result, other }) => {
    const { parent, child, lineage } = extractSubRecipe(pie, steps, productId("cooked-apples"), "cook-filling");
    expect(lineage).toEqual([{ kind: "extract", from: steps, to: [result], child: child.id }]);
    expect(graphIssues(parent)).toEqual([]);
    expect(graphIssues(child)).toEqual([]);
    expect(Implementation.parse(child)).toEqual(child);
    expect(parent.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["macerate", "thicken", ...other]));
    const inputs = child.nodes.filter((n) => n.kind === "input");
    expect(inputs).toMatchObject([{ open: true, product: lib.productsByName.get("macerated-apples")!.id }]);
    expect(parent.nodes.find((n) => n.id === result)).toMatchObject({
      kind: "use",
      bind: { [inputs[0]!.id]: { from: "macerate.filling" } },
    });
    const library = buildLibrary([...bundles, { format: FORMAT, implementations: [{ ...parent, id: "pie" }, child] }]);
    expect(library.issues).toEqual([]);
    const wrapped = wrapLibrary(library);
    expect(wrapped.issues).toEqual([]);
    expect(wrapped.versions.get("pie")!.version.lock[result]).toBe(wrapped.versions.get(child.id)!.id);
    expect(lintImplementation(parent, library).filter((f) => f.severity === "error")).toEqual([]);
    for (const choice of methods) {
      const exp = expand(library, "pie", { choose: { "filling-method": choice.key } });
      expect(exp.issues).toEqual([]);
      expect(shoppingList(exp, library)).toEqual(shoppingList(run(choice.key), lib));
      const tasks = schedule(exp, library).tasks;
      for (const step of ["macerate", ...choice.steps, "thicken"])
        expect(
          tasks.filter((t) => t.node === (choice.key === key && steps.includes(step) ? result + "/" + step : step)),
          step,
        ).toHaveLength(1);
    }
    const back = inlineWithLineage(parent, result, library);
    expect(back.lineage).toEqual([{ kind: "inline", from: [result], to: steps, child: child.id }]);
    expect(back.implementation).toEqual(pie);
  });
});

describe("option-local names", () => {
  const prepare = (key: string, child: string) => {
    const pin = pie.nodes.find((n) => n.kind === "use" && n.id === "dough")!;
    if (pin.kind !== "use") throw new Error("missing dough pin");
    return inlineAlternative(
      pie,
      "method",
      key,
      [
        { ...pin, select: { implementation: child } },
        { kind: "choice", id: "nested", default: "made", options: { made: { inline: ["dough"], result: "dough" } } },
        { kind: "op", id: "shape", technique: techniqueId("roll"), text: "Roll {nested}.", in: ["nested", "apples"] },
      ],
      "shape",
    );
  };
  const first = prepare("a:b", "pie-dough-easy");
  const second = prepare("a/b", "pie-dough-gluten-free");
  const impl = Implementation.parse({
    id: "methods",
    params: {},
    produces: pie.produces,
    nodes: [
      pie.nodes[0],
      ...first.nodes,
      ...second.nodes,
      { kind: "choice", id: "method", default: "a:b", options: { "a:b": first.option, "a/b": second.option } },
    ],
    outputs: { out: { from: "method" } },
  });
  it("keeps local pins distinct across nested alternatives and resolves inactive Locks", () => {
    expect(graphIssues(impl)).toEqual([]);
    const library = buildLibrary([...bundles, { format: FORMAT, implementations: [impl] }]);
    const wrapped = wrapLibrary(library);
    expect(wrapped.issues).toEqual([]);
    const { version, id } = wrapped.versions.get(impl.id)!;
    const a = first.nodes[0]!.id,
      b = second.nodes[0]!.id;
    expect(a).not.toBe(b);
    expect(version.lock).toEqual({
      [a]: versions.get("pie-dough-easy")!.id,
      [b]: versions.get("pie-dough-gluten-free")!.id,
    });
    const byId = new Map([...wrapped.versions.values()].map((v) => [v.id, v.version]));
    expect(lockIssues(version, byId)).toEqual([]);
    expect(lockIssues({ ...version, lock: { [a]: version.lock[a]! } }, byId)).toEqual([
      `methods/${b}: not in the Lock`,
    ]);
    expect(versionId({ ...version, lock: { ...version.lock, [b]: version.lock[a]! } })).not.toBe(id);
    for (const [key, branch] of [
      ["a:b", first],
      ["a/b", second],
    ] as const) {
      const exp = expand(library, impl.id, { choose: { method: key } });
      expect(exp.issues).toEqual([]);
      expect(exp.decisions.map((d) => d.path)).toEqual(["method", branch.nodes[1]!.id]);
      expect(exp.selections.map((s) => s.at)).toEqual([branch.nodes[0]!.id]);
      expect(branch.nodes[2]).toMatchObject({
        in: [branch.nodes[1]!.id, "apples"],
        text: `Roll {${branch.nodes[1]!.id}}.`,
      });
      expect(versionId(version)).toBe(id);
    }
  });
  it("rejects duplicate names inside a method and collisions with shared IDs", () => {
    const n = pie.nodes[0]!;
    expect(() => inlineAlternative(pie, "method", "a", [n, n], n.id)).toThrow("repeated local id");
    expect(() => inlineAlternative(impl, "method", "a:b", [pie.nodes.find((n) => n.id === "dough")!], "dough")).toThrow(
      "duplicate scoped id",
    );
  });
});
