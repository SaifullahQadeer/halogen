import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    environment: "node",
    // Registers the box test maps the simulation tests are written against.
    setupFiles: ["packages/shared/test/fixtures/setup.ts"],
    testTimeout: 20000,
  },
});
