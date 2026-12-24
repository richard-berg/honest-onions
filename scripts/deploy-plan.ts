// What .github/workflows/deploy.yml rolls out: `node scripts/deploy-plan.ts` prints its `target`, `deploy`, and `migrate`
// outputs, and says why on stderr. FORCE=true deploys and migrates whatever changed (docs/runbook.md, "Deploy").
//
// Each rollout is a GitHub deployment, recorded before it starts. The plan compares main with the last *attempt*, whatever
// became of it: a failed one may be serving, so reverting it is a change to deploy, and trying it again unchanged isn't.
import { execFileSync } from "node:child_process";

/** One recorded rollout. Its state is GitHub's: SUCCESS, FAILURE, IN_PROGRESS, …, or null before its first status. */
export interface Attempt {
  sha: string;
  state: string | null;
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

/**
 * What to do about the newest green commit, given the attempts, newest first. `changedSince` lists the files that differ
 * between a commit and the target, or is undefined when that commit isn't behind the target.
 */
export function plan(
  attempts: readonly Attempt[],
  force: boolean,
  changedSince: (sha: string) => readonly string[] | undefined,
): Plan {
  if (force) return { deploy: true, migrate: true, why: "forced" };
  const last = attempts[0];
  if (last === undefined) return { deploy: true, migrate: true, why: "nothing was deployed before" };
  const files = changedSince(last.sha);
  if (files === undefined) {
    return { deploy: false, migrate: false, why: `${last.sha} was tried already, and is newer: force to go back` };
  }
  if (!deployNeeded(files)) {
    const again = last.state === "SUCCESS" ? "" : ", which didn't succeed: fix it, or force another try";
    return { deploy: false, migrate: false, why: `nothing to roll out has changed since ${last.sha}${again}` };
  }
  // A failed attempt may not have migrated, so this looks back to the last one that did succeed.
  const good = attempts.find((a) => a.state === "SUCCESS");
  const sinceGood = good === undefined ? undefined : changedSince(good.sha);
  return {
    deploy: true,
    migrate: sinceGood === undefined || migrationNeeded(sinceGood),
    why: `changed since ${last.sha}`,
  };
}

const run = (cmd: string, args: readonly string[]) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });

const QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    deployments(environments: ["hon-app"], first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { commitOid latestStatus { state } }
    }
  }
}`;

/** The recorded rollouts, newest first. */
export function attempts(): Attempt[] {
  const args = ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `query=${QUERY}`];
  const { data } = JSON.parse(run("gh", args)) as {
    data: { repository: { deployments: { nodes: { commitOid: string; latestStatus: { state: string } | null }[] } } };
  };
  return data.repository.deployments.nodes.map((n) => ({ sha: n.commitOid, state: n.latestStatus?.state ?? null }));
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
