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
  "config --harness")
    case "$3" in kiro-v2) folder=.kiro; name=kiro ;; kiro) folder=.kiro; name=kiro-ide ;; *) folder=.$3; name=$3 ;; esac
    if [ -e "$5/$folder/edited" ]; then echo '{"ok":false,"code":4,"message":"edited files in conflict"}'; exit 4; fi
    version=$(cat "$5/.aidlc-version" 2>/dev/null || cat installed)
    mkdir -p "$5/$folder/tools/data"
    echo "{\\"distribution\\":\\"$name\\",\\"frameworkVersion\\":\\"$version\\"}" > "$5/$folder/tools/data/aidlc-stamp.json"
    echo '{"ok":true,"code":0,"message":"refreshed"}' ;;
esac
`;

/** Puts it in `folder`, one version behind; that folder has to come first in PATH. */
export async function installFakeAidlc(folder: string): Promise<void> {
  await writeFile(path.join(folder, "aidlc"), FAKE);
  await chmod(path.join(folder, "aidlc"), 0o755);
  await writeFile(path.join(folder, "installed"), "2.11.5\n");
}
