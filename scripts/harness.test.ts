// Keeps the agent harness consistent with itself (technical-design ADR-017): what AGENTS.md tells a builder
// is protected must be exactly what the Pi guard protects, and every skill AGENTS.md names must exist.
import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

// flock is Linux's, and so is the driver: it runs in the devcontainer.
if (process.platform === "linux") {
  const drive = resolve("scripts/drive.sh");
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync("bash", [drive, ...args], {
      cwd: tmpdir(),
      env: { ...process.env, ...env },
      encoding: "utf8",
      timeout: 20_000,
    });

  test("drive.sh refuses a bad command line", () => {
    for (const args of [["--parallel"], ["--parallel", "0"], ["--parallel=two"], ["--workflow", "x"], ["--other"]])
      expect(run(args).status, args.join(" ")).toBe(2);
  });

  test("drive.sh passes its choices to the session, and a second driver can't start", () => {
    const dir = mkdtempSync(join(tmpdir(), "drive-"));
    try {
      // Every program the loop runs is a stub. The session's asks for a stop, then tries to start a second driver,
      // which must neither run nor cancel that stop.
      for (const name of ["git", "pnpm", "node", "gh"])
        writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const session = `#!/bin/bash
echo "$2" >> "${dir}/sessions"
touch "${dir}/drive-logs/STOP"
bash "${drive}" 2> "${dir}/second"
echo "$?" >> "${dir}/second"
echo "DRIVE: CONTINUE"
`;
      writeFileSync(join(dir, "claude"), session, { mode: 0o755 });
      const env = { PATH: `${dir}:${process.env["PATH"] ?? ""}`, CLAUDE_CONFIG_DIR: dir };

      expect(run(["--workflow", "claude", "--parallel", "3"], env).status).toBe(0);
      expect(readFileSync(join(dir, "sessions"), "utf8")).toBe("/drive claude 3\n");
      expect(readFileSync(join(dir, "second"), "utf8")).toMatch(/already running.*\n1\n$/);

      // The lock went with the first driver.
      expect(run([], { ...env, DRIVE_PARALLEL: "4" }).status).toBe(0);
      expect(readFileSync(join(dir, "sessions"), "utf8")).toBe("/drive claude 3\n/drive hybrid 4\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
