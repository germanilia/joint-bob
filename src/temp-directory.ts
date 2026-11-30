import { accessSync, constants, mkdirSync } from "node:fs";

/** What TMPDIR was when this process started, restored when the setting is cleared. */
const inherited = process.env.TMPDIR;

/**
 * Points this node's temporary files at the folder chosen in Settings (empty: the system's).
 * Every process the node starts inherits TMPDIR, so agents' tools, test runners and `mktemp`
 * follow it; agents are also told in their instructions, since a literal `/tmp/...` in a
 * command ignores the variable. Throws when the folder cannot be created or written.
 */
export function applyTempDirectory(folder: string): void {
  if (!folder) {
    if (inherited === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = inherited;
    return;
  }
  mkdirSync(folder, { recursive: true });
  accessSync(folder, constants.W_OK | constants.X_OK);
  process.env.TMPDIR = folder;
}

/** What agents are told when the node has a temporary files folder. */
export function tempDirectoryInstruction(folder: string): { path: string; label: string; content: string } {
  return {
    path: folder,
    label: "Temporary files",
    content: [
      `This machine keeps temporary files in \`${folder}\` (also \`$TMPDIR\`), on a disk chosen for them.`,
      "Put scratch clones, virtual environments, build output, downloads and any other file you do not keep there, never in `/tmp`.",
      `Make your own subfolder with \`mktemp -d\` (it follows \`$TMPDIR\`) or \`mktemp -d "${folder}/<name>.XXXXXX"\`, and delete it when you finish.`,
    ].join("\n"),
  };
}
