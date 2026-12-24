// The root `typecheck` script names each package by hand: a package left out is never type-checked (#504).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("the typecheck script names every workspace package that has a tsconfig.json", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: { typecheck: string } };
  const checked = new Set(scripts.typecheck.split("&&").map((command) => command.trim()));
  const missing = ["apps", "packages", "tooling"]
    .flatMap((root) => readdirSync(root).map((dir) => `${root}/${dir}`))
    .filter((dir) => existsSync(`${dir}/tsconfig.json`) && !checked.has(`tsc -p ${dir}`));
  expect(missing).toEqual([]);
});
