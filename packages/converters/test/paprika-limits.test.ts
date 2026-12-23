// Target: packages/converters/test/paprika-limits.test.ts
// An archive is decompressed only up to a size limit (#446).
import { gzipSync, strToU8, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { ArchiveTooLargeError, fromPaprika } from "../src/index.ts";

const retrieved = "2026-12-23";
const MiB = 1_048_576;

/** A synthetic Paprika recipe, with invented text. */
const recipe = (name: string, over: Record<string, unknown> = {}) => ({
  uid: name,
  name,
  ingredients: "2 slices bread",
  directions: "Toast the bread.",
  ...over,
});

const packed = (value: unknown) => gzipSync(strToU8(JSON.stringify(value)));

const zipOf = (...entries: Uint8Array[]) =>
  zipSync(Object.fromEntries(entries.map((entry, i) => [`${String(i).padStart(3, "0")}.paprikarecipe`, entry])));

/** A recipe whose JSON is a little over `size` bytes. */
const padded = (name: string, size: number) => recipe(name, { photo_data: "A".repeat(size) });

const limits = { entryBytes: 10_000, totalBytes: 25_000 };
const read = (bytes: Uint8Array, over = limits) => fromPaprika(bytes, { retrieved, limits: over });

describe("fromPaprika size limits", () => {
  test("imports an archive within both limits", () => {
    const { bundles, skipped } = read(zipOf(packed(padded("One", 5_000)), packed(padded("Two", 5_000))));
    expect(bundles).toHaveLength(2);
    expect(skipped).toEqual([]);
  });

  test("refuses the whole archive when one entry gunzips past the entry limit", () => {
    const bytes = zipOf(packed(recipe("Small")), packed(padded("Big", 20_000)));
    expect(() => read(bytes)).toThrow(ArchiveTooLargeError);
  });

  test("measures what an entry gunzips to, not the size its gzip trailer claims", () => {
    const entry = packed(padded("Liar", 200_000));
    new DataView(entry.buffer, entry.byteOffset + entry.length - 4, 4).setUint32(0, 100, true);
    expect(() => read(zipOf(entry))).toThrow(ArchiveTooLargeError);
  });

  test("refuses entries that are each within the limit but together past the total", () => {
    const bytes = zipOf(...["One", "Two", "Three", "Four"].map((name) => packed(padded(name, 8_000))));
    expect(() => read(bytes)).toThrow(ArchiveTooLargeError);
  });

  test("refuses an archive whose unzipped recipe entries are past the total", () => {
    expect(() => read(zipOf(new Uint8Array(30_000)))).toThrow(ArchiveTooLargeError);
  });

  test("counts what a stored entry copies, not the original size it declares", () => {
    const bytes = zipSync({ "000.paprikarecipe": new Uint8Array(30_000) }, { level: 0 });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    // The central directory's one record: its offset is in the end record, its original size 24 bytes in.
    const record = view.getUint32(bytes.length - 6, true);
    expect(view.getUint32(record + 24, true)).toBe(30_000);
    view.setUint32(record + 24, 0, true);
    expect(() => read(bytes)).toThrow(ArchiveTooLargeError);
  });

  test("doesn't count entries that hold no recipe", () => {
    const bytes = zipSync({ "000.paprikarecipe": packed(recipe("One")), "readme.txt": new Uint8Array(30_000) });
    expect(read(bytes).bundles).toHaveLength(1);
  });

  test("by default refuses an entry over 16 MiB", () => {
    expect(() => fromPaprika(zipOf(packed(padded("Huge", 17 * MiB))), { retrieved })).toThrow(ArchiveTooLargeError);
  });

  test("by default imports a recipe with a few photos", () => {
    const { bundles } = fromPaprika(zipOf(packed(padded("Photos", 8 * MiB))), { retrieved });
    expect(bundles).toHaveLength(1);
  });
});
