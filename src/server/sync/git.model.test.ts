import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SyncBackend } from "./types";

/**
 * A model-based test of the git backend's lifecycle (#76 step 3). fast-check
 * generates sequences of start, stop, resetAndStart, writes, syncNow and
 * pauses, runs each against a real backend and a real bare remote, and checks
 * after every step what must hold whatever came before:
 *
 *   - after stop, no git runs at all, however the stop fell against a cycle,
 *     a deferred start-up cycle, the pull timer or the debounce timer;
 *   - the backend never logs an error (an overlapping cycle shows up as
 *     index.lock failures);
 *   - and at the end, every note a tool wrote has reached the remote.
 *
 * The first is the bug fixed in 1.4.0: a stop during start-up let the first
 * cycle run afterwards. Timers are shortened to tens of milliseconds so they
 * fire inside the sequences, where the races are.
 */

const RUNS = Number(process.env.GIT_MODEL_RUNS ?? 8);
const QUIET_MS = 150; // longer than the debounce and the pull interval below

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function gitEnv() {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@t",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnv() }).toString();
}

interface Real {
  backend: SyncBackend;
  vault: string;
  remote: string;
  log: string;
  written: Set<string>;
}
interface Model {
  running: boolean;
}

/** git invocations so far, from the logging wrapper on PATH. */
const gitCalls = (r: Real) => (fs.existsSync(r.log) ? fs.readFileSync(r.log, "utf8").split("\n").filter(Boolean).length : 0);

/** While stopped, only start or resetAndStart may change the state. */
function stillStopped(m: Model, r: Real) {
  if (!m.running) expect(r.backend.status().state).toBe("stopped");
}

function noErrors(r: Real) {
  const errors = r.backend.getLogs().filter((l) => l.level === "error");
  expect(errors.map((l) => l.line)).toEqual([]);
}

async function idle(r: Real) {
  await vi.waitFor(() => expect(r.backend.status().activity.active).toBe(false), { timeout: 10_000, interval: 5 });
}

class Start implements fc.AsyncCommand<Model, Real> {
  check = () => true;
  async run(m: Model, r: Real) {
    r.backend.start();
    m.running = true;
    expect(r.backend.status().state).not.toBe("stopped");
    noErrors(r);
  }
  toString = () => "start";
}

class Stop implements fc.AsyncCommand<Model, Real> {
  check = () => true;
  async run(m: Model, r: Real) {
    r.backend.stop();
    m.running = false;
    expect(r.backend.status().state).toBe("stopped");
    // A cycle already running may finish; nothing may start after it.
    await idle(r);
    const calls = gitCalls(r);
    await sleep(QUIET_MS);
    expect(gitCalls(r), "git ran after stop").toBe(calls);
    expect(r.backend.status().state).toBe("stopped");
    noErrors(r);
  }
  toString = () => "stop";
}

class Reset implements fc.AsyncCommand<Model, Real> {
  check = () => true;
  async run(m: Model, r: Real) {
    r.backend.resetAndStart();
    m.running = true;
    expect(r.backend.status().state).not.toBe("stopped");
    noErrors(r);
  }
  toString = () => "resetAndStart";
}

class Write implements fc.AsyncCommand<Model, Real> {
  constructor(readonly name: string) {}
  check = () => true;
  async run(m: Model, r: Real) {
    const rel = `${this.name}.md`;
    fs.writeFileSync(path.join(r.vault, rel), `# ${this.name}\n\n${Date.now()}\n`);
    r.written.add(rel);
    r.backend.notifyLocalChange?.({ tool: "create_note", path: rel });
    stillStopped(m, r);
    noErrors(r);
  }
  toString = () => `write(${this.name})`;
}

class SyncNow implements fc.AsyncCommand<Model, Real> {
  check = () => true;
  async run(m: Model, r: Real) {
    const res = await r.backend.syncNow();
    expect(res.ok, res.output).toBe(true);
    stillStopped(m, r);
    noErrors(r);
  }
  toString = () => "syncNow";
}

class Pause implements fc.AsyncCommand<Model, Real> {
  constructor(readonly ms: number) {}
  check = () => true;
  async run(m: Model, r: Real) {
    // Stopped, the backend runs no git of its own: a write does not arm the
    // push timer, and nothing deferred fires.
    const calls = gitCalls(r);
    await sleep(this.ms);
    if (!m.running) expect(gitCalls(r), "git ran while stopped").toBe(calls);
    stillStopped(m, r);
    noErrors(r);
  }
  toString = () => `pause(${this.ms})`;
}

const commands = [
  fc.constant(new Start()),
  fc.constant(new Stop()),
  fc.constant(new Reset()),
  fc.constantFrom("a", "b", "c", "d").map((n) => new Write(n)),
  fc.constant(new SyncNow()),
  fc.integer({ min: 0, max: QUIET_MS }).map((ms) => new Pause(ms)),
];

/** A fresh bare remote, a seeded device clone, and a configured, cloned, stopped backend. */
async function setup(): Promise<{ real: Real; cleanup: () => void }> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-gitmodel-")));
  const remote = path.join(root, "remote.git");
  const device = path.join(root, "device");
  git(root, "init", "-q", "--bare", "-b", "main", "remote.git");
  git(root, "clone", "-q", remote, "device");
  fs.writeFileSync(path.join(device, "Seed.md"), "# Seed\n");
  git(device, "add", "-A");
  git(device, "commit", "-q", "-m", "seed");
  git(device, "branch", "-M", "main");
  git(device, "push", "-q", "-u", "origin", "main");

  // Every git the backend runs goes through this wrapper, which logs it.
  const log = path.join(root, "git-calls.log");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$*" >> "${log}"\nexec "${realGit}" "$@"\n`, { mode: 0o755 });

  const saved = { PATH: process.env.PATH, DATA_DIR: process.env.DATA_DIR };
  process.env.DATA_DIR = path.join(root, "data");
  fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
  process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 9).toString("base64");
  delete (globalThis as Record<string, unknown>).__obSyncGitBackend;
  vi.resetModules();

  const { setSetting } = await import("../db");
  setSetting("sync_backend", "git");
  setSetting("git_remote", remote);
  setSetting("git_branch", "main");
  setSetting("vault_configured", "true");
  setSetting("git_debounce_seconds", "0.03");
  setSetting("git_pull_seconds", "0.1");
  const { cloneVault, gitBackend } = await import("./git");
  const { env } = await import("../env");
  const cloned = await cloneVault(remote, "main");
  expect(cloned.ok, cloned.message).toBe(true);
  // The wrapper goes on PATH after the clone, so the log counts the backend's git only.
  process.env.PATH = `${bin}:${saved.PATH ?? ""}`;

  const real: Real = { backend: gitBackend(), vault: env.vaultDir, remote, log, written: new Set() };
  return {
    real,
    cleanup: () => {
      process.env.PATH = saved.PATH;
      if (saved.DATA_DIR === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = saved.DATA_DIR;
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

describe("git backend lifecycle, as a model", () => {
  it(
    "stops dead, never overlaps, and loses no write, in any order of calls",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.commands(commands, { maxCommands: 12 }), async (cmds) => {
          const { real, cleanup } = await setup();
          try {
            await fc.asyncModelRun(() => ({ model: { running: false }, real }), cmds);
            // However the sequence ended: stop, settle, and publish what is left.
            real.backend.stop();
            await idle(real);
            const res = await real.backend.syncNow();
            expect(res.ok, res.output).toBe(true);
            noErrors(real);
            const onRemote = git(real.remote, "ls-tree", "-r", "--name-only", "main").split("\n").filter(Boolean);
            for (const rel of real.written) expect(onRemote, `${rel} never reached the remote`).toContain(rel);
          } finally {
            real.backend.stop();
            await idle(real).catch(() => {});
            cleanup();
          }
        }),
        { numRuns: RUNS },
      );
    },
    180_000,
  );
});
