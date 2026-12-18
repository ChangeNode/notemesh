import fs from "node:fs";
import path from "node:path";
import { env } from "../env";
import { getSetting, setSetting, deleteSetting } from "../db";
import { encryptSecret, decryptSecret } from "../crypto";

// rclone's configuration: which remote, and the credentials to reach it.
//
// The whole rclone.conf is stored AES-256-GCM encrypted in settings, like the
// git token and the Obsidian password, because the Security tab promises that
// credentials are encrypted at rest. rclone, though, reads its config from a
// file and rewrites that file when it refreshes an OAuth token (Dropbox and
// OneDrive tokens last hours). So the file on the volume is authoritative
// while rclone runs: it is written out, mode 0600, before each run, and read
// back after, and a token rclone refreshed is encrypted back into settings.
// Every run goes through runRclone, which does both.

/** The section name the form writes; a pasted config keeps its own names. */
export const FORM_REMOTE_NAME = "notemesh";

export function rcloneDir(): string {
  return path.join(env.dataDir, "rclone");
}
export function rcloneConfPath(): string {
  return path.join(rcloneDir(), "rclone.conf");
}
/** Where setup tries a config before it is saved, apart from the one a running sync uses. */
export function rcloneProbeConfPath(): string {
  return path.join(rcloneDir(), "probe.conf");
}
/**
 * bisync's listings, which it compares against on every run. On the volume:
 * rclone's default is ~/.cache, which a redeploy wipes, and losing the
 * listings forces a --resync.
 */
export function rcloneWorkdir(): string {
  return path.join(rcloneDir(), "bisync");
}
export function rcloneFiltersPath(): string {
  return path.join(rcloneDir(), "filters.txt");
}

/**
 * What bisync leaves alone. Obsidian's per-device window layout and cache
 * change on every click and mean nothing on another machine; the rest of
 * .obsidian (daily-notes.json and the like) syncs, because daily_note reads
 * it. Changing this list changes the filters file's hash, which bisync
 * answers by demanding --resync; ensureFilters() marks one as due when it
 * rewrites the file.
 */
export const BISYNC_FILTERS = [
  "- .obsidian/workspace*.json",
  "- .obsidian/cache/**",
  "- .trash/**",
  "- .DS_Store",
  "- .git/**",
  "- *.partial",
].join("\n") + "\n";

export interface RcloneSettings {
  /** "name:path", as rclone takes it. */
  remote: string;
}

export function rcloneSettings(): RcloneSettings | null {
  const remote = getSetting("rclone_remote");
  if (!remote || !getSetting("rclone_conf")) return null;
  return { remote };
}

export function storeRcloneConfig(conf: string, remote: string) {
  setSetting("rclone_conf", encryptSecret(conf));
  setSetting("rclone_remote", remote);
}

export function clearRcloneConfig() {
  deleteSetting("rclone_conf");
  deleteSetting("rclone_remote");
}

/** The stored config in plaintext. Throws if ENCRYPTION_KEY has changed since it was stored. */
export function storedRcloneConfig(): string | null {
  const enc = getSetting("rclone_conf");
  return enc ? decryptSecret(enc) : null;
}

function ensureDir() {
  fs.mkdirSync(rcloneDir(), { recursive: true, mode: 0o700 });
  fs.mkdirSync(rcloneWorkdir(), { recursive: true, mode: 0o700 });
}

/** Write the filters file; true when it changed, which bisync will want a --resync for. */
export function ensureFilters(): boolean {
  ensureDir();
  const p = rcloneFiltersPath();
  const current = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  if (current === BISYNC_FILTERS) return false;
  fs.writeFileSync(p, BISYNC_FILTERS, { mode: 0o600 });
  return current !== null;
}

/** Write the stored config to the volume for rclone to read. Returns what was written. */
export function materializeConfig(conf = storedRcloneConfig(), p = rcloneConfPath()): string | null {
  if (conf === null) return null;
  ensureDir();
  const current = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  if (current !== conf) fs.writeFileSync(p, conf, { mode: 0o600 });
  fs.chmodSync(p, 0o600);
  return conf;
}

/**
 * After a run: if rclone rewrote the file — a refreshed OAuth token — store
 * the new text encrypted, so a redeploy that loses nothing else does not lose
 * the token either.
 */
export function captureConfig(written: string | null): boolean {
  if (written === null) return false;
  const p = rcloneConfPath();
  if (!fs.existsSync(p)) return false;
  const now = fs.readFileSync(p, "utf8");
  if (now === written || now.trim() === "") return false;
  setSetting("rclone_conf", encryptSecret(now));
  return true;
}

// ---- Parsing and checking a config ----

export type ConfSections = Map<string, Map<string, string>>;

/** rclone.conf is INI: [name] sections of `key = value`, with # and ; comments. */
export function parseConf(text: string): ConfSections {
  const out: ConfSections = new Map();
  let current: Map<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) {
      current = new Map();
      out.set(sec[1].trim(), current);
      continue;
    }
    const kv = /^([^=]+?)\s*=\s*(.*)$/.exec(line);
    if (kv && current) current.set(kv[1].trim(), kv[2]);
  }
  return out;
}

const SECRET_KEY = /pass|secret|token|key|session|auth|credential/i;

/** Every value in the config that could be a credential, for redacting rclone's output. */
export function confSecrets(text: string | null): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const sec of parseConf(text).values()) {
    for (const [k, v] of sec) {
      if (!SECRET_KEY.test(k) || v.length < 6) continue;
      out.push(v);
      // A token is JSON; its access and refresh tokens can appear on their own.
      for (const m of v.matchAll(/"(?:access_token|refresh_token)"\s*:\s*"([^"]{6,})"/g)) out.push(m[1]);
    }
  }
  return out;
}

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 6) out = out.split(s).join("«redacted»");
  return out;
}

const REMOTE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/;
/**
 * Options that make rclone run a program: sftp's `ssh`, and the `*_command`
 * family (webdav's bearer_token_command and the like). A config pasted from a
 * guide should not be able to run code on the server.
 */
const RUNS_A_COMMAND = /^(?:ssh|.*_command)$/i;

/** A pasted config rclone would need a password to read. */
export function isEncryptedConf(text: string): boolean {
  return /RCLONE_ENCRYPT_V\d+:/.test(text);
}

/**
 * Refuse a remote that reaches this server's own disk.
 *
 * rclone's `local` backend, or an `alias` to a bare path, would make "the
 * remote" a directory on the volume — the database, the stored config, the
 * vault itself. Followed through wrappers (crypt, alias, union, chunker),
 * which name the remote they wrap in `remote` or `upstreams`. OB_ALLOW_LOCAL_RCLONE
 * exists for this project's own tests, as OB_ALLOW_LOCAL_GIT does for git.
 */
export function checkRemote(conf: ConfSections, name: string): string | null {
  if (!REMOTE_NAME.test(name)) return `"${name}" is not a valid rclone remote name.`;
  if (!conf.has(name)) {
    const names = [...conf.keys()];
    return names.length
      ? `The config has no remote named "${name}". It has: ${names.join(", ")}.`
      : "The config has no remotes in it. Paste the whole rclone.conf, [name] lines included.";
  }
  if (process.env.OB_ALLOW_LOCAL_RCLONE === "1") return null;
  const seen = new Set<string>();
  const walk = (n: string): string | null => {
    if (seen.has(n)) return null;
    seen.add(n);
    const sec = conf.get(n);
    if (!sec) return null;
    const type = sec.get("type");
    if (!type) return `Remote "${n}" has no type.`;
    for (const k of sec.keys()) {
      if (RUNS_A_COMMAND.test(k)) return `Remote "${n}" sets "${k}", which runs a program; that is not allowed here.`;
    }
    if (type === "local") return `Remote "${n}" is a local folder on this server, not a cloud remote.`;
    const targets = [sec.get("remote"), ...(sec.get("upstreams")?.split(/\s+/) ?? [])].filter(Boolean) as string[];
    for (const t of targets) {
      const colon = t.indexOf(":");
      // A bare path, or a ":local:" on-the-fly remote, is this server's disk.
      if (colon <= 0 || t.startsWith(":local")) return `Remote "${n}" points at a folder on this server (${t}).`;
      const inner = walk(t.slice(0, colon).replace(/^:/, ""));
      if (inner) return inner;
    }
    return null;
  };
  return walk(name);
}

/**
 * "name:path", without a trailing slash. A leading one is kept: on SFTP,
 * "/srv/vault" is absolute and "srv/vault" is under the login's home.
 */
export function remoteSpec(name: string, folder: string): string {
  const clean = folder.trim().replace(/(.)\/+$/, "$1");
  return `${name}:${clean}`;
}

// ---- The form ----

export type FormProvider = "s3" | "b2" | "webdav" | "sftp";

export interface FormFields {
  provider: FormProvider;
  /** s3: the S3 provider name rclone knows (AWS, Cloudflare, Wasabi, Minio, Other…). */
  s3Provider?: string;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** b2 */
  account?: string;
  key?: string;
  /** webdav */
  url?: string;
  vendor?: string;
  /** webdav, sftp */
  user?: string;
  /** Already obscured with `rclone obscure`; see obscure() in rclone-exec.ts. */
  obscuredPass?: string;
  /** sftp */
  host?: string;
  port?: number;
}

const S3_PROVIDERS = new Set([
  "AWS", "Cloudflare", "Wasabi", "Minio", "DigitalOcean", "Scaleway", "IDrive", "Storj", "Linode", "Other",
]);
const WEBDAV_VENDORS = new Set(["other", "nextcloud", "owncloud", "sharepoint", "fastmail"]);

function value(v: string | undefined, what: string): string {
  const s = (v ?? "").trim();
  if (s === "") throw new Error(`${what} is required.`);
  // One line, no section break: a value is written verbatim into the INI.
  if (/[\r\n[\]]/.test(s)) throw new Error(`${what} must be a single line without brackets.`);
  return s;
}

/** The rclone.conf stanza for a key-based remote, built from the setup form. */
export function confFromForm(f: FormFields): string {
  const lines = [`[${FORM_REMOTE_NAME}]`];
  const add = (k: string, v: string) => lines.push(`${k} = ${v}`);
  switch (f.provider) {
    case "s3": {
      const provider = value(f.s3Provider, "Provider");
      if (!S3_PROVIDERS.has(provider)) throw new Error(`Unknown S3 provider "${provider}".`);
      add("type", "s3");
      add("provider", provider);
      add("access_key_id", value(f.accessKeyId, "Access key ID"));
      add("secret_access_key", value(f.secretAccessKey, "Secret access key"));
      if (f.region?.trim()) add("region", value(f.region, "Region"));
      if (provider !== "AWS" || f.endpoint?.trim()) add("endpoint", value(f.endpoint, "Endpoint"));
      break;
    }
    case "b2":
      add("type", "b2");
      add("account", value(f.account, "Application key ID"));
      add("key", value(f.key, "Application key"));
      break;
    case "webdav": {
      const url = value(f.url, "URL");
      if (!/^https:\/\//i.test(url)) throw new Error("The WebDAV URL must start with https://.");
      const vendor = (f.vendor ?? "other").trim() || "other";
      if (!WEBDAV_VENDORS.has(vendor)) throw new Error(`Unknown WebDAV vendor "${vendor}".`);
      add("type", "webdav");
      add("url", url);
      add("vendor", vendor);
      add("user", value(f.user, "Username"));
      add("pass", value(f.obscuredPass, "Password"));
      break;
    }
    case "sftp":
      add("type", "sftp");
      add("host", value(f.host, "Host"));
      add("user", value(f.user, "Username"));
      if (f.port !== undefined) {
        if (!Number.isInteger(f.port) || f.port < 1 || f.port > 65535) throw new Error("Port must be 1 to 65535.");
        add("port", String(f.port));
      }
      add("pass", value(f.obscuredPass, "Password"));
      break;
    default:
      throw new Error("Unknown provider.");
  }
  return lines.join("\n") + "\n";
}
