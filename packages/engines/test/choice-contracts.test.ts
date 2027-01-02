import { expect, it } from "vitest";
import { Bundle, FORMAT, Implementation, versionId } from "@honestonions/recipe-schema";
import {
  applyDiff,
  buildLibrary,
  diff,
  expand,
  graphIssues,
  interfaceDiff,
  lockProblems,
  merge,
  unusableRecipe,
} from "../src/core/index.ts";
import { productId, techniqueId } from "./references.ts";

const water = productId("water");
const salt = productId("salt");
const op = (id: string, fields: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("simmer"),
  text: id,
  ...fields,
});
const input = (id: string, product = water) => ({ id, kind: "input", product, qty: "1 g" });
const branch = (inline: string[], result: unknown, fields: object = {}) => ({ inline, result, ...fields });
const choice = (id: string, options: object) => ({ id, kind: "choice", default: "a", options });
const recipe = (...nodes: unknown[]) =>
  Implementation.parse({
    id: "test",
    params: {},
    produces: [{ port: "out", product: water }],
    nodes: [...nodes, op("finish", { in: ["outer"] })],
    outputs: { out: { from: "finish" } },
  });
const side = (implementation: Implementation) => ({
  id: implementation.id,
  lib: buildLibrary([Bundle.parse({ format: FORMAT, implementations: [implementation] })]),
});
const outer = choice("outer", { a: branch([], "shared"), b: branch(["local", "inner"], "inner") });

it("lets an inner alternative draw the preparation in its enclosing branch", () => {
  const impl = recipe(
    input("shared"),
    op("local", { in: ["shared"] }),
    op("heat", { in: ["local"] }),
    choice("inner", { a: branch(["heat"], "heat"), b: branch([], "local") }),
    outer,
  );
  expect(graphIssues(impl)).toEqual([]);
  const { lib, id } = side(impl);
  expect(expand(lib, id).decisions.map((d) => d.path)).toEqual(["outer"]);
  for (const inner of ["a", "b"]) {
    const exp = expand(lib, id, { choose: { outer: "b", inner } });
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.find((n) => n.path === "finish")?.inputs[0]?.from).toBe(inner === "a" ? "heat" : "local");
  }
});

it("rejects cross-branch finish constraints and bindings to a sibling's private node", () => {
  const impl = recipe(
    input("private"),
    op("heat", { control: [{ type: "finish-together", with: "cold" }] }),
    op("cold"),
    choice("outer", {
      a: branch(["private", "cold"], "cold"),
      b: branch(["heat"], "heat"),
      c: {
        product: water,
        qty: "1 g",
        measured: "after",
        select: { implementation: "child" },
        bind: { source: { from: "private" } },
      },
    }),
  );
  const issues = graphIssues(impl).join();
  expect(issues).toContain("private dependency cold");
  expect(issues).toContain("private dependency private");
});

it("checks all possible nested results against the declared Product and state", () => {
  const inner = choice("inner", {
    a: { product: water, qty: "1 g", state: { temp: "cold" } },
    b: { product: salt, qty: "1 g", state: { temp: "hot" } },
  });
  const impl = recipe(
    input("shared"),
    inner,
    choice("outer", {
      a: branch([], "shared"),
      b: branch(["inner"], "inner", { product: water, state: { temp: "cold" } }),
    }),
  );
  expect(graphIssues(impl).join()).toContain("result Product");
  expect(graphIssues(impl).join()).toContain("result state");
});

it("rejects a control result as a binding even without an absent alternative", () => {
  const impl = recipe(input("outer"), op("heat"), choice("tools", { a: branch(["heat"], { after: "heat" }) }), {
    id: "child",
    kind: "use",
    qty: "1 g",
    measured: "after",
    product: water,
    select: { implementation: "example" },
    bind: { source: { from: "tools" } },
  });
  expect(graphIssues(impl).join()).toContain("control choice");
});

it("rejects a missing timing source before a Version is stored", () => {
  const impl = recipe(
    op("outer", {
      in: [{ from: "gone", timing: true }],
      time: { attention: "active", duration: { per: "1 g", batch: "1 min" } },
    }),
  );
  expect(unusableRecipe(impl).badNodes).toEqual([0]);
});

it("compares and merges edits on both sides of an inactive decision", () => {
  const make = (a = "first", b = "second", result = "second") => ({
    implementation: recipe(
      input("shared"),
      input("another"),
      op("first", { text: a }),
      op("second", { text: b }),
      choice("outer", { a: branch(["first"], "first"), b: branch(["second"], result) }),
    ),
    lock: {},
  });
  const base = make(),
    left = make("changed"),
    right = make(undefined, "revised");
  expect(versionId({ ...base, format: FORMAT, parents: [] })).not.toBe(
    versionId({ ...right, format: FORMAT, parents: [] }),
  );
  expect(applyDiff(base, diff(base, right))).toEqual(right);
  expect(merge(base, left, right).draft.implementation).toEqual(make("changed", "revised").implementation);
  expect(
    merge(base, make(undefined, undefined, "shared"), make(undefined, undefined, "another")).conflicts.filter(
      (c) => c.field === "result",
    ).length,
  ).toBeGreaterThan(0);
  const changed = make();
  const c = changed.implementation.nodes.find((n) => n.kind === "choice")!;
  delete c.options["b"];
  const comparison = interfaceDiff(side(base.implementation), side(changed.implementation));
  expect(comparison.reasons.some((r) => r.part === "choice" && r.at === "outer")).toBe(true);
});

it("checks inactive result ports against the actual child and its Lock", () => {
  const child = { format: FORMAT, implementation: { ...recipe(input("outer")), id: "child" }, parents: [], lock: {} };
  const id = versionId(child);
  const impl = recipe(
    input("shared"),
    { id: "pin", kind: "use", product: water, qty: "1 g", measured: "after", select: { implementation: "child" } },
    choice("outer", { a: branch([], "shared"), b: branch(["pin"], "pin.missing") }),
  );
  const lib = buildLibrary([Bundle.parse({ format: FORMAT, implementations: [impl, child.implementation] })]);
  expect(lib.issues.join()).toContain("unknown output port missing");
  expect(lockProblems({ implementation: impl, lock: { pin: id } }, new Map([[id, child]]))).toMatchObject([
    { at: "pin", message: "unknown output port missing" },
  ]);
  expect(lockProblems({ implementation: impl, lock: {} }, new Map([[id, child]]))).toMatchObject([
    { at: "pin", message: "not in the Lock" },
  ]);
});

it("tracks an inactive nested choice when a branch changes its offered methods", () => {
  const make = (more: boolean) =>
    recipe(
      input("shared"),
      input("local"),
      choice("inner", { a: { product: water, qty: "1 g" }, ...(more ? { other: { product: salt, qty: "1 g" } } : {}) }),
      outer,
    );
  const diff = interfaceDiff(side(make(true)), side(make(false)));
  expect(diff.reasons).toContainEqual(expect.objectContaining({ part: "choice", at: "inner" }));
});

it("cannot take a timing port from a purchase", () => {
  const impl = recipe(
    { id: "bought", kind: "use", product: water, qty: "1 g", measured: "after", select: { buy: {} } },
    op("outer", {
      in: [{ from: "bought.missing", timing: true }],
      time: { attention: "active", duration: { per: "1 g", batch: "1 min" } },
    }),
  );
  expect(unusableRecipe(impl).badNodes).toEqual([1]);
});
