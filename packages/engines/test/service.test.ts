import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, localReferenceId, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { schedule, stationDataOf, validateTimeline } from "../src/schedule/index.ts";
import { renderExpansion, renderImplementation, stepText } from "../src/render/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

describe("service requirements", () => {
  it("keeps the guava pour at the table with no assigned role", () => {
    const impl = lib.implementations.get("guava-alinea")!;
    const pour = impl.nodes.find((n) => n.id === "pour")!;
    expect(pour).toMatchObject({
      kind: "op",
      place: "table",
      in: ["spoon_on", { from: "soda", qty: "5 [tbs_us] per {serving}" }],
      uses: ["siphon", "bowls"],
      time: { attention: "active", duration: "~5 min" },
      storage: [{ max: "0 s" }],
    });
    expect(pour).not.toHaveProperty("role");
    const exp = expand(lib, impl.id, { params: { servings: "4 {serving}" } });
    expect(exp.issues).toEqual([]);
    const instruction = "At the table, dispense about 5 tablespoons of guava soda into each bowl.";
    const card = renderImplementation(impl, lib);
    expect(card).toContain(instruction);
    expect(card).toContain("Place — table.");
    expect(card).not.toContain("Role —");
    const steps = renderExpansion(exp, lib).split("\n");
    const line = steps.findIndex((step) => step.includes("At the table, dispense"));
    expect(steps[line]?.replace(/^\s*\d+\. /, "")).toBe(`${instruction} Place — table. [about 5 min; active]`);
    expect(steps[line + 1]?.trim()).toBe("← spoon_on, soda/charge (20 tbsp)");
  });

  it("requests carbonated soda from the charging step without requiring a storage exit", () => {
    const soda = lib.implementations.get("guava-soda-alinea")!;
    const bowl = lib.implementations.get("guava-alinea")!;
    const state = { treatment: "carbonated" };
    expect(soda.produces[0]).toMatchObject({ port: "out", state, qty: "2855 g" });
    expect(soda.outputs.out).toMatchObject({ from: "charge", vessel: "siphon", storage: [{ condition: "fridge" }] });
    const exp = expand(lib, bowl.id, { params: { servings: "4 {serving}" } });
    expect(exp.issues).toEqual([]);
    expect(exp.selections.find((s) => s.at === "soda")).toMatchObject({ state, problems: [] });
    const draw = exp.nodes.find((n) => n.path === "pour")?.inputs[1];
    expect(draw?.from).toBe("soda/charge");
    expect(draw).not.toHaveProperty("requires");
    expect(renderImplementation(soda, lib)).toContain("makes: guava soda [carbonated]");
    expect(renderExpansion(expand(lib, soda.id), lib)).toContain("out: guava soda [carbonated] ← charge");
    expect(renderImplementation(bowl, lib)).toContain("guava soda [carbonated]");
    expect(renderExpansion(exp, lib)).toContain("soda: guava soda [carbonated], 20 tbsp");
  });

  it("reports an unsupported treatment when making the soda on its own", () => {
    const exp = expand(lib, "guava-soda-alinea", { params: { treatment: "flat" } });
    expect(exp.issues).toEqual(["param treatment: unknown state treatment=flat"]);
    expect(exp.nodes.find((n) => n.path === "charge")?.state).toEqual({ treatment: "carbonated" });
  });

  it("leaves the table performer open and lets the Cook change servers without editing the guava recipe", () => {
    const exp = expand(lib, "guava-alinea");
    const data = stationDataOf(
      parseStrictJson(readFileSync(join(import.meta.dirname, "../../reference-data/stations.json"), "utf8")),
    );
    const stations = { ...data, stations: [...data.stations, { id: "terrace", equipment: [] }] };
    const places = new Map([["table", "terrace"]]);
    const open = schedule(exp, lib, { stations, service: { places } });
    expect(open.issues.filter((i) => i.startsWith("pour:"))).toEqual([]);
    expect(open.tasks.find((t) => t.node === "pour")?.assignment).toEqual({ station: "terrace" });
    for (const name of ["Ada", "Ben"]) {
      const people = { assigned: new Map([["pour", name]]), available: new Map([[name, [[-300, 0]]]] as const) };
      const opts = { stations, service: { places, people } };
      expect(validateTimeline(exp, lib, open, opts)).toContain(
        "pour: service assignment differs from this Cook's bindings",
      );
      const tl = schedule(exp, lib, opts);
      expect(tl.issues.filter((i) => i.includes("pour:"))).toEqual([]);
      expect(tl.tasks.find((t) => t.node === "pour")).toMatchObject({
        assignment: { person: name, station: "terrace" },
        start: -300,
        end: 0,
        load: 100,
      });
    }
  });

  it.each([true, false])("keeps qualifiers on a per-serving draw (as needed %s)", (needed) => {
    const oil = localReferenceId("p", "oil");
    const recipe = Implementation.parse({
      id: "finish",
      produces: [{ port: "out", product: oil }],
      params: { servings: { kind: "scale", default: "2 {serving}" } },
      nodes: [
        {
          id: "oil",
          kind: "input",
          product: oil,
          qty: "2 [tsp_us]",
          ...(needed ? {} : { equivalent: { qty: "9 g" } }),
        },
        {
          id: "pour",
          kind: "op",
          technique: localReferenceId("t", "pour"),
          text: "Add 1 teaspoon of {oil} to each bowl.",
          in: [{ from: "oil", qty: "1 [tsp_us] per {serving}", as_needed: needed }],
        },
      ],
      outputs: { out: { from: "pour" } },
    });
    const library = buildLibrary([
      Bundle.parse({
        format: "recipe-graph/2.0",
        products: [{ id: oil, slug: "oil", name: "oil" }],
        implementations: [recipe],
      }),
    ]);
    const exp = expand(library, recipe.id);
    expect(exp.issues).toEqual([]);
    const text = stepText(
      exp.nodes.find((n) => n.path === "pour")!,
      exp,
      library,
    );
    expect(text).toContain(needed ? "up to 2 tsp" : "9 g");
  });

  it("shows the cook at the outdoor grill and guests finishing their own dishes", () => {
    const impl = Implementation.parse({
      id: "grilled",
      produces: [{ port: "out", product: localReferenceId("p", "grilled") }],
      params: {},
      nodes: [
        {
          id: "grill",
          kind: "op",
          technique: localReferenceId("t", "grill"),
          text: "Grill.",
          place: "outdoor-grill",
          role: "cook",
        },
        {
          id: "finish",
          kind: "op",
          technique: localReferenceId("t", "season"),
          text: "Season your own portion.",
          in: ["grill"],
          actor: "cook",
          role: "guest",
        },
      ],
      outputs: { out: { from: "finish" } },
    });
    const custom = { ...lib, implementations: new Map(lib.implementations).set(impl.id, impl) };
    const exp = expand(custom, impl.id);
    expect(exp.issues).toEqual([]);
    for (const text of [renderImplementation(impl, custom), renderExpansion(exp, custom)]) {
      expect(text).toContain("Place — outdoor grill. Role — cook.");
      expect(text).toContain("Role — guest.");
    }
  });
});
