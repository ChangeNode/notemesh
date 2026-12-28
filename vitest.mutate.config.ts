import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

// The suites that run in-process. tests/http boots the built server, which a
// mutated source file never reaches, so it would only slow every run down.
export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["src/**/*.test.ts", "tests/mcp/**/*.test.ts", "tests/vault/**/*.test.ts"],
    },
  }),
);
