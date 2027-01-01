// Mutation testing (#76 step 2). Stryker makes small deliberate changes to
// the code (a flipped comparison, a removed line, an emptied string) and runs
// the tests that cover each one. A change no test notices "survives": either
// the behaviour is untested, or the code does not matter. The score is the
// share of changes the tests catch, which says more than line coverage.
//
// Scope: the modules that edit notes, where a mistake changes a user's vault.
//   pnpm mutate          the whole scope (minutes)
//   pnpm mutate -m src/server/vault/sections.ts   one file
/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  // Named, not discovered: pnpm keeps each package's dependencies private, so
  // Stryker's scan of node_modules for its plugins finds nothing.
  plugins: ["@stryker-mutator/vitest-runner"],
  vitest: { configFile: "vitest.mutate.config.ts" },
  mutate: [
    "src/server/vault/sections.ts",
    "src/server/vault/notes.ts",
    "src/server/vault/markdown.ts",
    "src/server/vault/paths.ts",
    "src/server/vault/frontmatter.ts",
    "src/server/vault/guard.ts",
  ],
  coverageAnalysis: "perTest",
  concurrency: 3,
  timeoutMS: 20000,
  reporters: ["clear-text", "progress", "html", "json"],
  htmlReporter: { fileName: "reports/mutation/index.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  // Baseline 2026-12-28: 75.4% across the five files (sections.ts 67.5%,
  // 74.0% after the tests it prompted). A run below 70% fails, so a change
  // that leaves edits untested is noticed; raise it as the score rises.
  thresholds: { high: 80, low: 70, break: 70 },
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
};
