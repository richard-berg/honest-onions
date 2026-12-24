// The operator approved the package boundaries in #501. Review a changed license or
// copyright notice before updating these fingerprints. Ignore checkout line endings.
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
const readme = read("README.md");

test("the root README links to the license map before the first section", () => {
  const intro = readme.split("\n## ")[0];
  expect(intro).toContain("](#license)");
  for (const id of ["AGPL-3.0-only", "MIT", "MPL-2.0", "CC BY 4.0", "CC0-1.0"]) expect(intro).toContain(id);
  expect(readme).toContain("[root license](LICENSE)");
  expect(readme).toContain("](LICENSE.app-store)");
  expect(read("docs/spec/recipe-graph-1.md")).toContain("This text is licensed [CC BY 4.0]");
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
  const digest = createHash("sha256").update(read(path).trimEnd()).digest("hex");
  expect(digest, `${path} should contain ${id}`).toBe(texts[id]);
  if (dir !== "docs/spec" && dir !== "conformance") {
    const manifest = JSON.parse(read(`${dir}/package.json`)) as { license?: string };
    expect(manifest.license).toBe(id);
  }
  if (dir !== ".") expect(readme).toContain(`| [${dir}](${dir}/) | [${id}](${path}) |`);
});
