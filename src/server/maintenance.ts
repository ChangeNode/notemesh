import fs from "node:fs";
import { audit } from "./audit";
import { db } from "./db";
import { env } from "./env";
import { PublicError } from "./public-error";
import { diskThresholds, headroom, thresholdLabel } from "./vault/disk";
import { indexerStatus } from "./vault/indexer";

/**
 * Keeping app.sqlite honest about its size (#3).
 *
 * Measured first, because the first version of #3 guessed wrong: the database
 * is bounded by the vault (about 1.8× the markdown, since notes_fts keeps a
 * full copy of the text beside its index), and the OAuth token table does not
 * grow per refresh — the provider deletes the token it replaces. What is left
 * is small, and this module covers it:
 *
 * - the numbers, so growth is something to look at rather than assume;
 * - a daily sweep of auth rows that have expired and can never be used again;
 * - VACUUM, the only thing that returns freed pages to the filesystem, as an
 *   operator's button rather than a timer — it needs about the database's own
 *   size in free space, and the disk guard decides whether there is room.
 *
 * The FTS5 merge after a rebuild lives in the indexer, beside the rebuild.
 */

// ---- Numbers ---------------------------------------------------------------

export interface DatabaseStats {
  /** app.sqlite itself. */
  fileBytes: number;
  /** The write-ahead log beside it; checkpointed into the file, so usually small. */
  walBytes: number;
  /** Free pages inside the file: what a compaction would hand back. */
  reclaimableBytes: number;
  rows: { label: string; count: number | null }[];
}

// Labels for people, in the order a person would ask about them. null for a
// table that does not exist yet — Better Auth creates its own on first use.
const COUNTED: [label: string, table: string][] = [
  ["Notes indexed", "notes"],
  ["Attachments indexed", "attachments"],
  ["Links", "links"],
  ["Sign-in sessions", "session"],
  ["OAuth clients", "oauthClient"],
  ["OAuth access tokens", "oauthAccessToken"],
  ["OAuth refresh tokens", "oauthRefreshToken"],
  ["Pending verifications", "verification"],
];

function sizeOf(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

export function databaseStats(): DatabaseStats {
  const d = db();
  const pageSize = d.pragma("page_size", { simple: true }) as number;
  const freePages = d.pragma("freelist_count", { simple: true }) as number;
  return {
    fileBytes: sizeOf(env.dbPath),
    walBytes: sizeOf(`${env.dbPath}-wal`),
    reclaimableBytes: pageSize * freePages,
    rows: COUNTED.map(([label, table]) => {
      try {
        const { n } = d.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number };
        return { label, count: n };
      } catch {
        return { label, count: null };
      }
    }),
  };
}

// ---- The sweep -------------------------------------------------------------

export interface SweepResult {
  accessTokens: number;
  refreshTokens: number;
  sessions: number;
  verifications: number;
}

/**
 * Delete auth rows whose expiry has passed. Nothing here can be presented
 * again: an expired token or session is refused on sight. Hygiene, not
 * capacity — these were measured in kilobytes.
 *
 * Order matters because of one foreign key: an access token's refreshId
 * cascades on delete. Expired access tokens go first, and a refresh token is
 * only removed once nothing live still points at it, so the sweep can never
 * take an unexpired access token with it.
 *
 * Dates are ISO strings in this schema, so they compare as text.
 */
export function sweepExpiredAuthRows(now: Date = new Date()): SweepResult {
  const d = db();
  const cutoff = now.toISOString();
  const run = (sql: string): number => {
    try {
      return d.prepare(sql).run(cutoff).changes;
    } catch {
      // A table Better Auth has not created yet.
      return 0;
    }
  };
  return d.transaction(() => ({
    accessTokens: run(`DELETE FROM "oauthAccessToken" WHERE expiresAt < ?`),
    refreshTokens: run(
      `DELETE FROM "oauthRefreshToken" WHERE expiresAt < ?
         AND id NOT IN (SELECT refreshId FROM "oauthAccessToken" WHERE refreshId IS NOT NULL)`,
    ),
    sessions: run(`DELETE FROM "session" WHERE expiresAt < ?`),
    verifications: run(`DELETE FROM "verification" WHERE expiresAt < ?`),
  }))();
}

export const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

function sweepAndLog() {
  try {
    const r = sweepExpiredAuthRows();
    const total = r.accessTokens + r.refreshTokens + r.sessions + r.verifications;
    if (total > 0) audit("database.sweep", { ...r });
  } catch (e) {
    console.error("[maintenance] expired-row sweep failed:", e);
  }
}

/**
 * Sweep once now and daily after, from the first request — the same hook that
 * starts the indexer. Unref'd, so it never holds the process open.
 */
export function ensureMaintenanceScheduled(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(sweepAndLog, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
  // After the request that triggered this, not inside it.
  setImmediate(sweepAndLog);
}

// ---- Compaction ------------------------------------------------------------

export interface CompactResult {
  beforeBytes: number;
  afterBytes: number;
}

/**
 * VACUUM: rewrite the database into a fresh file, returning free pages to the
 * filesystem. Operator-triggered only.
 *
 * It needs roughly the database's own size in free space while it runs, so it
 * is refused unless doing that would still leave the critical threshold free —
 * otherwise the operation meant to reclaim space is the one that fills the
 * volume. Also refused during an index rebuild, which is rewriting the same
 * tables.
 *
 * Synchronous, and it holds the database while it works: a few hundred
 * milliseconds for the ~15 MB a 2,600-note vault produces. That is acceptable
 * for a button pressed on purpose and is why there is no timer.
 */
export function compactDatabase(): CompactResult {
  if (indexerStatus().rebuilding) {
    throw new PublicError("The index is rebuilding. Compact the database once it has finished.");
  }
  const beforeBytes = sizeOf(env.dbPath) + sizeOf(`${env.dbPath}-wal`);
  const fsNow = headroom();
  const { criticalBytes } = diskThresholds();
  if (fsNow && fsNow.availableBytes - beforeBytes < criticalBytes) {
    throw new PublicError(
      `Not enough free space to compact safely: it needs about ${thresholdLabel(beforeBytes)} ` +
        `while it runs and must still leave ${thresholdLabel(criticalBytes)} free. Grow the volume first.`,
    );
  }
  const d = db();
  d.exec("VACUUM");
  // VACUUM in WAL mode writes through the log; fold it back and truncate it so
  // the space shows up on disk rather than in a -wal file.
  d.pragma("wal_checkpoint(TRUNCATE)");
  const afterBytes = sizeOf(env.dbPath) + sizeOf(`${env.dbPath}-wal`);
  audit("database.compact", { beforeBytes, afterBytes });
  return { beforeBytes, afterBytes };
}
