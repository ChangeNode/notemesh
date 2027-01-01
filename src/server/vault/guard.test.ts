import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertBodyUnchanged,
  assertLineDelta,
  assertOutsideUnchanged,
  assertSingleInsertion,
  assertTaskToggle,
  EditRefused,
} from "./guard";
import { VaultPathError } from "./paths";

// The postconditions on their own (#76 step 4). What matters most is the two
// ways they can fail: letting a damaging write through, and refusing a correct
// one. Each check below has both kinds of case.

afterEach(() => vi.restoreAllMocks());

const L = (s: string) => s.split("\n");

describe("assertOutsideUnchanged", () => {
  const before = L("a\nb\n## H\nold\n## Next\nz");

  it("accepts any change inside the target", () => {
    expect(() => assertOutsideUnchanged("N.md", "x", before, L("a\nb\n## H\nnew\nmore\n## Next\nz"), 3, 4)).not.toThrow();
    expect(() => assertOutsideUnchanged("N.md", "x", before, L("a\nb\n## H\n## Next\nz"), 3, 4)).not.toThrow();
  });

  it("refuses a change above the target, below it, or a lost line", () => {
    expect(() => assertOutsideUnchanged("N.md", "x", before, L("A\nb\n## H\nnew\n## Next\nz"), 3, 4)).toThrow(/line 1 would change/);
    expect(() => assertOutsideUnchanged("N.md", "x", before, L("a\nb\n## H\nnew\n## Next\nZ"), 3, 4)).toThrow(/line 6 would change/);
    expect(() => assertOutsideUnchanged("N.md", "x", before, L("a\n## H"), 3, 4)).toThrow(/would be lost/);
  });

  it("with tidy, lets blank lines at the seams differ, and nothing else", () => {
    const b = L("a\n\n## H\nx\n\n## Next\nz\n");
    // The section and one of the blank lines around it are gone.
    expect(() => assertOutsideUnchanged("N.md", "x", b, L("a\n\n## Next\nz\n"), 2, 5, { tidy: true })).not.toThrow();
    expect(() => assertOutsideUnchanged("N.md", "x", b, L("a\n\n## Next\nZ\n"), 2, 5, { tidy: true })).toThrow(/would change/);
    expect(() => assertOutsideUnchanged("N.md", "x", b, L("a\n\n## Next\nz"), 2, 5, { tidy: true })).toThrow(/final newline/);
  });

  it("counts a line of spaces as blank, and without tidy lets no blank line differ", () => {
    const b = ["a", "  ", "## H", "x", "\t", "## Next"];
    expect(() => assertOutsideUnchanged("N.md", "x", b, ["a", "## Next"], 2, 4, { tidy: true })).not.toThrow();
    expect(() => assertOutsideUnchanged("N.md", "x", b, ["a", "  ", "## Next"], 2, 4)).toThrow(/would/);
  });

  it("with tidy, needs no final newline the note never had, and none in a note left empty", () => {
    expect(() => assertOutsideUnchanged("N.md", "x", ["a", "", "## H", "x"], ["a"], 2, 4, { tidy: true })).not.toThrow();
    expect(() => assertOutsideUnchanged("N.md", "x", ["## H", "x", ""], [""], 0, 2, { tidy: true })).not.toThrow();
  });

  it("refuses as an EditRefused, which reaches the caller as a VaultPathError, and logs an audit line", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let caught: unknown;
    try {
      assertOutsideUnchanged("Daily/N.md", "section replace", before, L("X"), 3, 4);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(EditRefused);
    expect(caught).toBeInstanceOf(VaultPathError);
    expect((caught as Error).message).toMatch(/refused this section replace on Daily\/N\.md.*Nothing was written/);
    const line = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    expect(line).toMatchObject({ audit: "edit.refused", path: "Daily/N.md", edit: "section replace" });
  });
});

describe("assertSingleInsertion", () => {
  it("accepts an insertion anywhere in its range", () => {
    expect(() => assertSingleInsertion("N.md", "x", ["a", "b", "c"], ["a", "b", "NEW", "c"], 1, 3)).not.toThrow();
    expect(() => assertSingleInsertion("N.md", "x", ["a"], ["a", "", "NEW"], 1, 1)).not.toThrow();
    expect(() => assertSingleInsertion("N.md", "x", [], ["NEW"], 0, 0)).not.toThrow();
  });

  it("never refuses a correct insertion that repeated lines make ambiguous", () => {
    // Inserting "b" after the first "b" looks the same as inserting it after
    // the second, or before the first. Any of those in range is fine.
    expect(() => assertSingleInsertion("N.md", "x", ["a", "b", "b", "c"], ["a", "b", "b", "b", "c"], 3, 3)).not.toThrow();
    expect(() => assertSingleInsertion("N.md", "x", ["", "", ""], ["", "", "", "", ""], 2, 2)).not.toThrow();
  });

  it("accepts inserting nothing", () => {
    expect(() => assertSingleInsertion("N.md", "x", ["a", "b"], ["a", "b"], 1, 1)).not.toThrow();
  });

  it("refuses an insertion out of range, a change to existing text, and a removal", () => {
    expect(() => assertSingleInsertion("N.md", "x", ["a", "b", "c"], ["NEW", "a", "b", "c"], 2, 3)).toThrow(/outside its target/);
    expect(() => assertSingleInsertion("N.md", "x", ["a", "b", "c"], ["a", "B", "NEW", "c"], 1, 3)).toThrow(/would change/);
    expect(() => assertSingleInsertion("N.md", "x", ["a", "b"], ["a"], 0, 2)).toThrow(/removed/);
  });

  it("refuses an insertion that lands after its range, not only before it", () => {
    // Found by proving the guard with VerifyScript (#76): with lo in place of
    // max(lo, kMin), or without the upper bound hi, this insertion was
    // accepted and every test still passed. A section append placed past the
    // end of its section would have gone through.
    expect(() => assertSingleInsertion("N.md", "x", ["a", "b", "c"], ["a", "b", "c", "NEW"], 0, 1)).toThrow(
      /outside its target/,
    );
    // The same insertion inside the range is fine.
    expect(() => assertSingleInsertion("N.md", "x", ["a", "b", "c"], ["a", "b", "c", "NEW"], 0, 3)).not.toThrow();
  });

  it("works on text, character by character", () => {
    expect(() => assertSingleInsertion("N.md", "x", "abc\n", "abc\n\nmore\n", 4, 4)).not.toThrow();
    expect(() => assertSingleInsertion("N.md", "x", "abc\n", "abX\n\nmore\n", 4, 4)).toThrow();
  });
});

describe("assertLineDelta", () => {
  it("accepts the expected count and refuses any other", () => {
    expect(() => assertLineDelta("N.md", "x", ["a"], ["a", "b"], 1)).not.toThrow();
    expect(() => assertLineDelta("N.md", "x", ["a"], ["a", "b", "c"], 1)).toThrow(/gain 2 lines, not 1/);
  });
});

describe("assertTaskToggle", () => {
  const before = ["# T", "- [ ] one", "- [ ] two"];

  it("accepts flipping the checkbox, either way", () => {
    expect(() => assertTaskToggle("N.md", before, ["# T", "- [x] one", "- [ ] two"], 1)).not.toThrow();
    expect(() => assertTaskToggle("N.md", ["- [X] done\r"], ["- [ ] done\r"], 0)).not.toThrow();
  });

  it("refuses a change to the task's text, to another line, or to the line count", () => {
    expect(() => assertTaskToggle("N.md", before, ["# T", "- [x] ONE", "- [ ] two"], 1)).toThrow(/beyond its checkbox/);
    expect(() => assertTaskToggle("N.md", before, ["# T", "- [x] one", "- [x] two"], 1)).toThrow(/line 3 would change/);
    expect(() => assertTaskToggle("N.md", before, ["# T", "- [x] one"], 1)).toThrow(/number of lines/);
    expect(() => assertTaskToggle("N.md", before, ["# T", "- [ ] one ", "- [ ] two"], 1)).toThrow(/beyond its checkbox/);
  });

  it("refuses a toggle on a line with no checkbox at all", () => {
    expect(() => assertTaskToggle("N.md", ["plain"], ["plaix"], 0)).toThrow(/beyond its checkbox/);
    expect(() => assertTaskToggle("N.md", ["plain"], ["Xlain"], 0)).toThrow(/beyond its checkbox/);
  });
});

describe("assertBodyUnchanged", () => {
  it("accepts a new block over the same body, and the block's removal", () => {
    expect(() => assertBodyUnchanged("N.md", "x", "Body.\n", "---\na: 1\n---\nBody.\n")).not.toThrow();
    expect(() => assertBodyUnchanged("N.md", "x", "\nBody.\n", "Body.\n")).not.toThrow();
    expect(() => assertBodyUnchanged("N.md", "x", "\n\r\n\nBody.\n", "---\na: 1\n---\nBody.\n")).not.toThrow();
  });

  it("refuses a changed body, and a body that would turn into frontmatter", () => {
    expect(() => assertBodyUnchanged("N.md", "x", "Body.\n", "---\na: 1\n---\nBody!\n")).toThrow(/body would change/);
    expect(() => assertBodyUnchanged("N.md", "x", "---\nt: 1\n---\nBody.\n", "---\nt: 1\n---\nBody.\n")).toThrow(/body would change/);
  });

  it("refuses frontmatter that would not parse", () => {
    expect(() => assertBodyUnchanged("N.md", "x", "Body.\n", "---\na: [\n---\nBody.\n")).toThrow(/would not parse/);
  });
});
