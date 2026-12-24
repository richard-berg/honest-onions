// Compare trees across the whole batch, including renames out of the Docker build context.
import { execFileSync } from "node:child_process";

/** Runtime inputs from .dockerignore, plus changes to the rollout itself. */
export function deployNeeded(files: readonly string[]): boolean {
  return files.some(
    (file) =>
      /^(Dockerfile|\.dockerignore|package\.json|pnpm-(lock|workspace)\.yaml|tsconfig\.base\.json|tooling\/[^/]+\/package\.json|infra\/deploy\.sh)$/.test(
        file,
      ) ||
      (/^(apps|packages)\//.test(file) && !/\/(test|dist|node_modules)\/|\/\.env|\.md$/i.test(file)),
  );
}

/** Include the worker migration code and dependency resolutions as well as Drizzle SQL. */
export function migrationNeeded(files: readonly string[]): boolean {
  return files.some((file) =>
    /^(packages\/db\/(migrations\/|src\/|package\.json$)|apps\/api\/src\/migrate\.ts$|pnpm-(lock|workspace)\.yaml$)/.test(
      file,
    ),
  );
}

if (import.meta.main) {
  const base = process.env["BASE"] ?? "";
  const target = process.env["TARGET"] ?? "";
  if (!/^[0-9a-f]{40}$/.test(target)) throw new Error("Expected a green main commit");
  if (base && !/^[0-9a-f]{40}$/.test(base)) throw new Error("Expected a deployed commit");
  const files =
    base === ""
      ? undefined
      : execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, target], { encoding: "utf8" }).split(
          "\0",
        );
  process.stdout.write(`deploy=${String(files === undefined || deployNeeded(files))}\n`);
  process.stdout.write(`migrate=${String(files === undefined || migrationNeeded(files))}\n`);
}
