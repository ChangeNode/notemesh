import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// #3: the expired-row sweep, the numbers, the post-rebuild merge, and
// compaction. Against a real SQLite file in a temp data directory, with the
// auth tables built to the same shape and foreign keys Better Auth gives them
// — the cascade from a refresh token to its access tokens is the thing the
// sweep has to respect.

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-maint-")));
  fs.mkdirSync(path.join(root, "vault"), { recursive: true });
  process.env.DATA_DIR = root;
  process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 3).toString("base64");
  delete (globalThis as Record<string, unknown>).__vaultIndexer;
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

async function authTables() {
  const { db } = await import("./db");
  const d = db();
  d.exec(`
    CREATE TABLE "oauthRefreshToken" (id TEXT PRIMARY KEY, expiresAt TEXT NOT NULL);
    CREATE TABLE "oauthAccessToken" (
      id TEXT PRIMARY KEY,
      refreshId TEXT REFERENCES "oauthRefreshToken"(id) ON DELETE CASCADE,
      expiresAt TEXT NOT NULL
    );
    CREATE TABLE "session" (id TEXT PRIMARY KEY, expiresAt TEXT NOT NULL);
    CREATE TABLE "verification" (id TEXT PRIMARY KEY, expiresAt TEXT NOT NULL);
  `);
  return d;
}

const NOW = new Date("2026-12-01T12:00:00.000Z");
const PAST = "2026-11-30T12:00:00.000Z";
const FUTURE = "2026-12-08T12:00:00.000Z";

describe("sweepExpiredAuthRows", () => {
  it("removes what has expired and keeps what has not", async () => {
    const d = await authTables();
    d.exec(`
      INSERT INTO "oauthRefreshToken" VALUES ('r-expired', '${PAST}'), ('r-live', '${FUTURE}');
      INSERT INTO "oauthAccessToken" VALUES ('a-expired', NULL, '${PAST}'), ('a-live', 'r-live', '${FUTURE}');
      INSERT INTO "session" VALUES ('s-expired', '${PAST}'), ('s-live', '${FUTURE}');
      INSERT INTO "verification" VALUES ('v-expired', '${PAST}');
    `);
    const { sweepExpiredAuthRows } = await import("./maintenance");
    expect(sweepExpiredAuthRows(NOW)).toEqual({
      accessTokens: 1,
      refreshTokens: 1,
      sessions: 1,
      verifications: 1,
    });
    const ids = (t: string) => (d.prepare(`SELECT id FROM "${t}"`).all() as { id: string }[]).map((r) => r.id);
    expect(ids("oauthAccessToken")).toEqual(["a-live"]);
    expect(ids("oauthRefreshToken")).toEqual(["r-live"]);
    expect(ids("session")).toEqual(["s-live"]);
    expect(ids("verification")).toEqual([]);
  });

  it("never takes a live access token with it through the cascade", async () => {
    // An expired refresh token that a live access token still points at. Its
    // deletion would cascade to that token, so it stays until the token goes.
    const d = await authTables();
    d.exec(`
      INSERT INTO "oauthRefreshToken" VALUES ('r-expired', '${PAST}');
      INSERT INTO "oauthAccessToken" VALUES ('a-live', 'r-expired', '${FUTURE}');
    `);
    const { sweepExpiredAuthRows } = await import("./maintenance");
    expect(sweepExpiredAuthRows(NOW).refreshTokens).toBe(0);
    expect(d.prepare(`SELECT COUNT(*) AS n FROM "oauthAccessToken"`).get()).toEqual({ n: 1 });
  });

  it("does nothing, rather than throw, before Better Auth has made its tables", async () => {
    const { sweepExpiredAuthRows } = await import("./maintenance");
    expect(sweepExpiredAuthRows(NOW)).toEqual({
      accessTokens: 0,
      refreshTokens: 0,
      sessions: 0,
      verifications: 0,
    });
  });
});

describe("databaseStats", () => {
  it("counts rows, marks tables that do not exist yet, and sees free pages", async () => {
    const { db } = await import("./db");
    const d = db();
    const insert = d.prepare("INSERT INTO notes (path, title, mtime, size) VALUES (?, ?, 0, 0)");
    d.transaction(() => {
      for (let i = 0; i < 2000; i++) insert.run(`n${i}.md`, "x".repeat(500));
    })();
    d.exec("DELETE FROM notes WHERE rowid % 2 = 0");
    d.pragma("wal_checkpoint(TRUNCATE)");

    const { databaseStats } = await import("./maintenance");
    const s = databaseStats();
    expect(s.rows.find((r) => r.label === "Notes indexed")?.count).toBe(1000);
    expect(s.rows.find((r) => r.label === "Sign-in sessions")?.count).toBeNull();
    expect(s.fileBytes).toBeGreaterThan(0);
    expect(s.reclaimableBytes).toBeGreaterThan(0);
  });
});

describe("optimizeIndexStorage", () => {
  it("merges the full-text index after churn and leaves it searchable", async () => {
    const { db } = await import("./db");
    const d = db();
    const insert = d.prepare("INSERT INTO notes_fts (path, title, headings, body) VALUES (?, ?, '', ?)");
    const segments = () =>
      (d.prepare("SELECT COUNT(*) AS n FROM notes_fts_data").get() as { n: number }).n;
    // Several separate transactions, as a rebuild's batches are, each leaving
    // its own segment; then a full delete and refill, as a rebuild does.
    for (let round = 0; round < 2; round++) {
      d.exec("DELETE FROM notes_fts");
      for (let batch = 0; batch < 10; batch++) {
        d.transaction(() => {
          for (let i = 0; i < 50; i++) insert.run(`n${batch}-${i}.md`, "t", `alpha beta gamma ${batch} ${i}`);
        })();
      }
    }
    const before = segments();

    const { optimizeIndexStorage } = await import("./vault/indexer");
    optimizeIndexStorage();

    expect(segments()).toBeLessThan(before);
    const hits = d.prepare("SELECT COUNT(*) AS n FROM notes_fts WHERE notes_fts MATCH 'gamma'").get();
    expect(hits).toEqual({ n: 500 });
  });
});

describe("compactDatabase", () => {
  async function churn() {
    const { db } = await import("./db");
    const d = db();
    const insert = d.prepare("INSERT INTO notes (path, title, mtime, size) VALUES (?, ?, 0, 0)");
    d.transaction(() => {
      for (let i = 0; i < 5000; i++) insert.run(`n${i}.md`, "x".repeat(1000));
    })();
    d.exec("DELETE FROM notes");
    d.pragma("wal_checkpoint(TRUNCATE)");
  }

  it("returns free pages to the filesystem", async () => {
    await churn();
    const { compactDatabase } = await import("./maintenance");
    const r = compactDatabase();
    expect(r.afterBytes).toBeLessThan(r.beforeBytes / 2);
    expect(fs.statSync(path.join(root, "app.sqlite")).size).toBe(r.afterBytes);
  });

  it("refuses when the rewrite would not leave the critical threshold free", async () => {
    await churn();
    // About 60 MB free: less than the database plus the 50 MB critical floor.
    vi.spyOn(fs, "statfsSync").mockReturnValue({
      blocks: 10_000,
      bsize: 1_000_000,
      bfree: 65,
      bavail: 51,
    } as unknown as ReturnType<typeof fs.statfsSync>);
    const before = fs.statSync(path.join(root, "app.sqlite")).size;
    const { compactDatabase } = await import("./maintenance");
    expect(() => compactDatabase()).toThrow(/Not enough free space to compact safely.*Grow the volume/);
    expect(fs.statSync(path.join(root, "app.sqlite")).size).toBe(before);
  });
});
