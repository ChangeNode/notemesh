import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The real rclone, run against two local folders. Everything else in the
// rclone tests uses a fake binary, which cannot tell whether rclone accepts
// the flags bisyncArgs() passes or names a conflict copy the way the docs
// and the Status tab say. CI installs the release the Dockerfile pins and
// sets RCLONE_REAL_BIN; a developer without rclone gets the fake-binary tests
// only, and CI refuses to run without it.

const bin = process.env.RCLONE_REAL_BIN;

describe("rclone binary", () => {
  it("is available wherever CI runs", () => {
    if (process.env.CI) expect(bin, "CI must set RCLONE_REAL_BIN (see ci.yml)").toBeTruthy();
  });
});

describe.runIf(bin)("RcloneBackend against real rclone bisync", () => {
  let root: string;
  let vault: string;
  let remote: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-rclone-real-")));
    process.env.DATA_DIR = path.join(root, "data");
    vault = path.join(process.env.DATA_DIR, "vault");
    remote = path.join(root, "remote");
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(remote, { recursive: true });
    process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
    process.env.RCLONE_BIN = bin;
    delete (globalThis as Record<string, unknown>).__notemeshRcloneBackend;
    vi.resetModules();
  });

  afterEach(() => {
    delete process.env.RCLONE_BIN;
    fs.rmSync(root, { recursive: true, force: true });
    delete process.env.DATA_DIR;
  });

  async function backend() {
    const { setSetting } = await import("../db");
    const { storeRcloneConfig } = await import("./rclone-config");
    setSetting("sync_backend", "rclone");
    storeRcloneConfig("[disk]\ntype = local\n", `disk:${remote}`);
    setSetting("rclone_resync", "true");
    setSetting("vault_configured", "true");
    const { rcloneBackend } = await import("./rclone");
    return rcloneBackend();
  }

  it("resyncs, syncs both ways, and keeps both sides of a conflict", async () => {
    fs.writeFileSync(path.join(vault, "Local.md"), "local\n");
    fs.writeFileSync(path.join(remote, "Remote.md"), "remote\n");
    fs.mkdirSync(path.join(remote, ".obsidian"));
    fs.writeFileSync(path.join(remote, ".obsidian", "workspace.json"), "{}");
    fs.writeFileSync(path.join(remote, ".obsidian", "daily-notes.json"), "{}");
    const b = await backend();

    const first = await b.syncNow();
    expect(first.ok, b.getLogs().map((l) => l.line).join("\n")).toBe(true);
    expect(fs.readFileSync(path.join(remote, "Local.md"), "utf8")).toBe("local\n");
    expect(fs.readFileSync(path.join(vault, "Remote.md"), "utf8")).toBe("remote\n");
    // The filters: per-device layout stays behind, the vault's settings come.
    expect(fs.existsSync(path.join(vault, ".obsidian", "daily-notes.json"))).toBe(true);
    expect(fs.existsSync(path.join(vault, ".obsidian", "workspace.json"))).toBe(false);

    // A normal run: an upload.
    fs.writeFileSync(path.join(vault, "New.md"), "new\n");
    expect((await b.syncNow()).ok).toBe(true);
    expect(fs.existsSync(path.join(remote, "New.md"))).toBe(true);
    const logs = () => b.getLogs().map((l) => l.line).join("\n");
    expect(b.status().activity.uploaded, logs()).toBeGreaterThanOrEqual(1);

    // Both sides change the same note; the remote's edit is newer.
    fs.writeFileSync(path.join(vault, "Local.md"), "edited here\n");
    fs.writeFileSync(path.join(remote, "Local.md"), "edited there\n");
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(remote, "Local.md"), later, later);
    const third = await b.syncNow();
    expect(third.ok, b.getLogs().map((l) => l.line).join("\n")).toBe(true);
    expect(fs.readFileSync(path.join(vault, "Local.md"), "utf8")).toBe("edited there\n");
    const copies = fs.readdirSync(vault).filter((n) => /^Local\.conflict\d+\.md$/.test(n));
    expect(copies, fs.readdirSync(vault).join(", ")).toHaveLength(1);
    expect(fs.readFileSync(path.join(vault, copies[0]), "utf8")).toBe("edited here\n");
    expect(b.status().conflicts?.[0].paths, logs()).toEqual(["Local.md"]);
    b.stop();
  });
});
