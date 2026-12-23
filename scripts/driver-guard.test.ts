// Pins the driver's guard (scripts/driver-guard.ts, roadmap D7).
import { expect, test } from "vitest";
import { blocksPiSpecPath, decide } from "./driver-guard.ts";

const act = (command: string) => decide(command).action;

test("the driver's ordinary work is allowed", () => {
  for (const command of [
    "git switch -c drive/145",
    "git add apps/api/src/app.ts packages/db/src/schema.ts",
    'git commit -m "app: scaffold (#145)" -m "Closes #145"',
    "git push -u origin drive/145",
    "git push origin specs/140-28",
    "git pull --rebase",
    'gh pr create --base main --head drive/145 --title "x" --body "Closes #145"',
    "gh pr checks 12 --watch",
    'gh pr merge 12 --squash --subject "app: scaffold (#145)" --delete-branch',
    "gh issue comment 145 --body x",
    "gh issue edit 145 --add-label needs-operator",
    "gh api -X POST repos/richard-berg/honest-onions/issues/145/sub_issues -F sub_issue_id=1",
    "gh issue list --repo richard-berg/honest-onions",
    "pnpm pi:runs 140 28",
    "rm -rf node_modules/.cache",
  ])
    expect(act(command), command).toBe("allow");
});

test("main, force, and skipped checks are refused", () => {
  for (const command of [
    "git push",
    "git push origin main",
    "git push origin HEAD:main",
    "git push -u origin drive/1 && git push origin main",
    "git push --force origin drive/1",
    "git push origin +drive/1",
    "git push origin --delete pi/41",
    'git commit --no-verify -m "x"',
    "git add -A",
    'git commit -am "x"',
  ])
    expect(act(command), command).toBe("block");
});

test("operator-only GitHub actions and other repositories are refused", () => {
  for (const command of [
    "gh auth token",
    "gh secret set X",
    "gh repo delete richard-berg/honest-onions --yes",
    "gh repo create x",
    "gh issue delete 12",
    "gh api -X DELETE repos/richard-berg/honest-onions/git/refs/heads/x",
    "gh api repos/richard-berg/honest-onions/collaborators/x",
    "gh issue list --repo richard-berg/tactus",
    "gh pr merge 3 -R someone/else",
    "rm -rf ~",
    "rm -rf /",
  ])
    expect(act(command), command).toBe("block");
});

test("a Pi driver keeps specs and briefs read-only unless --allow-pi-specs", () => {
  const pi = { harness: "pi" as const, allowPiSpecs: false };
  const allowed = { harness: "pi" as const, allowPiSpecs: true };
  for (const command of [
    "gh issue edit 12 --body-file /tmp/body.md",
    "gh issue edit 12 --body x",
    "gh issue edit 12 -F /tmp/body.md",
    "gh api repos/o/r/issues/12 -X PATCH -f body=x",
    "echo x > specs/1/a.test.ts",
    "sed -i 's/a/b/' specs/1/a.test.ts",
    "git mv specs/1/a.test.ts packages/engines/test/a.test.ts",
    "rm specs/1/a.test.ts",
  ])
    expect(decide(command, pi).action, command).toBe("block");
  for (const command of [
    "gh issue edit 12 --add-label needs-review",
    "gh issue comment 12 --body x",
    "git add specs/1/a.test.ts",
    "cat specs/1/a.test.ts",
  ])
    expect(decide(command, pi).action, command).toBe("allow");
  for (const command of ["gh issue edit 12 --body x", "echo x > specs/1/a.test.ts"])
    expect(decide(command, allowed).action, command).toBe("allow");
  expect(decide("echo x > specs/1/a.test.ts").action).toBe("allow");
  expect(blocksPiSpecPath("specs/1/a.test.ts", false)).toBe(true);
  expect(blocksPiSpecPath("specs/1/a.test.ts", true)).toBe(false);
  expect(blocksPiSpecPath("specsx/a.ts", false)).toBe(false);
});

test("a merge runs on its own, after checks read whole (#156)", () => {
  for (const command of ["cd /workspaces/honest-onions && gh pr merge 12 --rebase --delete-branch", "gh pr checks 12"])
    expect(act(command), command).toBe("allow");
  for (const command of [
    "sleep 8; gh pr checks --watch 2>&1 | tail -5; gh pr merge --rebase --delete-branch",
    "gh pr checks 12 --watch && gh pr merge 12 --rebase",
    "cd /workspaces/honest-onions && gh pr checks 12 --watch && gh pr merge 12",
    "gh issue edit 156 --add-label agent-brief && gh pr merge 212 --rebase --delete-branch",
    "gh pr checks 12 | grep fail",
    "gh pr checks 12 --watch 2>&1 | tail -5",
  ])
    expect(act(command), command).toBe("block");
});
