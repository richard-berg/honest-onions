// Loads the golden histories (fixtures/history/) for the tests that compare and merge Versions.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Bundle, HistoryFixture, type Version, parseStrictJson, versionId } from "@honestonions/recipe-schema";
import { type Resolved, buildLibrary } from "../src/core/index.ts";

export const historyDir = join(import.meta.dirname, "../../../fixtures/history");

export const readHistory = (name: string): HistoryFixture =>
  HistoryFixture.parse(parseStrictJson(readFileSync(join(historyDir, `${name}.json`), "utf8")));

export function versionNamed(history: HistoryFixture, name: string): Version {
  const version = history.versions[name];
  if (!version) throw new Error(`no Version ${name} in this history`);
  return version;
}

/** The history's Versions by id. */
export const byId = (history: HistoryFixture): Map<string, Version> =>
  new Map(Object.values(history.versions).map((v) => [versionId(v), v]));

/** A Version as its Lock resolves it: a library of its recipe, the locked children, and the history's Products. */
export function resolved(history: HistoryFixture, version: Version): Resolved {
  const versions = byId(history);
  const implementations = [version.implementation];
  const queue = Object.values(version.lock);
  for (const id of queue) {
    const child = versions.get(id);
    if (!child) throw new Error(`locked to unknown Version ${id}`);
    implementations.push(child.implementation);
    queue.push(...Object.values(child.lock));
  }
  const bundle = Bundle.parse({ format: history.format, products: history.products, implementations });
  return { lib: buildLibrary([bundle]), id: version.implementation.id };
}
