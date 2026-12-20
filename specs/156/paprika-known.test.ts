// Target: packages/converters/test/paprika-known.test.ts
import { gzipSync, strToU8, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { fromPaprika } from "../src/index.ts";

const source = { retrieved: "2026-12-20" };

/** A synthetic Paprika recipe, with invented text: never put a real recipe's prose in a test. */
const recipe = (name: string, uid?: string) => ({
  ...(uid === undefined ? {} : { uid }),
  name,
  ingredients: "2 slices bread",
  directions: "Toast the bread.",
});

const archive = (...recipes: unknown[]) =>
  zipSync(
    Object.fromEntries(
      recipes.map((r, i) => [`${String(i).padStart(3, "0")}.paprikarecipe`, gzipSync(strToU8(JSON.stringify(r)))]),
    ),
  );

const ids = (result: ReturnType<typeof fromPaprika>) => result.bundles.map((b) => b.implementations[0]?.id);

describe("fromPaprika with what a library already holds", () => {
  test("names each bundle's Paprika uid", () => {
    const result = fromPaprika(archive(recipe("Toast", "u1"), recipe("Jam"), recipe("Tea", "u3")), source);
    expect(result.uids).toEqual(["u1", undefined, "u3"]);
    expect(result.duplicates).toBe(0);
  });

  test("leaves out a recipe whose uid is already held, and counts it", () => {
    const result = fromPaprika(archive(recipe("Toast", "u1"), recipe("Jam", "u2")), { ...source, skipUids: ["u1"] });
    expect(ids(result)).toEqual(["jam-l0"]);
    expect(result.uids).toEqual(["u2"]);
    expect(result.duplicates).toBe(1);
    expect(result.skipped).toEqual([]);
  });

  test("leaves a uid that repeats within the archive to the caller", () => {
    const result = fromPaprika(archive(recipe("Toast", "u1"), recipe("Toast again", "u1")), source);
    expect(ids(result)).toEqual(["toast-l0", "toast-again-l0"]);
    expect(result.duplicates).toBe(0);
  });

  test("keeps off the id stems already taken", () => {
    const result = fromPaprika(archive(recipe("Toast", "u1"), recipe("Toast", "u2")), {
      ...source,
      takenStems: ["toast", "toast-3"],
    });
    expect(ids(result)).toEqual(["toast-2-l0", "toast-4-l0"]);
  });

  test("a left-out recipe takes no id stem", () => {
    const result = fromPaprika(archive(recipe("Toast", "u1"), recipe("Toast", "u2")), { ...source, skipUids: ["u1"] });
    expect(ids(result)).toEqual(["toast-l0"]);
  });
});
