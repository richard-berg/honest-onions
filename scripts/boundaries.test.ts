// Architecture rules, checked mechanically so no reviewer has to remember them:
//   - license tiers (ADR-008, ADR-016): an MIT package never imports MPL or AGPL code;
//   - reference data (ADR-004): engines take it as arguments; only the CLI and tests read it;
//   - purity (ADR-004): engines and the schema do no I/O and read no clock, randomness, or environment;
//   - engine folders (ADR-004): each engine imports only the folders it is allowed to.
// If one of these fails, the code is wrong, not the rule: stop and ask the operator (AGENTS.md).
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

interface Pkg {
  dir: string;
  name: string;
  license: string;
  dependencies: string[];
}

const packages: Pkg[] = readdirSync("packages").map((dir) => {
  const json = JSON.parse(readFileSync(join("packages", dir, "package.json"), "utf8")) as {
    name: string;
    license: string;
    dependencies?: Record<string, string>;
  };
  return {
    dir: `packages/${dir}`,
    name: json.name,
    license: json.license,
    dependencies: Object.keys(json.dependencies ?? {}),
  };
});

function tsFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts"))
      .map((name) => `${dir}/${name.split("\\").join("/")}`);
  } catch {
    return []; // a data-only package has no src/
  }
}

/** Strips comments, so prose about `Date` or `fs` in a comment never counts. Strings stay: imports live in them. */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** Every module specifier a file imports or re-exports, statically or dynamically. */
export function importsOf(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  for (const re of [
    /^\s*(?:import|export)\s[^;]*?\sfrom\s*["']([^"']+)["']/gm,
    /^\s*import\s*["']([^"']+)["']/gm,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ])
    for (const m of code.matchAll(re)) if (m[1] !== undefined) found.push(m[1]);
  return found;
}

const COPYLEFT = new Set(["MPL-2.0", "AGPL-3.0-only", "AGPL-3.0-or-later", "GPL-3.0-only", "GPL-3.0-or-later"]);
const PERMISSIVE = new Set(["MIT", "CC0-1.0"]);

describe("license tiers (ADR-008, ADR-016)", () => {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const permissive = packages.filter((p) => PERMISSIVE.has(p.license));

  test.each(permissive.map((p) => [p.name, p] as const))("%s imports no copyleft workspace package", (_name, pkg) => {
    const bad: string[] = [];
    for (const dep of pkg.dependencies) {
      const target = byName.get(dep);
      if (target && COPYLEFT.has(target.license)) bad.push(`package.json depends on ${dep} (${target.license})`);
    }
    for (const file of [...tsFiles(`${pkg.dir}/src`), ...tsFiles(`${pkg.dir}/test`)])
      for (const spec of importsOf(readFileSync(file, "utf8"))) {
        const target = [...byName.values()].find((p) => spec === p.name || spec.startsWith(`${p.name}/`));
        if (target && COPYLEFT.has(target.license)) bad.push(`${file} imports ${spec} (${target.license})`);
        if (spec.startsWith("../") && /\.\.\/\.\.\//.test(spec))
          bad.push(`${file} reaches outside its package: ${spec}`);
      }
    expect(bad).toEqual([]);
  });

  test("every workspace package declares a license this test knows", () => {
    for (const p of packages) expect([...COPYLEFT, ...PERMISSIVE], p.name).toContain(p.license);
  });
});

/** Engine and schema source: everything but the fixture CLI, which is the one file allowed I/O. */
const PURE_SOURCES = [...tsFiles("packages/engines/src"), ...tsFiles("packages/recipe-schema/src")].filter(
  (f) => f !== "packages/engines/src/cli.ts",
);

describe("reference data reaches engines only as arguments (ADR-004)", () => {
  test.each(PURE_SOURCES)("%s doesn't import reference data", (file) => {
    const specs = importsOf(readFileSync(file, "utf8")).filter((s) => s.includes("reference-data"));
    expect(specs).toEqual([]);
  });
});

const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
/** Globals that do I/O or make a result depend on when, where, or how often it runs. */
const IMPURE: readonly [RegExp, string][] = [
  [/\bprocess\b/, "process (environment, argv, exit)"],
  [/\bDate\b/, "Date (the clock)"],
  [/\bperformance\b/, "performance (the clock)"],
  [/\bMath\.random\b/, "Math.random"],
  [/\bcrypto\b/, "crypto (randomness; hashing goes through @noble/hashes)"],
  [/\bfetch\b/, "fetch (I/O)"],
  [/\bconsole\b/, "console (I/O)"],
  [/\b(setTimeout|setInterval|setImmediate|queueMicrotask)\b/, "timers"],
  [/\bglobalThis\b/, "globalThis"],
  [/\brequire\s*\(/, "require"],
];

describe("engines and the schema are pure (ADR-004)", () => {
  test.each(PURE_SOURCES)("%s does no I/O and reads no clock or randomness", (file) => {
    const source = readFileSync(file, "utf8");
    const code = stripComments(source);
    const bad = [
      ...importsOf(source)
        .filter((s) => BUILTINS.has(s))
        .map((s) => `imports ${s}`),
      ...IMPURE.filter(([re]) => re.test(code)).map(([, what]) => `uses ${what}`),
    ];
    expect(bad).toEqual([]);
  });
});

/**
 * Which engine folders each folder may import (ADR-004: core ← units ← scale; core ← schedule | lint | render).
 * render → scale is today's code (renderExpansion prints the shopping list); it isn't in ADR-004's list (#23).
 */
const ENGINE_EDGES: Record<string, readonly string[]> = {
  core: [],
  units: ["core"],
  scale: ["core", "units"],
  schedule: ["core"],
  lint: ["core"],
  render: ["core", "scale"],
};

describe("engine folder boundaries (ADR-004)", () => {
  const files = tsFiles("packages/engines/src").filter((f) => f !== "packages/engines/src/cli.ts");

  test("every engine folder has an entry in the allowed-edges table", () => {
    const folders = new Set(files.map((f) => f.split("/")[3]));
    for (const folder of folders) expect(Object.keys(ENGINE_EDGES), `packages/engines/src/${folder}`).toContain(folder);
  });

  test.each(files)("%s imports only allowed engine folders", (file) => {
    const from = file.split("/")[3] ?? "";
    const allowed = ENGINE_EDGES[from] ?? [];
    const bad = importsOf(readFileSync(file, "utf8"))
      .filter((s) => s.startsWith("../") || s.startsWith("@honestonions/engines"))
      .map((s) => (s.startsWith("../") ? s.split("/")[1] : s.split("/")[2]))
      .filter((to): to is string => to !== undefined && to !== from && !allowed.includes(to));
    expect(bad, `${from} may import only ${allowed.join(", ") || "nothing"}`).toEqual([]);
  });
});

describe("the checks themselves", () => {
  test("importsOf finds static, side-effect, re-export, and dynamic imports, not comments", () => {
    const source = [
      'import { a } from "x";',
      'import type { B } from "./b.ts";',
      'export * from "../core/index.ts";',
      'import "side";',
      'const m = await import("dyn");',
      '// import { c } from "commented";',
      'import {\n  d,\n  e,\n} from "multi";',
    ].join("\n");
    expect(importsOf(source).sort()).toEqual(["../core/index.ts", "./b.ts", "dyn", "multi", "side", "x"]);
  });

  test("stripComments keeps URLs in strings", () => {
    expect(stripComments('const u = "https://x.org/a"; // note')).toBe('const u = "https://x.org/a"; ');
  });
});

describe("tests are never switched off", () => {
  const files = [
    ...readdirSync("packages").flatMap((dir) => tsFiles(`packages/${dir}/test`)),
    ...tsFiles("scripts"),
  ].filter((f) => f.endsWith(".test.ts") && f !== "scripts/boundaries.test.ts");
  test.each(files)("%s has no .only, .skip, .todo, or .fails", (file) => {
    const code = stripComments(readFileSync(file, "utf8"));
    expect(
      code.match(/\b(?:describe|it|test)(?:\.each\([^)]*\))?\.(?:only|skip|skipIf|runIf|todo|fails)\b/g) ?? [],
    ).toEqual([]);
  });
});
