import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
    // Bounded so a stuck test fails with a message instead of hanging `pnpm verify` silently.
    // Wide, because three unattended builds share the machine: at 20 s, tests that take 4 s alone timed out in
    // 4 builds (#310, #354, #394, #396).
    testTimeout: 60_000,
    hookTimeout: 20_000,
    teardownTimeout: 10_000,
  },
});
