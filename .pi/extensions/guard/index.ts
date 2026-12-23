// Pi has no permission system, and work lands directly on main without review, so this extension is the
// gate (technical-design ADR-017). The rules are in rules.ts, pinned by scripts/guard-rules.test.ts:
//   - operator-owned paths (the harness, the gates, licenses, docs, fixtures, reference data, the format) and
//     existing tests need a human yes in an interactive session, and are refused in an unattended one;
//   - force-pushes, skipped hooks, `git add -A`, lint suppressions, and piping `pnpm verify` are refused;
//   - discarding work, changing dependencies, or editing the tracker needs a yes;
//   - whole-file reads of the lockfile and of big fixtures are refused, with a pointer to what to do instead.
// A protected edit whose text is exactly the brief's needs no yes (brief.ts): the operator approved that text
// with the brief. The brief is read once per session, when `/issue <n>` starts it (or from HON_BRIEF_FILE,
// which scripts/pi-runs.ts sets for unattended runs), so a later edit to the issue can't widen it.
// The agent can't edit these files without a human yes either (.pi/ is protected).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { blocksPiSpecPath, decide as decideDriver } from "../../../scripts/driver-guard.ts";
import { approveFromBrief, briefOf } from "./brief.ts";
import { decide } from "./rules.ts";

const ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

function repoPath(path: string): string {
  return relative(ROOT, resolve(ROOT, path)).split(sep).join("/");
}

function isLanded(path: string): boolean {
  try {
    execFileSync("git", ["cat-file", "-e", `origin/main:${path}`], { cwd: ROOT, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** The Agent brief of a GitHub issue labeled agent-brief, or undefined. */
function fetchBrief(issue: string): string | undefined {
  try {
    const raw = execFileSync("gh", ["issue", "view", issue, "--json", "body,labels"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const json = JSON.parse(raw) as { body?: string; labels?: { name?: string }[] };
    if (!(json.labels ?? []).some((l) => l.name === "agent-brief")) return undefined;
    return briefOf(json.body ?? "");
  } catch {
    return undefined;
  }
}

function briefFromFile(): string | undefined {
  const file = process.env.HON_BRIEF_FILE;
  if (!file) return undefined;
  try {
    return briefOf(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export default function guard(pi: ExtensionAPI) {
  const driver = process.env["HON_DRIVER"] === "1";
  const allowPiSpecs = process.env["HON_ALLOW_PI_SPECS"] === "1";
  let brief = briefFromFile();

  pi.on("input", async (event) => {
    if (driver) return { action: "continue" as const };
    const issue = /^\s*\/issue\s+(\d+)\b/.exec(event.text)?.[1];
    if (issue !== undefined && brief === undefined) brief = fetchBrief(issue);
    return { action: "continue" as const };
  });

  pi.on("tool_call", async (event, ctx) => {
    const input = event.input as {
      path?: string;
      command?: string;
      limit?: number;
      edits?: { oldText?: unknown; newText?: unknown }[];
      oldText?: unknown;
      newText?: unknown;
      content?: unknown;
    };
    const path = input.path === undefined ? undefined : repoPath(input.path);
    if (driver) {
      if (event.toolName === "bash" || event.toolName === "powershell") {
        const verdict = decideDriver(input.command ?? "", { harness: "pi", allowPiSpecs });
        if (verdict.action === "block") return { block: true, reason: verdict.reason };
      } else if (
        (event.toolName === "write" || event.toolName === "edit") &&
        path !== undefined &&
        blocksPiSpecPath(path, allowPiSpecs)
      ) {
        return {
          block: true,
          reason:
            "Refused writing specs/: a Pi driver keeps specs/ and briefs read-only unless --allow-pi-specs is passed.",
        };
      }
      return undefined;
    }
    const decision = decide(
      {
        toolName: event.toolName,
        path,
        limit: input.limit,
        command: input.command,
      },
      isLanded,
    );
    if (decision.action === "allow") return undefined;
    if (decision.action === "block") return { block: true, reason: decision.reason };

    if (brief !== undefined) {
      const why = approveFromBrief({ ...input, toolName: event.toolName, path }, brief, isLanded);
      if (why !== undefined) {
        if (ctx.hasUI) ctx.ui.notify(`Approved by the brief: ${why}`, "info");
        return undefined;
      }
    }

    const reason = `${decision.what} is operator-owned (AGENTS.md, "Protected paths"). Explain why the change is needed and ask the operator.`;
    if (!ctx.hasUI) return { block: true, reason };
    const ok = await ctx.ui.confirm("Protected", `Allow the agent to change ${decision.what}?`);
    return ok ? undefined : { block: true, reason: `The operator declined. ${reason}` };
  });
}
