// Pins the driver's guard (scripts/driver-guard.ts, roadmap D7).
import { expect, test } from "vitest";
import { decide } from "./driver-guard.ts";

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
    "gh pr merge 12 --rebase --delete-branch",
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
