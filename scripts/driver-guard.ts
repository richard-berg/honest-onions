// The driver's guard (roadmap D7): the shared rules for both driver harnesses. Claude Code loads it as a
// PreToolUse hook (.claude/driver-settings.json); Pi's guard (.pi/extensions/guard) imports it in driver mode.
// The driver may push its own branches and merge green PRs; these it may never do. A Pi driver also cannot
// touch specs/ or issue briefs unless --allow-pi-specs was passed (scripts/drive.sh).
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

export interface DriverOptions {
  /** Which harness is driving; a Pi driver has the extra spec/brief restriction unless allowed. */
  harness?: "claude" | "pi";
  /** --allow-pi-specs: let a Pi driver write specs/ and issue briefs like the Claude driver. */
  allowPiSpecs?: boolean;
}

const SHELL_WRITES =
  /(>|\btee\b|\bsed\s+-i|\bmv\b|\brm\b|\bcp\b|\btruncate\b|\bperl\s+-i|\bprettier\s+[^\n]*--write|writeFile|appendFile|unlinkSync|renameSync|rmSync|cpSync)/;
const SPEC_PATH = /(?:^|[\s"'(=])specs\//;
const BRIEF_EDIT = /\bgh\s+issue\s+edit\b[^\n]*(?:--body(?:-file)?(?:\s|=)|\s-[bF]\b)/;
const API_BODY_EDIT = /\bgh\s+api\b[^\n]*(?:-f|--field)\s+body=/;

/** Decides one Bash command for the driver. */
export function decide(command: string, options: DriverOptions = {}): Verdict {
  for (const [pattern, why] of REFUSED) {
    const match = pattern.exec(command)?.[0];
    if (match !== undefined) return { action: "block", reason: `Refused \`${match.trim()}\`: ${why}.` };
  }
  for (const m of command.matchAll(OTHER_REPO)) {
    const repo = (m[1] ?? "").replace(/^["']|["']$/g, "");
    if (repo !== REPO)
      return { action: "block", reason: `Refused \`--repo ${repo}\`: the driver works in ${REPO} only.` };
  }
  if (options.harness === "pi" && options.allowPiSpecs !== true) {
    if (BRIEF_EDIT.test(command) || API_BODY_EDIT.test(command))
      return {
        action: "block",
        reason:
          "Refused editing an issue brief: a Pi driver keeps specs/ and briefs read-only unless --allow-pi-specs is passed.",
      };
    if (SHELL_WRITES.test(command) && SPEC_PATH.test(command))
      return {
        action: "block",
        reason:
          "Refused writing specs/: a Pi driver keeps specs/ and briefs read-only unless --allow-pi-specs is passed.",
      };
  }
  return { action: "allow" };
}

/** Whether a Pi driver's file tool may change this path without --allow-pi-specs. */
export function blocksPiSpecPath(path: string, allowPiSpecs: boolean): boolean {
  return !allowPiSpecs && (path === "specs" || path.startsWith("specs/"));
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
