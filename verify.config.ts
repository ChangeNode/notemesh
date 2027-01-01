import { defineConfig } from "verifyscript/config";

// VerifyScript (experiment, #76): proves the contracts on the functions that
// have them, today src/server/vault/verified/. See that folder for what is
// proved and what is left to the tests.
export default defineConfig({ project: "./tsconfig.json" });
