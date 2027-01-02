import { deepStrictEqual, equal, match, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  globSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
// Use the same TypeScript parser as boundaries.test.ts.
import ts from "../tooling/eslint/node_modules/typescript/lib/typescript.js";
import { emitModules, pack, packConsumer } from "./pack-consumer.ts";

// Each manifest names individual files. Independently check that the list includes
// all library modules, the reviewed data files and the notices. The CLI works with
// local fixtures and stays in the repo.
export const assets = {
  converters: ["README.md"],
  engines: [],
  "recipe-schema": ["context/recipe-graph-2.jsonld", "schema/recipe-graph-2.schema.json"],
  "reference-data": [
    "equipment-types.json",
    "kitchens/typical-us-apartment.json",
    "stations.json",
    "storage-conditions.json",
  ],
  techniques: ["techniques.json"],
};

function manifestOf(dir: string) {
  return JSON.parse(readFileSync(`${dir}/package.json`, "utf8")) as {
    name: string;
    version: string;
    files: string[];
    exports: Record<string, string>;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
}

const versions = new Map(
  Object.keys(assets).map((name) => {
    const pkg = manifestOf(`packages/${name}`);
    return [pkg.name, pkg.version];
  }),
);

// Checking only declared exports misses a shipped file whose export was omitted.
export const dataFiles = Object.entries(assets).flatMap(([name, files]) =>
  files.filter((file) => /\.json(ld)?$/.test(file)).map((file) => [name, file] as const),
);

export function checkDataExport(name: string, file: string) {
  const cwd = `packages/${name}`;
  const fromPackage = createRequire(resolve(cwd, "package.json"));
  equal(fromPackage.resolve(`${manifestOf(cwd).name}/${file}`), resolve(cwd, file));
}

export function checkedPackage(name: string, data: string[]) {
  const cwd = `packages/${name}`;
  const manifest = manifestOf(cwd);
  // Never run package hooks while inspecting the file list.
  for (const hook of ["prepack", "prepare", "postpack"]) equal(manifest.scripts?.[hook], undefined, hook);
  const sources = globSync("src/**/*.ts", { cwd, exclude: ["src/cli.ts"] }).map((file) => file.replaceAll("\\", "/"));
  const expected = ["THIRD_PARTY.md", ...sources, ...data].sort();
  deepStrictEqual(manifest.files.toSorted(), expected);

  // pnpm replaces workspace:* with the dependency's own version when packing.
  for (const deps of [manifest.dependencies, manifest.devDependencies]) {
    if (!deps) continue;
    for (const [dep, range] of Object.entries(deps)) {
      if (range === "workspace:*") {
        const version = versions.get(dep);
        ok(version, dep);
        deps[dep] = version;
      }
    }
  }

  const scratch = mkdtempSync("node_modules/.pack-");
  try {
    const archive = resolve(scratch, `${name}.tgz`);
    pack(cwd, archive);
    const paths = new Map(["LICENSE", ...expected].map((file) => [file, `${cwd}/${file}`]));
    checkArchive(archive, paths, manifest);

    // Compare both emitted files per module against a fresh workspace compile.
    const consumer = resolve(scratch, "consumer.tgz");
    packConsumer(cwd, archive, consumer);
    emitModules(cwd, sources, scratch);
    const modules = manifest.files.filter((source) => source.endsWith(".ts")).map((source) => source.slice(0, -3));
    const js = modules.map((name) => name + ".js");
    const declarations = modules.map((name) => "types/" + name + ".d.ts");
    for (const file of declarations) paths.set(file, resolve(scratch, file));
    for (const file of js) {
      const path = resolve(scratch, file);
      paths.set(file, path);
      // The compiler must rewrite relative imports and re-exports for Node.
      const { importedFiles } = ts.preProcessFile(readFileSync(path, "utf8"));
      for (const { fileName } of importedFiles) {
        if (fileName.startsWith(".")) match(fileName, /\.(js|json)$/, file);
      }
    }
    const exports: Record<string, string | { types: string; default: string }> = {};
    for (const [key, target] of Object.entries(manifest.exports)) {
      if (!target.endsWith(".ts")) {
        exports[key] = target;
        continue;
      }
      ok(sources.includes(target.slice(2)), target);
      exports[key] = { types: "./types/" + target.slice(2, -3) + ".d.ts", default: target.slice(0, -3) + ".js" };
    }
    checkArchive(consumer, paths, {
      ...manifest,
      files: [...manifest.files, ...js, ...declarations],
      exports,
    });
    return readFileSync(consumer);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Read each archive itself. Stream files to stdout without extracting paths to disk.
function checkArchive(archive: string, paths: Map<string, string>, manifest: unknown) {
  const files = execFileSync("tar", ["-tzf", archive], { encoding: "utf8", timeout: 5000 });
  deepStrictEqual(
    files.trimEnd().split(/\r?\n/).sort(),
    ["package.json", ...paths.keys()].map((file) => `package/${file}`).sort(),
  );
  const contents = (file: string) => execFileSync("tar", ["-xOzf", archive, `package/${file}`], { timeout: 5000 });
  for (const [file, path] of paths) ok(contents(file).equals(readFileSync(path)), file);
  deepStrictEqual(JSON.parse(contents("package.json").toString("utf8")), manifest);
}

// Compare the entire reproducible pnpm archive. This also covers entry types, links,
// duplicate paths and trailing data. Never ask tar or pnpm to parse unchecked input.
function readCandidate(path: string, expected: Buffer) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    ok(stat.isFile(), `Expected a regular file at ${path}`);
    const bytes = Buffer.alloc(expected.length + 1);
    const candidate = bytes.subarray(0, readSync(fd, bytes));
    ok(stat.size === expected.length && candidate.equals(expected), `${path} differs from the checked workspace build`);
    return candidate;
  } finally {
    closeSync(fd);
  }
}

export function stageArchive(consumer: string, file: string, expected: Buffer, candidates?: string) {
  const bytes = candidates === undefined ? expected : readCandidate(join(candidates, file), expected);
  // Install this snapshot even if the candidate path changes later.
  writeFileSync(join(consumer, file), bytes, { flag: "wx" });
  return `${createHash("sha256").update(bytes).digest("hex")}  ${file}`;
}

if (import.meta.main) {
  const [consumer, candidates, ...extra] = process.argv.slice(2);
  if (!consumer || extra.length) throw new Error("Usage: check-package-files.ts consumer [candidate-directory]");
  const dir = realpathSync(consumer);
  ok(dir !== process.cwd() && !dir.startsWith(process.cwd() + sep), "Choose a TMPDIR outside the checkout");
  if (candidates !== undefined) {
    const files = Object.keys(assets)
      .map((name) => name + ".tgz")
      .sort();
    const entries = readdirSync(candidates, { withFileTypes: true });
    deepStrictEqual(entries.map((entry) => entry.name).sort(), files, `Expected exactly ${files.join(", ")}`);
    for (const entry of entries) ok(entry.isFile(), `Expected a regular file at ${entry.name}`);
  }
  for (const [name, file] of dataFiles) checkDataExport(name, file);
  for (const [name, data] of Object.entries(assets)) {
    console.log(stageArchive(dir, name + ".tgz", checkedPackage(name, data), candidates));
  }
}
