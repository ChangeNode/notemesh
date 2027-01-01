import type { int } from "@verifyscript/core";

// The pure core of the write guard (guard.ts), with contracts that
// VerifyScript checks with the Z3 solver (experiment, #76). The postconditions
// state the soundness of each check: when it accepts, the edit really is
// confined to its target. The other direction, that a correct edit is never
// refused, is left to the property tests: a contract here can only speak
// about what a function returns.

/**
 * How many leading lines `before` and `after` share, up to all of `before`.
 *
 * @requires before.length <= after.length
 * @ensures inRange: 0 <= result && result <= before.length
 * @ensures shared: forall(0, result, (i) => before[i] === after[i])
 * @ensures maximal: result === before.length || before[result] !== after[result]
 */
export function commonPrefix(before: readonly string[], after: readonly string[]): int {
  /**
   * @invariant 0 <= i && i <= before.length
   * @invariant forall(0, i, (j) => before[j] === after[j])
   */
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) return i;
  }
  return before.length;
}

/**
 * How many trailing lines `before` and `after` share, up to all of `before`.
 *
 * @requires before.length <= after.length
 * @ensures inRange: 0 <= result && result <= before.length
 * @ensures shared: forall(0, result, (j) => before[before.length - 1 - j] === after[after.length - 1 - j])
 * @ensures maximal: result === before.length || before[before.length - 1 - result] !== after[after.length - 1 - result]
 */
export function commonSuffix(before: readonly string[], after: readonly string[]): int {
  /**
   * @invariant 0 <= i && i <= before.length
   * @invariant forall(0, i, (j) => before[before.length - 1 - j] === after[after.length - 1 - j])
   */
  for (let i = 0; i < before.length; i++) {
    if (before[before.length - 1 - i] !== after[after.length - 1 - i]) return i;
  }
  return before.length;
}

/**
 * Where `after` is `before` with one run of lines inserted, at a position
 * from `lo` to `hi`; or why not: -1 lines would be removed, -2 existing
 * lines would change, -3 the insertion would land outside the range.
 *
 * Every caller passes a range inside the note: the end of a section or a
 * block, or the line under a heading. Hence hi <= before.length.
 *
 * @requires 0 <= lo && lo <= hi && hi <= before.length
 * @ensures verdict: result >= -3
 * @ensures removal: (result === -1) === (after.length < before.length)
 * @ensures placed: result < 0 || (lo <= result && result <= hi && result <= before.length)
 * @ensures keptAbove: result < 0 || forall(0, result, (i) => after[i] === before[i])
 * @ensures keptBelow: result < 0 || forall(result, before.length, (i) => after[i + after.length - before.length] === before[i])
 * @ensures complete: result >= 0 || forall(lo, hi + 1, (k) => !(k <= before.length && before.length <= after.length && forall(0, k, (i) => after[i] === before[i]) && forall(k, before.length, (i) => after[i + after.length - before.length] === before[i])))
 */
export function insertionPoint(before: readonly string[], after: readonly string[], lo: int, hi: int): int {
  if (after.length < before.length) return -1;
  const prefix = commonPrefix(before, after);
  const suffix = commonSuffix(before, after);
  // Inserting at k keeps before[0..k) on top and before[k..) at the bottom.
  const kMin = before.length - suffix;
  const kMax = prefix;
  if (kMin > kMax) return -2;
  const k = lo > kMin ? lo : kMin;
  if (k > kMax || k > hi) return -3;
  return k;
}

/**
 * Whether every line of `before` outside [start, end) is in `after`,
 * unchanged: the first `start` lines on top, the lines from `end` at the
 * bottom.
 *
 * @requires 0 <= start && start <= end && end <= before.length
 * @ensures fits: !result || after.length >= start + before.length - end
 * @ensures keptAbove: !result || forall(0, start, (i) => after[i] === before[i])
 * @ensures keptBelow: !result || forall(end, before.length, (i) => after[i + after.length - before.length] === before[i])
 * @ensures complete: result || after.length < start + before.length - end || !forall(0, start, (i) => after[i] === before[i]) || !forall(end, before.length, (i) => after[i + after.length - before.length] === before[i])
 */
export function outsideUnchanged(before: readonly string[], after: readonly string[], start: int, end: int): boolean {
  const tail = before.length - end;
  if (after.length < start + tail) return false;
  /**
   * @invariant 0 <= i && i <= start
   * @invariant forall(0, i, (j) => after[j] === before[j])
   */
  for (let i = 0; i < start; i++) {
    if (after[i] !== before[i]) return false;
  }
  const offset = after.length - before.length;
  /**
   * @invariant end <= i && i <= before.length
   * @invariant forall(end, i, (j) => after[j + offset] === before[j])
   */
  for (let i = end; i < before.length; i++) {
    if (after[i + offset] !== before[i]) return false;
  }
  return true;
}
