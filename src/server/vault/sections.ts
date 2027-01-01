import type { LineNo } from "./lines";
import { assertLineDelta, assertOutsideUnchanged, assertSingleInsertion } from "./guard";
import fs from "node:fs";
import { parse as parseYaml } from "yaml";
import { resolveNotePath, readVaultFile, toVaultRelative, VaultPathError, type VaultPath } from "./paths";
import { writeVaultFile } from "./disk";
import { extractStructure, splitFrontmatter, normalizeFrontmatter, LIST_ITEM } from "./markdown";
import { assertWriteSize, blockLines, insertAtSectionEnd, insertAtSectionStart, type Section } from "./notes";
import { setProperty, removeProperty } from "./frontmatter";
import { noteVersion } from "./version";

/**
 * Addressed edits: a heading, a block id, a frontmatter property or a table,
 * named the way get_document_map names it, rather than text quoted back.
 *
 * Every lookup runs on the scan the index uses (extractStructure), so a "#"
 * in a code fence is not a heading here, a "^id" in a fence is not a block,
 * and a pipe in a fence is not a table — the same answers get_outline and
 * search give. Line numbers are 1-based and count the file as read_note
 * counts it, frontmatter included.
 */

export interface MapHeading {
  level: number;
  text: string;
  /** 1-based line of the heading. */
  line: number;
  /** Last line of its section: the line before the next heading of the same or a higher level, or the note's end. */
  endLine: number;
  /** Texts of the headings it sits under, outermost first. */
  parents: string[];
  /** True when another heading in the note has the same text. */
  duplicate: boolean;
}

export interface MapBlock {
  id: string;
  /** Line that carries the ^id. */
  line: number;
  /** First and last line of the block the id names. */
  startLine: number;
  endLine: number;
}

export interface MapTable {
  /** Header row. */
  line: number;
  /** Last data row. */
  endLine: number;
  columns: string[];
  rowCount: number;
}

export interface DocumentMap {
  path: string;
  version: string;
  totalLines: number;
  frontmatter: string[];
  headings: MapHeading[];
  blocks: MapBlock[];
  tables: MapTable[];
}

interface Doc {
  abs: VaultPath;
  rel: string;
  content: string;
  eol: string;
  lines: string[];
  /** 0-based index of the first body line. */
  bodyStart: number;
  data: Record<string, unknown>;
  invalidFrontmatter: boolean;
  headings: MapHeading[];
  /** 0-based indexes of heading lines. */
  headingIdx: Set<number>;
  /** 0-based indexes of text lines: not blank, not code, not an HTML comment. */
  textIdx: Set<number>;
}

const BLOCK_ID = /(?:^|\s)\^([A-Za-z0-9-]+)[ \t]*$/;
const STANDALONE_ID = /^\s*\^[A-Za-z0-9-]+[ \t]*$/;
const LISTED = 10;

function blank(line: string | undefined): boolean {
  return line === undefined || line.trim() === "";
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function load(notePath: string): Doc {
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  const content = readVaultFile(abs);
  const { body, fmOffset, data, invalid } = splitFrontmatter(content);
  const struct = extractStructure(body, { textLines: true });
  const lines = content.split(/\r?\n/);
  const raw = struct.headings.map((h) => ({ level: h.level, text: h.text, line: h.line + fmOffset }));
  const counts = new Map<string, number>();
  for (const h of raw) counts.set(h.text, (counts.get(h.text) ?? 0) + 1);
  const stack: { level: number; text: string }[] = [];
  const headings = raw.map((h) => {
    while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
    const next = raw.find((o) => o.line > h.line && o.level <= h.level);
    const out: MapHeading = {
      ...h,
      endLine: next ? next.line - 1 : lines.length,
      parents: stack.map((s) => s.text),
      duplicate: (counts.get(h.text) ?? 0) > 1,
    };
    stack.push(h);
    return out;
  });
  return {
    abs,
    rel: toVaultRelative(abs),
    content,
    eol: content.includes("\r\n") ? "\r\n" : "\n",
    lines,
    bodyStart: fmOffset,
    data,
    invalidFrontmatter: invalid,
    headings,
    headingIdx: new Set(headings.map((h) => h.line - 1)),
    textIdx: new Set((struct.textLines ?? []).map((l) => l + fmOffset - 1)),
  };
}

// ---- Blocks ----

interface BlockExtent {
  id: string;
  /** 0-based, inclusive: the block's text. For a standalone id, the lines above it. */
  start: number;
  end: number;
  /** 0-based line carrying the ^id. */
  idIdx: number;
  /** The id is on a line of its own, after the block (Obsidian's form for lists, quotes and tables). */
  standalone: boolean;
  listItem: boolean;
}

/**
 * The lines a block id names, as Obsidian draws them.
 *
 * A trailing "^id" on a list item names the item and the more-indented lines
 * under it. On any other line it names the paragraph that line ends. An id on
 * a line of its own names the block above it, across any blank lines between,
 * which is how Obsidian marks a list, a quote or a table.
 */
function blockExtent(doc: Doc, idIdx: number, id: string): BlockExtent {
  const { lines } = doc;
  const stop = (i: number) => i < doc.bodyStart || blank(lines[i]) || doc.headingIdx.has(i);
  if (STANDALONE_ID.test(lines[idIdx])) {
    let end = idIdx - 1;
    while (end >= doc.bodyStart && blank(lines[end])) end--;
    if (end < doc.bodyStart || doc.headingIdx.has(end)) {
      return { id, start: idIdx, end: idIdx - 1, idIdx, standalone: true, listItem: false };
    }
    let start = end;
    while (!stop(start - 1)) start--;
    return { id, start, end, idIdx, standalone: true, listItem: LIST_ITEM.test(lines[start]) };
  }
  if (LIST_ITEM.test(lines[idIdx])) {
    const indent = indentOf(lines[idIdx]);
    let end = idIdx;
    while (end + 1 < lines.length && !blank(lines[end + 1]) && indentOf(lines[end + 1]) > indent) end++;
    return { id, start: idIdx, end, idIdx, standalone: false, listItem: true };
  }
  let start = idIdx;
  while (!stop(start - 1)) start--;
  return { id, start, end: idIdx, idIdx, standalone: false, listItem: false };
}

function blockIds(doc: Doc): { id: string; idx: number }[] {
  const out: { id: string; idx: number }[] = [];
  for (const idx of [...doc.textIdx].sort((a, b) => a - b)) {
    const m = BLOCK_ID.exec(doc.lines[idx]);
    if (m) out.push({ id: m[1], idx });
  }
  return out;
}

function findBlock(doc: Doc, target: string): BlockExtent {
  const id = target.trim().replace(/^\^/, "");
  if (id === "") throw new VaultPathError("Block id must not be empty");
  const all = blockIds(doc);
  const found = all.filter((b) => b.id === id);
  if (found.length === 0) {
    const listed = all.slice(0, LISTED).map((b) => `^${b.id}`);
    throw new VaultPathError(
      `No block ^${id} in ${doc.rel}.` + (listed.length ? ` Its block ids: ${listed.join(", ")}.` : " It has no block ids."),
    );
  }
  if (found.length > 1) {
    throw new VaultPathError(
      `^${id} occurs ${found.length} times in ${doc.rel}, at lines ${found.map((b) => b.idx + 1).join(", ")}. ` +
        "Obsidian links to the first; rename the others before editing by id.",
    );
  }
  return blockExtent(doc, found[0].idx, id);
}

// ---- Tables ----

const DELIMITER_CELL = /^:?-+:?$/;

/** A row's cells, without the outer pipes, trimmed, with "\|" read as "|". */
export function tableCells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

function isDelimiterRow(line: string, columns: number): boolean {
  if (!line.includes("-")) return false;
  const cells = tableCells(line);
  return cells.length === columns && cells.every((c) => DELIMITER_CELL.test(c));
}

function findTables(doc: Doc): MapTable[] {
  const { lines, textIdx } = doc;
  const out: MapTable[] = [];
  const isRow = (i: number) => textIdx.has(i) && lines[i].includes("|") && !STANDALONE_ID.test(lines[i]);
  for (let i = doc.bodyStart; i < lines.length - 1; i++) {
    if (!isRow(i) || doc.headingIdx.has(i)) continue;
    const columns = tableCells(lines[i]);
    if (columns.length < 1 || !textIdx.has(i + 1) || !isDelimiterRow(lines[i + 1], columns.length)) continue;
    let end = i + 1;
    while (end + 1 < lines.length && isRow(end + 1) && !doc.headingIdx.has(end + 1)) end++;
    out.push({ line: i + 1, endLine: end + 1, columns, rowCount: end - i - 1 });
    i = end;
  }
  return out;
}

// ---- Headings ----

const HEADING_PATH_SEP = ">";

function describeHeading(h: MapHeading): string {
  return `line ${h.line} (${[...h.parents, h.text].join(" > ")})`;
}

/**
 * A heading named by its text, or by a path of headings joined with ">"
 * ("Projects > Notes") when the text alone occurs more than once; `line`
 * picks one outright. A path matches the end of a heading's chain, so a
 * note's title heading need not be spelled out.
 */
function findHeading(doc: Doc, target: string, line?: LineNo): MapHeading {
  const wanted = target.trim().replace(/^#{1,6}\s+/, "");
  if (wanted === "") throw new VaultPathError("Heading must not be empty");
  const { headings } = doc;
  let found = headings.filter((h) => h.text === wanted);
  if (found.length === 0 && wanted.includes(HEADING_PATH_SEP)) {
    const parts = wanted.split(HEADING_PATH_SEP).map((p) => p.trim().replace(/^#{1,6}\s+/, ""));
    found = headings.filter((h) => {
      const chain = [...h.parents, h.text];
      return chain.length >= parts.length && parts.every((p, i) => chain[chain.length - parts.length + i] === p);
    });
  }
  if (line !== undefined) {
    const at = found.find((h) => h.line === line);
    if (at) return at;
    const there = headings.find((h) => h.line === line);
    throw new VaultPathError(
      there
        ? `Line ${line} of ${doc.rel} is the heading ${JSON.stringify(there.text)}, not ${JSON.stringify(wanted)}.`
        : `Line ${line} of ${doc.rel} is not a heading.` +
            (found.length ? ` ${JSON.stringify(wanted)} is at ${found.map(describeHeading).join("; ")}.` : ""),
    );
  }
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    throw new VaultPathError(
      `${JSON.stringify(wanted)} occurs ${found.length} times in ${doc.rel}: ${found.map(describeHeading).join("; ")}. ` +
        "Pass line, or name it by its path as shown.",
    );
  }
  const listed = headings.slice(0, LISTED).map((h) => JSON.stringify(h.text));
  const more = headings.length > LISTED ? `, and ${headings.length - LISTED} more` : "";
  throw new VaultPathError(
    `No heading ${JSON.stringify(wanted)} in ${doc.rel}.` +
      (listed.length ? ` Its headings: ${listed.join(", ")}${more}.` : " It has no headings."),
  );
}

function section(h: MapHeading): Section {
  return { headingIdx: h.line - 1, endIdx: h.endLine - 1 };
}

// ---- The map ----

export function documentMap(notePath: string): DocumentMap {
  const doc = load(notePath);
  return {
    path: doc.rel,
    version: noteVersion(doc.content),
    totalLines: doc.lines.length,
    frontmatter: Object.keys(doc.data),
    headings: doc.headings,
    blocks: blockIds(doc).map(({ id, idx }) => {
      const b = blockExtent(doc, idx, id);
      return { id, line: idx + 1, startLine: Math.min(b.start, b.idIdx) + 1, endLine: (b.standalone ? b.idIdx : b.end) + 1 };
    }),
    tables: findTables(doc),
  };
}

// ---- Writing ----

/**
 * Collapse the blank lines left where something was removed: one blank line
 * between blocks, and one trailing newline at the end of the note.
 */
function tidy(lines: string[], at: number): string[] {
  const out = [...lines];
  while (at > 0 && at < out.length && blank(out[at - 1]) && blank(out[at])) out.splice(at, 1);
  if (at >= out.length - 1) {
    while (out.length > 1 && out[out.length - 1] === "" && blank(out[out.length - 2])) out.pop();
  }
  return out;
}

function write(doc: Doc, lines: string[]): string {
  const next = lines.join(doc.eol);
  assertWriteSize(next);
  if (next !== doc.content) writeVaultFile(doc.abs, next);
  return noteVersion(next);
}

export type SectionTarget = "heading" | "block" | "frontmatter";
export type SectionOperation = "replace" | "append" | "prepend" | "delete";

export interface SectionEdit {
  path: string;
  targetType: SectionTarget;
  target: string;
  operation: SectionOperation;
  /** 1-based line where the target starts, after the edit; absent for frontmatter and deletes. */
  line?: number;
  changed: boolean;
  version: string;
}

function contentFor(op: SectionOperation, content: string | undefined): string {
  if (op === "delete") return "";
  if (content === undefined) throw new VaultPathError(`content is required for ${op}`);
  return content;
}

function editHeading(doc: Doc, target: string, op: SectionOperation, content: string, line?: LineNo) {
  const h = findHeading(doc, target, line);
  const sec = section(h);
  const lines = doc.lines;
  const hasNext = sec.endIdx + 1 < lines.length;
  let next: string[];
  if (op === "append") {
    next = insertAtSectionEnd(lines, sec, content);
    assertSingleInsertion(doc.rel, "section append", lines, next, sec.headingIdx + 1, sec.endIdx + 1);
  } else if (op === "prepend") {
    next = insertAtSectionStart(lines, sec, content);
    assertSingleInsertion(doc.rel, "section prepend", lines, next, sec.headingIdx + 1, sec.headingIdx + 1);
  } else if (op === "replace") {
    const body = content.trim() === "" ? [] : ["", ...blockLines(content)];
    // Keep what separated the section from the next heading, or the note's final newline.
    if (hasNext || doc.content.endsWith("\n")) body.push("");
    next = [...lines.slice(0, sec.headingIdx + 1), ...body, ...lines.slice(sec.endIdx + 1)];
    assertOutsideUnchanged(doc.rel, "section replace", lines, next, sec.headingIdx + 1, sec.endIdx + 1);
  } else {
    next = tidy([...lines.slice(0, sec.headingIdx), ...lines.slice(sec.endIdx + 1)], sec.headingIdx);
    assertOutsideUnchanged(doc.rel, "section delete", lines, next, sec.headingIdx, sec.endIdx + 1, { tidy: true });
  }
  return { lines: next, target: [...h.parents, h.text].join(" > "), line: op === "delete" ? undefined : h.line };
}

function editBlock(doc: Doc, target: string, op: SectionOperation, content: string) {
  const b = findBlock(doc, target);
  const lines = doc.lines;
  const add = blockLines(content);
  const last = b.standalone ? b.idIdx : b.end;
  const first = Math.min(b.start, b.idIdx);
  const tight = b.listItem && !b.standalone;
  let next: string[];
  let line: number | undefined = first + 1;
  if (op === "replace") {
    if (content.trim() === "") throw new VaultPathError("Replacing a block needs content; use delete to remove it");
    const keepsId = new RegExp(`(?:^|\\s)\\^${b.id}[ \\t]*$`, "m").test(content);
    if (b.standalone) {
      // The id stays on its own line under the new text.
      const body = keepsId ? add : b.start > b.end ? [...add, ""] : add;
      const from = keepsId ? first : b.start > b.end ? b.idIdx : b.start;
      const to = keepsId ? b.idIdx : b.start > b.end ? b.idIdx - 1 : b.end;
      next = [...lines.slice(0, from), ...body, ...lines.slice(to + 1)];
    } else {
      if (!keepsId) {
        let i = add.length - 1;
        while (i > 0 && blank(add[i])) i--;
        add[i] = `${add[i].replace(/[ \t]+$/, "")} ^${b.id}`;
      }
      next = [...lines.slice(0, b.start), ...add, ...lines.slice(b.end + 1)];
    }
    assertOutsideUnchanged(doc.rel, "block replace", lines, next, first, last + 1);
  } else if (op === "append") {
    // A list item takes its neighbours as siblings, with no blank line between.
    const insert = tight ? add : ["", ...add];
    if (!tight && last + 1 < lines.length && !blank(lines[last + 1])) insert.push("");
    next = [...lines.slice(0, last + 1), ...insert, ...lines.slice(last + 1)];
    assertSingleInsertion(doc.rel, "block append", lines, next, last + 1, last + 1);
  } else if (op === "prepend") {
    const insert = tight ? add : [...add, ""];
    if (!tight && first > 0 && !blank(lines[first - 1])) insert.unshift("");
    next = [...lines.slice(0, first), ...insert, ...lines.slice(first)];
    assertSingleInsertion(doc.rel, "block prepend", lines, next, first, first);
  } else {
    next = tidy([...lines.slice(0, first), ...lines.slice(last + 1)], first);
    assertOutsideUnchanged(doc.rel, "block delete", lines, next, first, last + 1, { tidy: true });
    line = undefined;
  }
  return { lines: next, target: `^${b.id}`, line };
}

/** A property value from text: YAML, as frontmatter is written ("[a, b]", "42", "true", plain text). */
function propertyValue(content: string): unknown {
  let parsed: unknown;
  try {
    parsed = parseYaml(content, { maxAliasCount: 0, logLevel: "error" });
  } catch {
    parsed = content.trim();
  }
  if (parsed === null || parsed === undefined) return content.trim();
  return normalizeFrontmatter({ v: parsed }).v;
}

function editFrontmatter(doc: Doc, notePath: string, name: string, op: SectionOperation, content: string) {
  const key = name.trim();
  if (key === "") throw new VaultPathError("Property name must not be empty");
  if (doc.invalidFrontmatter) {
    throw new VaultPathError(
      `${doc.rel} opens with frontmatter that is not valid YAML, so its properties cannot be changed here. ` +
        "Fix the block at the top of the note in Obsidian first.",
    );
  }
  if (op === "delete") return removeProperty(notePath, key).changed;
  const value = propertyValue(content);
  if (op === "replace") return setProperty(notePath, key, value).changed;
  const current = doc.data[key];
  if (current !== undefined && current !== null && !Array.isArray(current)) {
    throw new VaultPathError(
      `Property ${JSON.stringify(key)} in ${doc.rel} is not a list, so there is nothing to ${op} to. Use replace to set it.`,
    );
  }
  const items = Array.isArray(value) ? value : [value];
  const list = (current as unknown[] | undefined | null) ?? [];
  return setProperty(notePath, key, op === "append" ? [...list, ...items] : [...items, ...list]).changed;
}

/**
 * Replace, append to, prepend to or delete one addressed part of a note.
 *
 * A heading's section runs to the next heading of the same or a higher level,
 * so it takes its subsections with it. Replace keeps the heading line and
 * swaps what is under it; delete removes the heading too. A block replace
 * keeps the ^id, re-adding it when the new text leaves it out, so links to
 * the block keep resolving.
 */
export function editSection(
  notePath: string,
  targetType: SectionTarget,
  target: string,
  op: SectionOperation,
  content?: string,
  opts: { line?: LineNo } = {},
): SectionEdit {
  if (opts.line !== undefined && targetType !== "heading") {
    throw new VaultPathError("line chooses between headings with the same text; it does not apply to a block or a property");
  }
  const doc = load(notePath);
  const text = contentFor(op, content);
  if (targetType === "frontmatter") {
    const changed = editFrontmatter(doc, notePath, target, op, text);
    return {
      path: doc.rel,
      targetType,
      target: target.trim(),
      operation: op,
      changed,
      version: noteVersion(readVaultFile(doc.abs)),
    };
  }
  const res = targetType === "heading" ? editHeading(doc, target, op, text, opts.line) : editBlock(doc, target, op, text);
  const version = write(doc, res.lines);
  const out: SectionEdit = {
    path: doc.rel,
    targetType,
    target: res.target,
    operation: op,
    changed: version !== noteVersion(doc.content),
    version,
  };
  if (res.line !== undefined) out.line = res.line;
  return out;
}

// ---- Tables ----

export interface TableTarget {
  /** Only tables in this heading's section. */
  heading?: string;
  /** The table this block id names. */
  block?: string;
  /** The table that contains this line. */
  line?: LineNo;
}

function findTable(doc: Doc, t: TableTarget): MapTable {
  const all = findTables(doc);
  let found = all;
  let scope = doc.rel;
  if (t.heading !== undefined) {
    const h = findHeading(doc, t.heading);
    found = found.filter((x) => x.line >= h.line && x.endLine <= h.endLine);
    scope = `the ${JSON.stringify(h.text)} section of ${doc.rel}`;
  }
  if (t.block !== undefined) {
    const b = findBlock(doc, t.block);
    const first = Math.min(b.start, b.idIdx) + 1;
    const last = (b.standalone ? b.idIdx : b.end) + 1;
    found = found.filter((x) => x.line <= last && x.endLine >= first);
    scope = `block ^${b.id} of ${doc.rel}`;
  }
  if (t.line !== undefined) {
    const line = t.line;
    found = found.filter((x) => x.line <= line && x.endLine >= line);
    scope = `line ${line} of ${doc.rel}`;
  }
  if (found.length === 1) return found[0];
  const where = (ts: MapTable[]) => ts.map((x) => x.line).join(", ");
  if (found.length === 0) {
    throw new VaultPathError(
      `No table at ${scope}.` + (all.length ? ` ${doc.rel} has tables at lines ${where(all)}.` : ` ${doc.rel} has no tables.`),
    );
  }
  throw new VaultPathError(
    `${found.length} tables in ${scope}, at lines ${where(found)}. Pass line to choose one.`,
  );
}

export interface TableRead extends MapTable {
  path: string;
  version: string;
  rows: string[][];
}

export function readTable(notePath: string, t: TableTarget = {}): TableRead {
  const doc = load(notePath);
  const table = findTable(doc, t);
  const rows = doc.lines.slice(table.line + 1, table.endLine).map(tableCells);
  return { path: doc.rel, version: noteVersion(doc.content), ...table, rows };
}

export type TableOperation = "append" | "insert" | "replace" | "delete";

export interface TableEdit {
  path: string;
  line: number;
  endLine: number;
  rowCount: number;
  version: string;
}

function formatCell(cell: string): string {
  return cell.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>").trim();
}

/**
 * Add, insert, replace or delete rows of a markdown table, by row index (0 is
 * the first row under the header, as read_table returns them). Each row must
 * have as many cells as the header; a pipe in a cell is escaped and a line
 * break becomes <br>, so a cell cannot break the table.
 */
export function editTable(
  notePath: string,
  t: TableTarget,
  op: TableOperation,
  opts: { rows?: string[][]; row?: number; count?: number } = {},
): TableEdit {
  const doc = load(notePath);
  const table = findTable(doc, t);
  const header = doc.lines[table.line - 1];
  const indent = header.slice(0, indentOf(header));
  const piped = header.trim().startsWith("|");
  const rows = opts.rows ?? [];
  if (op !== "delete") {
    if (rows.length === 0) throw new VaultPathError(`rows is required for ${op}`);
    rows.forEach((r, i) => {
      if (r.length !== table.columns.length) {
        throw new VaultPathError(
          `Row ${i} has ${r.length} cells; the table has ${table.columns.length} columns (${table.columns.join(", ")}).`,
        );
      }
    });
  }
  const formatted = rows.map((r) => {
    const cells = r.map(formatCell);
    return indent + (piped ? `| ${cells.join(" | ")} |` : cells.join(" | "));
  });
  const first = table.line + 1; // 0-based index of the first data row
  const needRow = (span: number) => {
    if (opts.row === undefined) throw new VaultPathError(`row is required for ${op}`);
    if (opts.row + span > table.rowCount || (op === "insert" && opts.row > table.rowCount)) {
      throw new VaultPathError(
        `The table at line ${table.line} has ${table.rowCount} rows (0 to ${table.rowCount - 1}); ` +
          `row ${opts.row}${span > 1 ? ` to ${opts.row + span - 1}` : ""} is past its end.`,
      );
    }
    return first + opts.row;
  };
  const lines = [...doc.lines];
  let rowCount = table.rowCount;
  if (op === "append") {
    lines.splice(table.endLine, 0, ...formatted);
    rowCount += formatted.length;
  } else if (op === "insert") {
    const at = needRow(0);
    lines.splice(at, 0, ...formatted);
    rowCount += formatted.length;
  } else if (op === "replace") {
    const at = needRow(formatted.length);
    lines.splice(at, formatted.length, ...formatted);
  } else {
    const count = opts.count ?? 1;
    const at = needRow(count);
    lines.splice(at, count);
    rowCount -= count;
  }
  // Only data rows move: the header, the delimiter and every line around the
  // table stay, and the row count changes by exactly what was asked.
  assertOutsideUnchanged(doc.rel, `table ${op}`, doc.lines, lines, first, table.endLine);
  assertLineDelta(doc.rel, `table ${op}`, doc.lines, lines, rowCount - table.rowCount);
  const version = write(doc, lines);
  return { path: doc.rel, line: table.line, endLine: table.line + 1 + rowCount, rowCount, version };
}
