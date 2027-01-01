# Changelog

## How updates reach you

Railway template updates are **opt-in**. When a change lands on this repo's root
branch, Railway detects it and notifies everyone running the template; each
person chooses whether to apply it, and when. Nothing is pushed to a running
deployment.

That makes this file the entire basis for that decision, so entries are written
for it: what changes for you, and whether you have to do anything. Railway does
not read this file or require any particular format — it just recommends keeping
one — so the format here is [Keep a Changelog](https://keepachangelog.com), and
versions follow [semantic versioning](https://semver.org).

### Every release opens with what it costs you

Redeploying is almost always the whole job, so each entry starts with one line
saying so, and you can stop reading there:

> **Taking this update:** redeploy. Nothing else.

That is the default because of how the server is built, not by luck. Your
volume survives a deploy, so the vault and the database are untouched. The
search index is derived from the vault and rebuilt from scratch on every boot,
so changes to how notes are parsed or indexed apply on their own. Schema changes
are additive and run themselves. And no update will ever add a required
variable, because an update cannot set one for you.

When something does need you, the line says that instead, and the detail
follows:

> **Taking this update:** ⚠️ **Action required** — see below.

Two labels appear inside entries:

- **Action required** — you have to do something after redeploying. Applying an
  update never edits your Railway variables or your volume, so anything
  depending on either is called out rather than left as a bullet to spot.
- **Breaking** — a change to the MCP tool surface: tool names, arguments, or
  the shape of what they return. Not work for you, but your *clients* cache the
  tool list when they connect, so one may need reconnecting.

If a release is quiet, that is the information. The intent is that the rare
entry needing your attention cannot get lost among routine ones.

## 1.4.3 — 2027-01-01

**Taking this update:** redeploy. Nothing else.

### Fixed

- **Removing a note's last property no longer turns part of its body into
  properties.** When the body itself opened with a `---` block — a horizontal
  rule above a few lines and another rule, say — removing the last property
  wrote the body bare, and that block was then read as the note's
  frontmatter. An empty frontmatter block now stays in front of such a body.

### Changed

- **Every structured edit checks itself before it writes** (#76). `edit_section`,
  `edit_table`, appending and prepending (to a note, a heading or a daily
  note), `toggle_task`, `set_property` and `remove_property` now compare the
  note before and after, and refuse to write if anything outside what was
  asked would change: lines around a section or block, the rows around a
  table, any line but the task's checkbox, or a note's body for a property
  edit. A refusal says so, writes nothing, and is logged as `edit.refused`.
  Correct edits are unaffected; the first bug this caught is the one above.

## 1.4.2 — 2026-12-29

**Taking this update:** redeploy. Nothing else.

### Fixed

- **Settings: a timezone the server refuses now says so.** Typing a name it
  does not recognise used to leave the name in the field as if it had been
  saved, with no message, while the old timezone stayed in force. The page now
  shows the server's reason and the field goes back to the saved timezone.

- **A `<!--` in the middle of a line no longer hides the rest of the note.**
  Written in a sentence or a table cell, an opener with no closer used to
  start a comment that ran to the next `-->` or the end of the note: the
  headings, tasks, tags and links after it dropped out of search and the
  outline, and `edit_section` and `edit_table` could no longer find the
  blocks and table rows there. As in CommonMark, only a line that starts with
  `<!--` now opens a comment that spans lines. Found by the new property
  tests (#76). The index is rebuilt on start, so redeploying is enough.

- **Stopped sync stays stopped.** On the git and cloud storage backends, a
  sync run that finished after a stop set the state back to running: so did
  **Manual Sync** on a stopped service, and so did a run that a tool's write
  scheduled. The Status tab then showed Running, with a Stop button, while
  nothing was scheduled to sync. Now only Start leaves the stopped state; a
  manual run reports in the log, and a write made while stopped is published
  by the first run after Start. Found by a new model-based test that runs
  random sequences of start, stop, writes and manual syncs (#76).

- **Security** — `node-forge` to 1.5.0, for two high advisories published on
  2026-12-28 (certificate checks). Only the development server uses it;
  nothing in the production image does.

### Changed

- Stricter static checks (#76): ESLint now reads TypeScript types and refuses
  unhandled promises, promises passed where nothing will wait for them, and
  `any` outside tests. Nothing changes for you; it closes off the class of bug
  behind the git start/stop race fixed in 1.4.0.

## 1.4.1 — 2026-12-28

**Taking this update:** redeploy. Nothing else.

### Fixed

- **Security** — Better Auth to 1.7.32, for an advisory reported since 1.4.0
  (high): a phone number could be claimed before it was verified. NoteMesh
  does not use Better Auth's phone-number sign-in, so the flaw was not
  reachable here, but the library runs in the server. Its database schema is
  unchanged from 1.7.14: an instance created on 1.4.0 upgrades in place and
  its account still signs in. The MCP SDK moves to 1.32.3. `parse5` is
  overridden to 8.1.1 (high, a denial of service); only Solid's JSX compiler
  uses it, at build time, and the built pages are byte-for-byte the same. The
  four left are moderate advisories in `glob` and `minimatch`, build tooling
  fixed only in new majors that vinxi does not accept.

## 1.4.0 — 2026-12-18

**Taking this update:** redeploy. Nothing else.

### Added

- **Addressed edits** (#65). An assistant can now change one part of a long
  note by naming it, instead of quoting the text back or rewriting the note:
  - `get_document_map` lists what can be named: headings with the extent of
    their sections and the headings above them, block ids (`^id`), tables
    with their columns, and frontmatter properties.
  - `edit_section` replaces, appends to, prepends to or deletes a heading's
    section, a block, or a property. A heading whose text repeats is named by
    its path, such as `Projects > Notes`, or by its line.
  - `read_table` and `edit_table` read a markdown table as rows of cells, and
    append, insert, replace or delete rows without rewriting the table.
  - `copy_note` duplicates a note, for instance a template.
  - Every read that returns a note now returns its `version`, and every write
    that names a note takes it back as `ifMatch`. If the note has changed
    since it was read — in Obsidian, or by another assistant — the write is
    refused and nothing changes.

  With these the server offers 38 tools covering notes, attachments, daily
  notes, search, properties, tasks, links and tags.

- **Sync with cloud storage you already use** (#30), in **beta**. A third
  way to connect the vault, beside Obsidian Sync and git: a folder in Dropbox, OneDrive, an
  S3-compatible bucket, Backblaze B2, WebDAV or SFTP, kept in step by rclone
  bisync. Key-based providers have a form in the setup wizard; Dropbox,
  OneDrive and the rest are set up with `rclone config` on your own computer
  and pasted in. See **Cloud storage vaults** in the README, including why
  iCloud Drive is not supported. This changes nothing for an existing
  instance: the backend is chosen once, at setup. Beta because it has been
  tested against real rclone but not yet against every provider; keep another
  copy of the vault until it has run well for you.

- **Status tab: credentials for git, too.** When a git host rejected the
  token, the Status tab used to show the Obsidian sign-in form, which could
  not fix it. It now offers **Update credentials**, which reopens the setup
  step with the vault in place. Cloud storage uses the same.

### Changed

- **claude.ai connectors stop asking to reconnect** (#68). Four causes on the
  server side, each a reason for a client to drop its grant:
  - Token checks no longer make a round trip through your public address.
    The server used to fetch its own signing keys from `BASE_URL`, out
    through Railway's edge, tunnel or proxy and back in. A hiccup on that trip
    answered a valid token with 401, which is what makes a client discard its
    grant. The keys are now read in-process.
  - Access tokens last a week instead of an hour, so there are fewer renewals
    to go wrong. Revocation does not depend on expiry: every request checks
    the connector still exists. `ACCESS_TOKEN_TTL_SECONDS` sets it (see
    **Optional settings** in the README).
  - A client on the newer 2026-07-28 protocol that opens with a probe now gets
    an empty 400, the signal that tells it to fall back to `initialize`. The
    previous 400 looked like a modern error, and claude.ai sometimes stopped
    there.
  - `/.well-known/oauth-protected-resource/api/mcp`, the address RFC 9728
    gives for this server's metadata, returns the metadata instead of the
    dashboard's HTML.

  Existing connectors keep their one-hour tokens until they next renew.

- **The OAuth client cap is configurable** (#29). `MAX_OAUTH_CLIENTS` sets how
  many clients may register (default 50, from 5 to 1000). The **Security** tab
  shows the value in force, and a refused registration now says where to
  revoke unused connectors instead of only "too many".

- **Disk headroom thresholds are configurable** (#47). `DISK_WARN_BYTES` and
  `DISK_CRITICAL_BYTES` move the warning and critical levels from their 100 MB
  and 50 MB defaults, for a vault heavy with attachments or a host where
  100 MB is nothing. The critical level is also the space a write must leave.
  The Status tab, the assistant's alerts and `get_vault_info` state the values
  in force.

- **The database stays compact, and shows its size** (#3). The **Settings**
  tab has a new **Database** section: the size of `app.sqlite`, how much of it
  is free space, and row counts for the index and sign-in tables. Expired
  sessions and tokens are cleared daily. Each index rebuild now merges the
  full-text index afterwards instead of leaving it fragmented. **Compact
  Database** returns free space to the volume; it is refused if the disk is
  too full to do it safely.

### Fixed

- **git: stopping sync during start-up really stops it.** A stop that came
  while the backend was still reading commit times let the first sync run
  anyway, after the stop. Relinking a vault stops sync and then clones, so the
  late run could collide with the clone ("Clone succeeded, but checkout
  failed"). The Status tab also showed the backend idle during that start-up
  work; it now shows it busy.

- **Security** — dependency overrides raised to clear 42 of the 47 advisories
  `pnpm audit --prod` reported since 1.3.1 (2 critical, 24 high). Only Hono
  and its Node adapter reach the running server: the MCP SDK's HTTP transport
  uses the adapter to convert each `/api/mcp` request. None of their advisories
  apply to that use (no Hono router, mounts, CSRF middleware or WebSocket
  upgrades), but both ship in the image, so they move to 4.13.27 and 2.1.13.
  The critical and high advisories — Vite's dev server, node-tar, and
  cross-spawn on Windows — are in build tooling and never run in the server.
  node-tar moves a major, to 8; only nitro's build-time file tracer reaches
  it, and the build and every test pass. The five left are moderate advisories
  in `glob` and `minimatch`, also build tooling, fixed only in new majors that
  vinxi does not accept.

## 1.3.1 — 2026-10-29

**Taking this update:** redeploy. Nothing else.

### Fixed

- **Security** — dependencies updated to clear 53 of the 54 advisories `pnpm
  audit` reported (3 critical, 19 high). The ones that reach the running
  server: Better Auth to 1.7.14 (OAuth state reusable as a magic link; OAuth
  proxy sign-in as another user), the MCP SDK to 1.32 (bearer-token and
  per-session checks in the HTTP transport), seroval (deserialization of
  attacker-chosen callables), and Express's `proxy-addr` and `body-parser`
  (IP spoofing, DoS). zod moves to 4. The rest are build and test tooling.
  The one left, a low-severity `deepmerge` advisory used only at build time,
  has no fixed release yet.

- **Upgrade safety** — Better Auth 1.7.3 and later remove the account table's
  `issuer` column, which 1.7.0–1.7.2 required, and refuse to start while it
  is there. Every deployment set up on 1.3.0 has it. The server now drops the
  column and its index before migrating; the value was the same constant on
  every row here, so nothing is lost. Tested against a database written by
  1.3.0 and one upgraded from 1.2.

- Better Auth now checks the database schema on every call. The dashboard's
  request gate called it before the auth tables were created, so on a
  brand-new instance its first request would have failed with a 500. The gate
  now creates the tables first, as every other entry point already did.

## 1.3.0 — 2026-09-09

**Taking this update:** redeploy, then restart or reconnect your MCP client so it
sees the four new tools: `list_directory`, `find_in_note`, `move_folder` and
`delete_folder`. Clients cache the tool list when they connect; the tools that
gained arguments work either way, since every new argument is optional. One
default changed: `move_note` now rewrites links, as described under Changed.

### Added

- **`list_directory`** — one level of the vault the way `ls` shows it: files
  and folders side by side, each with a name, path, kind, modified time and
  size. A folder's time is the newest thing beneath it and its size the bytes
  beneath, read from the index; a folder with nothing indexed under it shows
  its own mtime and says so with `modifiedFrom: "folder"`. Pass an entry's
  path back to descend.

- **`find_in_note`** — where text occurs in one note, by line: every match with
  its line, column and the line's text, optionally with the lines around it,
  paged like a listing. Locating a passage in a note too long to read at once
  meant paging `read_note` in windows, or using `preview_edit` as a grep.
  Literal and case-insensitive. A line over 160 characters comes back as a
  window around the match, and `windowStart` says where that window begins, so
  `column` still locates the match inside it; context lines are cut at the
  same width.

- **`move_folder`** and **`delete_folder`** — a folder could be created through
  a note's path and then never touched. `move_folder` renames or moves one with
  everything in it and fixes every link to anything inside, as `move_note` now
  does for one note. `delete_folder` removes an empty folder and refuses one
  with anything in it; it appears under the same setting as `delete_note`.
  There is no create: git cannot store an empty folder, so one made here would
  not survive a sync on that backend. With these the server offers
  33 tools covering notes, attachments, daily notes, search, properties,
  tasks, links and tags.

- **`heading`** on `append_to_note` and `prepend_to_note` — "add this under
  Ideas" is the most common Obsidian append, and it took `get_outline` plus a
  hand-built `edit_note`. Append goes at the end of the heading's section,
  before the next heading of the same or a higher level; prepend goes directly
  under the heading. The heading must occur once; the refusal names the lines,
  and a missing heading names the headings the note has.

- **`name`** on the three listing tools — find a file by filename: a glob over
  the whole name when it has `*` or `?` (`2026-08*`, `*.png`), otherwise a
  fragment matched anywhere. Case-insensitive.

- **`folder`, `modifiedAfter` and `sort`** on `search_vault`, and `modified` on
  every hit. "What did I write about X this month in Projects" was two tools
  and a join by hand. `sort: "modified"` orders newest first instead of by
  relevance; the count is of the narrowed set, so `hasMore` stays honest.

- **Settings sync is turned on for every Obsidian-synced vault.** A vault
  linked before 1.1 never had Obsidian's config sync on, so its
  `daily-notes.json` stayed on your machine, the daemon reported "config
  syncing disabled", and the only route was re-linking through the wizard.
  The server now turns it on once every time it starts, best effort, with a
  line in the sync log; the file arrives with the next sync. It also asks for
  Obsidian's app settings alongside the core plugin ones, for features that
  will read them.

- **`unique_note` follows your Unique Note Creator settings**, as `daily_note`
  follows Daily Notes: the folder, the filename format (time tokens included,
  brackets literal) and the template from `zk-prefixer.json`, with the
  Templates plugin's date and time formats inside the template. Without the
  file it is `YYYYMMDDHHmm.md` at the vault root, as before.

- **`create_note` honours your default location for new notes.** A bare
  filename goes to the folder Obsidian's *Default location for new notes*
  names, when it names one; a path with a folder goes exactly there, as
  before. The Settings tab shows both locations beside the daily note's.

- **`daily_note` applies your template.** The *Template file location* setting
  was read and shown on the Settings tab but a note created from here started
  empty. It now starts from the template, with `{{title}}`, `{{date}}` and
  `{{time}}` filled the way Obsidian fills them, formats included. A missing
  template still gives an empty note rather than a refusal.

- **`created`** beside `modified` on every listing, and `sort: "created"`. The
  same git pass gives it for free: the oldest commit mentioning the path,
  where modified is the newest. Files git has not seen use the filesystem's
  birthtime. It is never later than modified.

- **Sorting and narrowing** on `list_notes`, `list_attachments` and
  `list_directory`: `sort` by `name` (the default), `modified` or `size`,
  `order` (`asc` or `desc`; by modified or size the default is newest or largest
  first), and `modifiedAfter`, which keeps only what changed after an instant.
  All three apply before paging, so `total` and `hasMore` describe the narrowed
  list and page two follows page one under the same order. `sort: "modified"`
  is the recently-updated list; `modifiedAfter: "2026-09-01"` is what changed
  this month. The instant can be an ISO 8601 timestamp, or a bare date meaning
  midnight in the timezone the Settings tab holds (the one daily notes use); a
  timestamp without an offset is read on that clock too.

### Changed

- **`move_note` rewrites links.** It used to rename the file and nothing else,
  so an assistant renaming a note silently orphaned its backlinks; Obsidian
  rewrites them on a rename inside the app, and now so does this. Every
  `[[wikilink]]` that resolved to the note is rewritten, keeping its alias,
  heading or block suffix and its form: a bare name stays bare unless the new
  name is shared with another file, in which case it becomes a path. Links
  inside code fences and inline code are left alone. The result says how many
  links in which notes changed. `updateLinks: false` is the old behaviour.

- Every listing now carries **`modified`**, an ISO 8601 timestamp in the
  configured timezone, meaning the last change a person made. On a git-synced
  vault that is the commit that last touched the file. Until now the only time
  on offer was the file's mtime, and on the git backend a pull sets every
  pulled file's mtime to the moment of the pull, so a listing said the whole
  vault changed at the last sync. The server now reads git's own record once
  at start and again after every pull, and falls back to the mtime for files
  git has no opinion on — an Obsidian-synced vault, where sync preserves the
  mtime and it was right all along, or a note a tool wrote a moment ago. The
  raw `mtime` stays beside it, unchanged, for anything that compared it.

- The index gains a `modified` column on notes and attachments. It is added
  to an existing database on boot and filled by the rebuild, so there is
  nothing to do.

### Security

From a review of this branch before release. None of these change how the
server is set up or used; the first three close ways a single tool call could
hold or crash the server, which matters because vault content can steer the
assistant that makes the calls.

- **`find_in_note` is literal only.** A regular-expression option was on this
  branch for a day. A nine-character pattern such as `^(a+)+$` holds the event
  loop for seconds against a short line, and nothing short of a second engine
  makes that safe. The scan is also budgeted now: matches are counted up to
  the cap and only the requested page is built, so a note that is one enormous
  line of a repeated character costs a count, not an allocation per match.

- **The `name` glob no longer becomes a regular expression.** `*a*a*a*a*` made
  a backtracking regex take seconds against an ordinary filename; the matcher
  is now the two-pointer wildcard match, bounded by the product of the two
  lengths, and the pattern is capped at 200 characters.

- **The signed attachment download streams.** It read the whole file into
  memory before answering, whatever its size, and a synced vault can hold a
  video: one valid download of a two-gigabyte file took the process down. It
  now streams from the verified descriptor with backpressure, so a slow client
  costs a few chunks in flight rather than the file.

- **Notes are written atomically.** A note was opened with `O_TRUNC`, so a
  write that failed after the open — the disk full after all, the process
  killed — left it empty or half written. The bytes now go to a temporary
  file beside it, are synced, and are renamed over it: the note is the old
  version or the new one, never anything else.

- **Reads and writes verify where the descriptor landed.** `O_NOFOLLOW` guards
  the final path component only; a directory above it swapped for a symlink by
  sync between the check and the open is followed by the kernel. On Linux the
  server now asks where the descriptor is and refuses if that is not under the
  vault. Move and delete have no descriptor form in Node and keep the
  resolve-time check; SECURITY.md describes the boundary.

- **The workflows pin every action to a commit**, with Dependabot moving the
  pins, and `pnpm audit` now fails CI at high or critical instead of being
  advisory; a reviewed exception goes in `pnpm-workspace.yaml` with its reason.

## 1.2.1 — 2026-09-07

**Taking this update:** redeploy. Nothing else.

### Changed

- The server runs on Node 24 — the image, CI and the `engines` field all
  move together. Nothing changes in what it does; Node 22 reaches the end of
  its active line first, and the image should not be the last thing on it.

### Added

- Every release is now published as a container image, for amd64 and arm64,
  as `ghcr.io/changenode/notemesh` and `wiverson/notemesh` under the version,
  the minor line and `latest`, with a GitHub Release carrying that version's
  section of this file. The Railway template keeps building from source and
  its update flow is unchanged; the image is for pinning a version, for other
  Docker hosts, and for the registry listings. See the README.

## 1.2.0 — 2026-09-06

**Taking this update:** redeploy. Nothing else. A security release: fourteen
findings from an external review, none of them changing how you use the
server. The first boot after the update migrates the account table for the
Better Auth upgrade on its own, and existing connectors, API keys and consents
carry over.

### Fixed

- **Security** — Better Auth and its OAuth provider move to the 1.7 line,
  which closes GHSA-p2fr-6hmx-4528: a connector's token is now bound to the
  resource it was authorised for and cannot be widened at the token endpoint.
  It was never exploitable on this server, which has one user and one
  resource, but it was open. The upgrade needed one thing the library could
  not do on its own: 1.7 adds a required `issuer` column to the account
  table, and its migrator refuses to add one to a table that already has
  rows rather than guess a value. Every account here is an email-and-password
  one, so the server fills it in before the migrator runs; an existing
  deployment boots, migrates and signs in as before, and a test proves it
  against a 1.6-shaped database. Existing connectors, API keys and
  consents carry over. Reported in an external review (#55).

- **Security** — the container no longer runs as root. The server, the
  Obsidian sync daemon and every git command run as the image's unprivileged
  `node` user; root is kept only for the moment at start that makes the data
  volume writable by that user, which a volume mounted for the first time, or
  one written by an earlier image, is not. Nothing to do on redeploy: the
  entrypoint takes ownership of an existing volume once, and CI boots the
  image against exactly that case. `/app` is read-only to the server from now
  on. Reported in an external review (#61).

- **Security** — every page and API response now carries browser security
  headers: a content security policy that forbids framing (so the dashboard
  and the OAuth consent page cannot be clickjacked), plugins, `<base>`
  redirection and cross-origin form submission; `nosniff`; a no-referrer
  policy; and a permissions policy denying the hardware the admin UI never
  uses. The signed attachment link keeps its own stricter policy. Strict
  transport security is sent only by an HTTPS deployment, and only on a
  request that actually arrived over HTTPS, so a plain-HTTP instance never
  locks a browser out of itself. Inline scripts stay allowed: the framework
  hydrates with them, and a policy that pretended otherwise would block
  nothing. Reported in an external review (#60).

- **Security** — the throttle on failed MCP authentication now bounds work
  and memory, not only the status code. A source past its limit used to have
  every further request authenticated in full — the guessing went on at the
  same cost and only the answer changed to 429. It is now refused before any
  authentication work when it presents a credential already seen failing
  (remembered by digest, never raw) or none at all; a credential the server
  has never judged is still judged, so a valid client behind a blocked
  address — a shared NAT — is never turned away unverified. The maps behind
  the throttle have a hard ceiling, evicting expired entries first and then
  the oldest, so memory cannot grow with the number of addresses an attacker
  can appear from. The Security tab shows requests that reached
  authentication beside those refused before it. Reported in an external
  review (#56).

- **Security** — the git setup step refuses a remote URL with credentials in
  it (`https://user:token@host/…`) and says where they go instead: the
  username and token fields, where they are stored encrypted and handed to
  git for the one command that needs them. A URL of that form would have put
  the token in plaintext settings, in the repository's config, in the log
  line naming the remote and on the Status tab. A remote stored that way
  under an earlier version still works; it is shown with the credentials
  blanked, and the log says on every start to move them. Reported in an
  external review (#59).

- **Security** — a name the server quotes inside a `NoteMesh:` alert or
  notice now travels between the boundary markers. The 1.1.0 design says an
  unfenced `NoteMesh:` block is the server speaking, and a model may trust
  it; the conflict notice then quoted a note's path — a filename, which can be
  a sentence aimed at the model — and the origin alert quoted the request's
  own `Host` header, unmarked, inside that trusted prose. The server's words
  stay outside the fence; every name lifted from the vault or the request
  sits inside it, and the boundary explanation says so. Reported in an
  external review (#58).

- **Security** — the Origin check on the MCP endpoint and the dashboard's
  own API is an allowlist now: the configured base URL's origin, scheme and
  port included, and nothing else. It used to accept any Origin whose host
  matched the request's own Host header — meant as leniency for a dashboard
  reached at a domain the server was not configured with — and under DNS
  rebinding both headers carry the attacker's name, so the comparison proved
  nothing. Authentication still stood behind it, but the check the MCP
  specification requires was not doing its job. The leniency was hollow in
  any case: sign-in from an unconfigured origin was already refused, so
  such a dashboard never got past the login page. Connectors are unaffected;
  they send no Origin. On Railway the allowed origin now comes from the
  service's public domain, as the rest of the server already did; the old
  check read `BASE_URL` alone. Reported in an external review (#51).

- **Security** — only one admin account can be created, and the database
  itself enforces it. The claim check counted users and then Better Auth
  inserted one, with nothing atomic between, so several claims arriving in
  the same instant could all succeed — ten requests, ten admins, and no
  way to tell them apart afterwards. A trigger on the user table now refuses
  any insert once a row exists, inside the insert's own transaction; a
  claim that loses that race gets the same "already claimed" refusal as a
  late one. An instance that was claimed more than once under an earlier
  version is reported on boot, in the log and as a `NoteMesh:` alert, with
  the recovery steps in SECURITY.md; the server never deletes an account on
  its own. Reported in an external review (#50).

- **Security** — frontmatter is parsed by a YAML-only parser, behind one
  helper every caller shares. The previous library autodetected a language
  from the text after the opening `---` and, for `---js`, ran the block
  through `eval` inside the server — so a note that arrived through sync, a
  shared vault or a write-scoped connector could execute code with the vault,
  the database and the environment in reach. That is closed: a note is
  frontmatter only when its first line is exactly `---`, and everything else
  is note text. Three things came with it. Frontmatter is YAML 1.2 core only,
  so `created: 2026-08-06` is now the string Obsidian means rather than a date
  shifted to midnight UTC, and the quadratic-time `!!omap` path and the old
  parser's unbounded result cache are gone with the library. A block that
  refers to itself, nests too deeply or holds too many values is refused
  rather than aborting the whole index rebuild, and one note that cannot be
  indexed no longer stops the rest. And a note whose frontmatter will not
  parse now gets a clear refusal from `read_properties`, `set_property` and
  `remove_property`, naming the note, instead of the generic failure or a
  second block stacked above the broken one. Reported in an external review
  (#49, #52, #53, #54).

- **Security** — a note is written through a handle opened without following
  symlinks, the way it is read. The path was checked when it was resolved,
  but sync can put a symlink in its place between that check and the write,
  and a write by path would have followed it to wherever it pointed. The
  open refuses instead. Moves and deletes act on a link itself, never its
  target, so they had no equivalent gap. Completes #57 with the attachment
  change below.

- `read_attachment` and the signed download link now read an attachment from
  one open file handle, the way `read_note` has since 1.1.0. They used to look
  the name up four times — a symlink check, two content sniffs, and the read —
  and a symlink swapped in by sync between the check and the read would have
  been followed, serving a file from outside the vault as the attachment.
  Narrow: it needs a symlink pushed into a git-backed vault, timed against a
  read. Closed the same way as the note reader: open once without following,
  and stat, sniff and read from that.

### Internal

- A conformance suite for the sync backends: one script, run against both the
  git backend (a real bare remote) and the Obsidian supervisor (its real
  start path, with a stand-in daemon), asserting what the contract promises —
  every state change stamped, backoff and re-authentication reached and left
  the same way, a local write published on git and ignored on Obsidian, the
  log collapsing repeats. Nothing changes for a user; it pins the seventeen
  state transitions the 1.1.0 alerts read from.

## 1.1.0 — 2026-09-04

**Taking this update:** redeploy, then restart or reconnect your MCP client so it
sees the two new tools, `edit_note` and `preview_edit`. Every existing tool keeps
working in the meantime: clients cache the tool list when they connect, and
nothing was renamed or removed.

### Changed

- **Breaking** — `search_vault` can now be paged, and returns the same envelope
  as every list tool: `{ total, offset, count, hasMore, items }`, with a new
  `offset` argument. It used to return a bare `results` array capped at
  `limit` — default 20, at most 100 — with nothing to say the cut had happened,
  so a query matching 140 notes quietly answered with 100. The key `results`
  is now `items`. Limits are unchanged; clients cache the tool list, not
  result shapes, so nothing needs reconnecting.

- **Breaking** — `update_note` refuses to replace a note longer than one
  `read_note` window (2,000 lines or 100 KB) unless the call carries
  `expectedLines`, the `totalLines` that `read_note` reported; and when it is
  given, on any note, the write is refused if the count no longer matches.
  Nothing connected the read window to the write before: an assistant that
  read the first page of a long note, edited what it saw and replaced the note
  silently discarded the rest — and on the git backend pushed the loss to every
  device before anyone could notice. A short note cannot have been half-read,
  so its replace is unchanged. For changing part of a note, `edit_note` is now
  the right tool, and `update_note` says so.

- **Breaking** — the git backend's **Conflict resolution** setting is gone, and
  with it two of its three options. What remains is the one that was already
  the default: when your devices and the assistant change the same part of the
  same note at once, your version keeps the filename and the assistant's is
  saved beside it as a `(Conflicted copy notemesh …)` file, committed and pushed
  to every device, for you to resolve in Obsidian.

  The two removed options did not work the way they read. *Place conflicts on a
  branch* said the assistant's version would be "visible in a git client" — but
  the branch was never pushed, so it existed only inside the container, and
  recovering it meant a shell into the server. *Inline markers* wrote `<<<<<<<`
  into the note, which the assistant then read as content. Neither could be
  acted on from Obsidian, which is where you are.

  Also gone: the **Conflicting edits parked** state. The server used to stay in
  it until you restarted sync, even though a written copy leaves it with
  nothing to wait for — and it had no way to notice you had merged the copy in
  Obsidian, so it would have nagged forever. Handled conflicts are now listed
  on the Status tab as information, and the state is simply *running*.

  If you had picked one of the removed options, the stored setting is ignored;
  there is nothing to do.

- **Breaking** — `get_links` returns the same envelope as every list tool,
  `{ total, offset, count, hasMore, items }`, with `limit` and `offset`
  arguments, where it returned a bare array. It was the one list without the
  envelope, so a hub note with hundreds of backlinks arrived whole; it pages
  now, and carries the boundary explanation like the rest.

- **Breaking** — `random_note` returns only the note's path, `{ path }`, for
  you to read with `read_note`. It used to return a read window of its own —
  the one note reader that skipped the boundary marker, so a random pick
  reached the assistant unfenced. One way to read a note now, and it is the
  fenced one.

- **Breaking** — `word_count` now means the same thing with and without a
  path. It used to count the whole file, frontmatter included, when given a
  note, and sum body-only words from the index when asked for the vault — so
  a note's own count never added up to the total. Both now count words in the
  body, and both report size in bytes on disk; the `characters` field is
  renamed `bytes` to say so, since it was already bytes on one of the two
  paths and characters on the other.

- **Breaking** — a note over **1 MB** is no longer indexed. It stays listed
  by `list_notes` (with `indexed: false`) and readable through `read_note`'s
  paging, and `get_vault_info` now reports how many such notes there are — but
  it is absent from search, tags, tasks and links. A megabyte of markdown is
  far past the point where tokenising it earns its keep, and a note that size
  was dominating every search it matched. The 10 MB ceiling on *reading* a
  note is unchanged, and is now also the ceiling on writing one: `create_note`,
  `update_note`, `append_to_note` and `prepend_to_note` refuse a result over it
  with a message naming the limit, so a note this server writes is always one
  it can read back.

- Note text that reaches an assistant is now marked as content rather than
  instruction in more places. Headings (`get_outline`), task text
  (`list_tasks`), frontmatter values (`read_properties`) and search snippets are
  wrapped in a per-boot random marker, and every list result carries the
  sentence explaining what the marker means.

  Your vault is not only what you wrote in it — a clipped article, a shared
  folder or a pasted email can carry text aimed at the assistant reading it, and
  it arrives looking exactly like your own notes. This is worth being plain
  about: it helps a model tell data from orders, but a model that ignores the
  marker is the one it was meant to guard against. What actually bounds the
  damage is that no tool here can send anything anywhere — there is no email, no
  web request, no webhook for an injected instruction to call.

  Paths, titles, tags and property names are deliberately left unmarked so they
  can be passed straight back into the next call; the explanation names them
  instead.

- **Breaking** — `get_outline` now returns `{ headings: [...] }` and
  `read_properties` returns `{ properties: {...} }`, each alongside the marker
  and its explanation, where both previously returned the bare value. Clients
  cache the tool list, not the result shape, so nothing needs reconnecting.

### Added

- **The server can now tell the assistant that something is wrong.** The
  failures that matter most were silent — the volume filling, the sync daemon
  stopped on rejected credentials, the index failing to rebuild — and the
  operator found out by opening the dashboard, which is exactly what they do
  not do for weeks, while the assistant talks to the server every day. Every
  tool result now carries the server's alerts as extra text blocks after the
  payload, each beginning `NoteMesh:`. An alert is a state, not an event: it
  is present on every call while the condition holds and absent the moment it
  does not, with fixed wording and coarse numbers so a model that has already
  mentioned it sees nothing new. It sits outside the boundary fence, which is
  what makes it trustworthy — note text is always inside the markers, so an
  unfenced `NoteMesh:` block is the server by construction, and the boundary
  explanation now says so. The conditions: credentials rejected or no longer
  decryptable, sync in backoff (an error after fifteen minutes), no vault
  linked, the volume under 100 MB or 50 MB free, the index rebuilding, failed
  to rebuild, or holding notes too large to index, and the server reached at a
  different origin or over HTTPS while configured as http. At most three
  blocks; the last says how many more are on the Status tab. A git conflict
  the server resolved by writing a conflicted copy is delivered the same way,
  once per connector, naming the copy.

- **Disk headroom.** The server now watches its data volume rather than only
  drawing it. It warns in the log under 100 MB free and calls it critical under
  50 MB — once, when the line is crossed, not every minute — and a write that
  would leave less than the reserve (50 MB, or the index database's own size if
  larger, since SQLite needs room to rewrite itself) is refused with a message
  naming the volume and the fix. A write that fills the disk anyway, the
  index's included, comes back as that same message instead of the generic
  failure. `get_vault_info` reports `disk.availableBytes` and `disk.level`, and
  the Status tab colours its bar from the server's level instead of its own
  percentage rule. The thresholds are absolute on purpose: this is a markdown
  vault, and a percentage reads wrong on both a 0.5 GB Free volume and a 50 GB
  Pro one. Overriding them is #47, if anyone asks. Sync keeps running on a low
  disk; a failed pull already surfaces as a sync error.

- **`edit_note`** — change part of a note by naming the text to replace. Until
  now the only ways to change a note were to append, prepend, or replace the
  whole thing with `update_note`, so changing one sentence meant rewriting the
  note — impossible to do safely for a note long enough to be read in pages,
  and a whole-file commit on the git backend for a one-line change. The named
  text must occur exactly once, or the edit is refused with the line numbers
  of every occurrence; `line` then picks one, or `replaceAll` takes them all.
  Because the match is exact, a note that changed on another device since it
  was read simply fails to match, and nothing is written to the wrong place.

- **`preview_edit`** — what `edit_note` would do with the same arguments,
  without doing it: every occurrence with its line number and the text around
  it, how many the call would replace, and the refusal it would get if any.
  A caller that could not ask this had to read the note and count for itself,
  the step most likely to go wrong. It is offered to read-only credentials,
  since a dry run writes nothing and refusing it would push a caller toward
  doing the edit to find out. The two share one matching routine, so the
  preview cannot drift from the edit. With these two the server offers
  29 tools covering notes, attachments, daily notes, search, properties,
  tasks, links and tags.

- Every tool now declares MCP **annotations** — whether it only reads, whether
  it can discard content a person wrote, whether repeating it changes anything
  more — and every parameter carries a description. Clients that honour the
  hints (Claude does) may ask before a call marked destructive: `delete_note`,
  `update_note` and `move_note`. Property edits and task toggles are not
  marked, since sync history keeps every version. The five thinnest tool
  descriptions gained a sentence on when to reach for them, and the Tools tab
  shows the parameter descriptions and the destructive marker.

- A **Server Configuration** panel at the top of Settings, linking back to this
  deployment on Railway: *Check for updates* goes to the service, where an
  available update is applied, and *configure* goes to the project. Applying an
  update is the one routine task the dashboard cannot do for you, so it is worth
  one click rather than a hunt through Railway for the right service.

  Shown only when Railway's project and service IDs are present, which is how
  the app knows it is running there — self-hosted deployments see no panel
  rather than links that go somewhere wrong. Both open in a new tab, since the
  dashboard is a live view worth keeping.

### Fixed

- A backticked `<!--` in a note — the way a note *about* HTML or Obsidian
  syntax writes one — no longer opens an HTML comment for the parser, which
  used to hide every heading, task, tag and link after it from search and
  `get_outline` until a `-->` that never came. A real comment still hides what
  it encloses.

- **Security** — one note can no longer add an unbounded number of rows to
  the index. A file made of nothing but tags, links or tasks used to add one
  row per item — on the order of a million from a single synced file at the
  old read cap. Each kind is now capped at 2,000 per note; the excess is
  dropped and the note is still indexed.

- **Security** — reading a note now binds the symlink check, the size cap,
  the binary and LFS sniffs and the read itself to a single open file
  descriptor. They used to be four separate opens by path, and a symlink that
  sync swapped into place between any two of them was followed by the next —
  into a search result or a tool response. The window was microseconds wide
  and needed a hostile file arriving through sync at exactly that moment, but
  it was the class of hole the code already claimed to close. The indexer's
  own read had the same shape and is fixed the same way, which also means the
  size and modified time it records now describe the bytes it indexed rather
  than whatever the path pointed at a moment earlier.

- `get_outline` and search now agree about what a heading is. They ran two
  copies of the same scan, and the copies had drifted: the outline read the
  whole file, frontmatter included, so a `#` comment in a note's YAML came
  back as a top-level heading that search had never indexed. One shared pass
  now feeds both, over the body only, and while it was being unified it
  learned three things neither copy knew — a heading underlined with `===`
  or `---`, a heading inside an HTML comment (not one), and a code block made
  by indentation rather than fences (not headings or tasks either). Nested
  list items indented by four spaces are still list items, not code.

- A `[[wikilink]]` or `#tag` inside inline code is no longer indexed. A note
  *about* Obsidian syntax used to invent links that then appeared as broken in
  `list_link_issues`; tags were spared only by an accident of the pattern. Code
  spans are now masked before either is extracted.

- The server now runs under an init process (`tini`) inside the container.
  Nothing changes on a healthy instance. On one whose git remote times out now
  and then — a flaky network, a slow host — each timeout could leave a dead
  helper process behind that was never cleaned up, because `node` as the
  container's first process does not reap orphans. Over weeks that quietly
  used up process slots until sync could no longer start a git command, and
  the dashboard had no way to say why. Redeploying picks this up.

- **Security** — revoking a connector now ends its access immediately. Revoking
  deleted the client, its tokens and its consent, which stopped connectors
  holding an opaque token at once. A connector holding a JWT kept working for
  the rest of that token's hour, because JWTs were verified by signature alone
  and nothing checked whether the client still existed. The dashboard said the
  connector was gone while the endpoint went on serving it.

  If you have ever revoked a connector and wondered whether it really stopped,
  this is why it might not have.

  One deliberate exception: a download link already handed to you for a large
  attachment keeps working for its 15 minutes. Those links are signed for a
  single file and meant to be opened by you in a browser, so they are not tied
  to the connector that produced them — no new ones can be minted after a
  revoke, and an old one reaches only the file it already named.

- The git setup step no longer assumes GitHub. **Username** is now required
  rather than optional, and the placeholder and help text no longer name one
  host. Left blank, it used to become `x-access-token` — GitHub's convention,
  which a deploy token or a Bitbucket app password rejects — and the failure
  arrived as a generic authentication error with nothing pointing at the field
  that had been skipped.

  Any HTTPS git host has always worked. Only the wizard suggested otherwise.

- The MCP endpoint now validates the `Origin` header, which the Streamable HTTP
  transport requires of every server: a request arriving with an origin that is
  not this instance is refused with 403. Requests without an `Origin` are
  unaffected — that is every real connector, since Claude and ChatGPT reach your
  server from their own infrastructure and browsers cannot omit the header.

  The guard this adds is against DNS rebinding, where a web page tricks a
  browser into treating your server as its own.

- Adding a connector before finishing the setup wizard no longer looks like a
  broken server. The MCP endpoint checked readiness before authentication, so an
  unconnected client got "service unavailable" and never the challenge that
  tells it authentication exists — no authorize button, and nothing pointing at
  the wizard as the reason. It now answers the challenge first, and reports
  not-ready only to callers that have authenticated, with a `Retry-After` so a
  client knows to come back rather than give up.

- ChatGPT connectors work with OpenID left on. The authorization server
  advertised `profile` and `email` but would not grant them to a client that
  registered itself, so ChatGPT asked for what the metadata promised and its own
  authorization refused it — `The following scopes are invalid: profile, email`.
  Connecting meant finding OIDC in an advanced settings panel and switching it
  off.

  Advertised and granted are now one list. Nothing in your vault is gated on
  those scopes; they exist so a connector can see which account it is attached
  to.

- Clients that probe the MCP endpoint with `GET` before anything else can now
  discover that it needs authenticating. It previously answered a bare `405`
  with no challenge, so such a client concluded the server offered no
  authentication it understood and never showed a sign-in option — Codex reports
  this as `Auth: Unsupported`. The `POST` path was correct all along; nothing
  ever got far enough to ask it.

  If Codex or ChatGPT would not offer you an authorize button, this is likely
  why.

- OAuth discovery now advertises only the scopes this server actually gates on,
  `vault:read` and `vault:write`, and the unauthenticated challenge names them
  directly. It previously also advertised `openid` and `offline_access`, which
  the MCP specification says a protected resource should not do — a refresh
  token is the client's business, not the vault's.

  Visible if you connect with Codex, which prefers a server's advertised scopes
  over its own configuration: the approval prompt asked for two permissions that
  had nothing to do with your notes.

- The dashboard no longer reports a healthy sync over a daemon that cannot log
  in. Revoking or resetting your Obsidian credentials leaves the sync client
  running — it reconnects every 30 seconds and fails to authenticate each time,
  rather than exiting — and the re-authentication check only ran when the client
  exited. So the Status tab kept showing "Watching for changes" under a green
  light while nothing had synced since the credentials changed.

  It now notices while the client is still running, and the tab shows **Needs
  re-authentication** with the re-auth form, as it already did for every failure
  that ends the process.

  Worth knowing if you have ever changed your Obsidian password: an instance in
  this state has been quietly not syncing, and the dashboard said otherwise.

### Internal

Nothing here changes what your instance does. It is recorded because this file
is what you decide from, and "no reason to hurry" is worth being able to read
rather than infer from a diff.

- ESLint added, with the browser/server import boundary enforced in the editor
  rather than only at build time. Clearing its first run removed some dead code
  and moved a static list to `<For>`; no behaviour changed.
- A transitive dependency advisory (`nanoid`) cleared. It was build tooling and
  never present in the deployed image.
- Every write to the search index used to scan the whole full-text table to
  remove the note's previous entry, because the lookup was by path and FTS5
  cannot index a path — measured at nine times the cost of a keyed lookup on
  a 2,600-note vault, growing with the vault. The entry is now keyed by the
  note's own row id. Nothing to do: the index is rebuilt on the first boot
  after this update, which is what re-keys every existing row.
- The search index's readiness flag now goes false for the duration of every
  rebuild, not only the first, and the wipe at the start of a rebuild is a
  single transaction. Neither is visible yet — the flag is not consumed until a
  later change — but the boot-time rebuild that repairs every partial state is
  now pinned by a test, so it cannot be removed by accident.

## 1.0.0 — 2026-08-06

**Taking this update:** nothing to take — this is the first release. Deploying
it is covered in the [README](README.md#deploy-on-railway).

A self-hosted MCP server that joins your Obsidian vault as another sync client
and exposes it to AI assistants. One deployment per person.

**Vault sync — pick one at setup**

- **Obsidian Sync**, through Obsidian's official headless client. Needs an
  Obsidian Sync subscription; the server stores your account password encrypted
  so it can re-authenticate.
- **Any git remote** over HTTPS. No subscription, and every change an assistant
  makes lands as its own commit authored `notemesh`, so `git log
  --author=notemesh` shows exactly what it did and any of it can be reverted.
  Configurable conflict strategy and push/pull timing.

**What assistants can do**

27 tools covering notes, attachments, daily notes, full-text search, frontmatter
properties, tasks, links and tags. `delete_note` is on by default and can be
turned off on the Settings tab — deletions stay recoverable either way, from
Obsidian Sync's version history or the previous git commit.

Attachments over 1 MB come back as a short-lived signed download URL rather than
being refused.

**Connecting**

OAuth 2.1 with PKCE and dynamic client registration, so Claude Desktop,
claude.ai, Claude Code, Codex and MCP Inspector can connect by URL alone. API
keys are available for clients that cannot complete a browser sign-in.

**Admin UI**

Setup wizard, live sync status and log tail, the full tool list read from the
running server, API keys, settings, and a Security tab reporting this
deployment's actual posture rather than a description of it.

**Security**

Credentials encrypted at rest with AES-256-GCM. Vault paths are refused if they
escape the vault, follow a symlink, or reach the `.obsidian` config directory.
Scopes are enforced — a connector approved read-only cannot write. Anonymous
request volume is bounded; the operator's own traffic is not. Note content
returned to an assistant is fenced in a per-boot marker, since a synced note can
carry instructions aimed at whatever reads it — see
[SECURITY.md](SECURITY.md#notes-are-untrusted-input) for what that is and is not
worth.

**Requirements**

A Railway volume mounted at `/data`, sized two to three times your vault, and an
`ENCRYPTION_KEY`. See the [README](README.md#deploy-on-railway).
