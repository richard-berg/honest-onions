import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { contentId, localReferenceId } from "@honestonions/recipe-schema";
import { loadLexicon, parseLexicon, techniqueNames } from "../src/index.ts";
import data from "../techniques.json" with { type: "json" };

const root = join(import.meta.dirname, "../../..");
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(root, path), "utf8"));

/** Every op and storage step in the fixtures that names a technique, with its attention class. */
function fixtureSteps(): { technique: string; attention: unknown }[] {
  const found: { technique: string; attention: unknown }[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      v.forEach(walk);
      return;
    }
    if (typeof v !== "object" || v === null) return;
    if ("technique" in v && typeof v.technique === "string") {
      const time = "time" in v ? v.time : undefined;
      const attention = typeof time === "object" && time !== null && "attention" in time ? time.attention : undefined;
      found.push({ technique: v.technique, attention });
    }
    Object.values(v).forEach(walk);
  };
  for (const name of readdirSync(join(root, "fixtures/recipes")))
    if (name.endsWith(".json")) walk(readJson(`fixtures/recipes/${name}`));
  return found;
}

const lexicon = loadLexicon();
const names = techniqueNames(lexicon);
const steps = fixtureSteps();
const isIntermittent = (a: unknown) =>
  a === "intermittent" || (typeof a === "object" && a !== null && "class" in a && a.class === "intermittent");

describe("the shipped lexicon", () => {
  test("has every technique the fixtures use", () => {
    expect(steps.length).toBeGreaterThan(0);
    expect([...new Set(steps.map((s) => s.technique))].filter((id) => !lexicon.techniques.has(id))).toEqual([]);
  });

  test("has polling defaults for every technique a fixture uses intermittently", () => {
    const polled = [...new Set(steps.filter((s) => isIntermittent(s.attention)).map((s) => s.technique))];
    expect(polled.filter((id) => lexicon.techniques.get(id)?.polling === undefined)).toEqual([]);
  });

  test("names only equipment types that exist", () => {
    const file = readJson("packages/reference-data/equipment-types.json") as { equipment_types: { id: string }[] };
    const types = new Set(file.equipment_types.map((e) => e.id));
    const named = [...lexicon.techniques.values()].flatMap((t) => t.equipment ?? []);
    expect(named.filter((id) => !types.has(id))).toEqual([]);
  });

  test("never leaves broiling, frying, flambé, or caramel unattended", () => {
    for (const slug of ["broil", "deep-fry", "fry", "flambe", "caramelize"])
      expect(names.get(slug)?.never_unattended, slug).toBe(true);
  });

  test.each([
    ["cover", "covered", "uncover", "uncovered"],
    ["wrap", "wrapped", "unwrap", "unwrapped"],
    ["freeze", "frozen", "thaw", "thawed"],
    ["rise", "risen", "punch-down", "deflated"],
    ["close", "closed", "open", "open"],
    ["open", "open", "close", "closed"],
  ])("%s leaves the target %s for %s", (first, before, next, after) => {
    expect(names.get(first)?.postconditions).toContain(before);
    expect(names.get(next)).toMatchObject({ preconditions: [before], postconditions: [after] });
  });

  test("deglazing dissolves the fond already in the pan", () => {
    expect(names.get("deglaze")).toMatchObject({ preconditions: ["fond in pan"], postconditions: ["fond dissolved"] });
  });

  test("measuring determines an amount without specifying a unit", () => {
    expect(names.get("measure")?.postconditions).toEqual(["amount determined"]);
  });

  test.each(["prepare", "step"])("%s leaves both conditions to the recipe", (slug) => {
    const technique = names.get(slug);
    expect(technique).toBeDefined();
    expect(technique?.preconditions).toBeUndefined();
    expect(technique?.postconditions).toBeUndefined();
  });

  test("knows the common words an importer meets", () => {
    const words = ["add", "set aside", "turn over", "proof", "thread", "smash", "butter", "stand", "tip"];
    expect(words.map((w) => names.get(w)?.slug)).toEqual([
      "add",
      "reserve",
      "flip",
      "rise",
      "skewer",
      "crush",
      "grease",
      "rest",
      "pour",
    ]);
  });

  test("has a content id that changes with the data", () => {
    expect(lexicon.contentId).toBe(contentId(data));
    const edited = { ...data, techniques: data.techniques.slice(1) };
    expect(parseLexicon(edited).contentId).not.toBe(lexicon.contentId);
  });
});

describe("parseLexicon", () => {
  const entry = {
    id: localReferenceId("t", "stir"),
    slug: "stir",
    name: "Stir",
    slots: ["target"],
    attention: "active",
    duration_model: "constant",
  };
  const whip = { ...entry, id: localReferenceId("t", "whip"), slug: "whip" };
  const file = (...techniques: object[]) => ({
    format: "recipe-graph/2.0",
    provenance: { status: "original", note: "test" },
    techniques,
  });

  test("accepts a minimal entry", () => {
    expect(parseLexicon(file(entry)).techniques.get(entry.id)?.name).toBe("Stir");
  });

  test("keeps exact references separate from slug, alias and synonym lookup", () => {
    const renamed = parseLexicon(file({ ...entry, slug: "agitate", aliases: ["stir"], synonyms: ["move around"] }));
    expect(renamed.techniques.has("stir")).toBe(false);
    for (const name of [entry.id, "stir", "agitate", "move around"])
      expect(techniqueNames(renamed).get(name)?.id).toBe(entry.id);
  });

  test.each([
    ["an equipment slug", file({ ...entry, equipment: ["pot"] })],
    ["a slug used as an id", file({ ...entry, id: "stir" })],
    ["a missing slug", file({ ...entry, slug: undefined })],
    ["an alias used by another slug", file(whip, { ...entry, aliases: ["whip"] })],
    ["a repeated slug", file(whip, { ...entry, slug: "whip" })],
    ["an intermittent entry without polling", file({ ...entry, attention: "intermittent" })],
    ["a polling interval that isn't a duration", file({ ...entry, polling: { every: "2 [cup_us]", cost: "5 s" } })],
    ["entries out of order", file(entry, whip)],
    ["a repeated id", file(entry, entry)],
    ["a synonym that is another entry's id", file(whip, { ...entry, synonyms: [whip.id] })],
    ["a synonym shaped like a mistyped ID", file({ ...entry, synonyms: ["t-42nz8uvsa78"] })],
    ["unsorted preconditions", file({ ...entry, preconditions: ["wrapped", "frozen"] })],
    ["a repeated postcondition", file({ ...entry, postconditions: ["combined", "combined"] })],
    ["unsorted synonyms", file({ ...entry, synonyms: ["b", "a"] })],
    ["an unknown field", file({ ...entry, speed: "high" })],
  ])("rejects %s", (_name, value) => {
    expect(() => parseLexicon(value)).toThrow();
  });
});
