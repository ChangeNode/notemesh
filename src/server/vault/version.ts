import crypto from "node:crypto";
import fs from "node:fs";
import { resolveNotePath, readVaultFile, toVaultRelative, VaultPathError } from "./paths";

/**
 * A note's version: the first 16 hex characters of the SHA-256 of its bytes.
 *
 * Content, not mtime. A sync client, a git checkout or a touch moves the mtime
 * without changing a word, and a version that changed then would refuse edits
 * that are safe. Two notes with the same bytes share a version, which is what
 * ifMatch asks: is the note still what I read?
 */
declare const noteVersionBrand: unique symbol;
/** What noteVersion returns, and nothing else: a caller's ifMatch stays a plain string until compared. */
export type NoteVersion = string & { readonly [noteVersionBrand]: true };

export function noteVersion(content: string): NoteVersion {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex").slice(0, 16) as NoteVersion;
}

/**
 * Refuse a write when the note is no longer the version the caller read.
 *
 * Optimistic concurrency for a vault that a person edits in Obsidian while an
 * agent edits it here, or two agents edit at once. edit_note's oldString
 * already fails when its text has gone; this covers the writes that name a
 * place rather than text — a heading, a line, a table row — where the place
 * can still be there with different text under it.
 *
 * Checked immediately before the write, in the same synchronous call, so
 * nothing in this process can change the file between the check and the
 * write.
 */
export function assertVersion(notePath: string, ifMatch: string | undefined): void {
  if (ifMatch === undefined) return;
  const abs = resolveNotePath(notePath);
  if (!fs.existsSync(abs)) throw new VaultPathError(`Note not found: ${notePath}`);
  const now = noteVersion(readVaultFile(abs));
  if (now === ifMatch.trim()) return;
  throw new VaultPathError(
    `${toVaultRelative(abs)} has changed since it was read: its version is ${now}, not ${ifMatch.trim()}. ` +
      "Nothing was written. Read it again and make the edit against what it says now.",
  );
}
