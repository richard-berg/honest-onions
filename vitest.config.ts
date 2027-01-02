import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.{ts,tsx}",
      "scripts/**/*.test.ts",
      "research/scheduler-oracle/*.test.mjs",
    ],
    // Allow for concurrent workspace builds while keeping stuck tests bounded.
    testTimeout: 60_000,
    hookTimeout: 20_000,
    teardownTimeout: 10_000,
  },
});
