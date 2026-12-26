// The decisions behind the guard (index.ts), kept pure so scripts/guard-rules.test.ts can pin them.
// technical-design ADR-017. AGENTS.md "Protected paths" must list the same OPERATOR_PATHS
// (scripts/harness.test.ts checks).

export type Decision = { action: "allow" } | { action: "block"; reason: string } | { action: "ask"; what: string };

export interface ToolCall {
  toolName: string;
  /** Repo-relative, forward slashes (read, write, edit). */
  path?: string | undefined;
  /** read: the most lines to return. */
  limit?: number | undefined;
  /** bash, powershell */
  command?: string | undefined;
}

/** The agent harness and the gates: frozen, for a Pi driver too (scripts/driver-guard.ts). */
export const HARNESS_PATHS = [
  "AGENTS.md",
  ".agents/",
  ".claude/",
  ".pi/",
  ".devcontainer/",
  ".github/",
  "scripts/",
  "tooling/",
  "eslint-suppressions.json",
  "vitest.config.ts",
  "tsconfig.json",
  "tsconfig.base.json",
  ".prettierrc.json",
  ".prettierignore",
  "pnpm-workspace.yaml",
] as const;

/** The golden contract, fixtures and CC0 reference data (fixture-authoring.md), and the format: canonical form and
 * hashing are frozen within a format major version (hard rules). */
export const GOLDEN_PATHS = [
  "fixtures/",
  "packages/reference-data/",
  "packages/recipe-schema/src/canonical.ts",
  "packages/recipe-schema/src/schema.ts",
] as const;

/** Need the operator's yes: the harness, the gates, licenses, settled docs, and the golden contract. */
export const OPERATOR_PATHS = [
  ...HARNESS_PATHS,
  "package.json",
  // Licenses and borrowed-source records (ADR-008, ADR-016).
  "LICENSE",
  "THIRD_PARTY.md",
  // Design docs hold Settled decisions; a brief gives the exact text for any doc edit.
  "docs/",
  ...GOLDEN_PATHS,
] as const;

/** Paths that match by basename anywhere: every package has its own. */
const ANYWHERE = new Set(["LICENSE", "THIRD_PARTY.md", "package.json"]);

const FIXTURE_JSON = /^fixtures\/recipes\/[\w.-]+\.json$/;
const MAX_FIXTURE_LINES = 400;

const UNREADABLE: readonly [RegExp, string][] = [
  [/^pnpm-lock\.yaml$/, "The lockfile is generated. Use `pnpm why <pkg>` or the package.json files."],
  [/^\.mypy_cache\//, "Python's cache; nothing here uses it."],
];

/** Never allowed, for a builder or a driver (scripts/driver-guard.ts), on either harness. */
export const SHARED_REFUSED: readonly [RegExp, string][] = [
  [
    /--ignore-other-worktrees|\bgit\s+(?:stash\b|worktree\s+(?:prune|remove)\b)|\bgh\s+pr\s+merge\b[^\n]*(?:--admin|--delete-branch)|\bgh\s+(?:workflow\s+run|run\s+rerun)\b|\binfra\/deploy\.sh\b/,
    "keep other worktrees and deployments untouched",
  ],
  [
    // `2>&1` is fine. A pipe or a redirect to a file shows nothing until the run exits, so a hang looks
    // like silence (Tactus #58's builder piped it into tail and waited 20 minutes).
    /\bpnpm\s+(?:run\s+)?verify\b(?:[^\n|;&>]|\d*>&\d)*(?:\||&>|>(?!&))/,
    "run `pnpm verify` as is: it already prints only failures, and a pipe or a redirect hides its progress until it exits",
  ],
  [
    // A pipe hands on tail's exit code, so `git pull --rebase | tail && git push | tail` pushes after a failed
    // rebase and reports success either way (#137's and #138's builders). `||` and `2>&1` are fine.
    /\bgit\s+(?:push|pull)\b(?:[^\n|;&>]|\d*>&\d)*(?:\|(?!\|)|&>|>(?!&))/,
    "run `git pull` and `git push` as is: a pipe or a redirect hides their exit code, so a failed pull or push looks like success",
  ],
  [
    /--suppress-(all|rule)\b|--prune-suppressions\b/,
    "lint suppressions are the operator's (eslint-suppressions.json); fix the code or stop and ask",
  ],
];

/** Never allowed. */
const BASH_REFUSED: readonly [RegExp, string][] = [
  [/\bgit\s+push\b[^\n]*(--force|\s-f\b|\s\+\S)/, "force-push rewrites shared history"],
  [
    // Builds land as PRs that the operator merges (technical-design ADR-017): a builder pushes its own branch only.
    /\bgit\s+push\b(?![^\n|;&]*\sorigin\s+pi\/\d+(?:-[a-f0-9]{16})?(?=\s|$|;|&|\|))/,
    "push only your own branch, `git push -u origin pi/<n>`: never main; the operator merges",
  ],
  [/--no-verify\b/, "hooks and checks are never skipped"],
  [/\bgit\s+rebase\s+(-i|--interactive)\b/, "interactive rebase needs a terminal"],
  [
    // Other sessions may be editing the same checkout (AGENTS.md): stage the paths you changed, by name.
    /\bgit\s+(add\s+(-A\b|--all\b|-u\b|--update\b|\.(?=\s|$|;|&))|commit\s+[^\n]*?(?<=\s)-[a-zA-Z]*a)/,
    "commit with explicit paths (`git add <path> …`), never everything",
  ],
  [
    // `gh auth status` is fine; `token` prints the credential, the rest change who gh is.
    /\bgh\s+(secret|auth\s+(token|login|logout|refresh|switch|setup-git)|repo\s+(delete|edit|rename)|pr\s+merge)\b/,
    "operator-only GitHub action",
  ],
  ...SHARED_REFUSED,
  [
    /\b(cat|less|more|type)\s+[^\n|;&]*fixtures\/recipes\/[\w.-]+\.json/,
    "fixtures run to 350 KB. Find the part you need with `grep -n` or `pnpm hon show <impl>`, then read that range",
  ],
];

/** Allowed only with the operator's yes: these discard work, change dependencies, or change the tracker. */
const BASH_ASK: readonly [RegExp, string][] = [
  [/\bgit\s+reset\s+--hard\b/, "git reset --hard"],
  [/\bgit\s+clean\s+-[a-z]*f/, "git clean"],
  [/\bgit\s+(checkout\s+--\s|restore\s+(?!--staged)\S)/, "discarding uncommitted changes"],
  [/\bgit\s+commit\b[^\n]*--amend\b/, "amending a commit"],
  [/\bgit\s+stash\s+(drop|clear)\b/, "dropping stashed work"],
  [
    /\b(pnpm|npm|yarn)\b[^\n|;&]*?\s(add|remove|rm|uninstall|update|up|upgrade|i\s+(?!-)\S|install\s+(?!-)\S)/,
    "changing dependencies",
  ],
  [
    /\bgh\s+(issue\s+(close|delete|edit|create|comment)|label\s|project\s|api\s+[^\n]*-X\s*(DELETE|PATCH|PUT|POST))/,
    "changing GitHub issues, labels, or the Project",
  ],
];

/** Shell operations that write files. Redirects to /dev/null or between descriptors don't count. */
const BASH_WRITES = /(>|\btee\b|\bsed\s+-i|\bmv\b|\brm\b|\bcp\b|\btruncate\b|\bperl\s+-i|\bprettier\s+[^\n]*--write)/;
const HARMLESS_REDIRECTS = /\d*>>?\s*&\d|\d*>>?\s*\/dev\/null/g;
/**
 * Heredoc bodies and quoted strings: text, not shell. A `=>` in a `node -e '…'` read, or "mv" and "docs/" in a commit
 * message, isn't a write (every #140 and #28 build was refused for one, and #28's reworded its message to dodge it).
 */
const QUOTED = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\2(?=\n|$)|'[^']*'|"(?:[^"\\]|\\.)*"/g;
/**
 * Heredoc bodies alone: a script written to /tmp may read a protected path without writing it, so the path a write
 * names is looked for outside them (#166's three attempts, #15, #148, #153, #218, and #227 were refused for one).
 * Quoted text still counts there, since `> "docs/x.md"` is a write to it.
 */
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g;
const TEST_PATHS = /(?:packages|apps)\/[\w-]+\/test\/[\w./-]+\.tsx?/g;

export function isOperatorPath(path: string): boolean {
  const base = path.split("/").pop() ?? path;
  if (ANYWHERE.has(base)) return true;
  return OPERATOR_PATHS.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p));
}

/** An existing test file: its assertions are the golden contract too. New test files are ordinary work. */
const isTestFile = (path: string) => /^(?:packages|apps)\/[\w-]+\/test\//.test(path);

/**
 * Decides one tool call. `isLanded(path)` says whether the file exists on origin/main.
 */
export function decide(call: ToolCall, isLanded: (path: string) => boolean): Decision {
  if (call.toolName === "read" && call.path) {
    for (const [pattern, reason] of UNREADABLE) if (pattern.test(call.path)) return { action: "block", reason };
    if (FIXTURE_JSON.test(call.path) && (call.limit === undefined || call.limit > MAX_FIXTURE_LINES))
      return {
        action: "block",
        reason: `Fixtures run to 350 KB. Find what you need first (\`grep -n '"id": "<impl>"' ${call.path}\`, or \`pnpm hon show <impl>\`), then read that range with offset and a limit of at most ${MAX_FIXTURE_LINES} lines.`,
      };
  }

  if ((call.toolName === "write" || call.toolName === "edit") && call.path) {
    if (isOperatorPath(call.path)) return { action: "ask", what: call.path };
    if (isTestFile(call.path) && isLanded(call.path))
      return { action: "ask", what: `${call.path} (an existing test: its assertions are the contract)` };
  }

  // Pi on a Windows host runs commands through a `powershell` tool with the same `command` input.
  if ((call.toolName === "bash" || call.toolName === "powershell") && call.command) {
    const command = call.command;
    // Quote what matched: a refused compound command runs none of its parts, and without the
    // fragment a model blames the wrong one (in Tactus it once took `gh issue view` for operator-only).
    for (const [pattern, why] of BASH_REFUSED) {
      const match = pattern.exec(command)?.[0];
      if (match !== undefined)
        return {
          action: "block",
          reason: `Refused \`${match.trim()}\`: ${why}. Nothing in this command ran; run the other parts on their own.`,
        };
    }
    for (const [pattern, what] of BASH_ASK) if (pattern.test(command)) return { action: "ask", what };
    if (BASH_WRITES.test(command.replace(QUOTED, "''").replace(HARMLESS_REDIRECTS, ""))) {
      const shell = command.replace(HEREDOC, "");
      const named = OPERATOR_PATHS.find((p) => shell.includes(p));
      if (named) return { action: "ask", what: `${named} (via bash)` };
      // A provided test moved into place (`git mv specs/<n>/… packages/…`) is new on main, so it isn't landed.
      const test = (shell.match(TEST_PATHS) ?? []).find(isLanded);
      if (test) return { action: "ask", what: `${test} (an existing test, via bash)` };
    }
  }

  return { action: "allow" };
}
