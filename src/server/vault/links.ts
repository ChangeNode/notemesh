import fs from "node:fs";
import path from "node:path";
import { db } from "../db";
import { readVaultFile, resolveNotePath, type VaultPath } from "./paths";
import { writeVaultFile } from "./disk";
import { maskCodeSpans } from "./markdown";

/**
 * Keep links pointing where they pointed when a note moves.
 *
 * Obsidian rewrites every [[link]] when a note is renamed inside the app;
 * a rename made here used to leave them behind, so the note's backlinks
 * silently became unresolved. The index already knows every note whose
 * links resolve to the moved path, and for each of those the raw targets
 * that did, so the work is a scan of those notes for those targets.
 *
 * A link keeps its form: a bare name stays a bare name unless the new name
 * would be ambiguous, in which case it becomes a path, and a link written
 * as a path stays a path. Alias, heading and block suffixes are kept. Code
 * fences and inline code are left alone: a link there is text about links.
 * Wikilinks only, matching what the index resolves.
 */
export interface RewriteResult {
  /** Vault-relative paths of the notes whose text changed, moved note under its new path. */
  notes: string[];
  links: number;
}

// The same shape as the index's WIKILINK, with the target and the rest
// captured separately so only the target is replaced. No g flag here; it is
// added per scan so a shared regex never carries lastIndex between lines.
const WIKILINK = /\[\[([^\]|#^]+)((?:[#^][^\]|]*)?(?:\|[^\]]*)?)\]\]/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function stripMd(p: string): string {
  return p.toLowerCase().endsWith(".md") ? p.slice(0, -3) : p;
}

/**
 * What a link that read `oldTarget` and resolved to `from` should read now
 * that the note is at `to`. Null when it can keep its text.
 */
export function newTarget(oldTarget: string, from: string, to: string, basenameCount: (base: string) => number): string | null {
  const t = oldTarget.trim();
  const withMd = t.toLowerCase().endsWith(".md");
  const asPath = withMd ? to : stripMd(to);
  const pathForm = t.includes("/") || t.includes("\\");
  if (pathForm) return asPath === t ? null : asPath;
  const newBase = path.basename(stripMd(to));
  const oldBase = path.basename(stripMd(from));
  // A bare name only needs changing when the name itself changed, or the
  // new name is shared with another file, in which case it can no longer be
  // relied on to find this one.
  if (newBase.toLowerCase() === oldBase.toLowerCase() && basenameCount(newBase) <= 1) return null;
  const bare = basenameCount(newBase) <= 1 ? newBase + (withMd ? ".md" : "") : asPath;
  return bare === t ? null : bare;
}

/**
 * Rewrite, in one note's text, every wikilink whose target is in `targets`.
 * Returns the new text and the number of links changed, or null when
 * nothing changed.
 */
export function rewriteText(
  content: string,
  targets: Set<string>,
  replacement: (target: string) => string | null,
): { text: string; links: number } | null {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  let links = 0;
  let fence: { ch: string; len: number } | null = null;
  const re = new RegExp(WIKILINK.source, "g");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      const m = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len) fence = null;
      continue;
    }
    const open = line.match(FENCE);
    if (open) {
      fence = { ch: open[1][0], len: open[1].length };
      continue;
    }
    // Masking keeps the length, so an index on the masked copy is the same
    // index on the line; the replacement is spliced into the real line.
    const masked = maskCodeSpans(line);
    let out = "";
    let last = 0;
    re.lastIndex = 0;
    for (let m = re.exec(masked); m !== null; m = re.exec(masked)) {
      const target = m[1].trim();
      const next = targets.has(target) ? replacement(target) : null;
      if (next === null) continue;
      const targetStart = m.index + 2 + m[1].indexOf(target);
      out += line.slice(last, targetStart) + next;
      last = targetStart + target.length;
      links++;
    }
    if (last > 0) lines[i] = out + line.slice(last);
  }
  return links === 0 ? null : { text: lines.join(eol), links };
}

/**
 * After `from` has been renamed to `to` on disk, and before the index has
 * been told: fix every note that linked to it. The index still says who
 * did, which is why the order matters.
 */
export function rewriteLinksForMove(from: string, to: string): RewriteResult {
  return rewriteLinksForMoves(new Map([[from, to]]));
}

/**
 * The same for many files moved at once — a folder. A note that linked to
 * a moved sibling may itself have moved, so sources are read at their new
 * paths, and the ambiguity check sees the vault as it is after all of them.
 */
export function rewriteLinksForMoves(moves: Map<string, string>): RewriteResult {
  if (moves.size === 0) return { notes: [], links: 0 };
  const d = db();
  const rows: { source_path: string; target: string; resolved_path: string }[] = [];
  const select = d.prepare("SELECT source_path, target, resolved_path FROM links WHERE resolved_path = ?");
  for (const from of moves.keys()) {
    rows.push(...(select.all(from) as typeof rows));
  }
  // Per source note, each raw target and the moved file it resolved to.
  const bySource = new Map<string, Map<string, string>>();
  for (const r of rows) {
    const targets = bySource.get(r.source_path) ?? new Map<string, string>();
    targets.set(r.target.trim(), r.resolved_path);
    bySource.set(r.source_path, targets);
  }
  if (bySource.size === 0) return { notes: [], links: 0 };

  // Basenames as they will be after the moves, for the ambiguity check.
  const counts = new Map<string, number>();
  const paths = (d.prepare("SELECT path FROM notes UNION ALL SELECT path FROM attachments").all() as { path: string }[])
    .map((r) => r.path)
    .filter((p) => !moves.has(p))
    .concat([...moves.values()]);
  for (const p of paths) {
    const base = path.basename(stripMd(p)).toLowerCase();
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const basenameCount = (base: string) => counts.get(base.toLowerCase()) ?? 0;

  const result: RewriteResult = { notes: [], links: 0 };
  for (const [source, targets] of bySource) {
    // A source that moved itself is read where it is now.
    const rel = moves.get(source) ?? source;
    // Through the same checks as any client path. The index only holds safe
    // paths, so a refusal here means something else is wrong: that note is
    // skipped rather than written.
    let abs: VaultPath;
    try {
      abs = resolveNotePath(rel, { allowMissingExt: true });
    } catch {
      continue;
    }
    if (!fs.existsSync(abs)) continue;
    const content = readVaultFile(abs);
    const rewritten = rewriteText(content, new Set(targets.keys()), (t) => {
      const from = targets.get(t)!;
      return newTarget(t, from, moves.get(from)!, basenameCount);
    });
    if (!rewritten) continue;
    // Atomic per note, unsynced: see WriteOptions.
    writeVaultFile(abs, rewritten.text, { sync: false });
    result.notes.push(rel);
    result.links += rewritten.links;
  }
  return result;
}
