import fs from "node:fs";
import path from "node:path";

/**
 * A stand-in for the rclone binary, for tests that run the rclone backend
 * without a network or a real provider. Point RCLONE_BIN at the path this
 * returns. It answers the four commands the server uses:
 *
 * - `bisync P1 P2 …`: copies each side into the other (no deletions), and
 *   prints the -v lines the backend counts. Like the real thing it refuses to
 *   run without listings in --workdir unless given --resync, which creates
 *   them. Every argument list is appended to `<dir>/bisync-args.log`.
 * - `mkdir`, `lsf`: succeed.
 * - `obscure -`: prints "obscured:" and stdin.
 *
 * FAKE_RCLONE_MODE steers bisync: `ok` (default), `fail` (an ordinary
 * error), `auth` (401), `deletes` (the --max-delete safety abort unless
 * --force), `refresh` (succeeds and rewrites the config, as a token refresh
 * does), `leak` (succeeds and prints the config, to test redaction).
 * The remote "name:path" maps to the local directory "path".
 */
export function writeFakeRclone(dir: string): string {
  const bin = path.join(dir, "rclone");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    bin,
    `#!/bin/sh
cmd="$1"; shift
case "$cmd" in
  obscure) printf 'obscured:'; cat; echo; exit 0 ;;
  mkdir|lsf) exit 0 ;;
  bisync) ;;
  *) echo "fake rclone: unknown command $cmd" >&2; exit 1 ;;
esac
echo "$*" >> "${dir}/bisync-args.log"
p1="$1"; p2="\${2#*:}"; shift 2
workdir=""; conf=""; resync=""; force=""
while [ $# -gt 0 ]; do
  case "$1" in
    --workdir) workdir="$2"; shift ;;
    --config) conf="$2"; shift ;;
    --resync) resync=1 ;;
    --force) force=1 ;;
  esac
  shift
done
mode="\${FAKE_RCLONE_MODE:-ok}"
case "$mode" in
  fail) echo "ERROR : Bisync critical error: connection reset by peer" >&2; exit 2 ;;
  auth) echo "ERROR : Failed to bisync: couldn't list files: 401 Unauthorized" >&2; exit 2 ;;
  deletes) if [ -z "$force" ]; then echo "ERROR : Safety abort: too many deletes (>50%, 3 of 4) on Path1. Run with --force if desired." >&2; exit 2; fi ;;
esac
if [ -z "$resync" ] && [ ! -f "$workdir/listing" ]; then
  echo "ERROR : Bisync aborted. Must run --resync to recover." >&2; exit 2
fi
mkdir -p "$workdir" "$p2"
for f in "$p1"/*; do [ -e "$f" ] || continue; b=$(basename "$f"); [ -e "$p2/$b" ] || { cp -a "$f" "$p2/"; echo "INFO  : - Path1    Queue copy to Path2                 - $p2/$b"; }; done
for f in "$p2"/*; do [ -e "$f" ] || continue; b=$(basename "$f"); [ -e "$p1/$b" ] || { cp -a "$f" "$p1/"; echo "INFO  : - Path2    Queue copy to Path1                 - $p1/$b"; }; done
touch "$workdir/listing"
[ "$mode" = refresh ] && echo "# token refreshed" >> "$conf"
[ "$mode" = leak ] && cat "$conf"
echo "INFO  : Bisync successful"
exit 0
`,
    { mode: 0o755 },
  );
  return bin;
}
