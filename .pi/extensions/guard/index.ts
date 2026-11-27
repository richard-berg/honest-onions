// Pi has no permission system, and work lands directly on main without review, so this extension is the
// gate (technical-design ADR-017). The rules are in rules.ts, pinned by scripts/guard-rules.test.ts:
//   - operator-owned paths (the harness, the gates, licenses, docs, fixtures, reference data, the format) and
//     existing tests need a human yes in an interactive session, and are refused in an unattended one;
//   - force-pushes, skipped hooks, `git add -A`, lint suppressions, and piping `pnpm verify` are refused;
//   - discarding work, changing dependencies, or editing the tracker needs a yes;
//   - whole-file reads of the lockfile and of big fixtures are refused, with a pointer to what to do instead.
// The agent can't edit these files without a human yes either (.pi/ is protected).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { relative, resolve, sep } from "node:path";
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

export default function guard(pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    const input = event.input as { path?: string; command?: string; limit?: number };
    const decision = decide(
      {
        toolName: event.toolName,
        path: input.path === undefined ? undefined : repoPath(input.path),
        limit: input.limit,
        command: input.command,
      },
      isLanded,
    );
    if (decision.action === "allow") return undefined;
    if (decision.action === "block") return { block: true, reason: decision.reason };

    const reason = `${decision.what} is operator-owned (AGENTS.md, "Protected paths"). Explain why the change is needed and ask the operator.`;
    if (!ctx.hasUI) return { block: true, reason };
    const ok = await ctx.ui.confirm("Protected", `Allow the agent to change ${decision.what}?`);
    return ok ? undefined : { block: true, reason: `The operator declined. ${reason}` };
  });
}
