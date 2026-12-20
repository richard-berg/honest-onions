// The driver's guard (roadmap D7): a Claude Code PreToolUse hook for the autonomous driver session, which runs with
// permissions bypassed (scripts/drive.sh loads it through .claude/driver-settings.json). Pi has its own guard
// (.pi/extensions/guard). The driver may push its own branches and merge green PRs; these it may never do.
// The container's GitHub token is the operator's general one (.devcontainer/README.md), so the rules also keep the
// driver inside this repo.

const REPO = "richard-berg/honest-onions";

/** Never allowed for the driver: [pattern, why]. */
const REFUSED: readonly [RegExp, string][] = [
  [
    /\bgit\s+push\b[^\n]*(--force|\s-f\b|\s\+\S|--mirror|--delete|\s-d\b)/,
    "force-push and remote deletes rewrite shared history",
  ],
  [
    /\bgit\s+push\b(?![^\n|;&]*\s(?:-u\s+)?origin\s+(?!main\b|master\b|HEAD:main\b)[\w./-]+(?=\s|$|;|&|\|))/,
    "push only a branch of your own by name (`git push -u origin drive/<n>`), never main: work lands through a PR",
  ],
  [/--no-verify\b/, "hooks and checks are never skipped"],
  [
    /\bgit\s+(add\s+(-A\b|--all\b|-u\b|--update\b|\.(?=\s|$|;|&))|commit\s+[^\n]*?(?<=\s)-[a-zA-Z]*a)/,
    "commit with explicit paths, never everything",
  ],
  [
    /\bgh\s+(secret|variable|ssh-key|gpg-key|auth\s+(token|login|logout|refresh|switch|setup-git)|repo\s+(delete|edit|rename|archive|create|fork)|release\s+delete|issue\s+(delete|transfer))\b/,
    "operator-only GitHub action",
  ],
  [
    /\bgh\s+api\b[^\n]*(-X|--method)\s*(DELETE|PUT|PATCH)\b/,
    "write calls to the GitHub API are operator-only, except POST",
  ],
  [
    /\bgh\s+api\b[^\n]*\b(admin|collaborators|hooks|keys|actions\/secrets|branches\/[^\s]+\/protection)\b/,
    "repository settings are the operator's",
  ],
  // #156: `gh pr checks --watch 2>&1 | tail -5; gh pr merge` merged #212 and #213 with CI red. The `;` ran the merge
  // whatever CI said, and the tail cut the failing check, which gh lists first.
  [
    /(?:;|\|\|?|\n|(?<!^\s*cd\s+[^\s;&|]+\s*)&&)\s*gh\s+pr\s+merge\b/,
    "run `gh pr merge` as a command on its own, after you've read every line of `gh pr checks <n> --watch`: merge only when all pass",
  ],
  [
    /\bgh\s+pr\s+checks\b(?:[^\n;|&]|&(?!&))*\|/,
    "read `gh pr checks` whole: a failing check is listed first, so a pipe can hide it",
  ],
  [/\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+(\/|~|\$HOME)(\s|$|\/\s|\/\*)/, "never delete the root or the home directory"],
];

/** `--repo` / `-R` naming another repository. */
const OTHER_REPO = /\bgh\b[^\n]*\s(?:--repo|-R)[\s=]+(\S+)/g;

export type Verdict = { action: "allow" } | { action: "block"; reason: string };

/** Decides one Bash command for the driver. */
export function decide(command: string): Verdict {
  for (const [pattern, why] of REFUSED) {
    const match = pattern.exec(command)?.[0];
    if (match !== undefined) return { action: "block", reason: `Refused \`${match.trim()}\`: ${why}.` };
  }
  for (const m of command.matchAll(OTHER_REPO)) {
    const repo = (m[1] ?? "").replace(/^["']|["']$/g, "");
    if (repo !== REPO)
      return { action: "block", reason: `Refused \`--repo ${repo}\`: the driver works in ${REPO} only.` };
  }
  return { action: "allow" };
}

/** The hook: reads Claude Code's PreToolUse JSON on stdin; exit 2 blocks the call and shows the reason to the model. */
function main(): void {
  if (process.env["HO_DRIVER"] !== "1") return;
  const chunks: Buffer[] = [];
  process.stdin.on("data", (c: Buffer) => chunks.push(c));
  process.stdin.on("end", () => {
    const input: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const command =
      typeof input === "object" && input !== null && "tool_input" in input
        ? (input.tool_input as { command?: unknown }).command
        : undefined;
    if (typeof command !== "string") return;
    const v = decide(command);
    if (v.action === "block") {
      process.stderr.write(
        `${v.reason} Nothing in this command ran. If the work truly needs it, file it for the operator (label needs-operator) and move on.\n`,
      );
      process.exitCode = 2;
    }
  });
}

if (import.meta.main) main();
