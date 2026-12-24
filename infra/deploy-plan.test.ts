import { strictEqual } from "node:assert";
import { test } from "node:test";
import { deployNeeded, migrationNeeded } from "./deploy-plan.ts";

await test("only database inputs and dependency changes require the migration job", () => {
  strictEqual(migrationNeeded(["apps/web/index.html", "apps/api/src/main.ts", "packages/db/test/jobs.ts"]), false);
  for (const file of [
    "packages/db/migrations/001.sql",
    "packages/db/src/jobs.ts",
    "packages/db/package.json",
    "apps/api/src/migrate.ts",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
  ]) {
    strictEqual(migrationNeeded([file, "apps/web/index.html"]), true, file);
  }
});

await test("documentation, specs, tests and automation alone leave production alone", () => {
  strictEqual(deployNeeded([]), false);
  strictEqual(
    deployNeeded([
      "docs/runbook.md",
      "specs/1/a.test.ts",
      "apps/api/test/a.ts",
      "packages/db/README.md",
      "scripts/verify.ts",
    ]),
    false,
  );
});

await test("one runtime input anywhere in a batch requires a rollout", () => {
  for (const file of [
    "apps/web/index.html",
    "apps/api/src/main.ts",
    "packages/db/migrations/001.sql",
    "packages/reference-data/x.json",
    "Dockerfile",
    ".dockerignore",
    "pnpm-lock.yaml",
    "tooling/eslint/package.json",
    "infra/deploy.sh",
  ]) {
    strictEqual(deployNeeded([file, "README.md"]), true, file);
  }
});
