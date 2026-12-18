# NoteMesh

[![Watch the NoteMesh introduction](https://img.youtube.com/vi/rnPVV98Lu2M/maxresdefault.jpg)](https://www.youtube.com/watch?v=rnPVV98Lu2M)

▶ **[Watch the introduction](https://www.youtube.com/watch?v=rnPVV98Lu2M)**, or
the [full NoteMesh playlist](https://www.youtube.com/playlist?list=PLUT1MufZhNJE)
(six videos: setup in under five minutes, connecting Claude and ChatGPT, and
one memory shared across all your agents).

**Talk to your Obsidian vault from an AI assistant.**

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/notemesh?referralCode=changenode&utm_medium=integration&utm_source=template&utm_campaign=generic)

NoteMesh is a self-hosted MCP server for your Obsidian vault. It joins your vault
as another sync client — either through [Obsidian
Sync](https://obsidian.md/sync) using Obsidian's official [headless sync
client](https://github.com/obsidianmd/obsidian-headless), through **any git
remote**, or through **cloud storage you already use** (Dropbox, OneDrive, S3,
B2, WebDAV, SFTP, via rclone; in beta) — so the server keeps a live,
continuously-updating copy of your notes.
It then exposes that vault over
the [Model Context Protocol](https://modelcontextprotocol.io), so MCP clients
(Claude, Codex, ChatGPT, MCP Inspector, …) can search, read, and edit your notes.
Anything an assistant writes syncs back to your other devices the same way an
edit from your phone would.

Deploy it to [Railway](https://railway.com) and it's a private, single-user
server that only you can connect to.

**Requirements:** a place to run it, plus one way for the vault to reach the
server — an Obsidian Sync subscription, a git repository holding your vault, or
a folder in cloud storage. You pick which during setup.

With the git backend every change an assistant makes lands as its own commit,
authored as `notemesh`, so `git log --author=notemesh` shows you exactly what it
did and any of it can be reverted.

> NoteMesh is an independent, unofficial project. It is not affiliated with,
> endorsed by, or sponsored by Obsidian. "Obsidian" and "Obsidian Sync" are
> trademarks of their respective owners; they are used here only to describe
> what this software interoperates with.

## What your MCP clients can do

The tool surface mirrors the official Obsidian CLI's vault commands:

| Group | Tools |
| --- | --- |
| Files | `read_note`, `list_notes`, `list_directory`, `list_folders`, `create_note`, `edit_note`, `preview_edit`, `update_note`, `append_to_note`, `prepend_to_note`, `copy_note`, `move_note`, `move_folder`, `delete_note`*, `delete_folder`* |
| Structured edits | `get_document_map`, `edit_section` (a heading's section, a `^block`, or a property), `read_table`, `edit_table` (table rows) |
| Attachments | `list_attachments`, `read_attachment` (images, PDFs and other non-markdown files) |
| Daily notes | `daily_note` (read / append / prepend / path) — the folder and filename format come from your vault's own Daily Notes settings* |
| Search | `search_vault` (full-text over titles, headings, and bodies) |
| Properties | `read_properties`, `set_property`, `remove_property` |
| Tasks | `list_tasks` (all / todo / daily), `toggle_task` |
| Links & tags | `get_links` (backlinks / outgoing), `list_link_issues` (unresolved / orphans / deadends), `list_tags`, `notes_by_tag` |
| Vault | `get_vault_info`, `get_outline`, `word_count`, `random_note`, `unique_note` |

\* `delete_note` is enabled by default, and can be turned off on the **Settings**
tab. Deletions are recoverable: Obsidian Sync keeps version history, and a
git-backed vault keeps the file in the previous commit. A cloud storage vault
has only what the provider keeps: Dropbox and OneDrive keep versions and a
trash, a bucket only with versioning on.

\* Obsidian Sync doesn't send the `.obsidian` config folder unless asked, so
linking a vault also runs `ob sync-config --configs core-plugin-data`, which
brings over `daily-notes.json` — the file `daily_note` reads for your folder and
filename format. Without it the tool would fall back to `YYYY-MM-DD` at the vault
root and quietly build a second set of dailies beside your real ones. Nothing to
configure here: change it in Obsidian and it follows on the next sync. A vault
linked before this existed, or a git repo without `.obsidian` committed, gets
the Obsidian defaults; the **Settings** tab says which of the two you have.

Reads that return a note (`read_note`, `get_outline`, `get_document_map`) carry
its `version`. Pass that back as `ifMatch` on a write and the write is refused,
with nothing changed, if the note was edited in between — by you on another
device, or by another assistant.

The **Tools** tab in the admin UI lists the same tools with their full
descriptions and parameters. That page asks the running server over the
protocol, so it is what your client is actually offered — this table is a
summary, and the tab is the answer. [Tool Descriptions](Tool%20Descriptions.md)
is the longer explanation beside them: what each tool takes, and the things a
one-line description leaves out — where `daily_note` gets its folder, what
`modified` means on each backend, how `move_note` rewrites links.

Everything an MCP client writes lands in the synced vault folder and propagates
to your other devices — through Obsidian Sync (end-to-end encrypted, as always),
or as a commit pushed to your git remote.

## Deploy on Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/notemesh?referralCode=changenode&utm_medium=integration&utm_source=template&utm_campaign=generic)

The button is the whole path: the published template carries the volume, a
generated `ENCRYPTION_KEY`, the healthcheck and a public domain, so you land on
the setup wizard with nothing to configure.

**[TEMPLATE.md](TEMPLATE.md)** is the full guide — [Part
B](TEMPLATE.md#part-b--deploying-and-using-it) covers deploying and living with
it, including sizing the volume and troubleshooting; [Part
A](TEMPLATE.md#part-a--publishing-the-template) covers publishing a template of
your own.

## Git-backed vaults

Pick **Git repository** during setup and any HTTPS remote works — GitHub,
GitLab, Gitea, self-hosted. Give the clone URL, the branch, and a token scoped
to that one repo (on GitHub: a fine-grained PAT with *Contents: read and write*).

How it behaves:

- **Writes land on disk immediately**, then batch into one commit and push after
  a few seconds of quiet — configurable on the Settings tab, and forced at least
  every 30 seconds so a busy assistant can't defer it indefinitely.
- **Commits are attributable.** Each is authored `notemesh <notemesh@localhost>`
  with the tool names in the subject and the paths in the body, so
  `git log --author=notemesh` is a complete record of assistant activity.
- **Conflicts are checked for before anything is written.** The server runs
  `git merge-tree`, which performs the merge inside git's object database and
  reports conflicts without touching the working tree. Concurrent edits to
  different notes — or to different parts of the same note — merge cleanly and
  keep both sides, with no conflict handling involved at all.

  The only case git cannot settle is the same region of the same note changing
  on both sides at once. Then your devices' version keeps the real filename and
  the assistant's is saved beside it as `Note (Conflicted copy notemesh
  202608031958).md` — the same convention Obsidian Sync uses — committed and
  pushed so it reaches every device. You resolve it in Obsidian, and can ask
  your assistant to help. Conflict markers never enter the vault, nothing is
  discarded, and the server is never left waiting on you: a handled conflict is
  listed on the Status tab, not a state you have to clear.
- **Attachments.** git handles large binaries poorly, so this suits
  markdown-heavy vaults. `git-lfs` is installed in the image, so LFS-backed
  repos work; if an LFS object is ever missing, reads fail loudly rather than
  serving you a pointer file dressed up as an image.

Requires git 2.38+ for `merge-tree` (the image ships 2.47). SSH remotes aren't
supported yet.

## Tests

```bash
pnpm test
```

243 tests across nine files. Anything touching git runs against the real git
binary in throwaway repositories rather than mocks — the behaviour under test
*is* git's merge behaviour, so stubbing it would prove nothing.

| Area | Covers |
| --- | --- |
| Path resolution | Traversal, absolute paths, dot-directories, control and bidi characters, symlink escapes — each pinned to the specific guard that rejects it |
| Vault data | Read windowing and its byte ceiling, append/prepend block separation, frontmatter-aware prepend, overwrite and clobber refusals, attachment caps |
| Credential encryption | Round-trip, per-value IVs, tampered ciphertext/tag/IV rejection, key binding |
| Abuse throttle | Blocks probing at the threshold; never counts authorised traffic; ignores forwarding headers unless a proxy is known to be in front |
| Git sync | Version floor, remote probing, clone into empty/existing/foreign directories, auth-failure classification, binary-safe reads |
| Conflicts | Clean merges keeping both sides, the conflicted copy committed and pushed to the remote, the backend never entering a stuck state, byte-exact binary conflict copies, Obsidian naming |
| Obsidian sync | CLI argument-injection guards, secret redaction from captured output, MFA/auth detection, and ob's unreliable exit codes — driven through a stand-in binary on `OB_BIN` |

The security tests are mutation-checked: deleting a guard has to make specific
tests fail, or the test wasn't testing it.

## Connect MCP clients

The MCP endpoint is `https://<your-app>/api/mcp` (Streamable HTTP). The
**Setup** tab shows all of this filled in with your own URL, with copy buttons —
what follows is the same thing for reference.

- **Claude (web, Desktop, Cowork)** — add it as a **custom connector**, not an
  `.mcpb` bundle. Bundles package *local* stdio servers; NoteMesh is a remote
  Streamable HTTP server, which is what custom connectors are for. Configure it
  once at claude.ai → Customize → Connectors → *Add custom connector* → paste
  the endpoint URL, and it becomes available across your Claude surfaces. The
  OAuth flow redirects to your server; approve on the consent screen.

  **This requires a public HTTPS URL.** Anthropic's infrastructure makes the
  connection, not your machine, so `http://localhost:3000/api/mcp` will not work
  as a custom connector — deploy to Railway first and use that URL. (Claude Code
  and Codex run locally and *can* reach localhost, which is why they work
  against a dev server.)
- **Claude Code**:

  ```bash
  claude mcp add --transport http notemesh https://<your-app>/api/mcp
  ```

- **Codex** — add to `~/.codex/config.toml`, then `codex mcp login notemesh`:

  ```toml
  [mcp_servers.notemesh]
  url = "https://<your-app>/api/mcp"
  auth = "oauth"
  default_tools_approval_mode = "approve"
  ```

  `default_tools_approval_mode = "approve"` lets the tools run without
  approving each call. Worth setting: without it Codex prompts per call, and
  because its reported per-call timings are wall-clock, the seconds you spend
  approving are counted as tool latency — which reads as a slow server. A call
  left unapproved long enough also hits Codex's own timeout and can knock the
  whole tool schema out of its session.

- **Anything with a bearer token** — create an API key on the **Setup** tab and
  send it as `Authorization: Bearer <key>` (or `x-api-key: <key>`).

## Cloud storage vaults (rclone)

> **Beta.** CI runs real rclone bisync on every change, but between local
> folders; not every provider has been tried. Keep another copy of the vault
> (Obsidian on a device that syncs the same folder counts) until it has run
> well for you, and report problems as GitHub issues.

Pick **Cloud storage** during setup to sync with a vault folder you already keep
in Dropbox, OneDrive, an S3-compatible bucket (AWS, Cloudflare R2, Wasabi,
MinIO), Backblaze B2, WebDAV (Nextcloud, ownCloud) or SFTP — no subscription and
no git. The server runs [rclone bisync](https://rclone.org/bisync/) between its
copy and that folder.

There are two ways to give it access:

- **Keys** — a form for the providers that sign in with a key or password: S3,
  B2, WebDAV and SFTP. Nothing expires and nothing needs a browser.
- **Paste a config** — for everything else, Dropbox and OneDrive included.
  Their sign-in opens a browser, which this server does not have, so do it once
  on your own computer: install rclone, run `rclone config`, add the remote
  and sign in, then paste the file `rclone config file` names into the
  wizard. Any of rclone's 70-odd providers works this way.

Both are stored AES-256-GCM encrypted. rclone needs the config as a file while
it runs, and rewrites it when it renews a Dropbox or OneDrive token, so it is
written to `/data/rclone/rclone.conf` (mode 0600) for each run and the renewed
token is encrypted back into the database afterwards. Remotes that point at the
server's own disk (rclone's `local` type) are refused.

How it behaves:

- **Writes land on disk immediately** and reach the remote on the next run:
  about ten seconds after the assistant stops writing, and every minute in any
  case for changes from your other devices.
- **Conflicts keep both versions.** When the same note changed on both sides
  between runs, the newer version keeps its name and the other is saved beside
  it as `Note.conflict1.md`, on both sides. The Status tab lists it, and your
  assistant is told.
- **Per-device clutter stays behind.** `.obsidian/workspace*.json`,
  `.obsidian/cache`, `.trash` and `.DS_Store` are not synced; the rest of
  `.obsidian`, which `daily_note` reads, is.
- **bisync can pause itself.** If its record of the last run is lost, or a
  run would delete more than half the files on one side — how a dropped
  connection or a renamed top folder looks — it stops rather than guess. The
  Status tab then offers **Resync**, which copies each side to the other and
  deletes nothing, or **Apply deletions**, for when you meant it. Its record
  is kept on the volume, so a redeploy does not cause this.
- **Credentials that stop working** (a revoked key, an expired sign-in) pause
  sync with **Update credentials** on the Status tab, which reopens the setup
  step with your vault in place.

If you prefer rclone's own tools, `railway ssh` opens a shell in the running
container, where `rclone --config /data/rclone/rclone.conf …` works against
the same configuration.

**iCloud Drive is not supported, by design.** rclone's iCloud backend is
experimental, accepts only your full Apple ID password (not an app-specific
one), and needs an interactive sign-in again every 30 days — so the server
would hold the key to your whole Apple account and still stop syncing monthly.

## How writes propagate (read this before testing)

The server keeps **its own replica** of your vault at `$DATA_DIR/vault`. MCP
write tools use synchronous filesystem writes, so a change is on the server's
disk before the tool returns — measured at ≤0.2 ms over 40 consecutive writes.

Reaching your *other* devices is a separate step: the sync backend (`ob sync`,
a git push, or an rclone bisync run) uploads the change and each device
downloads it. That round-trip is **seconds to minutes** and batches multiple
edits together.

This matters when verifying a write. If you check a different copy of the vault
— your desktop Obsidian vault, say — the change is legitimately absent until
sync delivers it, which looks exactly like a write that never flushed. Verify
against the path reported by `get_vault_info` (`vaultPath`), not another copy.

## Size limits

| Limit | Value | Applies to |
| --- | --- | --- |
| List results | 100 default, 500 max | `list_notes`, `list_attachments`, `list_directory`, `list_folders`, `list_tags`, `notes_by_tag`, `list_tasks`, `list_link_issues`, `find_in_note` (matches counted up to 10,000) |
| Search results | 20 default, 100 max | `search_vault` |
| Note read window | 2,000 lines or 100 KB, whichever first | `read_note`, `daily_note` read |
| Attachment inlined | 1 MB | `read_attachment` — larger files come back as a 15-minute signed download URL |
| Note indexed | 1 MB | larger notes are listed (with `indexed: false`) and readable, but absent from search, tags, tasks and links |
| Note read or written | 10 MB | `read_note` pages through it; `create_note`, `edit_note`, `update_note`, `append_to_note` and `prepend_to_note` refuse a result over the limit |
| Full replace | one read window | `update_note` on a note over 2,000 lines or 100 KB needs `expectedLines`, the `totalLines` that `read_note` reported |
| Disk headroom | warns under 100 MB free, critical under 50 MB (both adjustable, see **Optional settings**) | a write that would leave less than the reserve (the critical threshold, or the index database's size if larger) is refused with a message naming the fix |
| Request body | 4 MB | `/api/mcp` — the ceiling on a single `create_note`/`update_note` |

The data volume is the hard ceiling: Railway does not grow it on its own, and a
full one does not fail gracefully. The server watches it — the Status tab shows
the bar, `get_vault_info` reports `disk.level`, and the log says when it crosses
a line. Grow the volume *before* it is full: the resize is then live, with no
downtime; at 100% it goes offline and restarts the service. Plan ceilings are
0.5 GB on Free and Trial, 5 GB on Hobby and 50 GB on Pro, and Pro can also set
a disk-usage monitor in Railway's own metrics.

**Alerts.** When something needs the operator — sync stopped on rejected
credentials, sync failing for over fifteen minutes, no vault linked, the volume
low, the index rebuilding or failed, notes too large to index, the server
reached at a different origin than configured — every tool result carries an
extra text block beginning `NoteMesh:` after the fenced payload: on every call
while the condition holds, gone when it does not. Vault content is always
inside the boundary markers, so an unfenced `NoteMesh:` block is the server by
construction, and the boundary explanation says so. A git conflict the server
resolved by writing a conflicted copy is delivered the same way, once per
connector.

## Running the image elsewhere

Every release is also published as a container image, for two architectures,
under the same version on two registries:

```bash
docker pull ghcr.io/changenode/notemesh:1.2.0
docker pull wiverson/notemesh:1.2.0
```

The Railway template keeps building from this repository's `Dockerfile`, and
its update flow is unchanged; the image is for pinning an exact version, for
Railway's deploy-from-image option, for any other Docker host, and for the
registry listings. It is the same image CI builds and checks on every push:
`tini` as PID 1, the server running as the unprivileged `node` user, git,
git-lfs, rclone and the Obsidian CLI included. It needs a volume at `/data` and an
`ENCRYPTION_KEY`; `BASE_URL` is the public origin the server is reached at.

```bash
docker run -d --name notemesh -p 3000:3000 \
  -v notemesh-data:/data \
  -e ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  -e BASE_URL=https://notes.example.com \
  ghcr.io/changenode/notemesh:1.2.0
```

Each release on GitHub carries the changelog section for that version, the
pull commands, and the image digest; the `ghcr.io` image also carries a
build-provenance attestation.

`read_note` returns `{totalLines, offset, count, hasMore}` alongside `content`,
so a long note is paged with `offset` rather than dumped in one response — a
465 KB note would otherwise be ~121k tokens in a single tool call.

Binary files are refused by the text read path (detected by content, not just
extension) and served by `read_attachment`, which returns images as viewable
image content. Anything over 1 MB is not inlined; the result carries a
short-lived signed URL instead, which is a direct download for you rather than
something the model can see — MCP clients do not fetch links out of tool
results. Reading a JPEG as
text previously produced a 12 MB response of replacement characters.

## Optional settings

Nothing here needs setting. Each is an environment variable on the service
(Railway: **Variables**), read at boot, with a default that suits a personal
vault. A value that is not a whole number in range is ignored with a warning in
the log, and the default applies.

| Variable | Default | Range | What it does |
| --- | --- | --- | --- |
| `ACCESS_TOKEN_TTL_SECONDS` | `604800` (7 days) | 300 – 1209600 | Lifetime of an OAuth access token. Revoking a connector ends its access on the next request regardless. |
| `MAX_OAUTH_CLIENTS` | `50` | 5 – 1000 | Most OAuth clients that may register. Unused clients older than a day are pruned before the count. The **Security** tab shows the value in force. |
| `DISK_WARN_BYTES` | `100000000` (100 MB) | 1 MB – 1 TB | Free space below which the Status tab and every tool result warn. Kept above the critical threshold: if it is not, it becomes twice that. |
| `DISK_CRITICAL_BYTES` | `50000000` (50 MB) | 1 MB – 1 TB | Free space below which the warning turns critical. Also the least a write must leave free, or the index database's size if larger. |

## Security model

- Credentials stored depend on the backend. Obsidian Sync needs your **account
  password**, because the sync client re-authenticates with it. Git needs only a
  **scoped access token** for one repository, which you can revoke without
  touching anything else. Cloud storage needs the provider's key, or rclone's
  token for Dropbox and OneDrive, which you can revoke at the provider. All
  are AES-256-GCM encrypted at rest.
- Single-user: exactly one admin account. Sign-up is open only while the
  instance is unclaimed **and** the process has been up for less than 30
  minutes; after that the server locks down and a restart is required to
  reopen the window. Once claimed, sign-up closes permanently.
- The server holds your Obsidian account credentials and the vault E2E
  password (AES-256-GCM encrypted with a key derived from `ENCRYPTION_KEY`) so
  the sync daemon can re-authenticate. Treat the Railway project as sensitive.
- The built-in OAuth 2.1 authorization server (Better Auth) supports PKCE and
  dynamic client registration; every client authorization requires your
  explicit approval while signed in as admin.
- MCP tool access is scoped (`vault:read` / `vault:write`); note deletion is an
  opt-in setting on top of that.
- Path traversal, symlinks, and the `.obsidian` config directory are blocked
  from all MCP file operations.
- OAuth access tokens last a week (`ACCESS_TOKEN_TTL_SECONDS`), refresh tokens
  thirty days. Expiry is not what ends a revoked connector's access: every
  request checks that the client still exists, so revoking it on the
  **Status** tab takes effect on its next call.
- Only *failed* authentication is throttled. A request carrying a valid API key
  or OAuth token is never rate-limited, so a busy agent is unaffected; the limit
  exists to damp anonymous probing.

The **Security** tab renders this as the live state of your instance rather than
prose: whether you're on HTTPS, whether client IPs are visible to the throttle,
how many keys/clients/tokens currently hold access, what's being blocked right
now, and which endpoints are exposed with what auth.

## Local development

```bash
pnpm install
cp .env.example .env   # fill in ENCRYPTION_KEY (openssl rand -base64 32)
pnpm dev
```

Visit `http://localhost:3000/setup`. Without an Obsidian account you can still
exercise the MCP endpoint: drop some `.md` files under `data/vault/`, mark the
instance configured (`sqlite3 data/app.sqlite "INSERT INTO settings (key,value)
VALUES ('vault_configured','true')"`), create an API key from the dashboard,
and point [MCP Inspector](https://github.com/modelcontextprotocol/inspector)
at `http://localhost:3000/api/mcp`.

## Architecture

One Node process (SolidStart) plus the sync backend chosen at setup:

- **SolidStart app** — admin dashboard, setup wizard, OAuth authorization
  server (Better Auth + oauth-provider plugin), and the MCP endpoint
  (`@modelcontextprotocol/sdk`, stateless Streamable HTTP).
- **Sync backend**, one of:
  - **`ob sync --continuous`** — the official Obsidian Headless client, spawned
    and supervised with backoff/re-auth detection. `HOME` is pointed at the
    volume so its session survives restarts.
  - **git** — the `git` CLI, run to pull on a timer and to commit and push
    shortly after each write.
  - **rclone bisync** (beta) — run the same way, between the vault and the
    cloud storage folder.
- **SQLite** (`/data/app.sqlite`) — auth tables, OAuth clients/tokens, API
  keys, settings, and an FTS5 index over the vault (rebuilt by a chokidar
  watcher on every file change) powering search, links, tags, and tasks.

## Licence

Copyright &copy; 2026 [ChangeNode](https://changenode.com/) (Will Iverson). See [COPYRIGHT](COPYRIGHT).

NoteMesh is dual-licensed.

- **[AGPL-3.0](LICENSE)** for everyone. Free to use, modify, and self-host.
  Running your own instance triggers no obligation — it is single-user by
  design, so you are the only user of your service and you already have the
  source.
- **A commercial licence** if you want to offer NoteMesh to *other people* as a
  hosted service without publishing your source. See
  [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).

Contributions require a CLA so that arrangement keeps working — see
[CONTRIBUTING.md](CONTRIBUTING.md).

Note that the Obsidian Sync backend spawns Obsidian's official headless client,
which npm publishes as `UNLICENSED` (proprietary, Dynalist Inc.). Nothing here
relicenses it: it is run as a separate process and installed from npm by
whoever deploys NoteMesh.
