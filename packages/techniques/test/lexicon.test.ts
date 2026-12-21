import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { contentId } from "@honestonions/recipe-schema";
import { loadLexicon, parseLexicon } from "../src/index.ts";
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
    for (const id of ["broil", "deep-fry", "fry", "flambe", "caramelize"])
      expect(lexicon.techniques.get(id)?.never_unattended, id).toBe(true);
  });

  test("knows the common words an importer meets", () => {
    const names = new Map<string, string>();
    for (const t of lexicon.techniques.values()) for (const w of [t.id, ...(t.synonyms ?? [])]) names.set(w, t.id);
    const words = ["add", "set aside", "turn over", "proof", "thread", "smash", "butter", "stand", "tip"];
    expect(words.map((w) => names.get(w))).toEqual([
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
    id: "stir",
    name: "Stir",
    slots: ["target"],
    attention: "active",
    duration_model: "constant",
  };
  const file = (...techniques: object[]) => ({
    format: "recipe-graph/0-draft",
    provenance: { status: "original", note: "test" },
    techniques,
  });

  test("accepts a minimal entry", () => {
    expect(parseLexicon(file(entry)).techniques.get("stir")?.name).toBe("Stir");
  });

  test.each([
    ["an intermittent entry without polling", file({ ...entry, attention: "intermittent" })],
    ["a polling interval that isn't a duration", file({ ...entry, polling: { every: "2 [cup_us]", cost: "5 s" } })],
    ["entries out of order", file({ ...entry, id: "whip" }, entry)],
    ["a repeated id", file(entry, entry)],
    ["a synonym that is another entry's id", file(entry, { ...entry, id: "whip", synonyms: ["stir"] })],
    ["unsorted synonyms", file({ ...entry, synonyms: ["b", "a"] })],
    ["an unknown field", file({ ...entry, speed: "high" })],
  ])("rejects %s", (_name, value) => {
    expect(() => parseLexicon(value)).toThrow();
  });
});
