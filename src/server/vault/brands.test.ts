import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { readVaultFile, resolveNotePath, VaultPathError, type VaultPath } from "./paths";
import { writeVaultFile } from "./disk";
import { toggleTask } from "./queries";
import { editSection, readTable } from "./sections";
import { lineIndex, lineNo, optionalLineNo, type LineNo } from "./lines";
import { noteVersion, type NoteVersion } from "./version";

// Branded types (#76 step 5): compile-time guarantees, so most of this file
// is checked by `pnpm typecheck`, not run. Each @ts-expect-error below must
// stay an error; if a brand were weakened to a plain string or number, the
// line would compile, the directive would be unused, and typecheck would fail.

export function compileTimeChecks(raw: string, n: number) {
  // @ts-expect-error a client's raw string cannot be read from disk
  readVaultFile(raw);
  // @ts-expect-error nor written to
  writeVaultFile(raw, "x");
  // Only through the check:
  readVaultFile(resolveNotePath(raw));
  // @ts-expect-error a plain number is not a line number
  toggleTask("a.md", n);
  // @ts-expect-error not in an edit's options either
  editSection("a.md", "heading", "H", "delete", undefined, { line: n });
  // @ts-expect-error nor in a table's address
  readTable("a.md", { line: n });
  toggleTask("a.md", lineNo(n));
  // @ts-expect-error a string is not a note's version
  const v: NoteVersion = raw;
  // @ts-expect-error an array index is not a line number
  const l: LineNo = lineIndex(lineNo(n));
  const p: VaultPath = resolveNotePath(raw);
  return [v, l, p, noteVersion(raw)];
}

describe("lineNo", () => {
  it("takes whole numbers from 1, and refuses anything else as a VaultPathError", () => {
    expect(lineNo(1)).toBe(1);
    expect(lineIndex(lineNo(7))).toBe(6);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => lineNo(bad), String(bad)).toThrow(VaultPathError);
    }
    expect(optionalLineNo(undefined)).toBeUndefined();
    expect(optionalLineNo(3)).toBe(3);
  });
});

describe("the casts that mint a brand", () => {
  // A brand means something only while one place makes it. Outside tests,
  // `as VaultPath` belongs to paths.ts, `as LineNo` to lines.ts and
  // `as NoteVersion` to version.ts.
  const owners: Record<string, string> = {
    VaultPath: "src/server/vault/paths.ts",
    LineNo: "src/server/vault/lines.ts",
    NoteVersion: "src/server/vault/version.ts",
  };

  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) return sources(p);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
    });
  }

  it("appear only in the module that owns each brand", () => {
    const strays: string[] = [];
    for (const file of sources("src")) {
      const text = readFileSync(file, "utf8");
      for (const [brand, owner] of Object.entries(owners)) {
        if (file !== owner && new RegExp(`\\bas ${brand}\\b`).test(text)) strays.push(`${file}: as ${brand}`);
      }
    }
    expect(strays).toEqual([]);
    // And the scan sees the casts where they belong, so it is not passing by
    // matching nothing.
    for (const [brand, owner] of Object.entries(owners)) {
      expect(readFileSync(owner, "utf8"), owner).toMatch(new RegExp(`\\bas ${brand}\\b`));
    }
  });
});
