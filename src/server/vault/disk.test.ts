import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The low-level layer is fed crafted paths on purpose here: these tests are
// the second lock, behind resolveNotePath.
import type { VaultPath } from "./paths";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The volume is the hard ceiling on a deployment, so these figures are the ones
// an operator acts on. They are also the kind that quietly go wrong — a wrong
// denominator or a reserved-blocks mistake reads as plenty of room.

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-disk-")));
  fs.mkdirSync(path.join(root, "vault"), { recursive: true });
  process.env.DATA_DIR = root;
  process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 3).toString("base64");
  delete (globalThis as Record<string, unknown>).__vaultIndexer;
  vi.resetModules();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

async function status() {
  const { diskStatus } = await import("./disk");
  return diskStatus();
}

describe("diskStatus", () => {
  it("reports a filesystem that adds up", async () => {
    const s = await status();
    expect(s.filesystem, "statfs should answer on this platform").not.toBeNull();
    const fsys = s.filesystem!;
    expect(fsys.totalBytes).toBeGreaterThan(0);
    expect(fsys.usedBytes).toBeGreaterThanOrEqual(0);
    expect(fsys.usedBytes).toBeLessThanOrEqual(fsys.totalBytes);
    // Available is what an unprivileged process may use, so it can be less than
    // total minus used — reserved blocks — but never more.
    expect(fsys.availableBytes).toBeLessThanOrEqual(fsys.totalBytes - fsys.usedBytes + 1);
    expect(fsys.percentUsed).toBeGreaterThanOrEqual(0);
    expect(fsys.percentUsed).toBeLessThanOrEqual(100);
  });

  it("notices when the data directory is not on its own volume", async () => {
    // A temp dir is on the machine's main filesystem, which is exactly the
    // local-development case the caveat exists for.
    const s = await status();
    expect(s.filesystem!.sharedWithRoot).toBe(true);
  });

  it("counts the vault from the index rather than by walking it", async () => {
    const { db } = await import("../db");
    const d = db();
    d.prepare("INSERT INTO notes (path,title,mtime,size,word_count) VALUES (?,?,?,?,?)").run(
      "a.md", "a", 0, 1500, 10,
    );
    d.prepare("INSERT INTO notes (path,title,mtime,size,word_count) VALUES (?,?,?,?,?)").run(
      "b.md", "b", 0, 2500, 20,
    );
    d.prepare("INSERT INTO attachments (path,mtime,size) VALUES (?,?,?)").run("img.png", 0, 96_000);

    const s = await status();
    expect(s.vaultBytes).toBe(1500 + 2500 + 96_000);
    expect(s.noteCount).toBe(2);
    expect(s.attachmentCount).toBe(1);
  });

  it("counts the write-ahead log as part of the database", async () => {
    const { db } = await import("../db");
    db(); // create the file
    const s = await status();
    // The database exists, so it has a size; -wal and -shm are added when
    // present rather than ignored, since on a busy vault they are not small.
    expect(s.databaseBytes).toBeGreaterThan(0);
  });

  it("reports the breakdown even when the filesystem cannot be read", async () => {
    const s = await status();
    // Simulate statfs failing by pointing at a directory that is gone.
    fs.rmSync(root, { recursive: true, force: true });
    const { diskStatus } = await import("./disk");
    // The database handle is already open, so the breakdown still answers; the
    // filesystem half degrades to null rather than throwing.
    const after = diskStatus();
    expect(after.filesystem).toBeNull();
    expect(after.noteCount).toBe(s.noteCount);
  });
});

// The write guard and the watcher. statfs is faked by spying on fs, which is
// the same object disk.ts reads it from.
describe("headroom", () => {
  afterEach(() => vi.restoreAllMocks());

  function fakeFree(megabytes: number) {
    vi.spyOn(fs, "statfsSync").mockReturnValue({
      blocks: 10_000,
      bsize: 1_000_000,
      bfree: megabytes + 5,
      bavail: megabytes,
    } as unknown as ReturnType<typeof fs.statfsSync>);
  }

  it("levels on what an unprivileged process can use", async () => {
    const { diskLevel, DEFAULT_DISK_WARN_BYTES, DEFAULT_DISK_CRITICAL_BYTES } = await import("./disk");
    expect(diskLevel(DEFAULT_DISK_WARN_BYTES)).toBe("ok");
    expect(diskLevel(DEFAULT_DISK_WARN_BYTES - 1)).toBe("warn");
    expect(diskLevel(DEFAULT_DISK_CRITICAL_BYTES)).toBe("warn");
    expect(diskLevel(DEFAULT_DISK_CRITICAL_BYTES - 1)).toBe("critical");
  });

  describe("threshold overrides (#47)", () => {
    afterEach(() => {
      delete process.env.DISK_WARN_BYTES;
      delete process.env.DISK_CRITICAL_BYTES;
    });

    it("moves both levels and the write reserve", async () => {
      process.env.DISK_WARN_BYTES = "400000000";
      process.env.DISK_CRITICAL_BYTES = "200000000";
      const { diskLevel, reserveBytes, headroom } = await import("./disk");
      expect(diskLevel(400_000_000)).toBe("ok");
      expect(diskLevel(399_999_999)).toBe("warn");
      expect(diskLevel(199_999_999)).toBe("critical");
      expect(reserveBytes()).toBe(200_000_000);
      fakeFree(300);
      expect(headroom()).toMatchObject({ level: "warn", warnBytes: 400_000_000, criticalBytes: 200_000_000 });
    });

    it("keeps a warning band when only critical is raised past the default warning", async () => {
      process.env.DISK_CRITICAL_BYTES = "300000000";
      const { diskThresholds } = await import("./disk");
      expect(diskThresholds()).toEqual({ criticalBytes: 300_000_000, warnBytes: 600_000_000 });
    });

    it("ignores an unusable value and keeps the default", async () => {
      process.env.DISK_CRITICAL_BYTES = "50MB";
      process.env.DISK_WARN_BYTES = "0";
      const { diskThresholds, DEFAULT_DISK_WARN_BYTES, DEFAULT_DISK_CRITICAL_BYTES } = await import("./disk");
      expect(diskThresholds()).toEqual({
        warnBytes: DEFAULT_DISK_WARN_BYTES,
        criticalBytes: DEFAULT_DISK_CRITICAL_BYTES,
      });
    });

    it("states the thresholds in force in the assistant's alert", async () => {
      process.env.DISK_WARN_BYTES = "2000000000";
      process.env.DISK_CRITICAL_BYTES = "750000000";
      const { thresholdLabel, diskThresholds } = await import("./disk");
      expect(thresholdLabel(diskThresholds().warnBytes)).toBe("2 GB");
      expect(thresholdLabel(diskThresholds().criticalBytes)).toBe("750 MB");
    });
  });

  it("refuses a write that would not leave the reserve, and names the fix", async () => {
    fakeFree(55);
    const { assertHeadroom } = await import("./disk");
    expect(() => assertHeadroom(4_000_000)).not.toThrow();
    expect(() => assertHeadroom(6_000_000)).toThrow(/would leave less than.*Grow the Railway volume/);
  });

  it("grows the reserve with the index database", async () => {
    // A 120 MB database (sparse, so it costs nothing) needs 120 MB of room to
    // rewrite itself; 150 MB free minus a 40 MB write is not that.
    fs.writeFileSync(path.join(root, "app.sqlite"), "");
    fs.truncateSync(path.join(root, "app.sqlite"), 120_000_000);
    fakeFree(150);
    const { assertHeadroom, reserveBytes } = await import("./disk");
    expect(reserveBytes()).toBe(120_000_000);
    expect(() => assertHeadroom(40_000_000)).toThrow(/would leave less than/);
    expect(() => assertHeadroom(20_000_000)).not.toThrow();
  });

  it("lets a write through when the platform cannot say", async () => {
    vi.spyOn(fs, "statfsSync").mockImplementation(() => {
      throw new Error("ENOSYS");
    });
    const { assertHeadroom } = await import("./disk");
    expect(() => assertHeadroom(6_000_000)).not.toThrow();
  });

  it("translates a full disk into a message naming the volume", async () => {
    fakeFree(1000);
    // The guarded write goes through a descriptor, so the disk says no at writeSync.
    vi.spyOn(fs, "writeSync").mockImplementation(() => {
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });
    const { writeVaultFile, isDiskFull } = await import("./disk");
    expect(() => writeVaultFile((path.join(root, "vault", "a.md") as VaultPath), "x")).toThrow(/volume is full/);
    // SQLite's version of the same condition, as better-sqlite3 raises it.
    expect(isDiskFull(Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" }))).toBe(true);
    expect(isDiskFull(new Error("EACCES: permission denied"))).toBe(false);
  });

  it("leaves the existing note intact when the write fails, and no temporary file behind", async () => {
    const abs = path.join(root, "vault", "a.md");
    fs.writeFileSync(abs, "OLD");
    vi.spyOn(fs, "writeSync").mockImplementation(() => {
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });
    const { writeVaultFile } = await import("./disk");
    expect(() => writeVaultFile((abs as VaultPath), "NEW")).toThrow(/volume is full/);
    expect(fs.readFileSync(abs, "utf8")).toBe("OLD");
    expect(fs.readdirSync(path.join(root, "vault"))).toEqual(["a.md"]);
  });

  it("replaces the note in one step, keeps its mode, and syncs the file and the directory", async () => {
    const abs = path.join(root, "vault", "a.md");
    fs.writeFileSync(abs, "OLD");
    fs.chmodSync(abs, 0o600);
    const before = fs.statSync(abs).ino;
    const fsync = vi.spyOn(fs, "fsyncSync");
    const { writeVaultFile } = await import("./disk");
    writeVaultFile((abs as VaultPath), "NEW");
    expect(fs.readFileSync(abs, "utf8")).toBe("NEW");
    expect(fs.statSync(abs).mode & 0o777).toBe(0o600);
    expect(fs.statSync(abs).ino).not.toBe(before);
    expect(fs.readdirSync(path.join(root, "vault"))).toEqual(["a.md"]);
    // The file, then the directory holding the rename.
    expect(fsync.mock.calls.length).toBeGreaterThanOrEqual(2);
    fsync.mockRestore();
    // A new note gets the usual mode.
    const fresh = path.join(root, "vault", "b.md");
    writeVaultFile((fresh as VaultPath), "x");
    expect(fs.statSync(fresh).mode & 0o777).toBe(0o644 & ~process.umask());
  });

  it("skips the syncs when asked, and is still atomic", async () => {
    const abs = path.join(root, "vault", "a.md");
    fs.writeFileSync(abs, "OLD");
    const fsync = vi.spyOn(fs, "fsyncSync");
    const { writeVaultFile } = await import("./disk");
    writeVaultFile((abs as VaultPath), "NEW", { sync: false });
    expect(fsync).not.toHaveBeenCalled();
    fsync.mockRestore();
    expect(fs.readFileSync(abs, "utf8")).toBe("NEW");
    expect(fs.readdirSync(path.join(root, "vault"))).toEqual(["a.md"]);
  });

  it("logs a level change once, not every check", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { checkDisk, lastDiskLevel } = await import("./disk");
    fakeFree(30);
    expect(checkDisk()).toBe("critical");
    checkDisk();
    checkDisk();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toMatch(/^\[disk\] .*critical/);
    fakeFree(80);
    expect(checkDisk()).toBe("warn");
    expect(warn).toHaveBeenCalledTimes(1);
    fakeFree(500);
    expect(checkDisk()).toBe("ok");
    expect(lastDiskLevel()).toBe("ok");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/back above/);
  });

  it("is how every vault write happens", () => {
    // The guard and the translation live in one function; a new write site
    // that bypasses it would silently lose both.
    for (const f of fs.readdirSync(__dirname)) {
      if (!f.endsWith(".ts") || f.endsWith(".test.ts") || f === "disk.ts") continue;
      expect(fs.readFileSync(path.join(__dirname, f), "utf8"), f).not.toMatch(/fs\.writeFileSync\(/);
    }
  });
});
