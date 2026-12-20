// Pins the Pi guard's decisions (.pi/extensions/guard/rules.ts, technical-design ADR-017).
import { expect, test } from "vitest";
import { decide } from "../.pi/extensions/guard/rules.ts";

const LANDED_TEST = "packages/engines/test/schedule.test.ts";
const isLanded = (path: string) => path === LANDED_TEST || path === "packages/engines/src/core/expand.ts";
const bash = (command: string) => decide({ toolName: "bash", command }, isLanded).action;
const write = (path: string) => decide({ toolName: "write", path }, isLanded).action;
const read = (path: string, limit?: number) => decide({ toolName: "read", path, limit }, isLanded).action;

test("ordinary work is allowed", () => {
  expect(write("packages/engines/src/core/expand.ts")).toBe("allow");
  expect(write("packages/engines/src/scale/rounding.ts")).toBe("allow");
  expect(write("packages/engines/test/rounding.test.ts")).toBe("allow");
  expect(write("packages/recipe-schema/src/quantity.ts")).toBe("allow");
  expect(bash("pnpm verify")).toBe("allow");
  expect(bash("pnpm verify --all 2>&1")).toBe("allow");
  expect(bash("pnpm verify && echo ok > /tmp/done")).toBe("allow");
  expect(bash("pnpm hon check")).toBe("allow");
  expect(bash("pnpm install --frozen-lockfile")).toBe("allow");
  expect(bash("pnpm install")).toBe("allow");
  expect(bash("git mv specs/41/rounding.test.ts packages/engines/test/rounding.test.ts")).toBe("allow");
  expect(bash("git add packages/engines/src/scale/index.ts packages/engines/test/rounding.test.ts")).toBe("allow");
  expect(bash('git commit -m "scale: practical rounding (#41)" -m "Closes #41"')).toBe("allow");
  expect(bash("git push -u origin pi/41")).toBe("allow");
  expect(bash('gh pr create --base main --head pi/41 --title "scale: rounding (#41)" --body "Closes #41"')).toBe(
    "allow",
  );
  expect(bash("git restore --staged packages/engines/src/x.ts")).toBe("allow");
  expect(bash('grep -n \'"id": "menu"\' fixtures/recipes/menu.json')).toBe("allow");
  expect(bash("sed -n 120,200p fixtures/recipes/plated.json")).toBe("allow");
});

test("pnpm verify runs as is: no pipe, no redirect to a file", () => {
  for (const command of [
    "pnpm verify 2>&1 | tail -60",
    'pnpm verify > /tmp/verify.log 2>&1; echo "exit=$?"',
    "pnpm verify --all >> /tmp/verify-all.log",
    "pnpm verify &> /tmp/verify.log",
    "pnpm run verify | grep FAIL",
  ])
    expect(bash(command), command).toBe("block");
});

test("git pull and git push run as is: no pipe, no redirect to a file", () => {
  for (const command of [
    "git pull --rebase 2>&1 | tail -3 && git push 2>&1 | tail -5",
    "git pull --rebase && git push -u origin pi/41 2>&1 | tail -5",
    "git push -u origin pi/41 > /tmp/push.log",
    "git pull --rebase &> /tmp/pull.log",
  ])
    expect(bash(command), command).toBe("block");
  for (const command of [
    "git pull --rebase && git push -u origin pi/41",
    "git push -u origin pi/41 2>&1",
    "git pull --rebase || git rebase --abort",
    "git pull --rebase; git log -1 --oneline | cat",
  ])
    expect(bash(command), command).toBe("allow");
});

test("a builder pushes only its own pi/<n> branch, and never merges", () => {
  for (const command of [
    "git push",
    "git push origin main",
    "git push origin HEAD:main",
    "git push -u origin pi/41 && git push origin main",
    "git push origin pi/41-old",
    "gh pr merge 12 --rebase",
  ])
    expect(bash(command), command).toBe("block");
});

test("operator paths need a yes, by tool or by shell", () => {
  for (const path of [
    "AGENTS.md",
    ".pi/extensions/guard/rules.ts",
    ".agents/skills/honest-onions-domain/SKILL.md",
    "scripts/verify.ts",
    "tooling/eslint/eslint.config.js",
    "eslint-suppressions.json",
    "package.json",
    "packages/engines/package.json",
    "packages/engines/LICENSE",
    "packages/reference-data/THIRD_PARTY.md",
    "docs/domain-model.md",
    "docs/technical-design.md",
    "packages/recipe-schema/src/canonical.ts",
    "packages/recipe-schema/src/schema.ts",
  ])
    expect(write(path), path).toBe("ask");
  expect(bash("sed -i 's/a/b/' docs/domain-model.md")).toBe("ask");
  expect(bash("echo x > scripts/verify.ts")).toBe("ask");
  expect(bash("pnpm exec prettier --write fixtures/recipes/menu.json")).toBe("ask");
});

test("quoted text and heredoc bodies aren't writes: a node read or a commit message may name a protected path", () => {
  for (const command of [
    `node -e 'const b=JSON.parse(require("fs").readFileSync("fixtures/recipes/jollof.json","utf8")); console.log(b.implementations.filter((i) => i.id))'`,
    `git commit -m "scale: x (#140)" -m "- docs/domain-model.md gets two lines; mv the spec into place"`,
    "git add docs/domain-model.md && git commit -F - <<'EOF'\nschedule: x (#28)\n\n- docs/domain-model.md: the line the brief gives\n- rm the placeholder; a => b\nEOF",
  ])
    expect(bash(command), command).toBe("allow");
  for (const command of [
    'echo x > "docs/domain-model.md"',
    "cat > docs/notes.md <<'EOF'\nhi\nEOF",
    "node -e 'x' > fixtures/recipes/menu.json",
  ])
    expect(bash(command), command).toBe("ask");
});

test("a heredoc body may name a protected path the write doesn't touch", () => {
  for (const command of [
    // #166: a probe script written to /tmp reads a fixture.
    'cat > /tmp/dump.ts <<\'EOF\'\nconst b = readFileSync("fixtures/recipes/pie-dough.json", "utf8");\nEOF\npnpm exec tsx /tmp/dump.ts',
    // #166: a commit message written to a file names THIRD_PARTY.md.
    "cat > /tmp/msg.txt <<'EOF'\napps: x (#166)\n\n- apps/web/THIRD_PARTY.md already records it\nEOF",
    // #148: a scratch file's body mentions tooling/.
    "cat > apps/api/src/zzscratch.ts <<'EOF'\n// see tooling/eslint\nEOF",
    `cat > /tmp/t.ts <<'EOF'\nimport "../${LANDED_TEST}";\nEOF`,
  ])
    expect(bash(command), command).toBe("allow");
  for (const command of [
    "cat > fixtures/recipes/menu.json <<'EOF'\n{}\nEOF",
    "tee docs/notes.md <<EOF\nhi\nEOF",
    `cat > ${LANDED_TEST} <<'EOF'\nx\nEOF`,
    "cat > /tmp/x <<'EOF'\nhi\nEOF\ncp /tmp/x .pi/prompts/issue.md",
  ])
    expect(bash(command), command).not.toBe("allow");
});

test("the golden contract needs a yes: fixtures, reference data, and existing tests", () => {
  expect(write("fixtures/recipes/menu.json")).toBe("ask");
  expect(decide({ toolName: "edit", path: "fixtures/recipes/complex.json" }, isLanded).action).toBe("ask");
  expect(write("packages/reference-data/equipment-types.json")).toBe("ask");
  expect(decide({ toolName: "edit", path: LANDED_TEST }, isLanded)).toEqual({
    action: "ask",
    what: `${LANDED_TEST} (an existing test: its assertions are the contract)`,
  });
  expect(bash(`sed -i 's/12:30/12:35/' ${LANDED_TEST}`)).toBe("ask");
  expect(bash(`rm ${LANDED_TEST}`)).toBe("ask");
});

test("an app's existing tests are golden too", () => {
  const landed = (path: string) => path === "apps/web/test/app.test.tsx";
  expect(decide({ toolName: "write", path: "apps/web/test/app.test.tsx" }, landed).action).toBe("ask");
  expect(decide({ toolName: "bash", command: "rm apps/web/test/app.test.tsx" }, landed).action).toBe("ask");
  expect(decide({ toolName: "write", path: "apps/web/test/new.test.tsx" }, landed).action).toBe("allow");
});

test("big fixtures are read in ranges, not whole", () => {
  expect(read("fixtures/recipes/plated.json")).toBe("block");
  expect(read("fixtures/recipes/plated.json", 2000)).toBe("block");
  expect(read("fixtures/recipes/plated.json", 300)).toBe("allow");
  expect(bash("cat fixtures/recipes/plated.json")).toBe("block");
  expect(read("pnpm-lock.yaml")).toBe("block");
  expect(read("packages/engines/src/core/expand.ts")).toBe("allow");
});

test("destructive git, dependency changes, and tracker changes need a yes", () => {
  expect(bash("git reset --hard origin/main")).toBe("ask");
  expect(bash("git clean -fd")).toBe("ask");
  expect(bash("git checkout -- .")).toBe("ask");
  expect(bash("git commit --amend --no-edit")).toBe("ask");
  expect(bash("pnpm add fast-check")).toBe("ask");
  expect(bash("pnpm --filter @honestonions/engines add -D fast-check")).toBe("ask");
  expect(bash("npm i lodash")).toBe("ask");
  expect(bash("pnpm update")).toBe("ask");
  expect(bash("gh issue close 41")).toBe("ask");
  expect(bash('gh issue comment 41 --body "done"')).toBe("ask");
  expect(bash("gh label create x")).toBe("ask");
});

test("staging everything is refused: other sessions may be editing", () => {
  for (const command of [
    "git add -A",
    "git add .",
    "git add --all && git commit -m x",
    'git commit -am "x"',
    "git add -u",
  ])
    expect(bash(command), command).toBe("block");
});

test("reading GitHub is allowed; printing or changing gh credentials is refused", () => {
  expect(bash("gh issue view 41")).toBe("allow");
  expect(bash("gh issue view 41 --comments")).toBe("allow");
  expect(bash("gh auth status")).toBe("allow");
  expect(bash("gh run watch 123 --exit-status")).toBe("allow");
  for (const command of [
    "gh auth token",
    "gh auth login --with-token",
    "gh auth logout",
    "gh secret list",
    "gh repo delete richard-berg/honest-onions",
  ])
    expect(bash(command), command).toBe("block");
});

test("a refusal quotes the fragment that matched, so the model doesn't blame another part", () => {
  expect(bash('gh issue view 41 --comments 2>&1; echo "exit=$?"; gh auth status')).toBe("allow");
  expect(decide({ toolName: "bash", command: "gh issue view 41; gh auth token" }, isLanded)).toEqual({
    action: "block",
    reason:
      "Refused `gh auth token`: operator-only GitHub action. Nothing in this command ran; run the other parts on their own.",
  });
});

test("force-push, skipped hooks, and lint suppressions are refused", () => {
  expect(bash("git push --force")).toBe("block");
  expect(bash("git push -f origin main")).toBe("block");
  expect(bash("git push --force-with-lease")).toBe("block");
  expect(bash("git push origin +main")).toBe("block");
  expect(bash("git commit --no-verify -m x")).toBe("block");
  expect(bash("pnpm lint --suppress-all")).toBe("block");
  expect(bash("pnpm lint --suppress-rule @typescript-eslint/no-non-null-assertion")).toBe("block");
});

test("Pi's powershell tool (a Windows host) gets the same shell rules", () => {
  expect(decide({ toolName: "powershell", command: "git push --force" }, isLanded).action).toBe("block");
  expect(decide({ toolName: "powershell", command: "git add -A" }, isLanded).action).toBe("block");
  expect(decide({ toolName: "powershell", command: "pnpm verify" }, isLanded).action).toBe("allow");
});
