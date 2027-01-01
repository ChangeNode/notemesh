import type { LineNo } from "./lines";
import { assertSingleInsertion } from "./guard";
import fs from "node:fs";
import path from "node:path";
import { env } from "../env";
import {
  resolveNotePath,
  resolveFolderPath,
  toVaultRelative,
  readVaultFile,
  withVaultFile,
  openVaultFile,
  hasNul,
  isLfsPointerHead,
  formatBytes,
  lfsPointerError,
  VaultPathError,
  MAX_INDEX_BYTES,
  MAX_WRITE_BYTES,
  type VaultPath,
} from "./paths";
import { writeVaultFile } from "./disk";
import { extractStructure, splitFrontmatter } from "./markdown";
import { noteVersion } from "./version";
import { createdFor, forgetModification, isoInZone, modifiedFor } from "./modified";
import { configuredTimeZone } from "./timezone";

export interface NoteInfo {
  path: string;
  /** Filesystem mtime, epoch ms. What a checkout or sync set; kept for callers that compare it. */
  mtime: number;
  /** When the file last changed as a person means it, ISO 8601 in the configured timezone. See modified.ts. */
  modified: string;
  /** When it came into being, the same way: git's first commit, else the filesystem's birthtime. */
  created: string;
  size: number;
  /** Present, and false, only for a note over the index size cap: listed and readable, not searchable. */
  indexed?: false;
}

// The write cap. Equal to the read cap on purpose: a note this server writes
// must be one it can read back. That used to rest on the 4 MB request-body
// limit happening to sit below a 10 MB read cap — true, but a coincidence,
// and a coincidence is not an invariant. hostile-content.test.ts asserts the
// ordering of the caps and that an oversized write is refused before it lands.
// The message a write over the cap gets, or nothing. Split from the assertion
// so an edit can be predicted without building its result.
function writeSizeProblem(bytes: number): string | undefined {
  if (bytes <= MAX_WRITE_BYTES) return undefined;
  return `That would make the note ${formatBytes(bytes)}; the limit is ${formatBytes(MAX_WRITE_BYTES)}.`;
}

export function assertWriteSize(content: string) {
  const problem = writeSizeProblem(Buffer.byteLength(content, "utf8"));
  if (problem) throw new VaultPathError(problem);
}

// Full read. Internal callers (word_count, outline, link resolution) need the
// whole document; MCP-facing reads should use readNoteRange so a 465 KB note
// can't return ~121k tokens in a single tool call.
export function readNote(notePath: string): { path: string; content: string } {
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  return { path: toVaultRelative(abs), content: readVaultFile(abs) };
}

// Default window for client-facing reads: whichever of these is hit first.
export const DEFAULT_READ_LINES = 2000;
export const MAX_READ_LINES = 20000;
export const MAX_READ_BYTES = 100 * 1000;

export interface NoteChunk {
  path: string;
  content: string;
  totalLines: number;
  offset: number;
  count: number;
  hasMore: boolean;
  truncatedForSize?: boolean;
  /** The whole note's version, for ifMatch on a later write. See version.ts. */
  version: string;
}

// Line-windowed read with a byte ceiling, shaped like the paginated list tools
// so a client can page through a large note instead of being handed all of it.
export function readNoteRange(
  notePath: string,
  opts: { offset?: number; limit?: number } = {},
): NoteChunk {
  const { path: rel, content } = readNote(notePath);
  const lines = content.split("\n");
  const offset = Math.max(opts.offset ?? 0, 0);
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_READ_LINES, 1), MAX_READ_LINES);
  let slice = lines.slice(offset, offset + limit);

  // Enforce the byte ceiling too — a few very long lines can dwarf the line cap.
  let truncatedForSize = false;
  while (slice.length > 1 && Buffer.byteLength(slice.join("\n"), "utf8") > MAX_READ_BYTES) {
    slice = slice.slice(0, Math.max(1, Math.floor(slice.length * 0.8)));
    truncatedForSize = true;
  }
  const out: NoteChunk = {
    path: rel,
    content: slice.join("\n"),
    totalLines: lines.length,
    offset,
    count: slice.length,
    hasMore: offset + slice.length < lines.length,
    version: noteVersion(content),
  };
  if (truncatedForSize) out.truncatedForSize = true;
  return out;
}

// Binary attachments are refused by the text read path; this returns small ones
// as base64 so a model can actually look at an image. Large files stay refused —
// base64 inflates ~1.37x and a 4.6 MB photo would swamp any client.
export const MAX_ATTACHMENT_BYTES = 1000 * 1000;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif",
  pdf: "application/pdf", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4",
  mp4: "video/mp4", mov: "video/quicktime", zip: "application/zip",
  // Text-ish types that can legitimately live in a vault alongside notes.
  md: "text/markdown", txt: "text/plain", csv: "text/csv", json: "application/json",
  canvas: "application/json",
};

/**
 * Second chance for a path that doesn't exist as given: find the attachment by
 * filename alone.
 *
 * Obsidian writes embeds as bare names — `![[screen.png]]` — while the file
 * lives wherever it was filed, often several folders away. A caller reading a
 * note therefore has a name and no path, and guessing plausible folders is the
 * only move available; every guess produces an honest "not found" and the file
 * is never read. This is the same shortest-name resolution the indexer already
 * does for links, applied at read time.
 *
 * The match is re-resolved through resolveNotePath so a hit is subject to the
 * same containment and traversal checks as a directly supplied path.
 */
function resolveByFilename(requested: string): VaultPath {
  const wanted = path.basename(requested).toLowerCase();
  const matches = listAttachments()
    .map((a) => a.path)
    .filter((p) => path.basename(p).toLowerCase() === wanted);

  if (matches.length === 1) return resolveNotePath(matches[0]);
  if (matches.length > 1) {
    throw new VaultPathError(
      `${matches.length} attachments are named ${path.basename(requested)}. ` +
        `Ask for one of these paths: ${matches.slice(0, 10).join(", ")}` +
        (matches.length > 10 ? ", …" : ""),
    );
  }
  // Every folder has already been searched by filename, so this is not a
  // wrong-path problem the caller can fix by looking harder — the file is not
  // in the vault. Say that, rather than pointing at a listing tool that will
  // not contain it either.
  throw new VaultPathError(
    `No attachment named "${path.basename(requested)}" exists anywhere in the vault ` +
      `(every folder was searched by filename). If a note embeds it, that embed is broken: ` +
      `the file was deleted, or was never synced. list_link_issues with type "unresolved" ` +
      `shows every link in this state.`,
  );
}

export interface AttachmentMeta {
  path: string;
  mimeType: string;
  bytes: number;
  isImage: boolean;
  /** Over the inline cap, so it has to be fetched rather than returned. */
  tooLarge: boolean;
}

/**
 * Resolve an attachment and describe it from one open descriptor.
 *
 * This used to lstat by path, sniff by path twice, and then let the caller
 * read the bytes by path: four resolutions of one name, and a symlink swapped
 * in by sync between any two was followed by the next — the shape #41 closed
 * for notes. Now there is one open, without following, and the stat, the
 * sniffs and (for callers that want them) the bytes all come from it. The
 * `read` handed to `fn` is valid only inside it.
 */
function resolveAttachmentPath(notePath: string): VaultPath {
  const abs = resolveNotePath(notePath, { allowMissingExt: true });
  return fs.existsSync(abs) ? abs : resolveByFilename(notePath);
}

/** What one open descriptor says the attachment is; the refusals a caller gets before any bytes. */
function attachmentMetaFrom(abs: string, stat: fs.Stats, head: Buffer): AttachmentMeta {
  // Mirror read_note's refusal in the other direction: handing a markdown note
  // back as base64 octet-stream is never what the caller wanted, and leaving it
  // to "work" makes the two tools quietly inconsistent.
  if (!hasNul(head) && path.extname(abs).toLowerCase() === ".md") {
    throw new VaultPathError(
      `${toVaultRelative(abs)} is a markdown note, not a binary attachment. Use read_note instead.`,
    );
  }
  // The pointer is small, so this fires well before the size cap.
  if (isLfsPointerHead(head)) throw lfsPointerError();

  const ext = path.extname(abs).slice(1).toLowerCase();
  const mimeType = MIME_BY_EXT[ext] ?? "application/octet-stream";
  return {
    path: toVaultRelative(abs),
    mimeType,
    bytes: stat.size,
    isImage: mimeType.startsWith("image/") && mimeType !== "image/svg+xml",
    tooLarge: stat.size > MAX_ATTACHMENT_BYTES,
  };
}

function withAttachment<T>(
  notePath: string,
  fn: (meta: AttachmentMeta, read: () => Buffer<ArrayBuffer>) => T,
): T {
  const abs = resolveAttachmentPath(notePath);
  return withVaultFile(abs, ({ stat, head, read }) => fn(attachmentMetaFrom(abs, stat, head), read));
}

export function attachmentMeta(notePath: string): AttachmentMeta {
  return withAttachment(notePath, (meta) => meta);
}

/**
 * The file as a stream from its verified descriptor, with its metadata: what
 * the signed download link serves. Whatever its size, because a synced vault
 * can hold a video, and reading one whole into memory to serve it took the
 * process down. The stream owns the descriptor and closes it when it ends or
 * is destroyed; the metadata's refusals fire before any of that.
 */
export function openAttachmentStream(notePath: string): { meta: AttachmentMeta; stream: fs.ReadStream } {
  const abs = resolveAttachmentPath(notePath);
  const { fd, stat, head } = openVaultFile(abs);
  let meta: AttachmentMeta;
  try {
    meta = attachmentMetaFrom(abs, stat, head);
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
  // start: 0, or the stream would continue from wherever the head sniff left
  // the offset. The path is informational once an fd is given.
  const stream = fs.createReadStream(abs, { fd, start: 0, autoClose: true, highWaterMark: 256 * 1024 });
  return { meta, stream };
}

export function readAttachment(notePath: string): {
  path: string;
  mimeType: string;
  bytes: number;
  isImage: boolean;
  base64: string;
} {
  return withAttachment(notePath, (meta, read) => {
    if (meta.tooLarge) {
      throw new VaultPathError(
        `Attachment is ${formatBytes(meta.bytes)}; the limit for inline reads is ` +
          `${formatBytes(MAX_ATTACHMENT_BYTES)}. It exists in the vault but is too large to return.`,
      );
    }
    return {
      path: meta.path,
      mimeType: meta.mimeType,
      bytes: meta.bytes,
      isImage: meta.isImage,
      base64: read().toString("base64"),
    };
  });
}

export function noteExists(notePath: string): boolean {
  try {
    return fs.existsSync(resolveNotePath(notePath));
  } catch {
    return false;
  }
}

// Segment names that are confusing or reserved, blocked on create to avoid
// odd-looking notes (traversal/control chars are already rejected in
// resolveNotePath; these are cosmetic/robustness).
const RESERVED_SEGMENTS = new Set(["~", "__proto__", "constructor", "prototype", "CON", "PRN", "AUX", "NUL"]);

/** Refuses a path with a segment that is a hazard on some platform or in some runtime. */
export function assertNoReservedSegments(abs: string) {
  if (toVaultRelative(abs).split("/").some((s) => RESERVED_SEGMENTS.has(s))) {
    throw new VaultPathError(`Reserved name in path: ${toVaultRelative(abs)}`);
  }
}

export function createNote(notePath: string, content: string): string {
  const abs = resolveNotePath(notePath);
  assertNoReservedSegments(abs);
  if (fs.existsSync(abs)) {
    throw new VaultPathError(`Note already exists: ${toVaultRelative(abs)} (use update_note to replace it)`);
  }
  assertWriteSize(content);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  writeVaultFile(abs, content);
  return toVaultRelative(abs);
}

export interface UpdateOptions {
  /** The note's current line count, as read_note reported it in totalLines. */
  expectedLines?: number;
}

// What one read_note call returns whole; see readNoteRange. A note past
// either bound is the one a full replace can get wrong.
function fitsOneReadWindow(content: string): boolean {
  if (content.split("\n").length > DEFAULT_READ_LINES) return false;
  return Buffer.byteLength(content, "utf8") <= MAX_READ_BYTES;
}

/**
 * Replace a note whole.
 *
 * read_note windows a long note, and nothing connected the window to this
 * write: a caller that read the first page, edited what it saw and replaced
 * the note discarded the rest — silently, and on the git backend, pushed to
 * every device. Two guards, each taking the caller at its word.
 *
 * `expectedLines` is the line count the caller believes the note has, as
 * read_note reported it. A caller that saw only the first window states the
 * window's length, not the file's, and is refused; so is one whose note has
 * changed since. It is counted the way readNoteRange counts totalLines, and
 * a test holds the two together.
 *
 * A note longer than one read window is refused without it. A short note
 * cannot have been half-read, so its replace is as it was.
 */
export function updateNote(notePath: string, content: string, opts: UpdateOptions = {}): string {
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  const rel = toVaultRelative(abs);
  assertWriteSize(content);
  const current = readVaultFile(abs);
  const have = current.split("\n").length;
  if (opts.expectedLines !== undefined && opts.expectedLines !== have) {
    throw new VaultPathError(
      `${rel} has ${have} lines, not ${opts.expectedLines}. Read the note again; it may have changed since it was last read.`,
    );
  }
  if (opts.expectedLines === undefined && !fitsOneReadWindow(current)) {
    throw new VaultPathError(
      `${rel} is longer than one read_note call returns (${DEFAULT_READ_LINES} lines or ${formatBytes(MAX_READ_BYTES)}), ` +
        `so replacing it could discard what was not read. Pass expectedLines, the totalLines read_note reported, ` +
        `to confirm the whole note was read; or use edit_note to change part of it.`,
    );
  }
  writeVaultFile(abs, content);
  return rel;
}

export interface SectionOptions {
  /** A heading in the note; the addition goes inside its section instead of at the note's edge. */
  heading?: string;
}

export interface Section {
  /** 0-based index of the heading line in the file's lines. */
  headingIdx: number;
  /** 0-based index of the last line of the section, inclusive. */
  endIdx: number;
}

const LISTED_HEADINGS = 10;

/**
 * The lines a heading owns: from the heading to the line before the next
 * heading of the same or a higher level, or the end of the note. Found with
 * the same scan the index uses, so a "#" inside a code fence or frontmatter
 * is not a heading here either. The heading must occur once: with two
 * "## Notes" the caller wanted one of them, and guessing would put text in
 * the other.
 */
function findSection(content: string, lines: string[], heading: string, rel: string): Section {
  const wanted = heading.trim().replace(/^#{1,6}\s+/, "");
  if (wanted === "") throw new VaultPathError("heading must not be empty");
  const { body, fmOffset } = splitFrontmatter(content);
  const headings = extractStructure(body).headings.map((h) => ({ ...h, line: h.line + fmOffset }));
  const found = headings.filter((h) => h.text === wanted);
  if (found.length === 0) {
    const listed = headings.slice(0, LISTED_HEADINGS).map((h) => JSON.stringify(h.text));
    const more = headings.length > LISTED_HEADINGS ? `, and ${headings.length - LISTED_HEADINGS} more` : "";
    throw new VaultPathError(
      `No heading ${JSON.stringify(wanted)} in ${rel}.` +
        (listed.length ? ` Its headings: ${listed.join(", ")}${more}.` : " It has no headings."),
    );
  }
  if (found.length > 1) {
    throw new VaultPathError(
      `${JSON.stringify(wanted)} occurs ${found.length} times in ${rel}, at lines ${listLines(found.map((h) => h.line))}. ` +
        "Use edit_section with the heading's path or line to place text under one of them.",
    );
  }
  const target = found[0];
  const next = headings.find((h) => h.line > target.line && h.level <= target.level);
  return { headingIdx: target.line - 1, endIdx: (next ? next.line - 1 : lines.length) - 1 };
}

export function blockLines(content: string): string[] {
  return (content.endsWith("\n") ? content.slice(0, -1) : content).split(/\r?\n/);
}

/**
 * Lines with a block added at the end of a section: after its last line of
 * text, so the block sits inside the section rather than after the blank
 * lines that separate it from the next heading; a blank line on each side
 * keeps it its own block. Shared by append_to_note and edit_section.
 */
export function insertAtSectionEnd(lines: string[], sec: Section, content: string): string[] {
  let last = sec.endIdx;
  while (last > sec.headingIdx && lines[last].trim() === "") last--;
  const insert = ["", ...blockLines(content)];
  if (last + 1 < lines.length && lines[last + 1].trim() !== "") insert.push("");
  const out = [...lines];
  out.splice(last + 1, 0, ...insert);
  return out;
}

/** Lines with a block added directly under a section's heading, as its first block. */
export function insertAtSectionStart(lines: string[], sec: Section, content: string): string[] {
  const insert = ["", ...blockLines(content)];
  if (sec.headingIdx + 1 < lines.length && lines[sec.headingIdx + 1].trim() !== "") insert.push("");
  const out = [...lines];
  out.splice(sec.headingIdx + 1, 0, ...insert);
  return out;
}

export function appendToNote(notePath: string, content: string, opts: SectionOptions = {}): string {
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  const existing = readVaultFile(abs);
  if (opts.heading !== undefined) {
    const eol = existing.includes("\r\n") ? "\r\n" : "\n";
    const lines = existing.split(/\r?\n/);
    const sec = findSection(existing, lines, opts.heading, toVaultRelative(abs));
    const out = insertAtSectionEnd(lines, sec, content);
    assertSingleInsertion(toVaultRelative(abs), "append", lines, out, sec.headingIdx + 1, sec.endIdx + 1);
    const next = out.join(eol);
    assertWriteSize(next);
    writeVaultFile(abs, next);
    return toVaultRelative(abs);
  }
  // Separate with a blank line so appended text becomes its own block. A single
  // newline would render as a soft break inside the preceding paragraph, which
  // silently mangles the note for a tool documented as the safest way to add
  // content. Skip the separator when the file is empty or already ends blank.
  let sep = "";
  if (existing !== "") {
    if (existing.endsWith("\n\n")) sep = "";
    else if (existing.endsWith("\n")) sep = "\n";
    else sep = "\n\n";
  }
  const next = existing + sep + content + (content.endsWith("\n") ? "" : "\n");
  assertSingleInsertion(toVaultRelative(abs), "append", existing, next, existing.length, existing.length);
  assertWriteSize(next);
  writeVaultFile(abs, next);
  return toVaultRelative(abs);
}

// Insert after YAML frontmatter (matching the Obsidian CLI's prepend behavior).
export function prependToNote(notePath: string, content: string, opts: SectionOptions = {}): string {
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  const existing = readVaultFile(abs);
  if (opts.heading !== undefined) {
    const eol = existing.includes("\r\n") ? "\r\n" : "\n";
    const lines = existing.split(/\r?\n/);
    const sec = findSection(existing, lines, opts.heading, toVaultRelative(abs));
    const out = insertAtSectionStart(lines, sec, content);
    assertSingleInsertion(toVaultRelative(abs), "prepend", lines, out, sec.headingIdx + 1, sec.headingIdx + 1);
    const next = out.join(eol);
    assertWriteSize(next);
    writeVaultFile(abs, next);
    return toVaultRelative(abs);
  }
  // Trailing blank line for the same reason as append: keep the inserted text
  // a distinct block rather than merging into what follows.
  let block = content.endsWith("\n") ? content : content + "\n";
  if (!block.endsWith("\n\n")) block += "\n";
  const fmMatch = existing.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  const next = fmMatch
    ? existing.slice(0, fmMatch[0].length) + block + existing.slice(fmMatch[0].length)
    : block + existing;
  const at = fmMatch ? fmMatch[0].length : 0;
  assertSingleInsertion(toVaultRelative(abs), "prepend", existing, next, at, at);
  assertWriteSize(next);
  writeVaultFile(abs, next);
  return toVaultRelative(abs);
}

export interface EditResult {
  path: string;
  /** Replacements made: one, or every occurrence under replaceAll. */
  replaced: number;
  /** 1-based line in the note as it was before the edit, where each replacement began. */
  lines: number[];
}

export interface EditOptions {
  /** 1-based line where oldString is expected to start. */
  line?: LineNo;
  /** Replace every occurrence rather than requiring exactly one. */
  replaceAll?: boolean;
}

export interface EditMatch {
  /** 1-based line where the occurrence begins. */
  line: number;
  /** That line, clipped to about EXCERPT_CHARS characters around the occurrence. */
  text: string;
}

export interface EditPreview {
  path: string;
  /** How many times oldString occurs. */
  count: number;
  /** The first MAX_PREVIEW_MATCHES of them, in order. */
  matches: EditMatch[];
  /** How many editNote would replace with the same arguments; 0 when it would refuse. */
  wouldReplace: number;
  /** The refusal editNote would give with these arguments, when it would give one. */
  refusal?: string;
}

/** About how much of a line an EditMatch shows around the occurrence. */
export const EXCERPT_CHARS = 160;
/** A preview lists this many matches at most; `count` is still the total. */
export const MAX_PREVIEW_MATCHES = 100;
/** A refusal names this many lines at most, then says how many more there are. */
const LISTED_LINES = 20;

// Wrong calls are thrown by both the edit and its preview: they are not
// outcomes to report, and a preview that swallowed them would predict an
// edit that can never be made.
function checkEditArgs(oldString: string, newString: string, opts: EditOptions) {
  if (oldString === "") throw new VaultPathError("oldString must not be empty");
  if (oldString === newString) {
    throw new VaultPathError("oldString and newString are identical; there is nothing to change");
  }
  if (opts.replaceAll && opts.line !== undefined) {
    throw new VaultPathError(
      "line and replaceAll cannot be combined: line chooses one occurrence, replaceAll takes all of them",
    );
  }
}

interface EditSite {
  abs: VaultPath;
  rel: string;
  content: string;
  /** oldString and newString as they apply to this file; see the CRLF note in locateEdit. */
  needle: string;
  replacement: string;
  /** Start offset of every occurrence, non-overlapping, in order. */
  positions: number[];
  /** 1-based line each begins on. */
  lines: number[];
}

function locateEdit(notePath: string, oldString: string, newString: string): EditSite {
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  const rel = toVaultRelative(abs);
  const content = readVaultFile(abs);

  // A note synced from Windows carries \r\n. A caller passing \n-only strings
  // would never match it, and one that did would write mixed endings. So when
  // the file uses CRLF and the caller's strings carry no CR, their breaks are
  // treated as CRLF: the file keeps its convention, as toggleTask keeps it.
  const crlf = content.includes("\r\n");
  const asFile = (s: string) => (crlf && !s.includes("\r") ? s.replace(/\n/g, "\r\n") : s);
  const needle = asFile(oldString);
  const replacement = asFile(newString);

  const positions: number[] = [];
  for (let i = content.indexOf(needle); i !== -1; i = content.indexOf(needle, i + needle.length)) {
    positions.push(i);
  }
  // One pass for the line numbers: a short needle in a large note can match
  // thousands of times, and counting from the top for each would be quadratic.
  const lines: number[] = [];
  let line = 1;
  let scanned = 0;
  for (const p of positions) {
    for (;;) {
      const nl = content.indexOf("\n", scanned);
      if (nl === -1 || nl >= p) break;
      line++;
      scanned = nl + 1;
    }
    lines.push(line);
  }
  return { abs, rel, content, needle, replacement, positions, lines };
}

function listLines(lines: number[]): string {
  if (lines.length <= LISTED_LINES) return lines.join(", ");
  return `${lines.slice(0, LISTED_LINES).join(", ")}, and ${lines.length - LISTED_LINES} more`;
}

// The exact-once rule, as one decision shared by the edit and its preview so
// the preview cannot drift from what the edit does. Returns the indices into
// `positions` to replace, or the message the edit is refused with.
function chooseEdit(site: EditSite, opts: EditOptions): { chosen: number[] } | { refusal: string } {
  const { rel, positions, lines } = site;
  const again = "Read the note again; it may have changed since it was last read.";
  if (positions.length === 0) return { refusal: `oldString was not found in ${rel}. ${again}` };

  let chosen: number[];
  if (opts.replaceAll) {
    chosen = positions.map((_, k) => k);
  } else if (positions.length === 1) {
    if (opts.line !== undefined && opts.line !== lines[0]) {
      return { refusal: `oldString occurs once in ${rel}, at line ${lines[0]}, not line ${opts.line}. ${again}` };
    }
    chosen = [0];
  } else if (opts.line === undefined) {
    return {
      refusal:
        `oldString occurs ${positions.length} times in ${rel}, at lines ${listLines(lines)}. ` +
        `Pass line to choose one, expand oldString to include surrounding text so it is unique, or set replaceAll.`,
    };
  } else {
    const at = positions.map((_, k) => k).filter((k) => lines[k] === opts.line);
    if (at.length === 0) {
      return {
        refusal: `oldString occurs ${positions.length} times in ${rel} (lines ${listLines(lines)}), but not at line ${opts.line}.`,
      };
    }
    if (at.length > 1) {
      return {
        refusal:
          `oldString occurs ${at.length} times on line ${opts.line} of ${rel}. ` +
          `Expand oldString to include surrounding text so it names one of them.`,
      };
    }
    chosen = at;
  }

  // UTF-8 length is additive, so the result's size is known without building it.
  const bytes =
    Buffer.byteLength(site.content, "utf8") +
    chosen.length * (Buffer.byteLength(site.replacement, "utf8") - Buffer.byteLength(site.needle, "utf8"));
  const problem = writeSizeProblem(bytes);
  if (problem) return { refusal: problem };
  return { chosen };
}

// The line an occurrence begins on, without its terminator, clipped around
// the occurrence when the line is long.
function excerpt(content: string, pos: number): string {
  const lineStart = pos === 0 ? 0 : content.lastIndexOf("\n", pos - 1) + 1;
  const nl = content.indexOf("\n", pos);
  let lineEnd = nl === -1 ? content.length : nl;
  if (lineEnd > lineStart && content[lineEnd - 1] === "\r") lineEnd--;
  if (lineEnd - lineStart <= EXCERPT_CHARS) return content.slice(lineStart, lineEnd);
  const start = Math.max(lineStart, Math.min(pos - Math.floor(EXCERPT_CHARS / 4), lineEnd - EXCERPT_CHARS));
  const end = Math.min(lineEnd, start + EXCERPT_CHARS);
  return (start > lineStart ? "…" : "") + content.slice(start, end) + (end < lineEnd ? "…" : "");
}

/**
 * Replace text in a note by naming it.
 *
 * `oldString` must occur exactly once, or the edit is refused with the line
 * numbers of every occurrence, so the next call can pass `line` to choose one
 * or expand `oldString` until it is unique. This is not a diff algorithm; it
 * is indexOf and a count, and that is the point. Two properties follow.
 *
 * Precision: nothing is replaced that the caller did not spell out. The
 * alternative, rewriting the whole note with update_note, cannot be done
 * safely for a note read in pages, and turns a one-line change into a
 * whole-file commit on the git backend.
 *
 * Safety under sync: the vault changes underneath the model. If Obsidian Sync
 * or a pull rewrote the note between the read and this call, `oldString`
 * simply no longer matches, and the edit is refused rather than applied to
 * the wrong place. A line-numbered patch would have applied anyway.
 *
 * `line` is an assertion, never a search key on its own: with a single match
 * it must agree or the edit is refused; with several it chooses between them.
 * A repeat on the same line is refused with the advice to expand `oldString`.
 */
export function editNote(
  notePath: string,
  oldString: string,
  newString: string,
  opts: EditOptions = {},
): EditResult {
  checkEditArgs(oldString, newString, opts);
  const site = locateEdit(notePath, oldString, newString);
  const choice = chooseEdit(site, opts);
  if ("refusal" in choice) throw new VaultPathError(choice.refusal);

  const { content, needle, replacement } = site;
  let out = "";
  let last = 0;
  for (const k of choice.chosen) {
    const p = site.positions[k];
    out += content.slice(last, p) + replacement;
    last = p + needle.length;
  }
  out += content.slice(last);
  writeVaultFile(site.abs, out);
  return { path: site.rel, replaced: choice.chosen.length, lines: choice.chosen.map((k) => site.lines[k]) };
}

/**
 * What editNote would do with the same arguments, without doing it.
 *
 * A caller cannot otherwise ask "how many matches, and where?" without reading
 * the note and counting for itself, which is the step most likely to go wrong.
 * The preview shares locateEdit and chooseEdit with the edit, so its
 * prediction is the edit's own decision with the write left out. Nothing here
 * touches the file, the index, or the sync backend.
 */
export function previewEdit(
  notePath: string,
  oldString: string,
  newString: string,
  opts: EditOptions = {},
): EditPreview {
  checkEditArgs(oldString, newString, opts);
  const site = locateEdit(notePath, oldString, newString);
  const choice = chooseEdit(site, opts);
  const matches = site.positions
    .slice(0, MAX_PREVIEW_MATCHES)
    .map((p, k) => ({ line: site.lines[k], text: excerpt(site.content, p) }));
  const preview: EditPreview = { path: site.rel, count: site.positions.length, matches, wouldReplace: 0 };
  if ("refusal" in choice) preview.refusal = choice.refusal;
  else preview.wouldReplace = choice.chosen.length;
  return preview;
}

export interface FindMatch {
  /** 1-based file line. */
  line: number;
  /** 1-based column of the match on that line, in UTF-16 units. */
  column: number;
  /**
   * The matching line, excerpted around the match when it is longer than
   * EXCERPT_CHARS; a cut end is marked with an ellipsis. See windowStart.
   */
  text: string;
  /**
   * 1-based column of the first character of text after any leading
   * ellipsis, so the match begins in text at column - windowStart, plus one
   * when text starts with the ellipsis. 1 when the line was not clipped.
   */
  windowStart: number;
  /**
   * The lines around it, joined with newlines, when context was asked for.
   * Each is cut at EXCERPT_CHARS from its start, with an ellipsis, so no
   * line in a result exceeds that width.
   */
  context?: string;
}

export interface FindOptions {
  /** Default true, as Obsidian's own search is. */
  ignoreCase?: boolean;
  /** Lines to include on each side of a match, 0 to MAX_FIND_CONTEXT. */
  context?: number;
  /** The page to build: matches before offset are counted, not returned. */
  offset?: number;
  limit?: number;
}

export interface FindPage {
  path: string;
  /** Matches found, counting stopping at MAX_FIND_MATCHES. */
  total: number;
  offset: number;
  /** The page: matches offset .. offset + limit, built only for that window. */
  matches: FindMatch[];
}

export const MAX_FIND_CONTEXT = 5;
/** Matches counted before the scan stops; total reads this and hasMore stays true. */
export const MAX_FIND_MATCHES = 10_000;
const MAX_PATTERN_CHARS = 500;

/**
 * Where something is in a note, by line. For a note read in pages this is
 * the alternative to paging through it, and it is the honest form of what
 * preview_edit was being used for. Every match is its own entry, so a line
 * that says the word twice appears twice, at two columns.
 *
 * Literal text only. A regular expression option was here for a day and
 * left: a nine-character pattern can hold the event loop for seconds, and
 * nothing short of a second engine makes that safe.
 *
 * The scan is budgeted: matches are counted up to MAX_FIND_MATCHES and only
 * the requested page is built, so a note that is one enormous line of a
 * repeated character costs a count, not an allocation per match.
 */
export function findInNote(notePath: string, pattern: string, opts: FindOptions = {}): FindPage {
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  if (pattern === "") throw new VaultPathError("pattern must not be empty");
  if (pattern.length > MAX_PATTERN_CHARS) {
    throw new VaultPathError(`pattern is longer than ${MAX_PATTERN_CHARS} characters`);
  }
  const ignoreCase = opts.ignoreCase !== false;
  const context = Math.min(Math.max(Math.trunc(opts.context ?? 0), 0), MAX_FIND_CONTEXT);
  const offset = Math.max(Math.trunc(opts.offset ?? 0), 0);
  const limit = Math.max(Math.trunc(opts.limit ?? MAX_FIND_MATCHES), 0);
  const needle = ignoreCase ? pattern.toLowerCase() : pattern;

  const content = readVaultFile(abs);
  const lines = content.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  const matches: FindMatch[] = [];
  let total = 0;
  for (let i = 0; i < lines.length && total < MAX_FIND_MATCHES; i++) {
    const hay = ignoreCase ? lines[i].toLowerCase() : lines[i];
    for (let col = hay.indexOf(needle); col !== -1 && total < MAX_FIND_MATCHES; col = hay.indexOf(needle, col + needle.length)) {
      const n = total++;
      if (n < offset || n >= offset + limit) continue;
      const window = excerptLine(lines[i], col);
      const match: FindMatch = { line: i + 1, column: col + 1, text: window.text, windowStart: window.start + 1 };
      if (context > 0) {
        match.context = lines
          .slice(Math.max(0, i - context), Math.min(lines.length, i + context + 1))
          .map(clipLine)
          .join("\n");
      }
      matches.push(match);
    }
  }
  return { path: toVaultRelative(abs), total, offset, matches };
}

function excerptLine(line: string, col: number): { text: string; start: number } {
  if (line.length <= EXCERPT_CHARS) return { text: line, start: 0 };
  const start = Math.max(0, Math.min(col - Math.floor(EXCERPT_CHARS / 4), line.length - EXCERPT_CHARS));
  const end = Math.min(line.length, start + EXCERPT_CHARS);
  return { text: (start > 0 ? "…" : "") + line.slice(start, end) + (end < line.length ? "…" : ""), start };
}

function clipLine(line: string): string {
  return line.length <= EXCERPT_CHARS ? line : line.slice(0, EXCERPT_CHARS) + "…";
}

export function moveNote(notePath: string, newPath: string): { from: string; to: string } {
  const absFrom = resolveNotePath(notePath);
  const absTo = resolveNotePath(newPath);
  if (!fs.existsSync(absFrom)) throw new VaultPathError(`Note not found: ${notePath}`);
  if (fs.existsSync(absTo)) throw new VaultPathError(`Target already exists: ${toVaultRelative(absTo)}`);
  fs.mkdirSync(path.dirname(absTo), { recursive: true });
  fs.renameSync(absFrom, absTo);
  // A rename keeps the file's own time; only the old path's record is stale.
  forgetModification(toVaultRelative(absFrom));
  return { from: toVaultRelative(absFrom), to: toVaultRelative(absTo) };
}

/**
 * Copy a note to a new path. Links elsewhere keep pointing at the original,
 * which still exists; the copy's own links are left as written, as Obsidian
 * leaves them when it duplicates a note, since a link resolves by name from
 * anywhere in the vault. Fails if the target exists.
 */
export function copyNote(notePath: string, newPath: string): { from: string; to: string } {
  const absFrom = resolveNotePath(notePath);
  if (!fs.existsSync(absFrom)) throw new VaultPathError(`Note not found: ${notePath}`);
  const absTo = resolveNotePath(newPath);
  if (fs.existsSync(absTo)) throw new VaultPathError(`Target already exists: ${toVaultRelative(absTo)}`);
  const to = createNote(newPath, readVaultFile(absFrom));
  return { from: toVaultRelative(absFrom), to };
}

export function deleteNote(notePath: string): string {
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  fs.rmSync(abs);
  forgetModification(toVaultRelative(abs));
  return toVaultRelative(abs);
}

export function listNotes(folder?: string): NoteInfo[] {
  return listFiles(folder, isMarkdown);
}

// Everything in the vault that isn't a note: images, PDFs, audio, canvases.
//
// Attachments need their own listing because embeds are written by name
// (`![[screen.png]]`) while the file itself lives wherever Obsidian filed it
// (`Archive/Reference/Attachments/screen.png`). Without a way to enumerate
// them, the only way to turn an embed into a readable path is to guess.
export function listAttachments(folder?: string): NoteInfo[] {
  return listFiles(folder, (name) => !isMarkdown(name));
}

export function isMarkdown(name: string): boolean {
  return name.toLowerCase().endsWith(".md");
}

function listFiles(folder: string | undefined, include: (name: string) => boolean): NoteInfo[] {
  const root = folder ? resolveFolderPath(folder) : env.vaultDir;
  if (!fs.existsSync(root)) throw new VaultPathError(`Folder not found: ${folder}`);
  const out: NoteInfo[] = [];
  walk(root, out, 0, include, configuredTimeZone());
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

// Bounded so a pathologically deep synced tree can't blow the stack (A10).
const MAX_WALK_DEPTH = 32;

function walk(
  dir: string,
  out: NoteInfo[],
  depth = 0,
  include: (name: string) => boolean = isMarkdown,
  timeZone = "UTC",
) {
  if (depth > MAX_WALK_DEPTH) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      walk(abs, out, depth + 1, include, timeZone);
    } else if (entry.isFile() && include(entry.name)) {
      const st = fs.statSync(abs);
      // Round: statSync reports sub-millisecond precision, so mtimeMs is a
      // float (1761764371279.999). Callers treat these as timestamps — sorting
      // and comparing them for equality — and a fractional tail makes both
      // unreliable. The indexer already rounds at its own two ingestion points,
      // so this keeps the value a caller sees consistent with the stored one.
      const rel = toVaultRelative(abs);
      const mtime = Math.round(st.mtimeMs);
      const info: NoteInfo = {
        path: rel,
        mtime,
        modified: isoInZone(modifiedFor(rel, mtime), timeZone),
        created: isoInZone(createdFor(rel, st), timeZone),
        size: st.size,
      };
      // The same rule the indexer applies, decided from the same number, so the
      // listing can say why a note that plainly exists is missing from search.
      if (isMarkdown(entry.name) && st.size > MAX_INDEX_BYTES) info.indexed = false;
      out.push(info);
    }
  }
}

export function listFolders(): string[] {
  const out: string[] = [];
  const walkDirs = (dir: string, depth = 0) => {
    if (depth > MAX_WALK_DEPTH) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const abs = path.join(dir, entry.name);
      out.push(toVaultRelative(abs));
      walkDirs(abs, depth + 1);
    }
  };
  walkDirs(env.vaultDir);
  return out.sort();
}
