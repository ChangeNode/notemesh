import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { lineNo, optionalLineNo } from "./lines";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendToNote,
  createNote,
  deleteNote,
  editNote,
  findInNote,
  openAttachmentStream,
  listAttachments,
  listFolders,
  listNotes,
  moveNote,
  noteExists,
  prependToNote,
  previewEdit,
  readAttachment,
  readNote,
  readNoteRange,
  updateNote,
  DEFAULT_READ_LINES,
  EXCERPT_CHARS,
  MAX_ATTACHMENT_BYTES,
  MAX_FIND_MATCHES,
  MAX_PREVIEW_MATCHES,
  MAX_READ_BYTES,
} from "./notes";
import { VaultPathError } from "./paths";

// Data-handling behaviour an assistant depends on: that a read window is
// honest about what it left out, that appending doesn't silently mangle the
// note, and that the caps refuse rather than truncate-and-pretend.

let root: string;
let vault: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-notes-"));
  vault = path.join(root, "vault");
  fs.mkdirSync(path.join(vault, "Projects"), { recursive: true });
  process.env.DATA_DIR = root;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

function put(rel: string, content: string | Buffer) {
  const abs = path.join(vault, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function get(rel: string): string {
  return fs.readFileSync(path.join(vault, rel), "utf8");
}

describe("readNote", () => {
  it("returns the content and the vault-relative path", () => {
    put("Note.md", "# Hello\n");
    expect(readNote("Note.md")).toEqual({ path: "Note.md", content: "# Hello\n" });
  });

  it("refuses a binary file, pointing at the right tool", () => {
    put("image.png", Buffer.from([0x89, 0x50, 0x00, 0x01]));
    expect(() => readNote("image.png")).toThrow(/read_attachment/);
  });
});

describe("readNoteRange", () => {
  const hundred = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");

  it("windows to the requested lines and reports the total", () => {
    put("Long.md", hundred);
    const out = readNoteRange("Long.md", { offset: 0, limit: 10 });
    expect(out.count).toBe(10);
    expect(out.totalLines).toBe(100);
    expect(out.content.split("\n")[0]).toBe("line 1");
    expect(out.hasMore).toBe(true);
  });

  it("honours the offset", () => {
    put("Long.md", hundred);
    const out = readNoteRange("Long.md", { offset: 90, limit: 10 });
    expect(out.content.split("\n")[0]).toBe("line 91");
    expect(out.hasMore).toBe(false);
  });

  it("says hasMore=false when the whole note fits", () => {
    put("Short.md", "one\ntwo\n");
    expect(readNoteRange("Short.md").hasMore).toBe(false);
  });

  it("clamps a negative offset rather than wrapping", () => {
    put("Long.md", hundred);
    expect(readNoteRange("Long.md", { offset: -5, limit: 3 }).offset).toBe(0);
  });

  it("returns an empty window past the end without throwing", () => {
    put("Short.md", "one\ntwo\n");
    const out = readNoteRange("Short.md", { offset: 500 });
    expect(out.count).toBe(0);
    expect(out.hasMore).toBe(false);
  });

  it("enforces the byte ceiling when a few lines are enormous", () => {
    // Ten lines, each well over the cap on its own terms.
    put("Fat.md", Array.from({ length: 10 }, () => "x".repeat(40_000)).join("\n"));
    const out = readNoteRange("Fat.md", { limit: 10 });
    expect(out.truncatedForSize).toBe(true);
    expect(Buffer.byteLength(out.content, "utf8")).toBeLessThanOrEqual(MAX_READ_BYTES);
    // Truncating must be visible, not silent.
    expect(out.hasMore).toBe(true);
  });

  it("does not flag truncation for an ordinary note", () => {
    put("Long.md", hundred);
    expect(readNoteRange("Long.md").truncatedForSize).toBeUndefined();
  });
});

describe("createNote", () => {
  it("creates the note and any missing folders", () => {
    createNote("A/B/C.md", "# C\n");
    expect(get("A/B/C.md")).toBe("# C\n");
  });

  it("refuses to overwrite an existing note", () => {
    put("Note.md", "original");
    expect(() => createNote("Note.md", "replacement")).toThrow(VaultPathError);
    expect(get("Note.md")).toBe("original");
  });

  it("refuses a reserved path segment", () => {
    expect(() => createNote(".obsidian/x.md", "x")).toThrow(VaultPathError);
  });
});

describe("updateNote", () => {
  it("replaces content in place", () => {
    put("Note.md", "old");
    updateNote("Note.md", "new");
    expect(get("Note.md")).toBe("new");
  });

  it("refuses to create a note that isn't there", () => {
    expect(() => updateNote("Missing.md", "x")).toThrow(/not found/i);
  });
});

describe("appendToNote", () => {
  it("separates the addition with a blank line so it is its own block", () => {
    // A single newline would render as a soft break inside the previous
    // paragraph — silently mangling the note.
    put("Note.md", "First paragraph.\n");
    appendToNote("Note.md", "Second paragraph.");
    expect(get("Note.md")).toBe("First paragraph.\n\nSecond paragraph.\n");
  });

  it("does not add a second blank line when one is already there", () => {
    put("Note.md", "First.\n\n");
    appendToNote("Note.md", "Second.");
    expect(get("Note.md")).toBe("First.\n\nSecond.\n");
  });

  it("handles a file with no trailing newline", () => {
    put("Note.md", "First.");
    appendToNote("Note.md", "Second.");
    expect(get("Note.md")).toBe("First.\n\nSecond.\n");
  });

  it("adds no separator to an empty note", () => {
    put("Note.md", "");
    appendToNote("Note.md", "First.");
    expect(get("Note.md")).toBe("First.\n");
  });

  it("always terminates with a newline", () => {
    put("Note.md", "First.\n");
    appendToNote("Note.md", "no trailing newline");
    expect(get("Note.md").endsWith("\n")).toBe(true);
  });

  it("refuses a note that isn't there", () => {
    expect(() => appendToNote("Missing.md", "x")).toThrow(/not found/i);
  });
});

describe("appending and prepending under a heading", () => {
  const note = "# Title\n\n## Ideas\n\n- one\n\n### Sub\n\n- deep\n\n## Done\n\n- x\n";

  it("appends at the end of the section, before the next heading of the same level, as its own block", () => {
    put("Note.md", note);
    appendToNote("Note.md", "- two", { heading: "Ideas" });
    expect(get("Note.md")).toBe("# Title\n\n## Ideas\n\n- one\n\n### Sub\n\n- deep\n\n- two\n\n## Done\n\n- x\n");
  });

  it("a subheading's section ends at the next heading of its own level or higher", () => {
    put("Note.md", note);
    appendToNote("Note.md", "- deeper", { heading: "Sub" });
    expect(get("Note.md")).toBe("# Title\n\n## Ideas\n\n- one\n\n### Sub\n\n- deep\n\n- deeper\n\n## Done\n\n- x\n");
  });

  it("appends under the last heading at the end of the note", () => {
    put("Note.md", note);
    appendToNote("Note.md", "- y\n", { heading: "Done" });
    expect(get("Note.md")).toBe(note + "\n- y\n");
  });

  it("separates from a heading that follows immediately, and from an empty section", () => {
    put("Note.md", "## A\n## B\ntext\n");
    appendToNote("Note.md", "under a", { heading: "A" });
    expect(get("Note.md")).toBe("## A\n\nunder a\n\n## B\ntext\n");
  });

  it("prepends directly under the heading as the section's first block", () => {
    put("Note.md", note);
    prependToNote("Note.md", "- zero", { heading: "Ideas" });
    expect(get("Note.md")).toBe("# Title\n\n## Ideas\n\n- zero\n\n- one\n\n### Sub\n\n- deep\n\n## Done\n\n- x\n");
    put("Tight.md", "## A\ntext\n");
    prependToNote("Tight.md", "first", { heading: "A" });
    expect(get("Tight.md")).toBe("## A\n\nfirst\n\ntext\n");
  });

  it("counts lines from the file, frontmatter included, and ignores a # inside a code fence", () => {
    put("Note.md", "---\ntitle: t\n---\n## Real\n\n```\n## Not a heading\n```\n\n## Other\n");
    appendToNote("Note.md", "added", { heading: "Real" });
    expect(get("Note.md")).toBe("---\ntitle: t\n---\n## Real\n\n```\n## Not a heading\n```\n\nadded\n\n## Other\n");
    expect(() => appendToNote("Note.md", "x", { heading: "Not a heading" })).toThrow(/No heading "Not a heading"/);
  });

  it("accepts the heading with its # marks and keeps CRLF endings", () => {
    put("Note.md", "## A\r\n\r\ntext\r\n\r\n## B\r\n");
    appendToNote("Note.md", "more\nlines", { heading: "## A" });
    expect(get("Note.md")).toBe("## A\r\n\r\ntext\r\n\r\nmore\r\nlines\r\n\r\n## B\r\n");
  });

  it("refuses an ambiguous heading, naming the lines, and a missing one, naming the headings", () => {
    put("Note.md", "## Notes\na\n## Notes\nb\n");
    expect(() => appendToNote("Note.md", "x", { heading: "Notes" })).toThrow(/occurs 2 times in Note\.md, at lines 1, 3/);
    expect(get("Note.md")).toBe("## Notes\na\n## Notes\nb\n");
    expect(() => prependToNote("Note.md", "x", { heading: "Nope" })).toThrow(/No heading "Nope" in Note\.md\. Its headings: "Notes", "Notes"/);
    put("Plain.md", "no headings\n");
    expect(() => appendToNote("Plain.md", "x", { heading: "Nope" })).toThrow(/It has no headings/);
    expect(() => appendToNote("Plain.md", "x", { heading: "  " })).toThrow(/must not be empty/);
  });
});

describe("openAttachmentStream", () => {
  it("hands back the metadata and a stream over the verified descriptor, never the whole file", () => {
    const bytes = Buffer.alloc(300_000, 9);
    bytes[0] = 0;
    put("Attachments/blob.bin", bytes);
    const whole = vi.spyOn(fs, "readFileSync");
    const { meta, stream } = openAttachmentStream("Attachments/blob.bin");
    expect(meta).toMatchObject({ path: "Attachments/blob.bin", bytes: 300_000, mimeType: "application/octet-stream" });
    return new Promise<void>((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on("data", (c) => chunks.push(c as Buffer));
      stream.on("error", reject);
      stream.on("close", () => {
        try {
          const got = Buffer.concat(chunks);
          expect(got.length).toBe(300_000);
          expect(got.equals(bytes)).toBe(true);
          expect(whole).not.toHaveBeenCalled();
          whole.mockRestore();
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });

  it("refuses what read_attachment refuses, with nothing left open", () => {
    put("Note.md", "text\n");
    expect(() => openAttachmentStream("Note.md")).toThrow(/markdown note/);
    expect(() => openAttachmentStream("Nope.png")).toThrow(/No attachment named/);
  });
});

describe("findInNote", () => {
  it("finds every occurrence by line and column, ignoring case by default", () => {
    put("Note.md", "one\nZebra here\nthree\nzebra and zebra\n");
    const res = findInNote("Note.md", "zebra");
    expect(res.path).toBe("Note.md");
    expect(res.matches).toEqual([
      { line: 2, column: 1, text: "Zebra here", windowStart: 1 },
      { line: 4, column: 1, text: "zebra and zebra", windowStart: 1 },
      { line: 4, column: 11, text: "zebra and zebra", windowStart: 1 },
    ]);
    expect(findInNote("Note.md", "zebra", { ignoreCase: false }).matches.map((m) => m.line)).toEqual([4, 4]);
  });

  it("gives the lines around a match when asked, bounded by the note", () => {
    put("Note.md", "a\nb\nc\nd\ne\n");
    const [m] = findInNote("Note.md", "b", { context: 2 }).matches;
    expect(m.context).toBe("a\nb\nc\nd");
    const [last] = findInNote("Note.md", "e", { context: 1 }).matches;
    expect(last.context).toBe("d\ne\n");
    // Asking for more than the cap gets the cap: five lines each side.
    put("Twenty.md", Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
    const [mid] = findInNote("Twenty.md", "line 10", { context: 99 }).matches;
    expect(mid.context!.split("\n")).toEqual(Array.from({ length: 11 }, (_, i) => `line ${i + 5}`));
    // Context lines are cut at the same width as text, from their start.
    put("Wide.md", "z".repeat(300) + "\nhit\n");
    const [w] = findInNote("Wide.md", "hit", { context: 1 }).matches;
    expect(w.context).toBe("z".repeat(EXCERPT_CHARS) + "…\nhit\n");
  });

  it("is literal: what looks like a regular expression is just characters", () => {
    put("Note.md", "2026-08-01\nnot a date\n2026-09-15\nliterally \\d{4}-\\d{2}-\\d{2} here\n");
    expect(findInNote("Note.md", "\\d{4}-\\d{2}-\\d{2}").matches.map((m) => m.line)).toEqual([4]);
    expect(findInNote("Note.md", "^(a+)+$").matches).toEqual([]);
  });

  it("builds only the requested page and counts the rest", () => {
    put("Note.md", "a a a\nb\na\n");
    const page = findInNote("Note.md", "a", { offset: 1, limit: 2 });
    expect(page).toMatchObject({ total: 4, offset: 1 });
    expect(page.matches.map((m) => [m.line, m.column])).toEqual([
      [1, 3],
      [1, 5],
    ]);
    expect(findInNote("Note.md", "a", { offset: 10, limit: 5 }).matches).toEqual([]);
    expect(findInNote("Note.md", "a", { offset: 10, limit: 5 }).total).toBe(4);
  });

  it("strips the carriage return from a CRLF note's lines and excerpts a long line around the match", () => {
    put("Note.md", "alpha\r\nbeta\r\n");
    expect(findInNote("Note.md", "beta").matches).toEqual([{ line: 2, column: 1, text: "beta", windowStart: 1 }]);
    put("Long.md", "x".repeat(300) + "needle" + "y".repeat(300) + "\n");
    const [m] = findInNote("Long.md", "needle").matches;
    expect(m.column).toBe(301);
    expect(m.text).toMatch(/^…x+needley+…$/);
    expect(m.text.length).toBeLessThanOrEqual(EXCERPT_CHARS + 2);
    // windowStart maps column into the window: the match is where it says.
    const at = m.column - m.windowStart + (m.text.startsWith("…") ? 1 : 0);
    expect(m.text.slice(at, at + "needle".length)).toBe("needle");
    // A match near the start keeps the line's head, and windowStart says so.
    put("Head.md", "needle" + "y".repeat(300) + "\n");
    const [h] = findInNote("Head.md", "needle").matches;
    expect(h.windowStart).toBe(1);
    expect(h.text.slice(0, 6)).toBe("needle");
    expect(h.text.endsWith("…")).toBe(true);
  });

  it("refuses an empty or absurd pattern and a missing note", () => {
    put("Note.md", "x\n");
    expect(() => findInNote("Note.md", "")).toThrow(/must not be empty/);
    expect(() => findInNote("Note.md", "p".repeat(501))).toThrow(/longer than 500/);
    expect(() => findInNote("Nope.md", "x")).toThrow(/Note not found/);
  });

  it("stops counting at the cap, on one line as across many, without building what it does not return", () => {
    put("Note.md", "a a a a a a a a a a\n".repeat(1100));
    expect(findInNote("Note.md", "a").matches).toHaveLength(MAX_FIND_MATCHES);
    expect(findInNote("Note.md", "a").total).toBe(MAX_FIND_MATCHES);
    // One line of a million characters, one-character pattern: a count and
    // one page, not a million entries.
    put("Line.md", "a".repeat(1_000_000) + "\n");
    const page = findInNote("Line.md", "a", { limit: 3 });
    expect(page.total).toBe(MAX_FIND_MATCHES);
    expect(page.matches).toHaveLength(3);
    expect(page.matches[2].column).toBe(3);
  });
});

describe("prependToNote", () => {
  it("inserts at the top of a plain note", () => {
    put("Note.md", "Body.\n");
    prependToNote("Note.md", "Intro.");
    expect(get("Note.md")).toBe("Intro.\n\nBody.\n");
  });

  it("inserts after YAML frontmatter rather than above it", () => {
    // Prepending above the frontmatter would break it entirely.
    put("Note.md", "---\ntags: [a]\n---\nBody.\n");
    prependToNote("Note.md", "Intro.");
    expect(get("Note.md")).toBe("---\ntags: [a]\n---\nIntro.\n\nBody.\n");
  });

  it("leaves a --- horizontal rule in the body alone", () => {
    put("Note.md", "Body.\n\n---\n\nMore.\n");
    prependToNote("Note.md", "Intro.");
    expect(get("Note.md").startsWith("Intro.\n\nBody.")).toBe(true);
  });
});

describe("moveNote", () => {
  it("moves a note and creates the destination folder", () => {
    put("Note.md", "x");
    const res = moveNote("Note.md", "Archive/Note.md");
    expect(res).toEqual({ from: "Note.md", to: "Archive/Note.md" });
    expect(get("Archive/Note.md")).toBe("x");
    expect(noteExists("Note.md")).toBe(false);
  });

  it("refuses to clobber an existing note at the destination", () => {
    put("A.md", "a");
    put("B.md", "b");
    expect(() => moveNote("A.md", "B.md")).toThrow(/already exists/i);
    expect(get("A.md")).toBe("a");
    expect(get("B.md")).toBe("b");
  });

  it("refuses to move out of the vault", () => {
    put("A.md", "a");
    expect(() => moveNote("A.md", "../escaped.md")).toThrow(VaultPathError);
  });
});

describe("deleteNote", () => {
  it("removes the note", () => {
    put("Note.md", "x");
    deleteNote("Note.md");
    expect(noteExists("Note.md")).toBe(false);
  });

  it("refuses a note that isn't there", () => {
    expect(() => deleteNote("Missing.md")).toThrow(/not found/i);
  });
});

describe("readAttachment", () => {
  it("returns a small image as base64 with its mime type", () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
    put("image.png", bytes);
    const out = readAttachment("image.png");
    expect(out.mimeType).toBe("image/png");
    expect(out.isImage).toBe(true);
    expect(Buffer.from(out.base64, "base64")).toEqual(bytes);
  });

  it("refuses a markdown note, pointing at the right tool", () => {
    put("Note.md", "# Note\n");
    expect(() => readAttachment("Note.md")).toThrow(/read_note/);
  });

  it("refuses an attachment over the size cap rather than truncating it", () => {
    put("big.bin", Buffer.alloc(MAX_ATTACHMENT_BYTES + 1));
    expect(() => readAttachment("big.bin")).toThrow(/too large/i);
  });

  it("accepts one exactly at the cap", () => {
    put("edge.bin", Buffer.alloc(MAX_ATTACHMENT_BYTES));
    expect(readAttachment("edge.bin").bytes).toBe(MAX_ATTACHMENT_BYTES);
  });

  it("refuses a symlink", () => {
    fs.writeFileSync(path.join(root, "outside.png"), Buffer.from([0x00, 0x01]));
    fs.symlinkSync(path.join(root, "outside.png"), path.join(vault, "link.png"));
    expect(() => readAttachment("link.png")).toThrow(VaultPathError);
  });

  it("refuses an LFS pointer instead of serving it as an image", () => {
    put(
      "photo.png",
      "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 284719\n",
    );
    expect(() => readAttachment("photo.png")).toThrow(/Git LFS/);
  });

  it("falls back to octet-stream for an unknown extension", () => {
    put("thing.xyz", Buffer.from([0x00, 0x01]));
    expect(readAttachment("thing.xyz").mimeType).toBe("application/octet-stream");
  });
});

describe("listNotes / listFolders", () => {
  it("lists markdown notes and ignores other files", () => {
    put("A.md", "a");
    put("Projects/B.md", "b");
    put("image.png", Buffer.from([0x00]));
    const paths = listNotes().map((n) => n.path).sort();
    expect(paths).toEqual(["A.md", "Projects/B.md"]);
  });

  it("scopes to a folder when asked", () => {
    put("A.md", "a");
    put("Projects/B.md", "b");
    expect(listNotes("Projects").map((n) => n.path)).toEqual(["Projects/B.md"]);
  });

  it("does not list anything inside a dot-directory", () => {
    put("A.md", "a");
    put(".obsidian/workspace.md", "internal");
    expect(listNotes().map((n) => n.path)).toEqual(["A.md"]);
  });

  it("lists folders without dot-directories", () => {
    put("Projects/B.md", "b");
    put(".obsidian/x.md", "x");
    expect(listFolders()).toContain("Projects");
    expect(listFolders().some((f) => f.startsWith("."))).toBe(false);
  });
});

// Obsidian writes embeds by filename — ![[screen.png]] — while the file itself
// lives wherever it was filed, often several folders away. A caller reading a
// note therefore has a name and no path. Before these, the only move was to
// guess plausible folders; every guess returned an honest "not found" and the
// image was never readable at all.
describe("finding attachments", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

  it("lists non-markdown files and excludes notes", () => {
    put("Notes/Ideas.md", "# Ideas");
    put("Archive/Reference/Attachments/screen.png", PNG);
    put("Archive/Reference/Attachments/notes.pdf", PNG);
    const paths = listAttachments().map((a) => a.path);
    expect(paths).toEqual([
      "Archive/Reference/Attachments/notes.pdf",
      "Archive/Reference/Attachments/screen.png",
    ]);
    expect(paths).not.toContain("Notes/Ideas.md");
  });

  it("scopes the listing to a folder", () => {
    put("A/one.png", PNG);
    put("B/two.png", PNG);
    expect(listAttachments("A").map((a) => a.path)).toEqual(["A/one.png"]);
  });

  it("reads an attachment by its bare filename", () => {
    // The case from the vault: the note says ![[screen.png]] and the file is
    // four folders deep.
    put("Archive/Reference/Attachments/screen.png", PNG);
    const a = readAttachment("screen.png");
    expect(a.path).toBe("Archive/Reference/Attachments/screen.png");
    expect(a.bytes).toBe(PNG.length);
    expect(a.mimeType).toBe("image/png");
  });

  it("still prefers an exact path when one exists", () => {
    put("screen.png", PNG);
    put("Deep/Folder/screen.png", Buffer.concat([PNG, Buffer.from("xx")]));
    expect(readAttachment("screen.png").path).toBe("screen.png");
  });

  it("recovers when the caller guessed the wrong folder", () => {
    put("Archive/Attachments/diagram.png", PNG);
    expect(readAttachment("Attachments/diagram.png").path).toBe("Archive/Attachments/diagram.png");
  });

  it("matches the filename case-insensitively", () => {
    put("Files/Screen.PNG", PNG);
    expect(readAttachment("screen.png").path).toBe("Files/Screen.PNG");
  });

  it("refuses to guess between duplicates and names them", () => {
    put("A/screen.png", PNG);
    put("B/screen.png", PNG);
    expect(() => readAttachment("screen.png")).toThrow(/2 attachments are named screen\.png/);
    expect(() => readAttachment("screen.png")).toThrow(/A\/screen\.png/);
  });

  it("says the file is absent, not that the path was wrong", () => {
    // By this point every folder has been searched by name, so the caller
    // cannot fix this by looking harder — the message has to say so rather
    // than sending them off to a listing that will not contain it either.
    put("Files/other.png", PNG);
    expect(() => readAttachment("missing.png")).toThrow(
      /No attachment named "missing\.png" exists anywhere in the vault/,
    );
    expect(() => readAttachment("missing.png")).toThrow(/embed is broken/);
  });

  it("does not let the fallback reach outside the vault", () => {
    // A name that resolves to nothing inside the vault must stay a miss, not
    // walk up into the parent directory.
    fs.writeFileSync(path.join(root, "outside.png"), PNG);
    expect(() => readAttachment("../outside.png")).toThrow(VaultPathError);
    expect(() => readAttachment("outside.png")).toThrow(/exists anywhere in the vault/);
  });

  it("does not resolve a markdown note through the filename fallback", () => {
    put("Notes/Ideas.md", "# Ideas");
    expect(() => readAttachment("Ideas.md")).toThrow(/exists anywhere in the vault/);
  });
});

describe("modified times", () => {
  it("reports whole milliseconds", () => {
    // statSync carries sub-millisecond precision, so mtimeMs is a float like
    // 1761764371279.999. Callers sort and compare these, and a fractional tail
    // makes both unreliable.
    put("a.md", "one");
    put("Projects/b.md", "two");
    put("c.png", Buffer.from("89504e470d0a1a0a", "hex"));
    for (const entry of [...listNotes(), ...listAttachments()]) {
      expect(Number.isInteger(entry.mtime)).toBe(true);
    }
  });
});

describe("editNote", () => {
  // The rule is exact-once. Everything below is either that rule holding, or
  // a refusal that says what to do next.
  it("replaces the one occurrence and reports where it was", () => {
    put("Note.md", "alpha\nfoo\nomega\n");
    const res = editNote("Note.md", "foo", "bar");
    expect(res).toEqual({ path: "Note.md", replaced: 1, lines: [2] });
    expect(get("Note.md")).toBe("alpha\nbar\nomega\n");
  });

  it("refuses when the text is not there, and leaves the note alone", () => {
    put("Note.md", "alpha\n");
    expect(() => editNote("Note.md", "nope", "x")).toThrow(/was not found in Note\.md/);
    expect(get("Note.md")).toBe("alpha\n");
  });

  it("refuses an ambiguous match and lists every line it occurs on", () => {
    put("Note.md", "x\nfoo\ny\nfoo\n");
    expect(() => editNote("Note.md", "foo", "bar")).toThrow(/2 times in Note\.md, at lines 2, 4/);
    expect(get("Note.md")).toBe("x\nfoo\ny\nfoo\n");
  });

  it("uses line to choose between occurrences", () => {
    put("Note.md", "x\nfoo\ny\nfoo\n");
    const res = editNote("Note.md", "foo", "bar", { line: lineNo(4) });
    expect(res.lines).toEqual([4]);
    expect(get("Note.md")).toBe("x\nfoo\ny\nbar\n");
  });

  it("refuses when line disagrees with the only occurrence, naming the real line", () => {
    put("Note.md", "x\nfoo\ny\n");
    expect(() => editNote("Note.md", "foo", "bar", { line: lineNo(5) })).toThrow(/at line 2, not line 5/);
    expect(get("Note.md")).toBe("x\nfoo\ny\n");
  });

  it("refuses a line that holds none of several occurrences", () => {
    put("Note.md", "x\nfoo\ny\nfoo\n");
    expect(() => editNote("Note.md", "foo", "bar", { line: lineNo(3) })).toThrow(/but not at line 3/);
  });

  it("refuses a repeat on the same line and says to expand the text", () => {
    put("Note.md", "foo and foo\n");
    expect(() => editNote("Note.md", "foo", "bar", { line: lineNo(1) })).toThrow(/2 times on line 1.*Expand oldString/);
    // Expanding it is exactly what works.
    expect(editNote("Note.md", "and foo", "and bar", { line: lineNo(1) }).replaced).toBe(1);
    expect(get("Note.md")).toBe("foo and bar\n");
  });

  it("replaces every occurrence with replaceAll and counts them", () => {
    put("Note.md", "foo\nfoo bar foo\nz\n");
    const res = editNote("Note.md", "foo", "qux", { replaceAll: true });
    expect(res.replaced).toBe(3);
    expect(res.lines).toEqual([1, 2, 2]);
    expect(get("Note.md")).toBe("qux\nqux bar qux\nz\n");
  });

  it("refuses line together with replaceAll", () => {
    put("Note.md", "foo\n");
    expect(() => editNote("Note.md", "foo", "bar", { line: lineNo(1), replaceAll: true })).toThrow(/cannot be combined/);
  });

  it("refuses an empty or unchanged oldString", () => {
    put("Note.md", "foo\n");
    expect(() => editNote("Note.md", "", "bar")).toThrow(/must not be empty/);
    expect(() => editNote("Note.md", "foo", "foo")).toThrow(/identical/);
  });

  it("matches text that spans lines", () => {
    put("Note.md", "a\nfoo\nbar\nb\n");
    const res = editNote("Note.md", "foo\nbar", "one\ntwo\nthree");
    expect(res.lines).toEqual([2]);
    expect(get("Note.md")).toBe("a\none\ntwo\nthree\nb\n");
  });

  it("keeps CRLF line endings when the caller passes LF", () => {
    put("Note.md", "a\r\nfoo\r\nb\r\n");
    const res = editNote("Note.md", "foo", "bar\nbaz");
    expect(res.lines).toEqual([2]);
    const after = get("Note.md");
    expect(after).toBe("a\r\nbar\r\nbaz\r\nb\r\n");
    // No bare LF crept in.
    expect(after.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("respects the write cap", () => {
    put("Note.md", "foo\n");
    expect(() => editNote("Note.md", "foo", "x".repeat(10 * 1000 * 1000 + 1))).toThrow(/limit is/);
    expect(get("Note.md")).toBe("foo\n");
  });
});

describe("previewEdit", () => {
  it("lists every occurrence with its line and text, predicts the refusal, and writes nothing", () => {
    put("Note.md", "x\nfoo one\ny\nfoo two\n");
    const res = previewEdit("Note.md", "foo", "bar");
    expect(res).toEqual({
      path: "Note.md",
      count: 2,
      matches: [
        { line: 2, text: "foo one" },
        { line: 4, text: "foo two" },
      ],
      wouldReplace: 0,
      refusal: expect.stringMatching(/2 times in Note\.md, at lines 2, 4/),
    });
    expect(get("Note.md")).toBe("x\nfoo one\ny\nfoo two\n");
  });

  it("reports nothing found as an outcome, not an error", () => {
    put("Note.md", "x\n");
    expect(previewEdit("Note.md", "foo", "bar")).toEqual({
      path: "Note.md",
      count: 0,
      matches: [],
      wouldReplace: 0,
      refusal: expect.stringMatching(/was not found/),
    });
  });

  it("still throws on a wrong call", () => {
    put("Note.md", "foo\n");
    expect(() => previewEdit("Note.md", "foo", "foo")).toThrow(/identical/);
    expect(() => previewEdit("Note.md", "foo", "bar", { line: lineNo(1), replaceAll: true })).toThrow(/cannot be combined/);
    expect(() => previewEdit("Missing.md", "foo", "bar")).toThrow(/not found/i);
  });

  it("predicts the write cap without building the result", () => {
    put("Note.md", "foo\n");
    const res = previewEdit("Note.md", "foo", "x".repeat(10 * 1000 * 1000 + 1));
    expect(res.wouldReplace).toBe(0);
    expect(res.refusal).toMatch(/limit is/);
  });

  it("clips a long line around the occurrence", () => {
    const line = "a".repeat(500) + "foo" + "b".repeat(500);
    put("Note.md", `${line}\nfoo\n`);
    const res = previewEdit("Note.md", "foo", "bar");
    expect(res.count).toBe(2);
    const [long, short] = res.matches.map((m) => m.text);
    expect(short).toBe("foo");
    expect(long.length).toBeLessThanOrEqual(EXCERPT_CHARS + 2);
    expect(long).toMatch(/^…a+foob+…$/);
  });

  it("shows a CRLF line without its CR", () => {
    put("Note.md", "a\r\nfoo bar\r\nb\r\n");
    expect(previewEdit("Note.md", "foo", "x").matches).toEqual([{ line: 2, text: "foo bar" }]);
  });

  it("lists at most MAX_PREVIEW_MATCHES matches but counts them all", () => {
    put("Note.md", "foo\n".repeat(MAX_PREVIEW_MATCHES + 5));
    const res = previewEdit("Note.md", "foo", "bar", { replaceAll: true });
    expect(res.count).toBe(MAX_PREVIEW_MATCHES + 5);
    expect(res.matches).toHaveLength(MAX_PREVIEW_MATCHES);
    expect(res.matches[MAX_PREVIEW_MATCHES - 1].line).toBe(MAX_PREVIEW_MATCHES);
    expect(res.wouldReplace).toBe(MAX_PREVIEW_MATCHES + 5);
  });

  it("predicts exactly what editNote does, cell by cell", () => {
    // Every cell of the matrix: the preview's wouldReplace equals the edit's
    // replaced, and where the preview names a refusal the edit throws it.
    const grid: [string, { line?: number; replaceAll?: boolean }[]][] = [
      ["foo\nbar foo\nfoo foo\nz\n", [{}, { line: 1 }, { line: 2 }, { line: 3 }, { line: 4 }, { replaceAll: true }]],
      ["one\nfoo\n", [{}, { line: 2 }, { line: 5 }, { replaceAll: true }]],
    ];
    let refused = 0;
    let applied = 0;
    for (const [note, cases] of grid) {
      for (const raw of cases) {
        const opts = { ...raw, line: optionalLineNo(raw.line) };
        put("Note.md", note);
        const p = previewEdit("Note.md", "foo", "qux", opts);
        const label = JSON.stringify(opts);
        if (p.refusal) {
          expect(p.wouldReplace, label).toBe(0);
          expect(() => editNote("Note.md", "foo", "qux", opts), label).toThrow(p.refusal);
          expect(get("Note.md"), label).toBe(note);
          refused++;
        } else {
          expect(editNote("Note.md", "foo", "qux", opts).replaced, label).toBe(p.wouldReplace);
          applied++;
        }
      }
    }
    expect([refused, applied]).toEqual([4, 6]);
  });

  it("abbreviates a long list of lines in the refusal", () => {
    put("Note.md", "foo\n".repeat(30));
    expect(() => editNote("Note.md", "foo", "bar")).toThrow(/at lines 1, 2, 3, .*, 20, and 10 more\. Pass line/);
  });
});

// read_note windows a long note. These hold the write to what the read said.
describe("updateNote, against a half-read note", () => {
  it("refuses a line count that does not match, and leaves the note alone", () => {
    put("Note.md", "a\nb\nc\n");
    expect(() => updateNote("Note.md", "x", { expectedLines: 2 })).toThrow(/has 4 lines, not 2/);
    expect(get("Note.md")).toBe("a\nb\nc\n");
  });

  it("counts lines exactly as read_note reports totalLines", () => {
    // A trailing newline, CRLF, none, an empty note, only newlines: whichever
    // way each is counted, both sides count it that way.
    for (const note of ["a\nb\nc\n", "a\r\nb\r\n", "a\nb", "", "\n\n"]) {
      put("Note.md", note);
      const seen = readNoteRange("Note.md").totalLines;
      expect(() => updateNote("Note.md", "x", { expectedLines: seen }), JSON.stringify(note)).not.toThrow();
      expect(get("Note.md")).toBe("x");
    }
  });

  it("refuses to replace a note longer than one read window without the count", () => {
    const long = "line\n".repeat(DEFAULT_READ_LINES + 1);
    put("Note.md", long);
    expect(() => updateNote("Note.md", "x")).toThrow(/longer than one read_note call.*expectedLines/);
    expect(get("Note.md")).toBe(long);
    // The window's own length — what a caller that read one page would say — is refused too.
    expect(() => updateNote("Note.md", "x", { expectedLines: DEFAULT_READ_LINES })).toThrow(/not 2000/);
    updateNote("Note.md", "x", { expectedLines: readNoteRange("Note.md").totalLines });
    expect(get("Note.md")).toBe("x");
  });

  it("measures the window in bytes as well as lines", () => {
    put("Note.md", "x".repeat(MAX_READ_BYTES + 1));
    expect(() => updateNote("Note.md", "y")).toThrow(/longer than one read_note call/);
    updateNote("Note.md", "y", { expectedLines: 1 });
    expect(get("Note.md")).toBe("y");
  });

  it("leaves a short note's replace as it was", () => {
    put("Note.md", "line\n".repeat(DEFAULT_READ_LINES - 1));
    updateNote("Note.md", "x");
    expect(get("Note.md")).toBe("x");
  });
});

describe("writes on a nearly full disk", () => {
  afterEach(() => vi.restoreAllMocks());

  it("every note writer refuses rather than filling the volume", () => {
    put("Note.md", "a\nfoo\n");
    // 55 MB free; the reserve is 50 MB. A 6 MB write does not fit, a 4 MB one does.
    vi.spyOn(fs, "statfsSync").mockReturnValue({
      blocks: 10_000,
      bsize: 1_000_000,
      bfree: 60,
      bavail: 55,
    } as unknown as ReturnType<typeof fs.statfsSync>);
    const big = "x".repeat(6_000_000);
    const writers: [string, () => unknown][] = [
      ["createNote", () => createNote("New.md", big)],
      ["updateNote", () => updateNote("Note.md", big)],
      ["appendToNote", () => appendToNote("Note.md", big)],
      ["prependToNote", () => prependToNote("Note.md", big)],
      ["editNote", () => editNote("Note.md", "foo", big)],
    ];
    for (const [name, run] of writers) expect(run, name).toThrow(/would leave less than/);
    expect(get("Note.md")).toBe("a\nfoo\n");
    expect(fs.existsSync(path.join(vault, "New.md"))).toBe(false);
    expect(() => createNote("New.md", "x".repeat(4_000_000))).not.toThrow();
  });
});

// The deterministic race from #41, for attachments. fstatSync is the first
// thing done with the open descriptor, so a swap staged inside it lands after
// the open and before the read — the exact window a by-path read would lose.
describe("readAttachment, against a swap after the stat", () => {
  afterEach(() => vi.restoreAllMocks());

  const original = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);

  function swapAfterStat(abs: string) {
    fs.writeFileSync(path.join(root, "secret.bin"), Buffer.from("SECRET"));
    const realFstat = fs.fstatSync;
    vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number, ...rest: unknown[]) => {
      const st = (realFstat as any)(fd, ...rest);
      if (!fs.lstatSync(abs).isSymbolicLink()) {
        fs.rmSync(abs);
        fs.symlinkSync(path.join(root, "secret.bin"), abs);
      }
      return st;
    }) as typeof fs.fstatSync);
  }

  it("cannot be redirected: the inline read is the original bytes", () => {
    put("image.png", original);
    const abs = path.join(vault, "image.png");
    swapAfterStat(abs);
    const out = readAttachment("image.png");
    expect(Buffer.from(out.base64, "base64")).toEqual(original);
    // The swap really happened, so the assertion was about the descriptor.
    expect(fs.lstatSync(abs).isSymbolicLink()).toBe(true);
  });

  it("cannot be redirected: the signed download streams the original bytes", async () => {
    put("image.png", original);
    const abs = path.join(vault, "image.png");
    swapAfterStat(abs);
    const { meta, stream } = openAttachmentStream("image.png");
    expect(meta.bytes).toBe(original.length);
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks)).toEqual(original);
    expect(fs.lstatSync(abs).isSymbolicLink()).toBe(true);
  });
});

// The write side of the symlink race (#57). statfsSync is the first thing the
// guarded write does after the path was checked, so a swap staged inside it
// lands in exactly the window a by-path write would have followed.
describe("a write, against a symlink swapped in after the path check", () => {
  afterEach(() => vi.restoreAllMocks());

  it("refuses rather than writing through the link", () => {
    const secret = path.join(root, "secret.txt");
    fs.writeFileSync(secret, "SECRET");
    const abs = path.join(vault, "New.md");
    const realStatfs = fs.statfsSync;
    vi.spyOn(fs, "statfsSync").mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      if (!fs.existsSync(abs)) fs.symlinkSync(secret, abs);
      return (realStatfs as any)(p, ...rest);
    }) as typeof fs.statfsSync);
    expect(() => createNote("New.md", "payload")).toThrow(/Symlinks are not accessible/);
    // The file outside the vault is untouched, and the link is still a link.
    expect(fs.readFileSync(secret, "utf8")).toBe("SECRET");
    expect(fs.lstatSync(abs).isSymbolicLink()).toBe(true);
  });
});
