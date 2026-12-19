// Keeps the agent harness consistent with itself (technical-design ADR-017): what AGENTS.md tells a builder
// is protected must be exactly what the Pi guard protects, and every skill AGENTS.md names must exist.
import { existsSync, readFileSync } from "node:fs";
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
