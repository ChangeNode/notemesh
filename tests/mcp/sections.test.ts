import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let root: string;
let vault: string;

beforeEach(() => {
  // realpath because macOS hands out /var/... which is a symlink to
  // /private/var, and the vault guard rejects a path that moves when resolved.
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notemesh-sections-")));
  process.env.DATA_DIR = root;
  vault = path.join(root, "vault");
  fs.mkdirSync(vault, { recursive: true });
  vi.resetModules();
  // Both survive vi.resetModules(), so without this the second test in the file
  // reads the first test's index and marker.
  delete (globalThis as Record<string, unknown>).__vaultIndexer;
  delete (globalThis as Record<string, unknown>).__notemeshBoundaryToken;
  delete (globalThis as Record<string, unknown>).__notemeshNotices;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

async function seed(rel: string, content: string) {
  const abs = path.join(vault, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  const { reindexPath } = await import("~/server/vault/indexer");
  reindexPath(rel);
}

/** One connect / tools/call / close cycle, same transport the catalogue uses. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const { createMcpServer } = await import("~/server/mcp/server");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer({ read: true, write: true, label: "test" });
  const client = new Client({ name: "sections-test", version: "1.0.0" });
  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const res = await client.callTool({ name, arguments: args });
    const blocks = (res.content as { type: string; text?: string }[])
      .filter((b) => b.type === "text")
      .map((b) => b.text!);
    const text = blocks[0];
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text);
    } catch {
      // An error result is plain text.
    }
    return { text, json, blocks, isError: res.isError === true };
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
}


// Addressed edits and optimistic concurrency, through the tool surface (#65).
// The unit tests in vault/sections.test.ts pin the edits themselves; these
// pin what a client sees: the version a read hands out, the refusal a stale
// ifMatch gets, and that nothing is written when it is refused.

const NOTE = "# Log\n\n- one\n\n## Tracker\n\n| Item | State |\n| --- | --- |\n| a | open |\n";

describe("version and ifMatch through the tools", () => {
  it("read_note, get_outline and get_document_map agree on the version", async () => {
    await seed("N.md", NOTE);
    const read = await call("read_note", { path: "N.md", limit: 1 });
    const outline = await call("get_outline", { path: "N.md" });
    const map = await call("get_document_map", { path: "N.md" });
    expect(read.json.version).toMatch(/^[0-9a-f]{16}$/);
    expect(outline.json.version).toBe(read.json.version);
    expect(map.json.version).toBe(read.json.version);
    expect(map.json.tables[0]).toMatchObject({ line: 7, rowCount: 1 });
  });

  it("refuses every kind of write with a stale ifMatch, and writes nothing", async () => {
    await seed("N.md", NOTE);
    const stale = (await call("read_note", { path: "N.md" })).json.version;
    await call("append_to_note", { path: "N.md", content: "- two", heading: "Log" });
    const now = fs.readFileSync(path.join(vault, "N.md"), "utf8");
    const attempts: [string, Record<string, unknown>][] = [
      ["append_to_note", { content: "x" }],
      ["prepend_to_note", { content: "x" }],
      ["update_note", { content: "x" }],
      ["edit_note", { oldString: "one", newString: "uno" }],
      ["edit_section", { targetType: "heading", target: "Log", operation: "delete" }],
      ["edit_table", { operation: "append", rows: [["b", "done"]] }],
      ["set_property", { name: "k", value: "v" }],
      ["remove_property", { name: "k" }],
      ["toggle_task", { line: 3 }],
      ["move_note", { newPath: "M.md" }],
      ["delete_note", {}],
    ];
    for (const [tool, args] of attempts) {
      const res = await call(tool, { path: "N.md", ifMatch: stale, ...args });
      expect(res.isError, tool).toBe(true);
      expect(res.text, tool).toMatch(/has changed since it was read/);
    }
    expect(fs.readFileSync(path.join(vault, "N.md"), "utf8")).toBe(now);
  });

  it("chains edits on the version each one returns", async () => {
    await seed("N.md", NOTE);
    const v0 = (await call("get_document_map", { path: "N.md" })).json.version;
    const first = await call("edit_table", { path: "N.md", operation: "append", rows: [["b", "done"]], ifMatch: v0 });
    expect(first.isError).toBe(false);
    const second = await call("edit_section", {
      path: "N.md",
      targetType: "heading",
      target: "Log",
      operation: "append",
      content: "- two",
      ifMatch: first.json.version,
    });
    expect(second.isError).toBe(false);
    expect(second.json).toMatchObject({ changed: true, operation: "append" });
    const table = await call("read_table", { path: "N.md", heading: "Tracker" });
    expect(table.json.rowCount).toBe(2);
    expect(table.json.version).toBe(second.json.version);
  });

  it("indexes a section edit at once", async () => {
    await seed("N.md", NOTE);
    await call("edit_section", { path: "N.md", targetType: "heading", target: "Log", operation: "append", content: "- [ ] new task" });
    const tasks = await call("list_tasks", { filter: "todo" });
    // "# Log" is the top heading, so its section runs to the end of the note.
    expect(tasks.json.items.map((t: { line: number }) => t.line)).toEqual([11]);
  });

  it("copies a note and indexes the copy", async () => {
    await seed("N.md", NOTE);
    const res = await call("copy_note", { path: "N.md", newPath: "Templates/Copy.md" });
    expect(res.text).toBe("Copied N.md → Templates/Copy.md");
    const notes = await call("list_notes", { folder: "Templates" });
    expect(notes.json.items.map((n: { path: string }) => n.path)).toEqual(["Templates/Copy.md"]);
  });
});
