import fs from "node:fs";
import { env } from "../env";
import { getSetting, setSetting, deleteSetting } from "../db";
import { fenceInline } from "../mcp/boundary";
import { postNotice } from "../notices";
import { rcloneSettings, rcloneWorkdir, rcloneFiltersPath, ensureFilters } from "./rclone-config";
import {
  runRclone,
  looksLikeRcloneAuthFailure,
  looksLikeResyncRequired,
  looksLikeTooManyDeletes,
  countBisync,
} from "./rclone-exec";
import { LogRing, type ConflictRecord, type LogLine, type SyncBackend, type SyncState, type SyncStatus } from "./types";

// Vault sync through rclone bisync: the vault directory is Path1, the remote
// (Dropbox, OneDrive, S3, B2, WebDAV, SFTP…) is Path2.
//
// Shaped like GitBackend — a poll timer, a debounced publish after a tool
// writes, one serialized cycle — because the contract is the same. What is
// different is bisync itself. It is stateful: it compares each run against
// listings from the last, and some failures leave it refusing to run until a
// --resync rebuilds them. That is the needs-resync state: neither backoff
// (retrying changes nothing) nor needs-reauth (the credentials are fine).
// Run with --resilient and --recover, most interruptions heal on their own,
// so it should be rare; when it happens the Status tab says so and offers the
// resync.
//
// Conflicts — the same file changed on both sides between runs — are settled
// by bisync: the newer version keeps the name and the other is renamed beside
// it with a numbered suffix before its extension (Note.conflict1.md), on both
// sides. Nothing is lost, and as with git, a conflict is information, not a
// state.

const DEFAULT_DEBOUNCE_SECONDS = 10;
const DEFAULT_PULL_SECONDS = 60;
const MIN_MAX_WAIT_MS = 60_000;
const MAX_RECENT_CONFLICTS = 20;
// The first run copies the whole vault; later ones are listings plus changes.
const FIRST_RUN_TIMEOUT_MS = 60 * 60_000;
const RUN_TIMEOUT_MS = 15 * 60_000;

function seconds(key: string, fallback: number): number {
  const n = Number(getSetting(key));
  return (Number.isFinite(n) && n > 0 ? n : fallback) * 1000;
}

/** A --resync is due on the next run: the first one, or after a recovery. */
export function resyncDue(): boolean {
  return getSetting("rclone_resync") === "true";
}
export function markResyncDue() {
  setSetting("rclone_resync", "true");
}

/** The flags every bisync run carries. Exported so a test can check them against rclone's own. */
export function bisyncArgs(remote: string, opts: { resync?: boolean; force?: boolean } = {}): string[] {
  return [
    "bisync",
    env.vaultDir,
    remote,
    "--workdir",
    rcloneWorkdir(),
    "--filters-file",
    rcloneFiltersPath(),
    // Heal from interruptions instead of locking out; rclone's own
    // recommendation for an unattended bisync.
    "--resilient",
    "--recover",
    "--max-lock",
    "2m",
    // A file changed on both sides: keep both, the newer under its name.
    "--conflict-resolve",
    "newer",
    "--conflict-loser",
    "num",
    "--conflict-suffix",
    "conflict",
    "--suffix-keep-extension",
    "-v",
    ...(opts.resync ? ["--resync"] : []),
    ...(opts.force ? ["--force"] : []),
  ];
}

/** The one-shot notice for a conflict bisync settled. The path came from the vault, so it travels fenced. */
export function rcloneConflictNotice(notePath: string): string {
  return (
    `a sync conflict on ${fenceInline(notePath)} was resolved by keeping the newer version under its name and ` +
    "the other beside it as a numbered conflict copy (name.conflict1.md). Ask the user how they would like the two merged."
  );
}

class RcloneBackend implements SyncBackend {
  readonly kind = "rclone" as const;

  private _state: SyncState = "stopped";
  stateSince: number | null = null;
  get state(): SyncState {
    return this._state;
  }
  set state(next: SyncState) {
    if (next !== this._state) this.stateSince = Date.now();
    this._state = next;
  }
  /** A run's outcome. As in the git backend: only start takes it out of "stopped". */
  private settle(next: SyncState) {
    if (this._state !== "stopped") this.state = next;
  }
  startedAt: number | null = null;
  lastActivityAt: number | null = null;
  restartCount = 0;
  conflicts: ConflictRecord[] = [];

  private ring = new LogRing();
  private pullTimer: ReturnType<typeof setInterval> | null = null;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private pushDeadline: number | null = null;
  private busy = false;
  private counts = { downloaded: 0, uploaded: 0, deleted: 0, startedAt: null as number | null, lastEventAt: null as number | null };

  private log(line: string, level?: "error" | "warn") {
    this.ring.push(line, level);
    this.lastActivityAt = Date.now();
  }

  getLogs(): LogLine[] {
    return this.ring.all();
  }

  note(line: string, level?: "error" | "warn") {
    this.ring.push(line, level);
  }

  start() {
    if (this.pullTimer) return;
    const cfg = rcloneSettings();
    if (!cfg) {
      this.log("[rclone] no remote configured", "error");
      return;
    }
    this.state = "running";
    this.startedAt = Date.now();
    this.log(`[rclone] syncing with ${cfg.remote}`);
    void this.cycle("startup");
    this.pullTimer = setInterval(() => void this.cycle("poll"), seconds("rclone_pull_seconds", DEFAULT_PULL_SECONDS));
  }

  stop() {
    if (this.pullTimer) clearInterval(this.pullTimer);
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pullTimer = null;
    this.pushTimer = null;
    this.pushDeadline = null;
    this.state = "stopped";
    this.log("[rclone] stopped");
  }

  resetAndStart() {
    this.restartCount = 0;
    if (this.state === "needs-reauth" || this.state === "backoff" || this.state === "needs-resync") this.state = "stopped";
    this.stop();
    this.start();
  }

  notifyLocalChange(_change: { tool: string; path: string }) {
    // Stopped means no rclone runs; the next start's first run picks the write up.
    if (this.state === "stopped") return;
    const now = Date.now();
    const debounce = seconds("rclone_debounce_seconds", DEFAULT_DEBOUNCE_SECONDS);
    const maxWait = Math.max(MIN_MAX_WAIT_MS, debounce * 6);
    if (this.pushDeadline === null) this.pushDeadline = now + maxWait;
    if (this.pushTimer) clearTimeout(this.pushTimer);
    const delay = Math.min(debounce, Math.max(0, this.pushDeadline - now));
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      this.pushDeadline = null;
      void this.cycle("write");
    }, delay);
  }

  async syncNow(): Promise<{ ok: boolean; output: string }> {
    const before = this.ring.all().length;
    const ok = await this.cycle("manual");
    return { ok, output: this.tail(before) };
  }

  /**
   * Leave needs-resync: run once with --resync, which copies each side to the
   * other and deletes nothing — so a file deleted on one side since the last
   * good run comes back — or with --force, which applies a large deletion the
   * safety check stopped.
   */
  async recover(mode: "resync" | "force"): Promise<{ ok: boolean; output: string }> {
    const before = this.ring.all().length;
    if (mode === "resync") markResyncDue();
    const ok = await this.cycle(mode === "force" ? "force" : "resync", { force: mode === "force" });
    if (ok && !this.pullTimer) this.start();
    return { ok, output: this.tail(before) };
  }

  private tail(before: number): string {
    return this.ring
      .all()
      .slice(before)
      .map((l) => l.line)
      .slice(-5)
      .join("\n");
  }

  status(): SyncStatus {
    return {
      kind: this.kind,
      state: this.state,
      stateSince: this.stateSince,
      startedAt: this.startedAt,
      lastActivityAt: this.lastActivityAt,
      restartCount: this.restartCount,
      activity: { ...this.counts, active: this.busy },
      conflicts: this.conflicts.length ? [...this.conflicts] : undefined,
    };
  }

  private async cycle(reason: string, opts: { force?: boolean } = {}): Promise<boolean> {
    if (this.busy) return true;
    const cfg = rcloneSettings();
    if (!cfg) return false;
    // Locked out: another plain run would fail the same way and fill the log.
    if (this.state === "needs-resync" && !resyncDue() && !opts.force) {
      return false;
    }
    this.busy = true;
    try {
      if (ensureFilters()) markResyncDue();
      fs.mkdirSync(env.vaultDir, { recursive: true });
      const resync = resyncDue();
      const res = await runRclone(bisyncArgs(cfg.remote, { resync, force: opts.force }), {
        timeoutMs: resync ? FIRST_RUN_TIMEOUT_MS : RUN_TIMEOUT_MS,
      });
      for (const line of res.combined.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) this.ring.push(`[rclone] ${trimmed}`);
      }
      if (res.ok) {
        if (resync) deleteSetting("rclone_resync");
        this.record(res.combined);
        this.settle("running");
        if (resync || opts.force) this.log(`[rclone] ${resync ? "resync" : "forced run"} complete; syncing normally`);
        return true;
      }
      if (res.unreadable) {
        this.settle("needs-reauth");
        this.log(`[rclone] ${res.combined} Enter the remote again in Setup.`, "error");
      } else if (looksLikeRcloneAuthFailure(res.combined)) {
        this.settle("needs-reauth");
        this.log("[rclone] the remote rejected its credentials; update them in Setup", "error");
      } else if (looksLikeTooManyDeletes(res.combined)) {
        this.settle("needs-resync");
        this.log(
          "[rclone] stopped: more than half the files would be deleted on one side, which is how a lost " +
            "connection or a renamed top folder looks. Choose on the Status tab whether to apply the deletions " +
            "or resync.",
          "error",
        );
      } else if (looksLikeResyncRequired(res.combined)) {
        this.settle("needs-resync");
        this.log("[rclone] bisync needs a resync before it will run again; see the Status tab", "error");
      } else {
        this.settle("backoff");
        this.restartCount += 1;
        this.log(`[rclone] ${reason} run failed (exit ${res.code ?? "?"})`, "error");
      }
      return false;
    } catch (e: unknown) {
      this.log(`[rclone] ${reason} run failed: ${e instanceof Error ? e.message : String(e)}`, "error");
      this.settle("backoff");
      return false;
    } finally {
      this.busy = false;
    }
  }

  private record(output: string) {
    const c = countBisync(output);
    if (c.downloaded || c.uploaded || c.deleted) {
      this.counts.downloaded += c.downloaded;
      this.counts.uploaded += c.uploaded;
      this.counts.deleted += c.deleted;
      this.counts.lastEventAt = Date.now();
      this.lastActivityAt = Date.now();
    }
    if (c.conflicts.length) {
      this.conflicts.push({ at: Date.now(), paths: c.conflicts });
      if (this.conflicts.length > MAX_RECENT_CONFLICTS) {
        this.conflicts.splice(0, this.conflicts.length - MAX_RECENT_CONFLICTS);
      }
      for (const p of c.conflicts) postNotice(rcloneConflictNotice(p));
      this.log(`[rclone] ${c.conflicts.length} conflict${c.conflicts.length === 1 ? "" : "s"} kept as copies`, "warn");
    }
  }
}

const globalKey = "__notemeshRcloneBackend";

export function rcloneBackend(): RcloneBackend {
  const g = globalThis as Record<string, unknown>;
  if (!g[globalKey]) g[globalKey] = new RcloneBackend();
  const inst = g[globalKey] as RcloneBackend;
  if (Object.getPrototypeOf(inst) !== RcloneBackend.prototype) Object.setPrototypeOf(inst, RcloneBackend.prototype);
  return inst;
}
