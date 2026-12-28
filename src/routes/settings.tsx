import { createResource, createSignal, For, Show } from "solid-js";
import { AdminShell, Check } from "~/components/AdminShell";
import { api } from "~/lib/api";

/** Decimal sizes, as on the Status tab; duplicated to keep server code out of the bundle. */
function fmtBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1000).toFixed(1)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}

export default function Settings() {
  const [data, { refetch }] = createResource(() => api.getSettingsPage());
  const [compacting, setCompacting] = createSignal(false);
  const [compactNote, setCompactNote] = createSignal<string | null>(null);
  const [tzError, setTzError] = createSignal<string | null>(null);

  // The server refuses a name it does not recognise and says why. Both controls
  // come through here, so a refusal is shown instead of the typed value sitting
  // in the field as if it had been saved.
  async function saveTimezone(value: string) {
    try {
      const res = await api.setTimezone(value);
      setTzError(res.ok ? null : (res.message ?? "That timezone was not saved."));
    } catch {
      setTzError("The timezone was not saved. Try again.");
    }
    void refetch();
  }

  async function compact() {
    setCompacting(true);
    setCompactNote(null);
    try {
      const r = await api.compactDatabase();
      setCompactNote(`Compacted: ${fmtBytes(r.beforeBytes)} → ${fmtBytes(r.afterBytes)}.`);
      await refetch();
    } catch (e) {
      setCompactNote(e instanceof Error ? e.message : String(e));
    } finally {
      setCompacting(false);
    }
  }

  return (
    <AdminShell>
      <Show when={data()} keyed>
        {(d) => (
          <>
            {/* First, because it is the way out of this page: everything else
                here is a NoteMesh setting, and these two are the platform the
                server runs on. Only rendered on Railway, where both IDs are
                injected — anywhere else there is no panel at all rather than
                links that go somewhere wrong.

                New tabs: the dashboard is a live view of a running sync, and
                sending it away loses what the operator was looking at. */}
            <Show when={d.railway}>
              <article>
                <header>
                  <strong>Server Configuration</strong>
                </header>
                <p>
                  <a href={d.railway!.service} target="_blank" rel="noopener noreferrer">
                    Check for updates
                  </a>{" "}
                  and{" "}
                  <a href={d.railway!.project} target="_blank" rel="noopener noreferrer">
                    configure
                  </a>{" "}
                  on Railway
                </p>
              </article>
            </Show>
            <article>
              <header>
                <strong>Vault Writes</strong>
              </header>
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={d.deleteEnabled}
                  onChange={(e) => api.setDeleteEnabled(e.currentTarget.checked).then(() => refetch())}
                />
                Allow MCP clients to delete notes (<code>delete_note</code> tool)
              </label>
              <small class="muted">
                Deletions sync to every device. Deleted files can be recovered from history.
              </small>
            </article>

            <Show when={d.backend === "rclone"}>
              <article>
                <header>
                  <strong>Cloud Storage Sync</strong> <span class="beta">Beta</span>
                </header>
                <p class="muted">
                  Syncing with <code>{d.rcloneRemote}</code> through rclone bisync, every minute and
                  about ten seconds after the assistant writes. If the provider rejects the
                  credentials, the Status tab offers <b>Update credentials</b>.
                </p>
              </article>
            </Show>

            <Show when={d.backend === "git"}>
              <article>
                <header>
                  <strong>Git Sync</strong>
                </header>
                <p class="muted">
                  Syncing <code>{d.gitRemote}</code> on <code>{d.gitBranch}</code>.
                </p>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const form = e.currentTarget as HTMLFormElement;
                    const debounce = Number(
                      (form.elements.namedItem("git-debounce") as HTMLInputElement).value,
                    );
                    const pull = Number(
                      (form.elements.namedItem("git-pull") as HTMLInputElement).value,
                    );
                    await api.setGitTiming(debounce, pull);
                    void refetch();
                  }}
                >
                  <div class="grid">
                    <div>
                      <label for="git-debounce">Push after idle (seconds)</label>
                      <input
                        id="git-debounce"
                        name="git-debounce"
                        type="number"
                        min="1"
                        max="300"
                        value={d.gitDebounceSeconds}
                      />
                    </div>
                    <div>
                      <label for="git-pull">Pull every (seconds)</label>
                      <input
                        id="git-pull"
                        name="git-pull"
                        type="number"
                        min="5"
                        max="3600"
                        value={d.gitPullSeconds}
                      />
                    </div>
                  </div>
                  <small class="muted">
                    Writes hit this server's disk immediately; these control when they reach the
                    remote and how fresh the assistant's view is. Edits are batched into one commit
                    per push, and a push happens at least every 30 seconds regardless of idle time
                    so a busy assistant can't defer it indefinitely.
                  </small>
                  <button type="submit">Save Git Settings</button>
                </form>
              </article>
            </Show>

            <article>
              <header>
                <strong>Daily Notes</strong>
              </header>
              <label for="tz">Timezone</label>
              <div class="actions">
                <input
                  id="tz"
                  type="text"
                  value={d.timezone}
                  aria-describedby="tz-error"
                  onInput={() => setTzError(null)}
                  onChange={(e) => void saveTimezone(e.currentTarget.value)}
                />
                <button
                  type="button"
                  class="secondary"
                  onClick={() => {
                    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
                    const el = document.getElementById("tz") as HTMLInputElement;
                    if (el) el.value = browser;
                    void saveTimezone(browser);
                  }}
                >
                  Use This Device's
                </button>
              </div>
              <Show when={tzError()}>
                <p id="tz-error" class="error" role="alert">
                  {tzError()}
                </p>
              </Show>
              <small class="muted">
                Which timezone <b>today</b> means. The server itself runs in UTC, so without this a
                daily note created in the evening in the Americas would land on tomorrow's date.
                Use an IANA name like <code>America/Los_Angeles</code> — the button fills in
                whatever this browser is set to.
              </small>
              <hr />
              {/* Reported, not editable. The daily note location is a property
                  of the vault, and the vault says what it is — a second place
                  to set it here could only ever disagree with Obsidian. */}
              <p>
                <b>Daily notes</b> go to{" "}
                <code>
                  {d.daily.folder ? `${d.daily.folder}/` : ""}
                  {d.daily.format}.md
                </code>
              </p>
              <small class="muted">
                <Show
                  when={d.daily.vaultConfigFound}
                  fallback={
                    <>
                      Read from your vault's Daily Notes plugin settings — except this vault hasn't
                      sent <code>.obsidian/daily-notes.json</code>, so the{" "}
                      <code>daily_note</code> tool is using Obsidian's defaults. Settings sync is
                      turned on when a vault is linked and again every time the server starts, so
                      the file should arrive with the next sync; if this stays, the sync log on the
                      Status tab says why. A git repo needs its <code>.obsidian</code> folder
                      committed.
                    </>
                  }
                >
                  Read from your vault's own Daily Notes plugin settings (
                  <code>.obsidian/daily-notes.json</code>), so this follows whatever Obsidian is set
                  to. Change it there and it changes here on the next sync.
                </Show>
              </small>
              <p>
                <b>Unique notes</b> go to{" "}
                <code>
                  {d.unique.folder ? `${d.unique.folder}/` : ""}
                  {d.unique.format}.md
                </code>
                {" "}— {d.unique.vaultConfigFound ? "your Unique Note Creator settings" : "Obsidian's defaults"}.
              </p>
              <p>
                <b>New notes</b> with no folder in their path go to{" "}
                <code>{d.newNote.folder ? `${d.newNote.folder}/` : "the vault root"}</code>
                {" "}— {d.newNote.source === "vault" ? "your default location for new notes" : "Obsidian's default"}.
              </p>
            </article>

            {/* #3. Numbers first, so growth is something to look at rather
                than guess at; compaction is a button because it needs about
                the database's own size free while it runs. */}
            <article>
              <header>
                <strong>Database</strong>
              </header>
              <p>
                The index and sign-in data, in <code>app.sqlite</code> on the data volume:{" "}
                <b>{fmtBytes(d.database.fileBytes + d.database.walBytes)}</b>
                <Show when={d.database.reclaimableBytes > 0}>
                  , of which {fmtBytes(d.database.reclaimableBytes)} is free space a compaction
                  would return
                </Show>
                .
              </p>
              <table>
                <tbody>
                  <For each={d.database.rows}>
                    {(r) => (
                      <tr>
                        <td>{r.label}</td>
                        <td>{r.count === null ? "—" : r.count.toLocaleString()}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              <small class="muted">
                Expired sessions and tokens are cleared daily. The index is rebuilt from the vault
                on every start, so its size follows the vault, not time.
              </small>
              <p>
                <button class="secondary" disabled={compacting()} aria-busy={compacting()} onClick={compact}>
                  {compacting() ? "Compacting…" : "Compact Database"}
                </button>
              </p>
              <Show when={compactNote()}>
                <small>{compactNote()}</small>
              </Show>
            </article>

            <article>
              <header>
                <strong>Logs</strong>
              </header>
              <p class="muted">
                Logs are sent to three destinations, only one of which is a file on disk.
              </p>

              <Check
                state="ok"
                label="This app → standard output"
                detail={
                  <>
                    Admin actions, authentication failures, and errors are written to stdout as
                    JSON. Nothing from the app itself is written to a log file. On Railway these
                    are the service's <b>Deploy Logs</b>; locally they're your terminal.
                  </>
                }
              />

              <Check
                state="ok"
                label="Sync daemon tail → memory only"
                detail={
                  <>
                    The last {d.logTailLines} lines shown on the Status tab are held in memory and
                    lost on restart. They are never persisted by this app.
                  </>
                }
              />

              <Show
                when={d.syncLogs.length > 0}
                fallback={
                  <Check
                    state="ok"
                    label="Sync client → no log file yet"
                    detail="The sync client writes its own log once a vault is linked and syncing."
                  />
                }
              >
                <Check
                  state="warn"
                  label="Sync client → file on the data volume"
                  detail={
                    <>
                      The Obsidian headless sync client keeps its own log, outside this app's
                      control. It grows without bound and counts against your volume, so check it
                      if space gets tight — deleting it is safe while the daemon is stopped.
                      <For each={d.syncLogs}>
                        {(l) => (
                          <div class="logfile">
                            <code>{l.path}</code>
                            <span>
                              {l.size}
                              {l.modified
                                ? ` · last written ${new Date(l.modified).toLocaleString()}`
                                : ""}
                            </span>
                          </div>
                        )}
                      </For>
                    </>
                  }
                />
              </Show>
            </article>
          </>
        )}
      </Show>
    </AdminShell>
  );
}
