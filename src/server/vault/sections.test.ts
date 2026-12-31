import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { lineNo } from "./lines";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { documentMap, editSection, readTable, editTable, tableCells } from "./sections";
import { noteVersion, assertVersion } from "./version";
import { copyNote, readNoteRange } from "./notes";
import { MAX_WRITE_BYTES, VaultPathError } from "./paths";

// Addressed edits (#65): a caller names a heading, a block id, a property or a
// table, and only that part of the note changes. The failure these guard
// against is the one the issue reported: a section rewritten from a stale or
// partial read, taking text with it.

let root: string;
let vault: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-sections-"));
  vault = path.join(root, "vault");
  fs.mkdirSync(vault, { recursive: true });
  process.env.DATA_DIR = root;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

function put(rel: string, content: string) {
  fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
  fs.writeFileSync(path.join(vault, rel), content);
}
function get(rel: string): string {
  return fs.readFileSync(path.join(vault, rel), "utf8");
}

const NOTE = [
  "---",
  "status: active",
  "tags: [a, b]",
  "---",
  "# Title",
  "",
  "Intro.",
  "",
  "## Log",
  "",
  "- first entry",
  "- second entry ^entry2",
  "  - detail under it",
  "- third entry",
  "",
  "## Tracker",
  "",
  "| Company | Stage |",
  "| --- | --- |",
  "| Acme | Applied |",
  "| Globex | Interview |",
  "",
  "^tracker",
  "",
  "## Notes",
  "",
  "A paragraph",
  "that ends here. ^para",
  "",
  "```",
  "## Not a heading",
  "| not | a table |",
  "| --- | --- |",
  "text ^notablock",
  "```",
  "",
  "# Second",
  "",
  "## Notes",
  "",
  "Second notes.",
  "",
].join("\n");

describe("documentMap", () => {
  it("lists headings with their sections and ancestors, flagging repeats", () => {
    put("N.md", NOTE);
    const map = documentMap("N.md");
    expect(map.version).toBe(noteVersion(NOTE));
    expect(map.totalLines).toBe(NOTE.split("\n").length);
    expect(map.frontmatter).toEqual(["status", "tags"]);
    const byLine = Object.fromEntries(map.headings.map((h) => [h.line, h]));
    expect(byLine[9]).toMatchObject({ text: "Log", level: 2, endLine: 15, parents: ["Title"], duplicate: false });
    expect(byLine[25]).toMatchObject({ text: "Notes", parents: ["Title"], duplicate: true, endLine: 36 });
    expect(byLine[39]).toMatchObject({ text: "Notes", parents: ["Second"], duplicate: true });
    // Nothing inside the code fence counts.
    expect(map.headings.map((h) => h.text)).not.toContain("Not a heading");
  });

  it("lists block ids with the lines they name, and ignores ids in code", () => {
    put("N.md", NOTE);
    const blocks = documentMap("N.md").blocks;
    expect(blocks).toEqual([
      { id: "entry2", line: 12, startLine: 12, endLine: 13 },
      { id: "tracker", line: 23, startLine: 18, endLine: 23 },
      { id: "para", line: 28, startLine: 27, endLine: 28 },
    ]);
  });

  it("lists tables with columns and row counts, and ignores tables in code", () => {
    put("N.md", NOTE);
    expect(documentMap("N.md").tables).toEqual([
      { line: 18, endLine: 21, columns: ["Company", "Stage"], rowCount: 2 },
    ]);
  });
});

describe("editSection: headings", () => {
  it("replaces a section's content and keeps the heading and what follows", () => {
    put("N.md", "# A\n\nold\n\n## B\n\nkeep\n");
    const res = editSection("N.md", "heading", "A", "replace", "new\nlines");
    // A's section runs to the end: B is under it.
    expect(get("N.md")).toBe("# A\n\nnew\nlines\n");
    expect(res).toMatchObject({ path: "N.md", target: "A", operation: "replace", line: 1, changed: true });
    expect(res.version).toBe(noteVersion(get("N.md")));
  });

  it("replaces only up to the next heading of the same level", () => {
    put("N.md", "## A\n\nold\n\n## B\n\nkeep\n");
    editSection("N.md", "heading", "A", "replace", "new");
    expect(get("N.md")).toBe("## A\n\nnew\n\n## B\n\nkeep\n");
  });

  it("appends and prepends inside the section, as append_to_note does", () => {
    put("N.md", "## A\n\none\n\n## B\n");
    editSection("N.md", "heading", "A", "append", "two");
    editSection("N.md", "heading", "A", "prepend", "zero");
    expect(get("N.md")).toBe("## A\n\nzero\n\none\n\ntwo\n\n## B\n");
  });

  it("deletes a heading with its section and leaves one blank line", () => {
    put("N.md", "## A\n\na\n\n## B\n\nb\n\n## C\n\nc\n");
    editSection("N.md", "heading", "B", "delete");
    expect(get("N.md")).toBe("## A\n\na\n\n## C\n\nc\n");
    editSection("N.md", "heading", "C", "delete");
    expect(get("N.md")).toBe("## A\n\na\n");
  });

  it("refuses a repeated heading, naming each by line and path", () => {
    put("N.md", NOTE);
    const before = get("N.md");
    expect(() => editSection("N.md", "heading", "Notes", "append", "x")).toThrow(
      /occurs 2 times.*line 25 \(Title > Notes\).*line 39 \(Second > Notes\)/,
    );
    expect(get("N.md")).toBe(before);
  });

  it("takes a repeated heading by path or by line", () => {
    put("N.md", NOTE);
    editSection("N.md", "heading", "Second > Notes", "append", "by path");
    expect(get("N.md")).toContain("Second notes.\n\nby path\n");
    editSection("N.md", "heading", "Notes", "append", "by line", { line: lineNo(25) });
    expect(get("N.md")).toContain("text ^notablock\n```\n\nby line\n\n# Second");
  });

  it("refuses a line that is a different heading", () => {
    put("N.md", NOTE);
    expect(() => editSection("N.md", "heading", "Notes", "append", "x", { line: lineNo(9) })).toThrow(
      /Line 9 of N.md is the heading "Log", not "Notes"/,
    );
  });

  it("lists the headings when the name matches none", () => {
    put("N.md", "# One\n\n## Two\n");
    expect(() => editSection("N.md", "heading", "Three", "append", "x")).toThrow(/No heading "Three".*"One", "Two"/);
  });

  it("requires content for everything but delete", () => {
    put("N.md", "# A\n");
    expect(() => editSection("N.md", "heading", "A", "replace")).toThrow(/content is required for replace/);
  });

  it("keeps CRLF line endings", () => {
    put("N.md", "## A\r\n\r\nold\r\n\r\n## B\r\n");
    editSection("N.md", "heading", "A", "replace", "new");
    expect(get("N.md")).toBe("## A\r\n\r\nnew\r\n\r\n## B\r\n");
  });
});

describe("editSection: blocks", () => {
  it("replaces a list item with its children, keeping the id", () => {
    put("N.md", NOTE);
    editSection("N.md", "block", "^entry2", "replace", "- second entry, revised");
    const text = get("N.md");
    expect(text).toContain("- first entry\n- second entry, revised ^entry2\n- third entry\n");
    expect(text).not.toContain("detail under it");
  });

  it("appends a sibling list item with no blank line", () => {
    put("N.md", NOTE);
    editSection("N.md", "block", "entry2", "append", "- inserted");
    expect(get("N.md")).toContain("  - detail under it\n- inserted\n- third entry\n");
  });

  it("replaces a paragraph and keeps an id the new text already has", () => {
    put("N.md", NOTE);
    editSection("N.md", "block", "para", "replace", "One line. ^para");
    expect(get("N.md")).toContain("## Notes\n\nOne line. ^para\n\n```");
  });

  it("replaces the block above a standalone id and keeps the id line", () => {
    put("N.md", NOTE);
    editSection("N.md", "block", "tracker", "replace", "| A |\n| - |\n| 1 |");
    expect(get("N.md")).toContain("## Tracker\n\n| A |\n| - |\n| 1 |\n\n^tracker\n\n## Notes");
  });

  it("deletes a block and its id", () => {
    put("N.md", NOTE);
    editSection("N.md", "block", "tracker", "delete");
    expect(get("N.md")).toContain("## Tracker\n\n## Notes");
    expect(get("N.md")).not.toContain("Acme");
  });

  it("does not find an id inside a code fence", () => {
    put("N.md", NOTE);
    expect(() => editSection("N.md", "block", "notablock", "delete")).toThrow(/No block \^notablock.*\^entry2/);
  });

  // The cases below were found by mutation testing (#76): each one changed
  // the code in a way no test noticed.
  it("appends and prepends a paragraph as its own block, one blank line apart", () => {
    put("N.md", NOTE);
    editSection("N.md", "block", "para", "append", "Added after.");
    editSection("N.md", "block", "para", "prepend", "Added before.");
    expect(get("N.md")).toContain("## Notes\n\nAdded before.\n\nA paragraph\nthat ends here. ^para\n\nAdded after.\n\n```");
  });

  it("prepends a sibling list item with no blank line", () => {
    put("N.md", NOTE);
    editSection("N.md", "block", "entry2", "prepend", "- inserted");
    expect(get("N.md")).toContain("- first entry\n- inserted\n- second entry ^entry2\n");
  });

  it("treats an id right under a heading as naming an empty block", () => {
    put("H.md", "## Heading\n^lone\n\nAfter.\n");
    expect(documentMap("H.md").blocks).toEqual([{ id: "lone", line: 2, startLine: 2, endLine: 2 }]);
    editSection("H.md", "block", "lone", "replace", "Now it names this.");
    expect(get("H.md")).toBe("## Heading\nNow it names this.\n\n^lone\n\nAfter.\n");
  });

  it("refuses an id that occurs twice, and changes nothing", () => {
    put("D.md", "First. ^dup\n\nSecond. ^dup\n");
    const before = get("D.md");
    expect(() => editSection("D.md", "block", "dup", "replace", "x")).toThrow(/\^dup occurs 2 times in D\.md, at lines 1, 3/);
    expect(get("D.md")).toBe(before);
  });

  it("refuses line for a block target", () => {
    put("N.md", NOTE);
    expect(() => editSection("N.md", "block", "para", "delete", undefined, { line: lineNo(3) })).toThrow(/line chooses/);
  });
});

describe("editSection: frontmatter", () => {
  it("sets a property from YAML text", () => {
    put("N.md", NOTE);
    editSection("N.md", "frontmatter", "priority", "replace", "3");
    expect(get("N.md")).toMatch(/^---\n[\s\S]*priority: 3\n[\s\S]*---\n# Title/);
  });

  it("appends and prepends to a list property", () => {
    put("N.md", NOTE);
    editSection("N.md", "frontmatter", "tags", "append", "c");
    editSection("N.md", "frontmatter", "tags", "prepend", "[y, z]");
    expect(documentMap("N.md").frontmatter).toContain("tags");
    expect(get("N.md")).toMatch(/tags:\n\s+- y\n\s+- z\n\s+- a\n\s+- b\n\s+- c\n/);
  });

  it("refuses to append to a scalar", () => {
    put("N.md", NOTE);
    expect(() => editSection("N.md", "frontmatter", "status", "append", "x")).toThrow(/is not a list/);
  });

  it("refuses to edit properties when the frontmatter is not valid YAML", () => {
    put("Y.md", "---\nkey: [unclosed\n---\nBody.\n");
    const before = get("Y.md");
    expect(() => editSection("Y.md", "frontmatter", "key", "replace", "1")).toThrow(/not valid YAML/);
    expect(get("Y.md")).toBe(before);
  });

  it("deletes a property and reports a miss as unchanged", () => {
    put("N.md", NOTE);
    expect(editSection("N.md", "frontmatter", "status", "delete").changed).toBe(true);
    expect(get("N.md")).not.toContain("status:");
    expect(editSection("N.md", "frontmatter", "status", "delete").changed).toBe(false);
  });
});

describe("editSection: refusals and writes", () => {
  it("refuses an empty target of each kind", () => {
    put("N.md", NOTE);
    expect(() => editSection("N.md", "block", " ^ ", "delete")).toThrow(/Block id must not be empty/);
    expect(() => editSection("N.md", "heading", "  ", "delete")).toThrow(/Heading must not be empty/);
    expect(() => editSection("N.md", "frontmatter", " ", "delete")).toThrow(/Property name must not be empty/);
  });

  it("refuses an edit that would take the note past the size limit, and changes nothing", () => {
    put("N.md", NOTE);
    const big = "x".repeat(MAX_WRITE_BYTES);
    expect(() => editSection("N.md", "heading", "Log", "append", big)).toThrow(/limit/);
    expect(get("N.md")).toBe(NOTE);
  });

  it("does not rewrite the file when an edit changes nothing", () => {
    // A rewrite with the same bytes still changes the modification time, and
    // a sync backend then uploads a note nobody edited.
    put("S.md", "## A\n\nSame.\n");
    const past = new Date("2020-01-01T00:00:00Z");
    fs.utimesSync(path.join(vault, "S.md"), past, past);
    editSection("S.md", "heading", "A", "replace", "Same.");
    expect(get("S.md")).toBe("## A\n\nSame.\n");
    expect(fs.statSync(path.join(vault, "S.md")).mtime.getTime()).toBe(past.getTime());
  });
});

describe("tables", () => {
  it("reads rows as cells, unescaping pipes", () => {
    put("T.md", "| A | B |\n|:--|--:|\n| x \\| y | 2 |\n");
    expect(readTable("T.md")).toMatchObject({ line: 1, endLine: 3, columns: ["A", "B"], rows: [["x | y", "2"]] });
  });

  it("finds a table by heading, block or line, and refuses an ambiguous call", () => {
    const two = "## One\n\n| A |\n| - |\n| 1 |\n\n## Two\n\n| B |\n| - |\n| 2 |\n";
    put("T.md", two);
    expect(() => readTable("T.md")).toThrow(/2 tables in T.md, at lines 3, 9. Pass line/);
    expect(readTable("T.md", { heading: "Two" }).rows).toEqual([["2"]]);
    expect(readTable("T.md", { line: lineNo(4) }).rows).toEqual([["1"]]);
    put("N.md", NOTE);
    expect(readTable("N.md", { block: "tracker" }).columns).toEqual(["Company", "Stage"]);
  });

  it("appends, inserts, replaces and deletes rows", () => {
    put("N.md", NOTE);
    const t = { heading: "Tracker" };
    editTable("N.md", t, "append", { rows: [["Initech", "Offer"]] });
    editTable("N.md", t, "insert", { row: 0, rows: [["Hooli", "New"]] });
    editTable("N.md", t, "replace", { row: 1, rows: [["Acme", "Rejected"]] });
    const res = editTable("N.md", t, "delete", { row: 2 });
    expect(readTable("N.md", t).rows).toEqual([
      ["Hooli", "New"],
      ["Acme", "Rejected"],
      ["Initech", "Offer"],
    ]);
    expect(res).toMatchObject({ line: 18, endLine: 22, rowCount: 3 });
    expect(res.version).toBe(noteVersion(get("N.md")));
    // The id under the table is untouched.
    expect(get("N.md")).toContain("| Initech | Offer |\n\n^tracker\n");
  });

  it("escapes a pipe and a line break so a cell cannot break the table", () => {
    put("T.md", "| A | B |\n| - | - |\n");
    editTable("T.md", {}, "append", { rows: [["a|b", "c\nd"]] });
    expect(get("T.md")).toBe("| A | B |\n| - | - |\n| a\\|b | c<br>d |\n");
    expect(readTable("T.md").rows).toEqual([["a|b", "c<br>d"]]);
  });

  it("refuses a row with the wrong number of cells, and a row past the end", () => {
    put("T.md", "| A | B |\n| - | - |\n| 1 | 2 |\n");
    const before = get("T.md");
    expect(() => editTable("T.md", {}, "append", { rows: [["only one"]] })).toThrow(/Row 0 has 1 cells; the table has 2 columns/);
    expect(() => editTable("T.md", {}, "delete", { row: 1 })).toThrow(/has 1 rows .* past its end/);
    expect(() => editTable("T.md", {}, "replace", { rows: [["x", "y"]] })).toThrow(/row is required/);
    expect(() => editTable("T.md", {}, "append", { rows: [] })).toThrow(/rows is required for append/);
    expect(get("T.md")).toBe(before);
  });

  it("keeps a table written without outer pipes in that style", () => {
    put("T.md", "A | B\n--- | ---\n1 | 2\n");
    editTable("T.md", {}, "append", { rows: [["3", "4"]] });
    expect(get("T.md")).toBe("A | B\n--- | ---\n1 | 2\n3 | 4\n");
  });

  it("splits cells the way the table is written", () => {
    expect(tableCells("| a | b |")).toEqual(["a", "b"]);
    expect(tableCells("a | b")).toEqual(["a", "b"]);
    expect(tableCells("| a \\| b | c |")).toEqual(["a | b", "c"]);
  });
});

describe("version and ifMatch", () => {
  it("is on every read_note window, for the whole note", () => {
    put("N.md", NOTE);
    expect(readNoteRange("N.md", { limit: 3 }).version).toBe(noteVersion(NOTE));
  });

  it("refuses a write when the note has changed since it was read", () => {
    put("N.md", "one\n");
    const v = noteVersion("one\n");
    expect(() => assertVersion("N.md", v)).not.toThrow();
    put("N.md", "two\n");
    expect(() => assertVersion("N.md", v)).toThrow(VaultPathError);
    expect(() => assertVersion("N.md", v)).toThrow(/has changed since it was read.*Nothing was written/);
    expect(() => assertVersion("N.md", undefined)).not.toThrow();
  });
});

describe("copyNote", () => {
  it("copies a note and leaves the original", () => {
    put("A.md", "body [[B]]\n");
    expect(copyNote("A.md", "Copies/A2.md")).toEqual({ from: "A.md", to: "Copies/A2.md" });
    expect(get("Copies/A2.md")).toBe("body [[B]]\n");
    expect(get("A.md")).toBe("body [[B]]\n");
  });

  it("refuses an existing target and a missing source", () => {
    put("A.md", "a");
    put("B.md", "b");
    expect(() => copyNote("A.md", "B.md")).toThrow(/Target already exists: B.md/);
    expect(() => copyNote("Missing.md", "C.md")).toThrow(/Note not found/);
    expect(get("B.md")).toBe("b");
  });
});
