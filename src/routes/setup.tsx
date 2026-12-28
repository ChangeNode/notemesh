import {
    createSignal,
    createResource,
    createEffect,
    onMount,
    onCleanup,
    Show,
    For,
    Match,
    Switch,
} from "solid-js";
import {useNavigate} from "@solidjs/router";
import {authClient} from "~/lib/auth-client";
import {RepoFooter} from "~/components/AdminShell";
import {api} from "~/lib/api";
// Type-only: erased at compile time, so no server module reaches the browser.
import type {SetupStage, BackendChoice} from "~/server/setup";

// Claim, choose, configure, then set the timezone. The Obsidian path splits
// "configure" into login + vault picker, so it runs one step longer than git.
// Before a backend is chosen the longer path is assumed, which is why the total
// can tick down rather than up.
function stepsFor(backend: BackendChoice | null): SetupStage[] {
    if (backend === "git" || backend === "rclone") return ["admin", "backend", backend, "timezone", "notifications"];
    return ["admin", "backend", "obsidian-login", "vault", "timezone", "notifications"];
}

/** Where the original of the vault lives, for the finish screen. */
function originName(backend: BackendChoice | null | undefined): string {
    if (backend === "git") return "your git repository";
    if (backend === "rclone") return "your cloud storage";
    return "Obsidian Sync";
}

export default function Setup() {
    const [progress, {refetch}] = createResource(() => api.getSetupProgress());
    const navigate = useNavigate();

    const stage = () => progress()?.stage;
    const steps = () => stepsFor(progress()?.backend ?? null);
    const stepNumber = () => steps().indexOf(stage()!) + 1;

    return (
        <main class="container">
            <hgroup>
                <h2>Set up NoteMesh</h2>
                <Show when={stage() && stage() !== "done"}>
                    <p class="muted">
                        Step {stepNumber()} of {steps().length}
                    </p>
                </Show>
            </hgroup>
            <Show when={stage() && stage() !== "done"}>
                <progress value={stepNumber() - 1} max={steps().length}/>
            </Show>
            <Show when={stage()} keyed>
                {(s) => (
                    <Switch>
                        <Match when={s === "admin"}>
                            <AdminStep onDone={refetch}/>
                        </Match>
                        <Match when={s === "backend"}>
                            <BackendStep onDone={refetch}/>
                        </Match>
                        <Match when={s === "git"}>
                            <GitStep onDone={refetch}/>
                        </Match>
                        <Match when={s === "rclone"}>
                            <RcloneStep onDone={refetch}/>
                        </Match>
                        <Match when={s === "obsidian-login"}>
                            <ObsidianStep onDone={refetch}/>
                        </Match>
                        <Match when={s === "vault"}>
                            <VaultStep onDone={refetch}/>
                        </Match>
                        <Match when={s === "timezone"}>
                            <TimezoneStep onDone={refetch}/>
                        </Match>
                        <Match when={s === "notifications"}>
                            <NotificationsStep onDone={refetch}/>
                        </Match>
                        <Match when={s === "done"}>
                            <article>
                                <header>
                                    <strong>Setup complete</strong>
                                </header>
                                <p>Your vault is syncing and the MCP endpoint is live.</p>
                                <button onClick={() => navigate("/")}>Go to Dashboard</button>
                            </article>

                            {/* Last thing on the way out, because it is the one piece of
                  upkeep that lives outside this app and nothing here can do for
                  the operator. Led with what happens if the disk is lost —
                  which is much less than people assume — so the ask reads as
                  ordinary housekeeping rather than a warning about their
                  notes. */}
                            <article>
                                <header>
                                    <strong>One last thing: watch the disk</strong>
                                </header>
                                <p class="muted">
                                    This server's disk is a <b>copy</b>, not the original. Your notes live in{" "}
                                    {originName(progress()?.backend)}, and
                                    everything here — the vault, the search index, the settings — is rebuilt from
                                    there. If the volume were wiped tomorrow you would redeploy, run this wizard
                                    again, and wait for the sync to finish. Nothing is lost that isn't already
                                    somewhere else.
                                </p>
                                <p class="muted">
                                    What a full disk does cost you is <i>service</i>: writes start failing and sync
                                    stops, until you notice. So it is worth being told before that happens.
                                </p>
                                <p>
                                    <b>Set a disk alert.</b> In Railway: your project →{" "}
                                    <b>Observability</b> → the disk usage widget → the <b>⋮</b> menu →{" "}
                                    <b>Add monitor</b>, and pick a threshold around 80%. Railway can notify you by
                                    email, in-app, or webhook. Monitors need a <b>Pro</b> plan.
                                </p>
                                <p class="muted">
                                    On Hobby there are no monitors, so size the volume generously instead — two to
                                    three times your vault. Volumes can be grown later with no downtime, but they{" "}
                                    <b>cannot be shrunk</b>, and Hobby caps at 5&nbsp;GB.
                                </p>
                            </article>

                        </Match>
                    </Switch>
                )}
            </Show>
            <RepoFooter/>
        </main>
    );
}

/**
 * Its own step, deliberately, and one that cannot be walked past.
 *
 * This is the single thing the server cannot do for its operator later: it has
 * no mail transport, makes no outbound calls and does not check for updates, so
 * if a security fix ships there is no channel to tell them. As a card under a
 * "Go to Dashboard" button that got scrolled past. As a step with a checkbox it
 * gets read.
 *
 * The acknowledgement records only that the screen was seen. Subscribing
 * happens on another site and this server has no way to observe it — a setting
 * claiming otherwise would be recording something we do not know.
 */
function NotificationsStep(props: { onDone: () => void }) {
    const [understood, setUnderstood] = createSignal(false);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal<string | null>(null);

    return (
        <article>
            <header>
                <strong>Security and Update Notifications</strong>
            </header>
            <p class="muted">
                This server has no way to push a notification to you. It sends no mail, reports nothing
                back, and does not check for updates — so if a security fix ships, nothing here will tell
                you.
            </p>
            {/* An anchor wearing Pico's button role rather than a <button> that calls
          window.open: it is a navigation, so it should keep a link's behaviour —
          middle-click, open in a new tab, copy the address — and it cannot be
          eaten by a popup blocker. */}
            <p>
                <a
                    href="https://changenode.com/notemesh-thanks/"
                    target="_blank"
                    rel="noopener noreferrer"
                    role="button"
                >
                    Sign Up for Update Notifications
                </a>
            </p>
            <p class="muted">
                You will get emails when there is a new update, security fixes, etc.
            </p>
            <label>
                <input
                    type="checkbox"
                    checked={understood()}
                    onChange={(e) => setUnderstood(e.currentTarget.checked)}
                />
                Got it - Sign up for emails to get notifications
            </label>
            <Show when={error()}>
                <p class="error">{error()}</p>
            </Show>
            <button
                disabled={!understood() || busy()}
                aria-busy={busy()}
                onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                        await api.acknowledgeNotifications();
                        props.onDone();
                    } catch (e) {
                        setError(String((e as { message?: string })?.message ?? e));
                    } finally {
                        setBusy(false);
                    }
                }}
            >
                {busy() ? "Saving…" : "Continue"}
            </button>
        </article>
    );
}

function formatCountdown(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    if (m <= 0) return `${s}s`;
    return `${m}m ${String(s).padStart(2, "0")}s`;
}

function AdminStep(props: { onDone: () => void }) {
    const [claim] = createResource(() => api.getClaimState());
    const [email, setEmail] = createSignal("");
    const [password, setPassword] = createSignal("");
    const [confirm, setConfirm] = createSignal("");
    const [error, setError] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);

    // Count the window down locally from the server's figure so the page turns
    // itself over to the lockdown notice at zero, rather than letting someone
    // fill in a form that the server will refuse.
    //
    // Derived from a plain elapsed counter rather than seeded into a signal by an
    // effect: effects don't run during SSR, so a seeded signal would still be at
    // its initial value when the server renders and every fresh instance would
    // render as locked down.
    const [elapsed, setElapsed] = createSignal(0);
    onMount(() => {
        const timer = setInterval(() => setElapsed((e) => e + 1), 1_000);
        onCleanup(() => clearInterval(timer));
    });

    const left = () => Math.max(0, (claim()?.secondsLeft ?? 0) - elapsed());
    const open = () => Boolean(claim()?.claimable) && left() > 0;

    async function submit(e: Event) {
        e.preventDefault();
        setError(null);
        if (password() !== confirm()) {
            setError("Passwords don't match.");
            return;
        }
        setBusy(true);
        const {error} = await authClient.signUp.email({
            email: email(),
            password: password(),
            name: "Admin",
        });
        setBusy(false);
        if (error) {
            setError(error.message ?? "Could not create the admin account.");
            return;
        }
        props.onDone();
    }

    return (
        <Show when={claim()} keyed>
            {(c) => (
                <Show
                    when={!c.originMismatch}
                    fallback={
                        <article>
                            <header>
                                <strong>This server needs a restart before you can claim it</strong>
                            </header>
                            <p>
                                It started before it had a public domain, so it is still configured as{" "}
                                <code>{c.originMismatch!.configured}</code> even though you reached it at{" "}
                                <code>{c.originMismatch!.reachedAt}</code>. Creating an account now fails with{" "}
                                <b>“Invalid origin”</b>, because sign-in only accepts the address the server
                                thinks it has.
                            </p>
                            <p class="muted">
                                <b>On Railway:</b> your service → <b>Deployments</b> → <b>Restart</b>. It will pick
                                the domain up on the next boot. If it still shows this afterwards, set a{" "}
                                <code>BASE_URL</code> variable
                                to <code>https://{c.originMismatch!.reachedAt}</code>{" "}
                                and redeploy.
                            </p>
                            <p class="muted">
                                Nothing is lost by restarting, and the {c.windowMinutes}-minute claim window
                                restarts with the server.
                            </p>
                        </article>
                    }
                >
                    <Show
                        when={open()}
                        fallback={
                            <article>
                                <header>
                                    <strong>Locked down</strong>
                                </header>
                                <p>
                                    This server wasn't claimed within {c.windowMinutes} minutes of starting, so it
                                    stopped accepting new admin accounts.
                                </p>
                                <p class="muted">
                                    Restart the server and open this page again — you'll have another{" "}
                                    {c.windowMinutes} minutes to create the account. On Railway that's your service
                                    →{" "}
                                    <b>Deployments</b> → <b>Restart</b>.
                                </p>
                            </article>
                        }
                    >
                        <article>
                            <header>
                                <strong>Claim this server</strong>
                            </header>
                            <p class="muted">
                                Nobody has claimed this server yet, so you can create the admin account now — no
                                token needed. For safety this is only possible in the first {c.windowMinutes} minutes
                                after the server starts.
                            </p>
                            <p>
                                <b>Time remaining: {formatCountdown(left())}</b>
                            </p>
                            <form onSubmit={submit}>
                                <label for="email">Admin email</label>
                                <input id="email" type="email" autocomplete="username" required value={email()}
                                       onInput={(e) => setEmail(e.currentTarget.value)}/>
                                <div class="grid">
                                    <div>
                                        <label for="password">Admin password (10+ characters)</label>
                                        <input id="password" type="password" autocomplete="new-password" required
                                               minLength={10} value={password()}
                                               onInput={(e) => setPassword(e.currentTarget.value)}/>
                                    </div>
                                    <div>
                                        <label for="confirm">Confirm password</label>
                                        <input id="confirm" type="password" autocomplete="new-password" required
                                               value={confirm()} onInput={(e) => setConfirm(e.currentTarget.value)}/>
                                    </div>
                                </div>
                                <Show when={error()}>
                                    <p class="error">{error()}</p>
                                </Show>
                                <button type="submit" aria-busy={busy()} disabled={busy()}>
                                    Create Admin Account
                                </button>
                            </form>
                        </article>
                    </Show>
                </Show>
            )}
        </Show>
    );
}

function BackendStep(props: { onDone: () => void }) {
    const [busy, setBusy] = createSignal<BackendChoice | null>(null);

    async function choose(kind: BackendChoice) {
        setBusy(kind);
        await api.setupChooseBackend(kind);
        setBusy(null);
        props.onDone();
    }

    return (
        <article>
            <header>
                <strong>How does your vault sync?</strong>
            </header>
            <p class="muted">
                NoteMesh keeps its own copy of your vault and needs a way to stay in step with your other
                devices. Pick whichever you already use — this can't be changed later without starting
                over.
            </p>

            <article class="choice">
                <header>
                    <strong>Obsidian Sync</strong>
                </header>
                <p class="muted">
                    The official service. Handles attachments and conflicts for you, and works with vaults
                    of any shape. Requires an <b>Obsidian Sync subscription</b>, and this server stores your
                    Obsidian account password so it can re-authenticate.
                </p>
                <button aria-busy={busy() === "obsidian"} disabled={busy() !== null} onClick={() => choose("obsidian")}>
                    Use Obsidian Sync
                </button>
            </article>

            <article class="choice">
                <header>
                    <strong>Git repository</strong>
                </header>
                <p class="muted">
                    Any HTTPS git remote — GitHub, GitLab, Gitea, self-hosted. No subscription needed, and
                    every change an assistant makes becomes a commit you can review and revert. Stores a
                    scoped access token rather than an account password. Best for markdown-heavy vaults;
                    git handles large binary attachments poorly.
                </p>
                <button
                    class="secondary"
                    aria-busy={busy() === "git"}
                    disabled={busy() !== null}
                    onClick={() => choose("git")}
                >
                    Use a Git Repo
                </button>
            </article>

            <article class="choice">
                <header>
                    <strong>Cloud storage (rclone)</strong> <span class="beta">Beta</span>
                </header>
                <p class="muted">
                    A folder you already keep in <b>Dropbox</b>, <b>OneDrive</b>, an S3-compatible bucket
                    (AWS, Cloudflare R2, Backblaze B2), WebDAV (Nextcloud) or SFTP, kept in step by rclone.
                    No subscription and no git. Changed-on-both-sides files are kept as numbered copies.
                    iCloud Drive is not supported. In beta: keep another copy of the vault until it has
                    run well for you.
                </p>
                <button
                    class="secondary"
                    aria-busy={busy() === "rclone"}
                    disabled={busy() !== null}
                    onClick={() => choose("rclone")}
                >
                    Use Cloud Storage
                </button>
            </article>
        </article>
    );
}

type RcloneProvider = "s3" | "b2" | "webdav" | "sftp";

/**
 * Two ways in. A form for the key-based providers, which needs nothing but
 * the keys; and a pasted rclone.conf for everything else, Dropbox and
 * OneDrive among them, whose sign-in needs a browser this server does not
 * have — so it is done once with `rclone config` on the operator's own
 * machine, and the result pasted here.
 */
function RcloneStep(props: { onDone: () => void }) {
    const [mode, setMode] = createSignal<"form" | "paste">("form");
    const [provider, setProvider] = createSignal<RcloneProvider>("s3");
    const [f, setF] = createSignal<Record<string, string>>({s3Provider: "Cloudflare", vendor: "nextcloud"});
    const [config, setConfig] = createSignal("");
    const [remoteName, setRemoteName] = createSignal("");
    const [folder, setFolder] = createSignal("");
    const [error, setError] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);

    const field = (k: string) => f()[k] ?? "";
    const set = (k: string) => (e: { currentTarget: HTMLInputElement | HTMLSelectElement }) =>
        setF({...f(), [k]: e.currentTarget.value});

    // The remote names in a pasted config, so the operator picks one rather than retyping it.
    const pastedNames = () => [...config().matchAll(/^\s*\[([^\]]+)\]\s*$/gm)].map((m) => m[1].trim());

    async function submit(e: Event) {
        e.preventDefault();
        setError(null);
        setBusy(true);
        const v = f();
        const res = await api
            .setupRclone(
                mode() === "form"
                    ? {
                        mode: "form",
                        folder: folder(),
                        fields: {
                            provider: provider(),
                            s3Provider: v.s3Provider,
                            endpoint: v.endpoint,
                            region: v.region,
                            accessKeyId: v.accessKeyId,
                            secretAccessKey: v.secretAccessKey,
                            account: v.account,
                            key: v.key,
                            url: v.url,
                            vendor: v.vendor,
                            user: v.user,
                            password: v.password,
                            host: v.host,
                            port: v.port ? Number(v.port) : undefined,
                        },
                    }
                    : {mode: "paste", config: config(), remoteName: remoteName() || pastedNames()[0] || "", folder: folder()},
            )
            .catch((err: unknown) => ({ok: false, message: err instanceof Error ? err.message : String(err)}));
        setBusy(false);
        if (!res.ok) {
            setError(res.message ?? "Could not link the remote.");
            return;
        }
        props.onDone();
    }

    const input = (id: string, label: string, type = "text", placeholder = "") => (
        <>
            <label for={`rc-${id}`}>{label}</label>
            <input id={`rc-${id}`} type={type} required={!["region", "endpoint", "port"].includes(id)}
                   placeholder={placeholder} value={field(id)} onInput={set(id)}
                   autocomplete={type === "password" ? "new-password" : "off"}/>
        </>
    );

    return (
        <article>
            <header>
                <strong>Link your cloud storage</strong>
            </header>
            <p class="muted">
                NoteMesh keeps a copy of one folder in step with the folder in your storage, both ways. The
                credentials are stored encrypted on this server. The folder here should start empty; the
                first sync copies your vault down.
            </p>
            <div role="group">
                <button class={mode() === "form" ? "" : "outline"} onClick={() => setMode("form")}>
                    Keys (S3, B2, WebDAV, SFTP)
                </button>
                <button class={mode() === "paste" ? "" : "outline"} onClick={() => setMode("paste")}>
                    Paste a config (Dropbox, OneDrive, …)
                </button>
            </div>
            <form onSubmit={submit}>
                <Show when={mode() === "form"} fallback={
                    <>
                        <label for="rc-config">rclone.conf</label>
                        <textarea id="rc-config" rows={8} required spellcheck={false}
                                  placeholder={"[dropbox]\ntype = dropbox\ntoken = {...}"}
                                  value={config()} onInput={(e) => setConfig(e.currentTarget.value)}/>
                        <small class="muted">
                            On your own computer, install rclone and run <code>rclone config</code>; choose
                            Dropbox, OneDrive or any other provider and sign in when the browser opens. Then
                            paste the file <code>rclone config file</code> prints the location of. Paste only
                            the remote you need if the file holds others.
                        </small>
                        <Show when={pastedNames().length > 1}>
                            <label for="rc-name">Remote</label>
                            <select id="rc-name" value={remoteName() || pastedNames()[0]}
                                    onChange={(e) => setRemoteName(e.currentTarget.value)}>
                                <For each={pastedNames()}>{(n) => <option value={n}>{n}</option>}</For>
                            </select>
                        </Show>
                    </>
                }>
                    <label for="rc-provider">Provider</label>
                    <select id="rc-provider" value={provider()}
                            onChange={(e) => setProvider(e.currentTarget.value as RcloneProvider)}>
                        <option value="s3">S3-compatible (AWS, Cloudflare R2, Wasabi, MinIO…)</option>
                        <option value="b2">Backblaze B2</option>
                        <option value="webdav">WebDAV (Nextcloud, ownCloud, Fastmail…)</option>
                        <option value="sftp">SFTP</option>
                    </select>
                    <Switch>
                        <Match when={provider() === "s3"}>
                            <label for="rc-s3Provider">Service</label>
                            <select id="rc-s3Provider" value={field("s3Provider")} onChange={set("s3Provider")}>
                                <For each={["Cloudflare", "AWS", "Wasabi", "Minio", "DigitalOcean", "Scaleway", "IDrive", "Storj", "Linode", "Other"]}>
                                    {(p) => <option value={p}>{p}</option>}
                                </For>
                            </select>
                            {input("endpoint", "Endpoint (not needed for AWS)", "url", "https://<account>.r2.cloudflarestorage.com")}
                            {input("region", "Region (if the service asks for one)", "text", "auto")}
                            {input("accessKeyId", "Access key ID")}
                            {input("secretAccessKey", "Secret access key", "password")}
                        </Match>
                        <Match when={provider() === "b2"}>
                            {input("account", "Application key ID")}
                            {input("key", "Application key", "password")}
                        </Match>
                        <Match when={provider() === "webdav"}>
                            {input("url", "WebDAV URL", "url", "https://cloud.example.com/remote.php/dav/files/you")}
                            <label for="rc-vendor">Server</label>
                            <select id="rc-vendor" value={field("vendor")} onChange={set("vendor")}>
                                <option value="nextcloud">Nextcloud</option>
                                <option value="owncloud">ownCloud</option>
                                <option value="fastmail">Fastmail</option>
                                <option value="sharepoint">SharePoint</option>
                                <option value="other">Other</option>
                            </select>
                            {input("user", "Username")}
                            {input("password", "Password (an app password, where the service offers one)", "password")}
                        </Match>
                        <Match when={provider() === "sftp"}>
                            {input("host", "Host", "text", "files.example.com")}
                            {input("port", "Port (default 22)", "number")}
                            {input("user", "Username")}
                            {input("password", "Password", "password")}
                        </Match>
                    </Switch>
                </Show>
                <label for="rc-folder">Folder</label>
                <input id="rc-folder" type="text" required
                       placeholder={mode() === "form" && provider() !== "webdav" && provider() !== "sftp" ? "bucket/Obsidian/MyVault" : "Obsidian/MyVault"}
                       value={folder()} onInput={(e) => setFolder(e.currentTarget.value)}/>
                <small class="muted">
                    The vault's folder inside the remote. For a bucket store, start with the bucket name.
                    It is created if it does not exist.
                </small>
                <Show when={error()}>
                    <p class="error">{error()}</p>
                </Show>
                <button type="submit" aria-busy={busy()} disabled={busy()}>
                    {busy() ? "Checking the remote…" : "Link Storage & Start Sync"}
                </button>
            </form>
        </article>
    );
}

function GitStep(props: { onDone: () => void }) {
    const [remote, setRemote] = createSignal("");
    const [branch, setBranch] = createSignal("main");
    const [username, setUsername] = createSignal("");
    const [token, setToken] = createSignal("");
    const [error, setError] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);

    async function submit(e: Event) {
        e.preventDefault();
        setError(null);
        setBusy(true);
        const res = await api.setupGitRepo(remote(), branch(), username(), token());
        setBusy(false);
        if (!res.ok) {
            setError(res.message ?? "Could not link the repository.");
            return;
        }
        props.onDone();
    }

    return (
        <article>
            <header>
                <strong>Link your vault repository</strong>
            </header>
            <p class="muted">
                The HTTPS clone URL of the repo holding your vault. It can be empty if you're starting
                fresh. The token is stored encrypted on this server and only needs access to this one
                repository.
            </p>
            <form onSubmit={submit}>
                <label for="git-remote">Clone URL</label>
                <input
                    id="git-remote"
                    type="url"
                    required
                    placeholder="https://github.com/you/my-vault.git"
                    value={remote()}
                    onInput={(e) => setRemote(e.currentTarget.value)}
                />
                <div class="grid">
                    <div>
                        <label for="git-branch">Branch</label>
                        <input id="git-branch" type="text" value={branch()}
                               onInput={(e) => setBranch(e.currentTarget.value)}/>
                    </div>
                    <div>
                        <label for="git-username">Username</label>
                        <input
                            id="git-username"
                            type="text"
                            required
                            placeholder="your username on that host"
                            value={username()}
                            onInput={(e) => setUsername(e.currentTarget.value)}
                        />
                    </div>
                </div>
                <label for="git-token">Access token</label>
                <input
                    id="git-token"
                    type="password"
                    required
                    value={token()}
                    onInput={(e) => setToken(e.currentTarget.value)}
                />
                <small class="muted">
                    Any HTTPS git host works. On GitHub: a fine-grained personal access token scoped to this
                    repository with <b>Contents: read and write</b>. Elsewhere: whatever that host calls a
                    write-scoped token. Revoke it any time without affecting anything else.
                    <br/>
                    Most hosts ignore the username when the password is a token, so your own is a safe
                    answer. Two exceptions: a <b>deploy token</b> wants the username and token to match, and a
                    GitLab <b>OAuth2</b> token wants the literal <code>oauth2</code>.
                </small>
                <Show when={error()}>
                    <p class="error">{error()}</p>
                </Show>
                <button type="submit" aria-busy={busy()} disabled={busy()}>
                    {busy() ? "Cloning… (a large vault may take a while)" : "Link Repository & Start Sync"}
                </button>
            </form>
        </article>
    );
}

function ObsidianStep(props: { onDone: () => void }) {
    const [email, setEmail] = createSignal("");
    const [password, setPassword] = createSignal("");
    const [mfa, setMfa] = createSignal("");
    const [error, setError] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);

    async function submit(e: Event) {
        e.preventDefault();
        setError(null);
        setBusy(true);
        const res = await api.setupObsidianLogin(email(), password(), mfa() || undefined);
        setBusy(false);
        if (!res.ok) {
            setError(res.message ?? "Login failed.");
            return;
        }
        props.onDone();
    }

    return (
        <article>
            <header>
                <strong>Link your Obsidian account</strong>
            </header>
            <p class="muted">
                These are your <b>Obsidian.md account</b> credentials (the ones with the Obsidian Sync
                subscription). They're stored encrypted on this server so sync can re-authenticate when the
                session expires.
            </p>
            <form onSubmit={submit}>
                <label for="ob-email">Obsidian account email</label>
                <input id="ob-email" type="email" required value={email()}
                       onInput={(e) => setEmail(e.currentTarget.value)}/>
                <label for="ob-password">Obsidian account password</label>
                <input id="ob-password" type="password" required value={password()}
                       onInput={(e) => setPassword(e.currentTarget.value)}/>
                <label for="ob-mfa">
                    Two-factor code <span class="muted">— only if your Obsidian account uses one</span>
                </label>
                <input
                    id="ob-mfa"
                    type="text"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    placeholder="123456"
                    value={mfa()}
                    onInput={(e) => setMfa(e.currentTarget.value)}
                />
                <small class="muted">
                    Leave blank if you don't use two-factor codes. Get it from your authenticator just before
                    submitting,
                    since the codes expire quickly.
                </small>
                <Show when={error()}>
                    <p class="error">{error()}</p>
                </Show>
                <button type="submit" aria-busy={busy()} disabled={busy()}>
                    Sign In to Obsidian
                </button>
            </form>
        </article>
    );
}

function VaultStep(props: { onDone: () => void }) {
    const [list, {refetch}] = createResource(() => api.setupListVaults());
    const [vault, setVault] = createSignal("");
    const [password, setPassword] = createSignal("");
    const [error, setError] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);

    // Once the list arrives, select the first vault so the dropdown needs no
    // placeholder option (most accounts have exactly one vault anyway).
    createEffect(() => {
        const l = list();
        if (l?.ok && l.vaults.length > 0 && !vault()) {
            setVault(l.vaults[0].id ?? l.vaults[0].name);
        }
    });

    async function submit(e: Event) {
        e.preventDefault();
        setError(null);
        setBusy(true);
        const res = await api.setupConfigureVault(vault(), password());
        setBusy(false);
        if (!res.ok) {
            setError(res.message ?? "Vault setup failed.");
            return;
        }
        props.onDone();
    }

    return (
        <article>
            <header>
                <strong>Choose a vault</strong>
            </header>
            <form onSubmit={submit}>
                {/* Status row: fetch state + refresh, separate from the picker. */}
                <div
                    style={{display: "flex", "align-items": "center", "justify-content": "space-between", gap: "1rem"}}>
                    <Show
                        when={!list.loading}
                        fallback={<span aria-busy="true">Fetching your remote vaults…</span>}
                    >
            <span class="muted">
              {list()?.ok
                  ? `Found ${list()!.vaults.length} vault${list()!.vaults.length === 1 ? "" : "s"} in your Obsidian Sync account.`
                  : "Couldn't fetch the vault list."}
            </span>
                    </Show>
                    <button
                        type="button"
                        class="secondary outline"
                        style={{margin: 0, padding: "0.25rem 0.75rem", "font-size": "0.85em", "white-space": "nowrap"}}
                        disabled={list.loading}
                        onClick={() => {
                            setVault("");
                            void refetch();
                        }}
                    >
                        Refresh
                    </button>
                </div>
                <Show when={!list.loading && list()} keyed>
                    {(l) => (
                        <Show
                            when={l.ok && l.vaults.length > 0}
                            fallback={
                                <>
                                    <Show when={l.message?.includes("sign in again")}>
                                        <div class="callout warn">
                                            <p>
                                                <b>The Obsidian session is gone.</b> Reload this page to sign in again —
                                                the most common cause is a password that wasn't accepted.
                                            </p>
                                            <p class="muted">
                                                These are your <b>Obsidian.md account</b> credentials, not your vault's
                                                encryption password.
                                            </p>
                                            <button type="button" onClick={() => window.location.reload()}>
                                                Sign In Again
                                            </button>
                                        </div>
                                    </Show>
                                    <p class="muted">
                                        Enter the vault name exactly as it appears in Obsidian Sync.
                                        <Show when={l.raw || l.message}> Raw output:</Show>
                                    </p>
                                    <Show when={l.raw || l.message}>
                                        <pre>{l.raw || l.message}</pre>
                                    </Show>
                                    <label for="vault-name">Vault name</label>
                                    <input id="vault-name" type="text" required value={vault()}
                                           onInput={(e) => setVault(e.currentTarget.value)}/>
                                </>
                            }
                        >
                            <label for="vault-select">Remote vault</label>
                            <select
                                id="vault-select"
                                required
                                value={vault()}
                                onInput={(e) => setVault(e.currentTarget.value)}
                            >
                                <For each={l.vaults}>
                                    {(v) => (
                                        <option value={v.id ?? v.name} selected={vault() === (v.id ?? v.name)}>
                                            {v.name}
                                            {v.region ? ` — ${v.region}` : ""}
                                        </option>
                                    )}
                                </For>
                            </select>
                        </Show>
                    )}
                </Show>
                {/* Folded away because blank is right for most vaults: Obsidian Sync
            defaults to managed encryption, and only a vault deliberately made
            end-to-end encrypted has a password at all. Left in the open it read
            as a required field, and the obvious thing to type into a password
            box during an Obsidian sign-in flow is the Obsidian account password
            — which is wrong here, fails opaquely, and would be a credential
            entered somewhere it was never wanted. */}
                <p class="muted">
                    Nothing else to set for most vaults: Obsidian Sync uses managed encryption unless you
                    chose otherwise when you created it.
                </p>
                <details>
                    <summary>My vault is end-to-end encrypted</summary>
                    <label for="vault-password">Vault encryption password</label>
                    <input
                        id="vault-password"
                        type="password"
                        autocomplete="off"
                        value={password()}
                        onInput={(e) => setPassword(e.currentTarget.value)}
                    />
                    <small class="muted">
                        Only for a vault you chose to end-to-end encrypt when you created it. This is{" "}
                        <b>not</b> your Obsidian account password — that was the previous step. Stored
                        encrypted on this server, because the sync client needs it on every reconnect.
                    </small>
                </details>

                <Show when={error()}>
                    <p class="error">{error()}</p>
                </Show>
                <button type="submit" aria-busy={busy()} disabled={busy()}>
                    {busy() ? "Connecting… (first sync may take a while)" : "Connect Vault & Start Sync"}
                </button>
            </form>
        </article>
    );
}

// Which zone "today" means. The container runs in UTC, so without this an
// evening daily note in the Americas is filed under tomorrow's date. Asked here
// rather than left to Settings because the failure is silent and only shows up
// once someone is already relying on daily notes.
function TimezoneStep(props: { onDone: () => void }) {
    // The browser knows the answer, so offer it rather than asking for typing.
    // Client-only: Intl on the server resolves to the container's zone, which is
    // exactly the UTC we are trying to correct for.
    const [tz, setTz] = createSignal("");
    onMount(() => {
        try {
            setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
        } catch {
            setTz("UTC");
        }
    });

    const [error, setError] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);

    // Rendered in the chosen zone so the choice can be checked at a glance —
    // if the date shown isn't today where you are, the zone is wrong.
    const preview = () => {
        const zone = tz().trim();
        if (!zone) return "";
        try {
            return new Intl.DateTimeFormat("en-CA", {
                timeZone: zone,
                dateStyle: "full",
                timeStyle: "short",
            }).format(new Date());
        } catch {
            return "";
        }
    };

    async function save(zone: string) {
        setBusy(true);
        setError(null);
        const res = await api.setTimezone(zone);
        setBusy(false);
        if (!res.ok) {
            setError(res.message ?? "That timezone wasn't accepted.");
            return;
        }
        props.onDone();
    }

    return (
        <article>
            <header>
                <strong>Set your timezone</strong>
            </header>
            <p class="muted">
                This decides what "today" means for daily notes. The server itself runs on UTC, so without
                it an evening note can land on tomorrow's date.
            </p>
            <label for="tz">Timezone</label>
            <input
                id="tz"
                value={tz()}
                onInput={(e) => setTz(e.currentTarget.value)}
                placeholder="America/Los_Angeles"
                autocomplete="off"
            />
            <Show when={preview()}>
                <p class="muted">
                    Right now that reads as <b>{preview()}</b>.
                </p>
            </Show>
            <Show when={error()}>
                <p class="error">{error()}</p>
            </Show>
            <div class="actions">
                <button aria-busy={busy()} disabled={busy() || !tz().trim()} onClick={() => save(tz())}>
                    {busy() ? "Saving…" : "Save Timezone"}
                </button>
                <button class="secondary" disabled={busy()} onClick={() => save("UTC")}>
                    Use UTC
                </button>
            </div>
            <small class="muted">You can change this later under Settings.</small>
        </article>
    );
}
