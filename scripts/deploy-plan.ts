// What .github/workflows/deploy.yml rolls out: `node scripts/deploy-plan.ts` prints its `target`, `deploy`, and `migrate`
// outputs, and says why on stderr. FORCE=true deploys and migrates whatever changed (docs/runbook.md, "Deploy").
//
// Each rollout is a GitHub deployment, recorded before it starts. The plan compares main with the last *attempt*, whatever
// became of it: a failed one may be serving. Retry unchanged failures twice, then wait for a fix or a forced dispatch.
import { execFileSync } from "node:child_process";

/** One recorded rollout. Its state is GitHub's: SUCCESS, FAILURE, IN_PROGRESS, …, or null before its first status. */
export interface Attempt {
  sha: string;
  state: string | null;
  /** When it was recorded, in ISO 8601. */
  createdAt: string;
}

export interface Plan {
  deploy: boolean;
  migrate: boolean;
  why: string;
}

/** Whether a changed file is in the image (.dockerignore's list; Markdown changes nothing there) or rolls it out. */
export function deployNeeded(files: readonly string[]): boolean {
  return files.some(
    (file) =>
      /^(Dockerfile|\.dockerignore|package\.json|pnpm-(lock|workspace)\.yaml|tsconfig\.base\.json|tooling\/[^/]+\/package\.json|infra\/deploy\.sh)$/.test(
        file,
      ) ||
      (/^(apps|packages)\//.test(file) && !/\/(test|dist|node_modules)\/|\/\.env|\.md$/.test(file)),
  );
}

/** Whether a changed file can change what the migration job does: the SQL, its runner, or graphile-worker's version. */
export function migrationNeeded(files: readonly string[]): boolean {
  return files.some((file) =>
    /^(packages\/db\/(migrations\/|src\/|package\.json$)|apps\/api\/src\/migrate\.ts$|pnpm-(lock|workspace)\.yaml$)/.test(
      file,
    ),
  );
}

// A little under one and two of the schedule's half hours: a run plans before it records its attempt, so waiting the
// full time would always miss the run it was meant for.
const retryMinutes = [25, 55];

function recoveryChanged(files: readonly string[]): boolean {
  return (
    deployNeeded(files) || files.includes(".github/workflows/deploy.yml") || files.includes("scripts/deploy-plan.ts")
  );
}

// Compare release inputs across commits so a stream of docs-only pushes cannot restart the retry budget.
function failureCount(
  attempts: readonly Attempt[],
  changedSince: (sha: string) => readonly string[] | undefined,
): number {
  let count = 1;
  for (const earlier of attempts.slice(1, retryMinutes.length + 1)) {
    if (earlier.state === "SUCCESS") break;
    const files = changedSince(earlier.sha);
    if (!files || recoveryChanged(files)) break;
    count++;
  }
  return count;
}

/**
 * What to do about the newest green commit, given the attempts, newest first. `changedSince` lists the files that differ
 * between a commit and the target, or is undefined when that commit isn't behind the target.
 */
export function plan(
  attempts: readonly Attempt[],
  force: boolean,
  changedSince: (sha: string) => readonly string[] | undefined,
  now = Date.now(),
): Plan {
  if (force) return { deploy: true, migrate: true, why: "forced" };
  const last = attempts[0];
  if (last === undefined) return { deploy: true, migrate: true, why: "nothing was deployed before" };
  const files = changedSince(last.sha);
  if (files === undefined) {
    return { deploy: false, migrate: false, why: `${last.sha} was tried already, and is newer: force to go back` };
  }
  let why = `changed since ${last.sha}`;
  if (last.state === "SUCCESS") {
    if (!deployNeeded(files)) return { deploy: false, migrate: false, why: "no runtime changes" };
  } else if (!recoveryChanged(files)) {
    const count = failureCount(attempts, changedSince);
    const delay = retryMinutes[count - 1];
    if (delay === undefined) {
      return { deploy: false, migrate: false, why: "retry limit reached, fix the release or dispatch with force=true" };
    }
    // Deploy runs are serialized. An unfinished record from an earlier run was abandoned.
    if (now < Date.parse(last.createdAt) + delay * 60_000) {
      return { deploy: false, migrate: false, why: `${last.sha} failed: waiting ${String(delay)} minutes to retry` };
    }
    why = `retry ${count} of ${retryMinutes.length} after ${last.sha}`;
  }
  // A failed attempt may have been forced, to migrate a restored database, and no diff shows that. Migrating again is safe.
  return {
    deploy: true,
    migrate: last.state !== "SUCCESS" || migrationNeeded(files),
    why,
  };
}

const run = (cmd: string, args: readonly string[]) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });

const QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    deployments(environments: ["hon-app"], first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { commitOid createdAt latestStatus { state } }
    }
  }
}`;

/** The recorded rollouts, newest first. */
export function attempts(): Attempt[] {
  const args = ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `query=${QUERY}`];
  const { data } = JSON.parse(run("gh", args)) as {
    data: {
      repository: {
        deployments: { nodes: { commitOid: string; createdAt: string; latestStatus: { state: string } | null }[] };
      };
    };
  };
  return data.repository.deployments.nodes.map((n) => ({
    sha: n.commitOid,
    createdAt: n.createdAt,
    state: n.latestStatus?.state ?? null,
  }));
}

/** Whether `sha` is `of` or one of its ancestors. */
function isAncestor(sha: string, of: string): boolean {
  try {
    run("git", ["merge-base", "--is-ancestor", sha, of]);
    return true;
  } catch (error) {
    if ((error as { status?: unknown }).status === 1) return false; // git's "no"
    throw error;
  }
}

function main(): void {
  const green = "repos/{owner}/{repo}/actions/workflows/ci.yml/runs?event=push&branch=main&status=success&per_page=1";
  const target = run("gh", ["api", green, "--jq", ".workflow_runs[0].head_sha // empty"]).trim();
  if (!/^[0-9a-f]{40}$/.test(target)) throw new Error("no commit on main has passed CI");
  if (!isAncestor(target, "origin/main")) throw new Error(`${target} isn't on main`);
  const { deploy, migrate, why } = plan(attempts(), process.env["FORCE"] === "true", (sha) =>
    isAncestor(sha, target)
      ? run("git", ["diff", "--no-renames", "--name-only", "-z", sha, target]).split("\0").filter(Boolean)
      : undefined,
  );
  process.stderr.write(`${target}: ${deploy ? "deploy" : "skip"}, ${why}\n`);
  process.stdout.write(`target=${target}\ndeploy=${String(deploy)}\nmigrate=${String(migrate)}\n`);
}

if (import.meta.main) main();
