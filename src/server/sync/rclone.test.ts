import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFakeRclone } from "../../../tests/fixtures/fake-rclone";

// What the rclone backend does that the shared contract (conformance.test.ts)
// does not cover: the needs-resync lockout and its two ways out, the token a
// run refreshes being kept, redaction, and the config checks setup relies on.

let root: string;
const saved = { RCLONE_BIN: process.env.RCLONE_BIN, FAKE_RCLONE_MODE: process.env.FAKE_RCLONE_MODE };

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-rclone-")));
  process.env.DATA_DIR = path.join(root, "data");
  fs.mkdirSync(path.join(process.env.DATA_DIR, "vault"), { recursive: true });
  process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  process.env.RCLONE_BIN = writeFakeRclone(path.join(root, "bin"));
  process.env.FAKE_RCLONE_MODE = "ok";
  delete (globalThis as Record<string, unknown>).__notemeshRcloneBackend;
  vi.resetModules();
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(root, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

async function configure(conf = "[fake]\ntype = local\n", resync = true) {
  const remote = path.join(root, "remote");
  fs.mkdirSync(remote, { recursive: true });
  const { setSetting } = await import("../db");
  const { storeRcloneConfig } = await import("./rclone-config");
  setSetting("sync_backend", "rclone");
  storeRcloneConfig(conf, `fake:${remote}`);
  if (resync) setSetting("rclone_resync", "true");
  setSetting("vault_configured", "true");
  const { rcloneBackend } = await import("./rclone");
  return { backend: rcloneBackend(), remote };
}

/** Start the backend and let its first run finish: only a started backend reports a run's outcome in its state. */
async function started(backend: { start(): void; status(): { activity: { active: boolean } } }) {
  backend.start();
  await vi.waitFor(() => expect(backend.status().activity.active).toBe(false));
}

function argsLog(): string[] {
  const p = path.join(root, "bin", "bisync-args.log");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").trim().split("\n") : [];
}

describe("RcloneBackend", () => {
  it("runs the first sync with --resync, and later ones without", async () => {
    const { backend, remote } = await configure();
    fs.writeFileSync(path.join(remote, "From remote.md"), "x");
    expect((await backend.syncNow()).ok).toBe(true);
    expect(fs.existsSync(path.join(process.env.DATA_DIR!, "vault", "From remote.md"))).toBe(true);
    expect(backend.status().activity.downloaded).toBe(1);
    expect((await backend.syncNow()).ok).toBe(true);
    const runs = argsLog();
    expect(runs[0]).toContain("--resync");
    expect(runs[1]).not.toContain("--resync");
    const { getSetting } = await import("../db");
    expect(getSetting("rclone_resync")).toBeUndefined();
  });

  it("keeps bisync's state on the volume and passes the unattended flags", async () => {
    const { backend } = await configure();
    await backend.syncNow();
    const run = argsLog()[0];
    expect(run).toContain(`--workdir ${path.join(process.env.DATA_DIR!, "rclone", "bisync")}`);
    for (const flag of ["--resilient", "--recover", "--max-lock 2m", "--conflict-resolve newer", "--suffix-keep-extension"]) {
      expect(run).toContain(flag);
    }
  });

  it("locks out when bisync demands a resync, stops retrying, and recovers on request", async () => {
    const { backend } = await configure(undefined, false);
    await started(backend);
    expect(backend.status().state).toBe("needs-resync");
    const runs = argsLog().length;
    // Latched: a plain run is not attempted again.
    expect((await backend.syncNow()).ok).toBe(false);
    expect(argsLog()).toHaveLength(runs);

    const res = await backend.recover("resync");
    expect(res.ok).toBe(true);
    // The recovery run; start() may already have queued a normal one after it.
    expect(argsLog()[runs]).toContain("--resync");
    expect(backend.status().state).toBe("running");
    backend.stop();
    await vi.waitFor(() => expect(backend.status().activity.active).toBe(false));
  });

  it("stops at the deletion safety check, and applies the deletions only on --force", async () => {
    const { backend } = await configure();
    process.env.FAKE_RCLONE_MODE = "deletes";
    await started(backend);
    expect(backend.status().state).toBe("needs-resync");
    expect(backend.getLogs().some((l) => /more than half the files/.test(l.line))).toBe(true);
    const before = argsLog().length;
    const res = await backend.recover("force");
    expect(res.ok).toBe(true);
    expect(argsLog()[before]).toContain("--force");
    expect(backend.status().state).toBe("running");
    backend.stop();
    await vi.waitFor(() => expect(backend.status().activity.active).toBe(false));
  });

  it("stores a token rclone refreshed during a run, encrypted", async () => {
    const { backend } = await configure();
    process.env.FAKE_RCLONE_MODE = "refresh";
    await backend.syncNow();
    const { getSetting } = await import("../db");
    const { storedRcloneConfig } = await import("./rclone-config");
    expect(storedRcloneConfig()).toContain("# token refreshed");
    expect(getSetting("rclone_conf")).not.toContain("token refreshed");
    const file = path.join(process.env.DATA_DIR!, "rclone", "rclone.conf");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("redacts credentials from what it logs", async () => {
    const { backend } = await configure("[fake]\ntype = local\nsecret_access_key = SUPERSECRETVALUE\n");
    process.env.FAKE_RCLONE_MODE = "leak";
    await backend.syncNow();
    const text = backend.getLogs().map((l) => l.line).join("\n");
    expect(text).toContain("secret_access_key = «redacted»");
    expect(text).not.toContain("SUPERSECRETVALUE");
  });

  it("treats a config it cannot decrypt as needing new credentials", async () => {
    const { backend } = await configure();
    const { setSetting } = await import("../db");
    setSetting("rclone_conf", "not.a.valid.ciphertext");
    await started(backend);
    expect(backend.status().state).toBe("needs-reauth");
    backend.stop();
  });

  it("leaves a stopped backend stopped after a manual run, whatever the outcome", async () => {
    // The Status tab offers Manual Sync while stopped. A run that set the
    // state from its outcome showed "Running", with nothing scheduled (#76).
    const { backend } = await configure();
    expect((await backend.syncNow()).ok).toBe(true);
    expect(backend.status().state).toBe("stopped");
    process.env.FAKE_RCLONE_MODE = "deletes";
    await backend.syncNow();
    expect(backend.status().state).toBe("stopped");
    expect(backend.getLogs().some((l) => /more than half the files/.test(l.line))).toBe(true);
  });
});

describe("rclone config", () => {
  it("parses sections and refuses a remote that reaches this server's disk", async () => {
    const { parseConf, checkRemote } = await import("./rclone-config");
    const conf = parseConf(
      [
        "[box]",
        "type = dropbox",
        "token = {}",
        "[disk]",
        "type = local",
        "[wrapped]",
        "type = crypt",
        "remote = disk:/data",
        "[bare]",
        "type = alias",
        "remote = /data",
        "[safe]",
        "type = crypt",
        "remote = box:vault",
      ].join("\n"),
    );
    expect(checkRemote(conf, "box")).toBeNull();
    expect(checkRemote(conf, "safe")).toBeNull();
    expect(checkRemote(conf, "disk")).toMatch(/local folder on this server/);
    expect(checkRemote(conf, "wrapped")).toMatch(/"disk" is a local folder/);
    expect(checkRemote(conf, "bare")).toMatch(/points at a folder on this server/);
    expect(checkRemote(conf, "nope")).toMatch(/no remote named "nope". It has: box, disk/);
    const exec = parseConf("[s]\ntype = sftp\nhost = h\nssh = sh -c 'touch /tmp/x'\n[w]\ntype = webdav\nbearer_token_command = id\n");
    expect(checkRemote(exec, "s")).toMatch(/sets "ssh", which runs a program/);
    expect(checkRemote(exec, "w")).toMatch(/sets "bearer_token_command"/);
  });

  it("builds a stanza from the form, and refuses a value that would break the file", async () => {
    const { confFromForm } = await import("./rclone-config");
    expect(
      confFromForm({ provider: "s3", s3Provider: "Cloudflare", accessKeyId: "AK", secretAccessKey: "SK", endpoint: "https://x.r2.cloudflarestorage.com" }),
    ).toBe(
      "[notemesh]\ntype = s3\nprovider = Cloudflare\naccess_key_id = AK\nsecret_access_key = SK\nendpoint = https://x.r2.cloudflarestorage.com\n",
    );
    expect(confFromForm({ provider: "b2", account: "id", key: "k" })).toBe("[notemesh]\ntype = b2\naccount = id\nkey = k\n");
    expect(() => confFromForm({ provider: "b2", account: "id\n[evil]", key: "k" })).toThrow(/single line/);
    expect(() => confFromForm({ provider: "webdav", url: "http://x", user: "u", obscuredPass: "p" })).toThrow(/https/);
    expect(() => confFromForm({ provider: "s3", s3Provider: "AWS", accessKeyId: "", secretAccessKey: "x" })).toThrow(/Access key ID is required/);
  });

  it("recognises an encrypted config", async () => {
    const { isEncryptedConf } = await import("./rclone-config");
    expect(isEncryptedConf("# Encrypted rclone configuration File\n\nRCLONE_ENCRYPT_V0:\nabc")).toBe(true);
    expect(isEncryptedConf("[box]\ntype = dropbox\n")).toBe(false);
  });

  it("tries a config in a file of its own, leaving the live one and the stored one alone", async () => {
    await configure();
    const { runRclone } = await import("./rclone-exec");
    const { storedRcloneConfig, rcloneConfPath, rcloneProbeConfPath } = await import("./rclone-config");
    const live = storedRcloneConfig();
    fs.mkdirSync(path.dirname(rcloneConfPath()), { recursive: true });
    fs.writeFileSync(rcloneConfPath(), live!);
    await runRclone(["lsf", "x:"], { conf: "[candidate]\ntype = b2\n" });
    expect(fs.readFileSync(rcloneProbeConfPath(), "utf8")).toContain("[candidate]");
    expect(fs.readFileSync(rcloneConfPath(), "utf8")).toBe(live);
    expect(storedRcloneConfig()).toBe(live);
  });

  it("keeps an absolute path absolute", async () => {
    const { remoteSpec } = await import("./rclone-config");
    expect(remoteSpec("sftp", "/srv/vault/")).toBe("sftp:/srv/vault");
    expect(remoteSpec("r2", " bucket/Obsidian ")).toBe("r2:bucket/Obsidian");
    expect(remoteSpec("box", "")).toBe("box:");
  });

  it("obscures a password through stdin", async () => {
    const { obscure } = await import("./rclone-exec");
    expect(await obscure("hunter2")).toBe("obscured:hunter2");
  });
});

describe("bisync output", () => {
  it("counts transfers by direction and finds conflicts", async () => {
    const { countBisync } = await import("./rclone-exec");
    const out = [
      "INFO  : - Path1    Queue copy to Path2                 - remote:/a.md",
      "INFO  : - Path2    Queue copy to Path1                 - /vault/b.md",
      "INFO  : - Path2    Queue copy to Path1                 - /vault/c.md",
      "INFO  : - Path1    Queue delete                        - remote:/d.md",
      "NOTICE: - WARNING  New or changed in both paths        - Notes/e.md",
    ].join("\n");
    expect(countBisync(out)).toEqual({ downloaded: 2, uploaded: 1, deleted: 1, conflicts: ["Notes/e.md"] });
  });

  it("reads coloured log lines and path placeholders", async () => {
    const { countBisync } = await import("./rclone-exec");
    const out = [
      "INFO  : - \x1b[36mPath1\x1b[0m    \x1b[35mQueue copy to Path2\x1b[0m                 - \x1b[36m{path2/}a.md\x1b[0m",
      "NOTICE: - \x1b[33mWARNING\x1b[0m  \x1b[33mNew or changed in both paths\x1b[0m        - \x1b[36m{path1/}Notes/e.md\x1b[0m",
    ].join("\n");
    expect(countBisync(out)).toEqual({ downloaded: 0, uploaded: 1, deleted: 0, conflicts: ["Notes/e.md"] });
  });

  it("tells credential failures, lockouts and deletion aborts apart", async () => {
    const { looksLikeRcloneAuthFailure, looksLikeResyncRequired, looksLikeTooManyDeletes } = await import("./rclone-exec");
    expect(looksLikeRcloneAuthFailure("couldn't list files: 401 Unauthorized")).toBe(true);
    expect(looksLikeRcloneAuthFailure('oauth2: "invalid_grant" "refresh token is malformed"')).toBe(true);
    expect(looksLikeRcloneAuthFailure("InvalidAccessKeyId: The AWS Access Key Id you provided does not exist")).toBe(true);
    expect(looksLikeRcloneAuthFailure("connection reset by peer")).toBe(false);
    expect(looksLikeResyncRequired("Bisync aborted. Must run --resync to recover.")).toBe(true);
    expect(looksLikeTooManyDeletes("Safety abort: too many deletes (>50%, 3 of 4)")).toBe(true);
  });
});
