// Architecture rules, checked mechanically so no reviewer has to remember them:
//   - license tiers (ADR-008, ADR-016): an MIT package never imports MPL or AGPL code, and MPL never imports AGPL;
//   - reference data (ADR-004): engines take it as arguments; only the CLI and tests read it;
//   - purity (ADR-004): engines and the schema do no I/O and read no clock, randomness, locale, or environment;
//   - engine folders (ADR-004): each engine imports only the folders it is allowed to.
// Preserve these boundaries when changing the implementation or the checks.
//
// Files are parsed with TypeScript, not scanned with regexes: a regex scan missed template-literal imports,
// `./../` paths, and code after a string holding `/*`. The root's TypeScript 7 has
// no JS API yet, so this uses the TypeScript 6 that tooling/eslint already pins for typescript-eslint.
import { globSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, posix } from "node:path";
import { describe, expect, test } from "vitest";
import ts from "../tooling/eslint/node_modules/typescript/lib/typescript.js";

interface Pkg {
  dir: string;
  name: string;
  license: string;
  dependencies: [string, string][];
}

const WORKSPACE_DIRS = ["apps", "packages", "tooling"].flatMap((root) =>
  readdirSync(root).map((dir) => `${root}/${dir}`),
);

const packages: Pkg[] = WORKSPACE_DIRS.map((dir) => {
  const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
    name: string;
    license: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  return {
    dir,
    name: json.name,
    license: json.license,
    dependencies: [json.dependencies, json.devDependencies, json.peerDependencies, json.optionalDependencies].flatMap(
      (section) => Object.entries(section ?? {}),
    ),
  };
});

function tsFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => `${dir}/${name.split("\\").join("/")}`);
  } catch {
    return []; // a data-only package has no src/
  }
}

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile("file.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => {
    walk(child, visit);
  });
}

/** What `importsOf` returns for `import(x)` or `require(x)` whose specifier isn't a plain string. */
export const DYNAMIC = "<computed specifier>";

function literalText(node: ts.Node | undefined): string | undefined {
  return node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

/** Every module specifier a file imports or re-exports: static, side-effect, type, `import =`, dynamic, or `require`. */
export function importsOf(source: string): string[] {
  const found: string[] = [];
  walk(parse(source), (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      found.push(literalText(node.moduleSpecifier) ?? DYNAMIC);
    } else if (ts.isExternalModuleReference(node)) {
      found.push(literalText(node.expression) ?? DYNAMIC);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      found.push(literalText(node.argument.literal) ?? DYNAMIC);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      found.push(literalText(node.arguments[0]) ?? DYNAMIC);
    }
  });
  return found;
}

/** True when `node` is a name in a declaration or a property access, not a reference to a variable. */
function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent)) &&
      parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node)
  );
}

/** Globals that do I/O or make a result depend on when, where, or how often it runs. */
const IMPURE_GLOBALS: ReadonlyMap<string, string> = new Map([
  ["process", "process (environment, argv, exit)"],
  ["Date", "Date (the clock)"],
  ["performance", "performance (the clock)"],
  ["crypto", "crypto (randomness; hashing goes through @noble/hashes)"],
  ["fetch", "fetch (I/O)"],
  ["console", "console (I/O)"],
  ["setTimeout", "timers"],
  ["setInterval", "timers"],
  ["setImmediate", "timers"],
  ["queueMicrotask", "timers"],
  ["globalThis", "globalThis"],
  ["require", "require"],
  ["eval", "eval"],
  ["Intl", "Intl (the host's locale and time zone)"],
  ["WeakRef", "WeakRef (garbage collection)"],
  ["FinalizationRegistry", "FinalizationRegistry (garbage collection)"],
]);

/** Methods whose result depends on the host's locale: compare and format by code point or our own rules instead. */
const LOCALE_METHODS = new Set([
  "localeCompare",
  "toLocaleString",
  "toLocaleDateString",
  "toLocaleTimeString",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
]);

/** Every impure global, `Math.random`, and locale-dependent method a file uses, each once. */
export function impuritiesOf(source: string): string[] {
  const found = new Set<string>();
  walk(parse(source), (node) => {
    if (ts.isIdentifier(node) && !isPropertyName(node)) {
      const what = IMPURE_GLOBALS.get(node.text);
      if (what !== undefined) found.add(what);
    }
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
    const member = ts.isPropertyAccessExpression(node) ? node.name.text : literalText(node.argumentExpression);
    if (member === undefined) return;
    if (LOCALE_METHODS.has(member)) found.add(`${member} (the host's locale)`);
    if (member === "random" && ts.isIdentifier(node.expression) && node.expression.text === "Math") {
      found.add("Math.random");
    }
  });
  return [...found];
}

/** Vitest's test functions. Their modifiers that switch tests off, wherever they sit in a chain. */
const TEST_FUNCTIONS = new Set(["describe", "it", "test", "suite", "bench"]);
const SWITCHED_OFF = new Set(["only", "skip", "skipIf", "runIf", "todo", "fails"]);

/** Every `.only`, `.skip`, `.skipIf`, `.runIf`, `.todo`, or `.fails` on a Vitest test function, under any alias. */
export function switchedOffTestsOf(source: string): string[] {
  const file = parse(source);
  const roots = new Set(TEST_FUNCTIONS);
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || literalText(statement.moduleSpecifier) !== "vitest") continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined) continue;
    if (ts.isNamespaceImport(bindings)) roots.add(bindings.name.text);
    else
      for (const element of bindings.elements)
        if (TEST_FUNCTIONS.has((element.propertyName ?? element.name).text)) roots.add(element.name.text);
  }
  const found: string[] = [];
  walk(file, (node) => {
    if (!ts.isPropertyAccessExpression(node) || !SWITCHED_OFF.has(node.name.text)) return;
    let root: ts.Expression = node.expression;
    for (;;) {
      if (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isCallExpression(root))
        root = root.expression;
      else if (ts.isParenthesizedExpression(root)) root = root.expression;
      else break;
    }
    if (ts.isIdentifier(root) && roots.has(root.text)) found.push(`${root.text} … .${node.name.text}`);
  });
  return found;
}

/** Where a relative specifier points, as a repo path; bare specifiers come back unchanged. */
function resolveFrom(file: string, spec: string): string {
  return spec.startsWith(".") ? posix.normalize(posix.join(posix.dirname(file), spec)) : spec;
}

const COPYLEFT = new Set(["MPL-2.0", "AGPL-3.0-only", "AGPL-3.0-or-later", "GPL-3.0-only", "GPL-3.0-or-later"]);
const PERMISSIVE = new Set(["MIT", "CC0-1.0", "CC-BY-4.0"]);

const byName = new Map(packages.map((p) => [p.name, p]));

// Check every edge from every reusable package. This also catches an indirect dependency
// at the first edge that enters a forbidden tier, even if a caller never imports it directly.
function forbiddenTarget(from: string, name: string): boolean {
  const target = byName.get(name);
  if (!target) return name.startsWith("@honestonions/");
  // Keep the CC BY lexicon separate from MIT packages, including through CC0 data.
  if ((from === "MIT" || from === "CC0-1.0") && target.license === "CC-BY-4.0") return true;
  return COPYLEFT.has(target.license) && !(from === "MPL-2.0" && target.license === "MPL-2.0");
}

function forbiddenImport(pkg: Pkg, file: string, spec: string): boolean {
  if (spec === DYNAMIC || spec.includes("\\") || spec.includes("%")) return true;
  if (spec.startsWith(".")) {
    const path = resolveFrom(file, spec);
    return !path.startsWith(`${pkg.dir}/`) || path.includes("/node_modules/");
  }
  if (spec.startsWith("node:")) return false;
  if (spec.startsWith("/") || spec.startsWith("#") || spec.includes(":") || spec.split("/").includes("..")) return true;
  const name = spec
    .split("/")
    .slice(0, spec.startsWith("@") ? 2 : 1)
    .join("/");
  return forbiddenTarget(pkg.license, name);
}

function indirectReference(name: string, version: string): boolean {
  if (version.startsWith("workspace:")) {
    return !byName.has(name) || /[/@:\\]/.test(version.slice("workspace:".length));
  }
  return /[:/\\]/.test(version) || version.startsWith(".");
}

describe("license tiers (ADR-008, ADR-016)", () => {
  const reusable = packages.filter((p) => PERMISSIVE.has(p.license) || p.license === "MPL-2.0");

  test.each(reusable.map((p) => [p.name, p] as const))("%s respects its license tier", (_name, pkg) => {
    const bad: string[] = [];
    for (const [dep, version] of pkg.dependencies) {
      // Require ordinary registry versions or a same-name workspace reference. An alias,
      // local path or URL can point at code in a different tier under an innocent name.
      if (forbiddenTarget(pkg.license, dep) || indirectReference(dep, version)) {
        bad.push(`package.json depends on ${dep} at ${version}`);
      }
    }
    for (const path of globSync(`${pkg.dir}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`, {
      exclude: ["**/node_modules/**", "**/dist/**"],
    })) {
      const file = path.replaceAll("\\", "/");
      for (const spec of importsOf(readFileSync(file, "utf8"))) {
        if (forbiddenImport(pkg, file, spec)) bad.push(`${file} imports ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test("the MPL engine can use the schema but cannot reach app code", () => {
    const engine = byName.get("@honestonions/engines");
    if (!engine) throw new Error("Missing engines package");
    const file = "packages/engines/src/cli.ts";
    const source = [
      'export * from "@honestonions/db/testing";',
      'type T = import("@honestonions/api").T;',
      'import("../../../apps/web/src/app.ts");',
      'require("@honestonions/conversion");',
      "import(name);",
      'import "@honestonions/recipe-schema";',
      'import "./core/index.ts";',
    ].join("\n");
    expect(importsOf(source).filter((s) => forbiddenImport(engine, file, s))).toEqual([
      "@honestonions/db/testing",
      "@honestonions/api",
      "../../../apps/web/src/app.ts",
      "@honestonions/conversion",
      DYNAMIC,
    ]);
    expect(indirectReference("alias", "workspace:@honestonions/db@*")).toBe(true);
    expect(indirectReference("alias", "file:../db")).toBe(true);
    expect(indirectReference("@honestonions/recipe-schema", "workspace:*")).toBe(false);
    expect(forbiddenTarget("MIT", engine.name)).toBe(true);
    expect(forbiddenTarget("MIT", "@honestonions/openapi-client")).toBe(true);
    expect(forbiddenTarget("MPL-2.0", "@honestonions/unknown")).toBe(true);
  });

  test("the MIT packages cannot import the CC BY lexicon or depend on it", () => {
    const schema = byName.get("@honestonions/recipe-schema");
    if (!schema) throw new Error("Missing schema package");
    const file = "packages/recipe-schema/src/index.ts";
    expect(forbiddenTarget(schema.license, "@honestonions/techniques")).toBe(true);
    expect(forbiddenImport(schema, file, "@honestonions/techniques/techniques.json")).toBe(true);
    expect(forbiddenTarget("CC0-1.0", "@honestonions/techniques")).toBe(true);
    expect(forbiddenTarget("MPL-2.0", "@honestonions/techniques")).toBe(false);
  });

  test("every workspace package declares a license this test knows", () => {
    for (const p of packages) expect([...COPYLEFT, ...PERMISSIVE], p.name).toContain(p.license);
  });
});

/** Engine and schema source: everything but the fixture CLI, which is the one file allowed I/O. */
const PURE_SOURCES = [...tsFiles("packages/engines/src"), ...tsFiles("packages/recipe-schema/src")].filter(
  (f) => f !== "packages/engines/src/cli.ts",
);

function importsData(file: string, spec: string): boolean {
  const path = resolveFrom(file, spec);
  return path.includes("reference-data") || /^(?:@honestonions|packages)\/techniques(?:[/?#]|$)/.test(path);
}

describe("reference data reaches engines only as arguments (ADR-004)", () => {
  test("both data packages stay outside pure code, including subpaths and relative imports", () => {
    const file = "packages/engines/src/core/example.ts";
    for (const name of ["reference-data", "techniques"]) {
      expect(importsData(file, "@honestonions/" + name)).toBe(true);
      expect(importsData(file, "@honestonions/" + name + "/data.json")).toBe(true);
      expect(importsData(file, "../../../" + name + "/src/index.ts")).toBe(true);
    }
    expect(importsData(file, "./techniques.ts")).toBe(false);
  });

  test.each(PURE_SOURCES)("%s doesn't import reference data", (file) => {
    const specs = importsOf(readFileSync(file, "utf8")).filter((s) => importsData(file, s));
    expect(specs).toEqual([]);
  });
});

const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

describe("engines and the schema are pure (ADR-004)", () => {
  test.each(PURE_SOURCES)("%s does no I/O and reads no clock, randomness, or locale", (file) => {
    const source = readFileSync(file, "utf8");
    const bad = [
      ...importsOf(source)
        .filter((s) => BUILTINS.has(s) || s === DYNAMIC)
        .map((s) => `imports ${s}`),
      ...impuritiesOf(source).map((what) => `uses ${what}`),
    ];
    expect(bad).toEqual([]);
  });
});

/**
 * Allowed imports between engine folders (ADR-004).
 * render → scale is allowed too: renderExpansion prints the shopping list (ADR-004).
 */
const ENGINE_EDGES: Record<string, readonly string[]> = {
  core: [],
  units: ["core"],
  scale: ["core", "units"],
  schedule: ["core"],
  lint: ["core"],
  render: ["core", "scale"],
};

const ENGINE_SRC = "packages/engines/src/";

/** The engine folder a specifier reaches from `file`, or undefined when it leaves the engines' source. */
export function engineFolderOf(file: string, spec: string): string | undefined {
  if (spec.startsWith("@honestonions/engines/")) return spec.split("/")[2];
  const target = resolveFrom(file, spec);
  if (!target.startsWith(ENGINE_SRC)) return undefined;
  const rest = target.slice(ENGINE_SRC.length).split("/");
  return rest.length > 1 ? rest[0] : undefined; // a file directly in src/ (cli.ts, index.ts) isn't a folder
}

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
      .map((s) => engineFolderOf(file, s))
      .filter((to): to is string => to !== undefined && to !== from && !allowed.includes(to));
    expect(bad, `${from} may import only ${allowed.join(", ") || "nothing"}`).toEqual([]);
  });
});

describe("the checks themselves", () => {
  test("importsOf finds static, side-effect, re-export, type, dynamic, and require imports, not comments or strings", () => {
    const source = [
      'import { a } from "x";',
      'import type { B } from "./b.ts";',
      'export * from "../core/index.ts";',
      'import "side";',
      'const m = await import("dyn");',
      "const t = await import(`tpl`);",
      'type T = import("typed").T;',
      'import e = require("eq");',
      '// import { c } from "commented";',
      '/* import { c } from "block"; */',
      'const s = "import { c } from \\"in-a-string\\"";',
      'import {\n  d,\n  e,\n} from "multi";',
    ].join("\n");
    expect(importsOf(source).sort()).toEqual([
      "../core/index.ts",
      "./b.ts",
      "dyn",
      "eq",
      "multi",
      "side",
      "tpl",
      "typed",
      "x",
    ]);
  });

  test("a computed import or require specifier is reported, not skipped", () => {
    expect(importsOf('const fs = await import("node:" + "fs");')).toEqual([DYNAMIC]);
    expect(importsOf("const fs = await import(`node:${name}`);")).toEqual([DYNAMIC]);
    expect(importsOf("const fs = require(name);")).toEqual([DYNAMIC]);
  });

  test("impuritiesOf sees code that a comment-stripping regex would hide, and ignores names that aren't globals", () => {
    expect(
      impuritiesOf('const GLOB = "units/*";\nexport const t = () => Date.now();\n/** doc */\nexport const x = 1;'),
    ).toEqual(["Date (the clock)"]);
    expect(impuritiesOf('export const f = () => g("a//b", Date.now());')).toEqual(["Date (the clock)"]);
    expect(
      impuritiesOf(
        '// Date.now()\nconst s = "Date and process";\nconst o = { process: 1 };\no.process;\ninterface I { Date: string }',
      ),
    ).toEqual([]);
  });

  test("impuritiesOf reports locale-dependent methods and Math.random, by dot or by string", () => {
    expect(impuritiesOf("xs.sort((a, b) => a.localeCompare(b));")).toEqual(["localeCompare (the host's locale)"]);
    expect(impuritiesOf('n.toLocaleString(); Intl.NumberFormat(); Math["random"]();').sort()).toEqual([
      "Intl (the host's locale and time zone)",
      "Math.random",
      "toLocaleString (the host's locale)",
    ]);
  });

  test("engineFolderOf resolves the path, so ./../ and nested files can't slip past", () => {
    expect(engineFolderOf("packages/engines/src/core/a.ts", "./../scale/index.ts")).toBe("scale");
    expect(engineFolderOf("packages/engines/src/core/a.ts", "../scale/index.ts")).toBe("scale");
    expect(engineFolderOf("packages/engines/src/core/sub/a.ts", "../b.ts")).toBe("core");
    expect(engineFolderOf("packages/engines/src/core/a.ts", "@honestonions/engines/render")).toBe("render");
    expect(engineFolderOf("packages/engines/src/core/a.ts", "@honestonions/recipe-schema")).toBeUndefined();
  });

  test("switchedOffTestsOf finds every modifier form and alias", () => {
    const source = [
      'import { test as t, describe } from "vitest";',
      'import * as v from "vitest";',
      't.skip("a", () => {});',
      'test.concurrent.only("b", () => {});',
      'describe.sequential.skip("c", () => {});',
      'suite.todo("d");',
      'test.each([[f(1)]]).fails("e", () => {});',
      'v.it.skipIf(true)("f", () => {});',
      "const other = { skip: 1 }; other.skip;",
      '// test.only("commented")',
    ].join("\n");
    expect(switchedOffTestsOf(source)).toEqual([
      "t … .skip",
      "test … .only",
      "describe … .skip",
      "suite … .todo",
      "test … .fails",
      "v … .skipIf",
    ]);
  });
});

describe("tests are never switched off", () => {
  const files = [...WORKSPACE_DIRS.flatMap((dir) => tsFiles(`${dir}/test`)), ...tsFiles("scripts")].filter(
    (f) => /\.test\.tsx?$/.test(f) && f !== "scripts/boundaries.test.ts",
  );
  test.each(files)("%s has no .only, .skip, .skipIf, .runIf, .todo, or .fails", (file) => {
    expect(switchedOffTestsOf(readFileSync(file, "utf8"))).toEqual([]);
  });
});
