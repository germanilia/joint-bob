import { chmod, writeFile } from "node:fs/promises";
import path from "node:path";

/** Answers like AWS's `aidlc`: in JSON, also when it refuses, with the state it keeps in a folder. */
const FAKE = `#!/bin/sh
cd "$(dirname "$0")"
echo "$*" >> calls
case "$1 $2" in
  "version --json") echo "{\\"binaryVersion\\":\\"$(cat installed)\\"}" ;;
  "update --check")
    if [ "$(cat installed)" = 2.12.0 ]; then echo '{"ok":true,"code":0,"message":"current","data":{"state":"current","latestVersion":"2.12.0"}}'
    else echo '{"ok":false,"code":5,"message":"behind","data":{"state":"behind","latestVersion":"2.12.0"}}'; exit 5; fi ;;
  "update --json")
    if [ -e broken ]; then echo '{"ok":false,"code":4,"message":"no space left"}'; exit 4; fi
    echo 2.12.0 > installed; echo '{"ok":true,"code":0,"message":"updated 2.11.5 -> 2.12.0"}' ;;
  "config --pin")
    if [ "$3" = 9.9.9 ]; then echo '{"ok":false,"code":3,"message":"No published native release is available yet"}'; exit 3; fi
    echo "$3" > "$5/.aidlc-version"; echo '{"ok":true,"code":0,"message":"pinned"}' ;;
  "config --unpin") rm -f "$4/.aidlc-version"; echo '{"ok":true,"code":0,"message":"unpinned"}' ;;
  "config --harness") echo '{"ok":true,"code":0,"message":"refreshed"}' ;;
esac
`;

/** Puts it in `folder`, one version behind; that folder has to come first in PATH. */
export async function installFakeAidlc(folder: string): Promise<void> {
  await writeFile(path.join(folder, "aidlc"), FAKE);
  await chmod(path.join(folder, "aidlc"), 0o755);
  await writeFile(path.join(folder, "installed"), "2.11.5\n");
}
