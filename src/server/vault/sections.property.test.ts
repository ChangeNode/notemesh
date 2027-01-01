import { afterEach, beforeEach, describe, expect, it as vitestIt } from "vitest";
import { lineNo } from "./lines";
import fc from "fast-check";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { documentMap, editSection, editTable, readTable } from "./sections";
import { blockLines, createNote } from "./notes";
import { readProperties, removeProperty, setProperty } from "./frontmatter";
import { splitFrontmatter } from "./markdown";
import { resolveNotePath, VaultPathError } from "./paths";

// Property tests (#76 step 3). Each states a rule about every note, not one
// example, and fast-check generates notes to break it, shrinking a failure to
// the smallest note that still fails. The rule that matters most to a user is
// the first: an addressed edit changes its target and nothing else.

// 100 cases per property by default; FC_NUM_RUNS=5000 for a deeper run, with
// the time allowed per property scaled to match.
const RUNS = Number(process.env.FC_NUM_RUNS ?? 100);
fc.configureGlobal({ numRuns: RUNS });
const TIMEOUT = Math.max(10_000, RUNS * 30);
const it = (name: string, fn: () => void) => vitestIt(name, fn, TIMEOUT);

let root: string;
let vault: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-props-"));
  vault = path.join(root, "vault");
  fs.mkdirSync(vault, { recursive: true });
  process.env.DATA_DIR = root;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

function put(rel: string, content: string) {
  fs.writeFileSync(path.join(vault, rel), content);
}
function get(rel: string): string {
  return fs.readFileSync(path.join(vault, rel), "utf8");
}
const nonBlank = (lines: string[]) => lines.filter((l) => l.trim() !== "");

// ---- Generators ----

// Words that have confused markdown parsers: pipes, backslashes, wikilinks,
// tags, emphasis, code spans, comment openers and closers, non-ASCII text.
const word = fc.constantFrom(
  "alpha",
  "beta",
  "x|y",
  "a\\b",
  "[[Link]]",
  "#tag",
  "**bold**",
  "`code`",
  "<!--",
  "-->",
  "a^b", // a caret not after whitespace: never a block id
  "é",
  "日本",
);
// A line of text always starts with a plain word, so it is never read as a
// heading, a list item, a quote or a table row by accident.
const textLine = fc.array(word, { minLength: 1, maxLength: 4 }).map((ws) => `w ${ws.join(" ")}`);

type Block =
  | { kind: "heading"; level: number }
  | { kind: "para"; lines: string[]; id: boolean }
  | { kind: "list"; items: string[]; idAt: number }
  | { kind: "fence" };

const blockArb: fc.Arbitrary<Block> = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 3 }).map((level) => ({ kind: "heading" as const, level })) },
  {
    weight: 4,
    arbitrary: fc
      .record({ lines: fc.array(textLine, { minLength: 1, maxLength: 3 }), id: fc.boolean() })
      .map((r) => ({ kind: "para" as const, ...r })),
  },
  {
    weight: 2,
    arbitrary: fc
      .record({ items: fc.array(textLine, { minLength: 1, maxLength: 3 }), idAt: fc.integer({ min: -1, max: 2 }) })
      .map((r) => ({ kind: "list" as const, ...r })),
  },
  // A fence holds lines that look like a heading, a table and a block id;
  // none of them is one.
  { weight: 1, arbitrary: fc.constant({ kind: "fence" as const }) },
);

/** A note built from blocks, one blank line apart, headings and ids unique. */
const noteArb = fc
  .record({
    frontmatter: fc.boolean(),
    blocks: fc.array(blockArb, { minLength: 1, maxLength: 10 }),
    finalNewline: fc.boolean(),
  })
  .map(({ frontmatter, blocks, finalNewline }) => {
    let ids = 0;
    const out: string[] = frontmatter ? ["---", "status: draft", "---"] : [];
    blocks.forEach((b, i) => {
      if (out.length) out.push("");
      if (b.kind === "heading") out.push(`${"#".repeat(b.level)} Heading ${i}`);
      else if (b.kind === "para") {
        const lines = [...b.lines];
        if (b.id) lines[lines.length - 1] += ` ^b${ids++}`;
        out.push(...lines);
      } else if (b.kind === "list") {
        out.push(...b.items.map((t, j) => `- ${t}${j === b.idAt ? ` ^b${ids++}` : ""}`));
      } else {
        out.push("```", "## Not a heading", "| not | a table |", "| --- | --- |", "text ^fenced", "```");
      }
    });
    return out.join("\n") + (finalNewline ? "\n" : "");
  });

/** What an edit writes: one or more paragraphs or list items, never a heading. */
const contentArb = fc
  .array(fc.oneof(textLine, textLine.map((t) => `- ${t}`)), { minLength: 1, maxLength: 4 })
  .map((ls) => ls.join("\n"));

// ---- Properties ----

describe("an addressed edit changes its target and nothing else", () => {
  it("replacing a heading's section keeps every line before and after it", () => {
    fc.assert(
      fc.property(noteArb, fc.nat(), contentArb, (note, pick, content) => {
        put("P.md", note);
        const headings = documentMap("P.md").headings;
        fc.pre(headings.length > 0);
        const h = headings[pick % headings.length];
        const before = note.split("\n");

        editSection("P.md", "heading", h.text, "replace", content, { line: lineNo(h.line) });
        const after = get("P.md").split("\n");

        const tail = before.length - h.endLine;
        expect(after.slice(0, h.line)).toEqual(before.slice(0, h.line));
        expect(after.slice(after.length - tail)).toEqual(before.slice(h.endLine));
        expect(nonBlank(after.slice(h.line, after.length - tail))).toEqual(nonBlank(blockLines(content)));
      }),
    );
  });

  it("appending, prepending and deleting move only the lines they name", () => {
    fc.assert(
      fc.property(
        noteArb,
        fc.nat(),
        contentArb,
        fc.constantFrom("append", "prepend", "delete") as fc.Arbitrary<"append" | "prepend" | "delete">,
        (note, pick, content, op) => {
          put("P.md", note);
          const headings = documentMap("P.md").headings;
          fc.pre(headings.length > 0);
          const h = headings[pick % headings.length];
          const before = note.split("\n");

          editSection("P.md", "heading", h.text, op, op === "delete" ? undefined : content, { line: lineNo(h.line) });
          const after = nonBlank(get("P.md").split("\n"));

          const added = nonBlank(blockLines(content));
          const expected =
            op === "append"
              ? [...nonBlank(before.slice(0, h.endLine)), ...added, ...nonBlank(before.slice(h.endLine))]
              : op === "prepend"
                ? [...nonBlank(before.slice(0, h.line)), ...added, ...nonBlank(before.slice(h.line))]
                : [...nonBlank(before.slice(0, h.line - 1)), ...nonBlank(before.slice(h.endLine))];
          expect(after).toEqual(expected);
        },
      ),
    );
  });

  it("replacing a block keeps every line outside it, and keeps its id", () => {
    fc.assert(
      fc.property(noteArb, fc.nat(), contentArb, (note, pick, content) => {
        put("P.md", note);
        const blocks = documentMap("P.md").blocks;
        fc.pre(blocks.length > 0);
        const b = blocks[pick % blocks.length];
        const before = note.split("\n");

        editSection("P.md", "block", b.id, "replace", content);
        const text = get("P.md");
        const after = text.split("\n");

        const tail = before.length - b.endLine;
        expect(after.slice(0, b.startLine - 1)).toEqual(before.slice(0, b.startLine - 1));
        expect(after.slice(after.length - tail)).toEqual(before.slice(b.endLine));
        expect(documentMap("P.md").blocks.filter((x) => x.id === b.id)).toHaveLength(1);
      }),
    );
  });
});

describe("properties", () => {
  // Bodies that open with ---, contain --- lines, or are empty: the shapes
  // that can be mistaken for frontmatter once the block above them changes.
  const bodyLine = fc.oneof(textLine, fc.constantFrom("---", "key: value", "", "# Heading"));
  const bodyArb = fc.array(bodyLine, { maxLength: 6 }).map((ls) => (ls.length ? ls.join("\n") + "\n" : ""));
  // A body that opens with a --- block of its own: valid YAML, so it would be
  // read as frontmatter if nothing stood above it.
  const leadingBlock = fc.constantFrom("---\n---\n", "---\nkey: value\n---\n", "---\n# not a heading here\n---\n");
  const anyBody = fc.oneof(bodyArb, fc.tuple(leadingBlock, bodyArb).map(([a, b]) => a + b));
  // Sometimes a frontmatter block on top, so that body sits under it: the
  // shape that removing the last property broke.
  const noteArb = fc
    .tuple(fc.boolean(), anyBody)
    .map(([fm, body]) => (fm ? "---\nstatus: start\n---\n" : "") + body);
  const key = fc.constantFrom("status", "tags", "due", "a b");
  const value = fc.oneof(fc.constantFrom("draft", "---", "x: y", "é"), fc.integer(), fc.array(fc.constantFrom("a", "b"), { maxLength: 3 }));
  // Removals weighted up, so the last property often goes.
  const opArb = fc.oneof(
    { weight: 1, arbitrary: fc.record({ op: fc.constant("set" as const), key, value }) },
    { weight: 2, arbitrary: fc.record({ op: fc.constant("remove" as const), key }) },
  );

  it("leave the body as it was, and the properties as the edits say", () => {
    fc.assert(
      fc.property(noteArb, fc.array(opArb, { minLength: 1, maxLength: 6 }), (content, ops) => {
        // Generated text can itself open with a frontmatter block; then that
        // block is the note's properties and the rest is its body.
        const start = splitFrontmatter(content);
        fc.pre(!start.invalid);
        const body = start.body;
        put("F.md", content);
        const model: Record<string, unknown> = { ...start.data };
        for (const o of ops) {
          if (o.op === "set") {
            setProperty("F.md", o.key, o.value);
            model[o.key] = o.value;
          } else {
            removeProperty("F.md", o.key);
            delete model[o.key];
          }
          expect(splitFrontmatter(get("F.md")).body.replace(/^\n+/, "")).toBe(body.replace(/^\n+/, ""));
          expect(readProperties("F.md")).toEqual(model);
        }
      }),
    );
  });
});

describe("tables", () => {
  // Cells built from pieces that could break a row: pipes, backslashes, an
  // escaped pipe, a line break, a comment opener, a backtick.
  const piece = fc.constantFrom("a", "Zz", " ", "|", "\\", "\\|", "\n", "<!--", "`", "^id", "é", "-", ":");
  const cell = fc.array(piece, { maxLength: 5 }).map((ps) => ps.join(""));
  /** What a cell reads back as: line breaks become <br>, and the ends are trimmed. */
  const stored = (c: string) => c.replace(/\r?\n/g, "<br>").trim();

  const tableArb = fc.integer({ min: 1, max: 4 }).chain((cols) =>
    fc.record({
      cols: fc.constant(cols),
      rows: fc.array(fc.array(cell, { minLength: cols, maxLength: cols }), { maxLength: 4 }),
      added: fc.array(fc.array(cell, { minLength: cols, maxLength: cols }), { minLength: 1, maxLength: 3 }),
    }),
  );

  function seed(cols: number, rows: string[][]) {
    put("T.md", ["Before.", "", `| ${Array.from({ length: cols }, (_, i) => `C${i}`).join(" | ")} |`, `|${" --- |".repeat(cols)}`, "", "After."].join("\n") + "\n");
    if (rows.length) editTable("T.md", {}, "append", { rows });
  }

  it("reads back every row it writes, cell for cell, and leaves the text around it", () => {
    fc.assert(
      fc.property(tableArb, ({ cols, rows, added }) => {
        seed(cols, rows);
        editTable("T.md", {}, "append", { rows: added });
        expect(readTable("T.md").rows).toEqual([...rows, ...added].map((r) => r.map(stored)));
        const text = get("T.md");
        expect(text.startsWith("Before.\n\n| C0")).toBe(true);
        expect(text.endsWith("\n\nAfter.\n")).toBe(true);
      }),
    );
  });

  it("deleting a row removes that row and no other", () => {
    fc.assert(
      fc.property(tableArb, fc.nat(), ({ cols, rows }, pick) => {
        fc.pre(rows.length > 0);
        seed(cols, rows);
        const k = pick % rows.length;
        editTable("T.md", {}, "delete", { row: k });
        expect(readTable("T.md").rows).toEqual(rows.filter((_, i) => i !== k).map((r) => r.map(stored)));
      }),
    );
  });
});

describe("paths", () => {
  // Segments and separators that have been used to escape a directory.
  const segment = fc.constantFrom(
    "a",
    "note",
    "a.md",
    "..",
    ".",
    "...",
    ".obsidian",
    ".git",
    "~",
    "%2e%2e",
    "C:",
    "link",
    "é",
    "a b",
    "\u0000",
    "\u202e",
    "",
  );
  const pathArb = fc
    .array(fc.tuple(fc.constantFrom("/", "\\", "//", ""), segment), { minLength: 1, maxLength: 6 })
    .map((parts) => parts.map(([sep, s]) => sep + s).join(""));

  it("resolves to a place inside the vault, or refuses with a VaultPathError", () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(vault, "link"));
    fc.assert(
      fc.property(pathArb, (p) => {
        let abs: string;
        try {
          abs = resolveNotePath(p, { allowMissingExt: true });
        } catch (e) {
          expect(e).toBeInstanceOf(VaultPathError);
          return;
        }
        const rel = path.relative(vault, abs);
        expect(rel.startsWith("..") || path.isAbsolute(rel)).toBe(false);
        expect(rel.split(path.sep).some((s) => s.startsWith(".") && s !== ".")).toBe(false);
        for (let cur = abs; cur !== vault; cur = path.dirname(cur)) {
          if (fs.existsSync(cur)) expect(fs.lstatSync(cur).isSymbolicLink()).toBe(false);
        }
      }),
    );
  });

  it("never writes outside the vault, through any path", () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(vault, "link"));
    fc.assert(
      fc.property(pathArb, (p) => {
        try {
          createNote(p, "x");
        } catch {
          // Refusals are expected; where the bytes went is what is checked.
        }
      }),
    );
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(root).sort()).toEqual(["outside", "vault"]);
  });
});
