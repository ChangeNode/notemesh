import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lineNo } from "./lines";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Fault injection (#76 step 4): each write path is made to compute a damaging
// edit, the way a future bug would, and must refuse it with the note left
// byte-identical. The faults are switched on one test at a time; with them
// off, the modules behave exactly as in production.

const fault = vi.hoisted(() => ({ insert: false, join: false, strip: false }));

vi.mock("./notes", async (importOriginal) => {
  const m = await importOriginal<typeof import("./notes")>();
  return {
    ...m,
    // A section append that also rewrites the note's first line.
    insertAtSectionEnd: (...args: Parameters<typeof m.insertAtSectionEnd>) => {
      const out = m.insertAtSectionEnd(...args);
      if (fault.insert) out[0] += " (damaged)";
      return out;
    },
  };
});

vi.mock("./markdown", async (importOriginal) => {
  const m = await importOriginal<typeof import("./markdown")>();
  return {
    ...m,
    // A property edit that drops the body's last character.
    joinFrontmatter: (...args: Parameters<typeof m.joinFrontmatter>) => {
      const out = m.joinFrontmatter(...args);
      return fault.join ? out.slice(0, -1) : out;
    },
  };
});

vi.mock("./text", async (importOriginal) => {
  const m = await importOriginal<typeof import("./text")>();
  return {
    ...m,
    // A task toggle that also changes the task's text.
    stripCr: (s: string) => (fault.strip ? m.stripCr(s).replace("task", "TASK") : m.stripCr(s)),
  };
});

let root: string;
let vault: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-inject-"));
  vault = path.join(root, "vault");
  fs.mkdirSync(vault, { recursive: true });
  process.env.DATA_DIR = root;
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  fault.insert = fault.join = fault.strip = false;
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const put = (rel: string, s: string) => fs.writeFileSync(path.join(vault, rel), s);
const get = (rel: string) => fs.readFileSync(path.join(vault, rel), "utf8");

describe("a damaging edit is refused and nothing is written", () => {
  it("edit_section append", async () => {
    const note = "# Title\n\n## Log\n\n- one\n";
    put("N.md", note);
    const { editSection } = await import("./sections");
    const { EditRefused } = await import("./guard");
    editSection("N.md", "heading", "Log", "append", "- two");
    expect(get("N.md")).toBe("# Title\n\n## Log\n\n- one\n\n- two\n");

    put("N.md", note);
    fault.insert = true;
    expect(() => editSection("N.md", "heading", "Log", "append", "- two")).toThrow(EditRefused);
    expect(get("N.md")).toBe(note);
  });

  it("set_property", async () => {
    const note = "---\na: 1\n---\nBody.\n";
    put("N.md", note);
    const { setProperty } = await import("./frontmatter");
    const { EditRefused } = await import("./guard");
    fault.join = true;
    expect(() => setProperty("N.md", "b", 2)).toThrow(EditRefused);
    expect(get("N.md")).toBe(note);
    fault.join = false;
    expect(setProperty("N.md", "b", 2).changed).toBe(true);
    expect(get("N.md")).toBe("---\na: 1\nb: 2\n---\nBody.\n");
  });

  it("toggle_task", async () => {
    const note = "# T\n- [ ] a task\n";
    put("N.md", note);
    const { toggleTask } = await import("./queries");
    const { EditRefused } = await import("./guard");
    fault.strip = true;
    expect(() => toggleTask("N.md", lineNo(2))).toThrow(EditRefused);
    expect(get("N.md")).toBe(note);
    fault.strip = false;
    expect(toggleTask("N.md", lineNo(2)).done).toBe(true);
    expect(get("N.md")).toBe("# T\n- [x] a task\n");
  });
});
