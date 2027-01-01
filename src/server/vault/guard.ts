import { audit } from "../audit";
import { splitFrontmatter } from "./markdown";
import { VaultPathError } from "./paths";
import { insertionPoint, outsideUnchanged } from "./verified/insertion";

/**
 * Postconditions on writes (#76 step 4).
 *
 * Every structured edit knows what it was asked to change. These checks run
 * on the text it is about to write and refuse the write if anything else
 * would change. The property tests prove the edits keep to their targets on
 * generated notes; these hold the same line on real ones, which have content
 * no generator thought of. A refusal names the edit, writes nothing, and
 * leaves an audit line, so a bug arrives as a report and not as a damaged
 * note.
 */

/** A write this server will not make. Its message reaches the caller. */
export class EditRefused extends VaultPathError {}

function refuse(rel: string, what: string, why: string): never {
  audit("edit.refused", { path: rel, edit: what, why });
  throw new EditRefused(
    `NoteMesh refused this ${what} on ${rel}: it would have changed text outside what was asked (${why}). ` +
      "Nothing was written. This is a bug in NoteMesh; please report it with the note's shape, not its content.",
  );
}

const blank = (l: string) => l.trim() === "";

function trimBlankEnd(lines: string[]): string[] {
  let n = lines.length;
  while (n > 0 && blank(lines[n - 1])) n--;
  return lines.slice(0, n);
}

function trimBlankStart(lines: string[]): string[] {
  let i = 0;
  while (i < lines.length && blank(lines[i])) i++;
  return lines.slice(i);
}

/**
 * The lines of `before` outside [start, end) are in `after`, unchanged: the
 * first `start` lines at the top, and the lines from `end` on at the bottom.
 * Indexes are 0-based. With `tidy`, blank lines where the kept text meets the
 * edit, and at the very end of the note, may differ: a delete collapses the
 * blank lines it leaves behind.
 */
export function assertOutsideUnchanged(
  rel: string,
  what: string,
  before: string[],
  after: string[],
  start: number,
  end: number,
  opts: { tidy?: boolean } = {},
): void {
  let head = before.slice(0, start);
  let tail = before.slice(end);
  let rest = after;
  if (opts.tidy) {
    head = trimBlankEnd(head);
    tail = trimBlankEnd(trimBlankStart(tail));
    rest = trimBlankEnd(after);
  }
  // The verdict is outsideUnchanged's, whose contract VerifyScript proves:
  // true exactly when every kept line is where it belongs. What follows only
  // words the refusal.
  const kept = [...head, ...tail];
  if (!outsideUnchanged(kept, rest, head.length, head.length)) {
    if (rest.length < head.length + tail.length) refuse(rel, what, "lines outside the target would be lost");
    const i = head.findIndex((line, n) => rest[n] !== line);
    if (i >= 0) refuse(rel, what, `line ${i + 1} would change`);
    const offset = rest.length - tail.length;
    const j = tail.findIndex((line, n) => rest[offset + n] !== line);
    refuse(rel, what, `line ${end + j + 1} would change`);
  }
  if (opts.tidy && before.length > 0 && before[before.length - 1] === "" && trimBlankEnd(after).length > 0) {
    if (after[after.length - 1] !== "") refuse(rel, what, "the note's final newline would be lost");
  }
}

/**
 * `after` is `before` with one run of items inserted, at a position between
 * `lo` and `hi` inclusive, and nothing else changed. Works on lines or, for
 * text, on characters. Repeated content around the insertion point makes the
 * position ambiguous; any position that explains the change and lies in the
 * range is accepted, so a correct insertion is never refused.
 */
export function assertSingleInsertion(
  rel: string,
  what: string,
  before: ArrayLike<string>,
  after: ArrayLike<string>,
  lo: number,
  hi: number,
): void {
  // Lines: the verdict is insertionPoint's, proved sound and complete by
  // VerifyScript. Text (a whole-note append or prepend) is compared character
  // by character below, because splitting a large note into one-character
  // strings to reuse the proof would cost far more than the check.
  if (Array.isArray(before) && Array.isArray(after) && lo >= 0 && lo <= hi && hi <= before.length) {
    const k = insertionPoint(before as readonly string[], after as readonly string[], lo, hi);
    if (k === -1) refuse(rel, what, "text would be removed");
    if (k === -2) refuse(rel, what, "existing text would change, not only gain an insertion");
    if (k === -3) refuse(rel, what, "the insertion would land outside its target");
    return;
  }
  const b = before.length;
  const a = after.length;
  if (a < b) refuse(rel, what, "text would be removed");
  let prefix = 0;
  while (prefix < b && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < b && before[b - 1 - suffix] === after[a - 1 - suffix]) suffix++;
  // Insertion at k keeps before[0..k) as after's start and before[k..b) as its end.
  const kMin = b - suffix;
  const kMax = prefix;
  if (kMin > kMax) refuse(rel, what, "existing text would change, not only gain an insertion");
  if (Math.max(lo, kMin) > Math.min(hi, kMax)) refuse(rel, what, "the insertion would land outside its target");
}

/** `after` has exactly `delta` more lines than `before` (fewer, if negative). */
export function assertLineDelta(rel: string, what: string, before: string[], after: string[], delta: number): void {
  if (after.length - before.length !== delta) {
    refuse(rel, what, `the note would gain ${after.length - before.length} lines, not ${delta}`);
  }
}

/**
 * A task toggle changes exactly one line, and on it only the character
 * between the brackets.
 */
export function assertTaskToggle(rel: string, before: string[], after: string[], idx: number): void {
  if (after.length !== before.length) refuse(rel, "task toggle", "the number of lines would change");
  for (let i = 0; i < before.length; i++) {
    if (i !== idx && after[i] !== before[i]) refuse(rel, "task toggle", `line ${i + 1} would change`);
  }
  const at = before[idx].indexOf("[") + 1;
  const same = (l: string) => l.slice(0, at) + l.slice(at + 1);
  if (at === 0 || same(before[idx]) !== same(after[idx])) {
    refuse(rel, "task toggle", `line ${idx + 1} would change beyond its checkbox`);
  }
}

/**
 * A property edit leaves the note's body as it was: only the frontmatter block
 * changes. Leading blank lines of the body are not compared, since removing
 * the whole block takes the blank line under it too.
 */
export function assertBodyUnchanged(rel: string, what: string, body: string, after: string): void {
  const split = splitFrontmatter(after);
  if (split.invalid) refuse(rel, what, "the frontmatter it writes would not parse");
  if (split.body.replace(/^(\r?\n)+/, "") !== body.replace(/^(\r?\n)+/, "")) {
    refuse(rel, what, "the note's body would change");
  }
}
