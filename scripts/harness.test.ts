// Keeps the agent harness consistent with itself (technical-design ADR-017): what AGENTS.md tells a builder
// is protected must be exactly what the Pi guard protects, and every skill AGENTS.md names must exist.
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { OPERATOR_PATHS } from "../.pi/extensions/guard/rules.ts";

const agents = readFileSync("AGENTS.md", "utf8");

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start < 0) return "";
  const end = markdown.indexOf("\n## ", start + 1);
  return markdown.slice(start, end < 0 ? undefined : end);
}

test("AGENTS.md lists exactly the paths the guard protects", () => {
  const listed = section(agents, "Protected paths")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("- "))
    .flatMap((line) => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? ""))
    // Existing tests are protected by a rule (landed on origin/main), not by a path.
    .filter((p) => p !== "packages/*/test/" && p !== "apps/*/test/");
  expect([...listed].sort()).toEqual([...OPERATOR_PATHS].sort());
});

test("every skill AGENTS.md names exists", () => {
  const skills = [...section(agents, "Skills (read the ones your task needs)").matchAll(/^- `([\w-]+)`/gm)].map(
    (m) => m[1] ?? "",
  );
  expect(skills.length).toBeGreaterThan(0);
  for (const skill of skills) expect(existsSync(`.agents/skills/${skill}/SKILL.md`), skill).toBe(true);
});

test("AGENTS.md carries no dates, so the cached prompt prefix stays the same across sessions", () => {
  expect(agents.match(/\b20\d\d-\d\d-\d\d\b/g) ?? []).toEqual([]);
});

test("every pnpm script is in README.md's command list", () => {
  const readme = section(readFileSync("README.md", "utf8"), "Developing");
  const missing = globSync(["package.json", "{apps,packages,tooling}/*/package.json"]).flatMap((file) => {
    const { name, scripts = {} } = JSON.parse(readFileSync(file, "utf8")) as {
      name: string;
      scripts?: Record<string, string>;
    };
    const command = (script: string) => `\`pnpm ${file === "package.json" ? "" : `--filter ${name} `}${script}`;
    return Object.keys(scripts)
      .map(command)
      .filter((c) => !readme.includes(`${c}\``) && !readme.includes(`${c} `));
  });
  expect(missing).toEqual([]);
});

test("the devcontainer guide documents every option of the agent commands", () => {
  const guide = readFileSync(".devcontainer/README.md", "utf8");
  for (const file of ["drive.sh", "bakeoff.ts", "pi-runs.ts", "agent-merge.ts", "pi-usage.ts", "claude-usage.ts"]) {
    // Each script's opening comment is its own usage text.
    const header = /^(?:(?:#|\/\/).*\r?\n)+/.exec(readFileSync(join("scripts", file), "utf8"))?.[0] ?? "";
    const options = [...header.matchAll(/(?<=[\s[(`|])--[a-z][a-z-]+|\bDRIVE_[A-Z_]+/g)].map((m) => m[0]);
    expect(options.length, file).toBeGreaterThan(0);
    for (const option of options) expect(guide, `${file} ${option}`).toContain(option);
  }
});
