// The operator approved the package boundaries in #501. Review a changed license or
// copyright notice before updating these fingerprints. Ignore checkout line endings.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";

const texts = {
  "AGPL-3.0-only": "20b067f86de375aae6db0f283ab2e65de24d537733b89bd58432c101259d84cf",
  MIT: "5f584cfcd174beff1ee0ed635edbbd2dad802cf4efffd7c81d4ba57e7ae2ecef",
  "MPL-2.0": "86cf9656479f1edb82245b985f4a2cc0d503b945766ebeda4269c60b307699ae",
  "CC0-1.0": "6d489af6292662d9e36d34ce49423784984a5f6e41d7b58f49b01264df59fa03",
  "CC-BY-4.0": "fe7b4ce83b8381cc5b216bbb4af73c570688d1b819c73bbaed8ca401f4677cd6",
};

const licenses = {
  ".": "AGPL-3.0-only",
  "apps/api": "AGPL-3.0-only",
  "apps/mobile": "AGPL-3.0-only",
  "apps/web": "AGPL-3.0-only",
  "packages/conversion": "AGPL-3.0-only",
  "packages/corpora": "AGPL-3.0-only",
  "packages/db": "AGPL-3.0-only",
  "packages/household-sync": "AGPL-3.0-only",
  "packages/engines": "MPL-2.0",
  "packages/converters": "MIT",
  "packages/recipe-schema": "MIT",
  "packages/reference-data": "CC0-1.0",
  "packages/techniques": "CC-BY-4.0",
  "tooling/eslint": "MIT",
  "tooling/openapi": "AGPL-3.0-only",
  "docs/spec": "CC-BY-4.0",
  conformance: "MIT",
} as const satisfies Record<string, keyof typeof texts>;

const read = (path: string) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const fingerprint = (path: string) => createHash("sha256").update(read(path).trimEnd()).digest("hex");
const readme = read("README.md");

test("the root README links to the license map before the first section", () => {
  const intro = readme.split("\n## ")[0];
  expect(intro).toContain("](#license)");
  for (const id of ["AGPL-3.0-only", "MIT", "MPL-2.0", "CC BY 4.0", "CC0-1.0"]) expect(intro).toContain(id);
  expect(readme).toContain("[root license](LICENSE)");
  expect(readme).toContain("](LICENSE.app-store)");
  expect(read("docs/spec/recipe-graph-2.md")).toContain("This text is licensed [CC BY 4.0]");
  expect(read("conformance/README.md").split("\n## ")[0]).toMatch(/\bMIT\b/);
});

test("the license map covers every workspace directory exactly once", () => {
  const dirs = ["apps", "packages", "tooling"].flatMap((root) => readdirSync(root).map((name) => `${root}/${name}`));
  const expected = [...dirs, "docs/spec", "conformance"].sort();
  expect(
    Object.keys(licenses)
      .filter((dir) => dir !== ".")
      .sort(),
  ).toEqual(expected);
  const section = readme.split("\n## License\n")[1]?.split("\n## ")[0] ?? "";
  const listed = [...section.matchAll(/^\| \[([^\]]+)\]\(/gm)].map((match) => match[1]);
  expect(listed.sort()).toEqual(expected);
});

test.each(Object.entries(licenses))("%s has its approved license text and matching declarations", (dir, id) => {
  const path = `${dir}/LICENSE`;
  expect(fingerprint(path), `${path} should contain ${id}`).toBe(texts[id]);
  if (dir !== "docs/spec" && dir !== "conformance") {
    const manifest = JSON.parse(read(`${dir}/package.json`)) as { license?: string };
    expect(manifest.license).toBe(id);
  }
  if (dir !== ".") expect(readme).toContain(`| [${dir}](${dir}/) | [${id}](${path}) |`);
});

// ADR-016. Review every new production dependency, changed license and new NOTICE.
// pnpm walks the external dependency trees. boundaries.test.ts checks workspace edges.
test("reusable packages depend only on reviewed external code at runtime", () => {
  const filters = Object.entries(licenses)
    .filter(([dir, id]) => dir.startsWith("packages/") && id !== "AGPL-3.0-only")
    .flatMap(([dir]) => ["--filter", "./" + dir]);
  const report = execFileSync("pnpm", [...filters, "licenses", "list", "--prod", "--json"], {
    encoding: "utf8",
    env: { ...process.env, COREPACK_ENABLE_NETWORK: "0", PNPM_CONFIG_OFFLINE: "true" },
    timeout: 15_000,
  });
  const groups = JSON.parse(report) as Record<string, { name: string; paths: string[] }[]>;
  const reviewed = new Map([
    ["@noble/hashes", ["MIT", "4f221aee6e072336700c408c68ab3b96a3fc09f6aebe6f48f1bd99e5ef13faec"]],
    ["canonicalize", ["Apache-2.0", "43070e2d4e532684de521b885f385d0841030efa2b1a20bafb76133a5e1379c1"]],
    ["fflate", ["MIT", "0a1df3a083d0c010560aa342e87959c8c1070e6fd54545741f083f22d0c8b551"]],
    ["zod", ["MIT", "f61cacc2acb8b71aa79a128b3e732bf25e02aab40747bbbd5bf00c97c9cda28d"]],
  ]);
  const dependencies = Object.values(groups).flat();
  expect(dependencies.map(({ name }) => name).sort()).toEqual([...reviewed.keys()].sort());
  for (const { name, paths } of dependencies) {
    expect(paths.length, name).toBeGreaterThan(0);
    for (const path of paths) {
      const manifest = JSON.parse(read(`${path}/package.json`)) as { name: string; license: string };
      expect(manifest.name).toBe(name);
      expect([manifest.license, fingerprint(`${path}/LICENSE`)], path).toEqual(reviewed.get(name));
      expect(
        readdirSync(path).filter((file) => /^notice\b/i.test(file)),
        path,
      ).toEqual([]);
    }
  }
});

test("the schema credits QUDT and the installed canonicalize distribution separately", () => {
  const dir = "packages/recipe-schema";
  const notice = read(`${dir}/THIRD_PARTY.md`);
  expect(notice).toContain("context/recipe-graph-2.jsonld");
  const revision = "d7fcec0b03d5ffa613ede46436afe8a64d9398d3";
  expect(notice).toContain(
    `https://github.com/qudt/qudt-public-repo/blob/${revision}/src/main/rdf/vocab/unit/VOCAB_QUDT-UNITS-ALL.ttl`,
  );
  expect(notice).toContain("https://ucum.org/license");
  // Review the identifiers against the pinned vocabulary before accepting a new mapping.
  const context = JSON.parse(read(`${dir}/context/recipe-graph-2.jsonld`)) as {
    "@context": { unit: { "@context": Record<string, string> } };
  };
  const mappings = Object.entries(context["@context"].unit["@context"]).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  expect(createHash("sha256").update(JSON.stringify(mappings)).digest("hex")).toBe(
    "4ea6ac0bf0ca361babf79422708cba06ad6d8fa6dab2bd6138b50ff8b005b8e3",
  );
  expect(notice).toContain("QUDT.org");
  expect(notice).toContain("[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)");
  const pkg = JSON.parse(read(`${dir}/node_modules/canonicalize/package.json`)) as {
    version: string;
    license: string;
    repository: { url: string };
    contributors: { name: string }[];
  };
  expect(notice).toContain(pkg.repository.url.replace(/^git\+|\.git$/g, ""));
  expect(notice).toContain(`version ${pkg.version} (${pkg.license})`);
  for (const contributor of pkg.contributors) expect(notice).toContain(contributor.name);
  expect(notice).toContain("no separate `NOTICE`");
});
