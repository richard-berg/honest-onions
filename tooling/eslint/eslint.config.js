// The workspace's ESLint config. Run it from the repo root with `pnpm lint`.
// typescript-eslint needs TypeScript < 6.1, so this package has its own TypeScript 6 for the
// type-aware rules; `pnpm typecheck` stays on the root's TypeScript 7.
// Older code's non-null assertions are grandfathered in eslint-suppressions.json (at the repo root):
// new ones fail. Never add to that file by hand or with --suppress-*; stop and ask instead.
import js from "@eslint/js";
import { fileURLToPath } from "node:url";
import tseslint from "typescript-eslint";

const root = fileURLToPath(new URL("../..", import.meta.url));

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/",
      "**/dist/",
      "specs/",
      ".claude/worktrees/",
      "fixtures/",
      ".pi/extensions/guard/index.ts",
      "apps/web/src/api/schema.ts",
    ],
  },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: root },
    },
    // eslint-disable comments do nothing, and each one is a warning, which `--max-warnings 0` fails.
    linterOptions: { noInlineConfig: true },
    rules: {
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true },
      ],
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" },
      ],
      eqeqeq: "error",
      "no-console": "error",
    },
  },
  {
    // The fixture CLI and the repo's scripts print; nothing else does.
    files: ["packages/engines/src/cli.ts", "scripts/**", "tooling/**"],
    rules: { "no-console": "off" },
  },
  {
    files: ["**/test/**", "**/*.test.{ts,tsx}"],
    // Vitest's asymmetric matchers (expect.any, expect.arrayContaining) are typed any.
    rules: { "@typescript-eslint/no-non-null-assertion": "off", "@typescript-eslint/no-unsafe-assignment": "off" },
  },
);
