import os from "node:os";
import { execa } from "execa";
import { env } from "../env";
import {
  captureConfig,
  confSecrets,
  materializeConfig,
  rcloneConfPath,
  rcloneProbeConfPath,
  redact,
  storedRcloneConfig,
} from "./rclone-config";

// Every rclone invocation goes through here, as every git one goes through
// git-exec.ts: the config written out before and read back after (see
// rclone-config.ts), credentials kept off argv, output redacted, and nothing
// allowed to prompt — a prompt in a daemon hangs until the timeout.

export interface RcloneResult {
  ok: boolean;
  combined: string;
  code: number | null;
  /** The stored config could not be decrypted: ENCRYPTION_KEY has changed. */
  unreadable?: boolean;
}

/** The binary. RCLONE_BIN is for this project's tests, as OB_BIN is for the Obsidian client. */
function rcloneBin(): string {
  return process.env.RCLONE_BIN || "rclone";
}

/**
 * Run rclone. `conf` overrides the stored config (setup probes one before it
 * is saved); null runs with no config at all, for commands that need none.
 */
export async function runRclone(
  args: string[],
  opts: { timeoutMs?: number; conf?: string | null; input?: string } = {},
): Promise<RcloneResult> {
  let conf: string | null;
  try {
    conf = opts.conf !== undefined ? opts.conf : storedRcloneConfig();
  } catch {
    return {
      ok: false,
      code: null,
      unreadable: true,
      combined: "The stored rclone configuration cannot be decrypted; ENCRYPTION_KEY has changed since it was saved.",
    };
  }
  const secrets = confSecrets(conf);
  // A config passed in is one setup is trying before saving it. It goes to a
  // file of its own, so a sync running meanwhile neither reads it nor, on
  // reading its own file back, mistakes it for a refreshed token.
  const probing = opts.conf !== undefined && opts.conf !== null;
  let written: string | null = null;
  try {
    const confPath = conf === null ? os.devNull : probing ? rcloneProbeConfPath() : rcloneConfPath();
    if (conf !== null) materializeConfig(conf, confPath);
    if (!probing) written = conf;
    const res = await execa(rcloneBin(), [...args, "--config", confPath, "--ask-password=false"], {
      cwd: env.dataDir,
      env: {
        // Never read a config or a password from anywhere but the file above.
        RCLONE_CONFIG_PASS: "",
        RCLONE_PASSWORD_COMMAND: "",
      },
      input: opts.input,
      timeout: opts.timeoutMs ?? 120_000,
      reject: false,
      all: true,
    });
    return {
      ok: res.exitCode === 0,
      code: res.exitCode ?? null,
      combined: redact(String((res as { all?: unknown }).all ?? ""), secrets),
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, code: null, combined: redact(msg, secrets) };
  } finally {
    try {
      captureConfig(written);
    } catch {
      // A failed read-back leaves the previous token stored; the next run tries again.
    }
  }
}

/**
 * A password in the form rclone.conf stores it. Through stdin ("-"), never
 * argv, which any process on the machine can read. rclone's obscuring is
 * encoding, not encryption; the encryption is the settings table's.
 */
export async function obscure(password: string): Promise<string> {
  const res = await runRclone(["obscure", "-"], { conf: null, input: password, timeoutMs: 10_000 });
  const out = res.combined.trim().split("\n").pop() ?? "";
  if (!res.ok || out === "") throw new Error("rclone could not encode the password.");
  return out;
}

// ---- Classifying output ----

/** Credentials rejected or expired: retrying will not help until they are replaced. */
export function looksLikeRcloneAuthFailure(text: string): boolean {
  return /\b401\b|\b403\b|unauthori[sz]ed|invalid_grant|expired_access_token|token (?:has )?expired|couldn't fetch token|failed to (?:get|refresh) token|AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch|invalid (?:credentials|access key)|authentication failed|Unable to authenticate|ssh: handshake failed/i.test(
    text,
  );
}

/** bisync has locked itself out and will not run again until a --resync. */
export function looksLikeResyncRequired(text: string): boolean {
  return /Must run --resync|cannot find prior Path1 or Path2 listings|--resync (?:is )?required/i.test(text);
}

/** bisync refused to apply a large share of deletions. */
export function looksLikeTooManyDeletes(text: string): boolean {
  return /too many deletes|Safety abort/i.test(text);
}

export interface BisyncCounts {
  downloaded: number;
  uploaded: number;
  deleted: number;
  /** Paths changed on both sides since the last run. */
  conflicts: string[];
}

// Newer rclone can colour bisync's log lines with ANSI escapes and write a
// path as "{path2/}Notes/a.md". Both are removed before matching.
// eslint-disable-next-line no-control-regex -- ESC is what the pattern exists to remove
const ANSI = /\x1b\[[0-9;]*m/g;
const PATH_PLACEHOLDER = /^\{path[12]\/\}/;

/**
 * What a bisync run did, from its -v log. Path1 is the vault here and Path2
 * the remote, so a copy to Path1 is a download and a copy to Path2 an upload.
 */
export function countBisync(output: string): BisyncCounts {
  const out: BisyncCounts = { downloaded: 0, uploaded: 0, deleted: 0, conflicts: [] };
  for (const raw of output.split("\n")) {
    const line = raw.replace(ANSI, "");
    if (/Queue copy to Path1\b/.test(line)) out.downloaded++;
    else if (/Queue copy to Path2\b/.test(line)) out.uploaded++;
    else if (/Queue delete\b/.test(line)) out.deleted++;
    const c = /New or changed in both paths\s+-\s+(.+?)\s*$/.exec(line);
    if (c) out.conflicts.push(c[1].replace(PATH_PLACEHOLDER, ""));
  }
  return out;
}
