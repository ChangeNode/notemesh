import { VaultPathError } from "./paths";

declare const lineNoBrand: unique symbol;
/**
 * A 1-based line number, the way every tool reports and accepts lines (#76
 * step 5). Arrays of lines are 0-based, so the code converts between the two
 * all the time, and a slip silently targets the neighbouring line: the wrong
 * task toggled, the wrong heading edited. Functions that take a line from a
 * caller take a LineNo, which only lineNo() makes, and turn it into an index
 * once, with lineIndex(). A test keeps the cast that mints it inside this file.
 */
export type LineNo = number & { readonly [lineNoBrand]: true };

/** A caller's line number, checked: a whole number from 1. */
export function lineNo(n: number): LineNo {
  if (!Number.isInteger(n) || n < 1) throw new VaultPathError(`${n} is not a line number: lines are numbered from 1`);
  return n as LineNo;
}

/** lineNo for an optional argument. */
export function optionalLineNo(n: number | undefined): LineNo | undefined {
  return n === undefined ? undefined : lineNo(n);
}

/** The 0-based index of a line in the note's array of lines. */
export function lineIndex(line: LineNo): number {
  return line - 1;
}
