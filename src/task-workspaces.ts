import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs, type Dirent } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { managedHomePaths } from "./managed-home.js";
import { getSettings } from "./settings.js";

/** Sync-visible (file sync ignores exactly `.joint-bob/`) baseline snapshot inside a worktree. */
export const TICKET_BASELINE_DIR = ".joint-bob-baseline";
/** Staged merge tree and conflict state inside a worktree. */
export const TICKET_MERGE_DIR = ".joint-bob-merge";

/** Baseline folders copied at once: enough to keep libuv's four file threads busy. */
const BASELINE_COPIES = 8;
const CLONES_PER_CP = 200;
const exec = promisify(execFile);
const excludedDirectories = new Set([
  ".git", "node_modules", ".venv", "venv", "dist", "build", "coverage", "test-results", "playwright-report", ".pytest_cache", ".mypy_cache", ".ruff_cache", "__pycache__",
  ".joint-bob", ".joint-bob-attachments", ".pi-mobile-web", "logs",
]);
const excludedFiles = new Set([
  ".DS_Store", ".npmrc", ".pypirc", ".netrc", "credentials.json",
]);
const excludedExtensions = new Set([".pem", ".key", ".p12", ".pfx", ".log"]);
const excludedPrefixes = ["id_rsa", "id_ed25519", "id_ecdsa"];

export class TaskWorkspaceError extends Error {}

/** The removed project board's ticket folders. File sync still keeps the share, so machines on an older version keep syncing it. */
export function ticketWorkspaceRoot(): string {
  return path.resolve(process.env.JOINT_BOB_TICKET_ROOT ?? managedHomePaths(getSettings().projects.homePath).tickets);
}

export function copyAllowed(projectPath: string, sourcePath: string): boolean {
  const relative = path.relative(projectPath, sourcePath);
  if (!relative) return true;
  const name = path.basename(sourcePath);
  if (relative.split(path.sep).some((segment) => excludedDirectories.has(segment))) return false;
  if (excludedFiles.has(name) || name === ".env" || name.startsWith(".env.")) return false;
  if (/^service-account.*\.json$/i.test(name) || /^test_database_.*\.db$/i.test(name) || excludedExtensions.has(path.extname(name).toLowerCase())) return false;
  return !excludedPrefixes.some((prefix) => name.startsWith(prefix));
}

/** Files and symlinks under root, sorted. Never descends a symlink (a worktree links its
    project's dependencies) or a directory the copy rules exclude at every depth. */
export async function listTreeEntries(root: string): Promise<Array<{ path: string; symlink: boolean }>> {
  const found: Array<{ path: string; symlink: boolean }> = [];
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop()!;
    let entries: Dirent[];
    try { entries = await fs.readdir(directory, { withFileTypes: true }); }
    catch (error) {
      if (directory !== root && ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (!excludedDirectories.has(entry.name)) pending.push(full); }
      else if (entry.isFile() || entry.isSymbolicLink()) found.push({ path: full, symlink: entry.isSymbolicLink() });
    }
  }
  return found.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

/** Copies files into one folder as clones, which share their disk blocks until either side changes. Node clones on Linux
    (btrfs, XFS) but not on macOS, where `cp -c` does it on APFS. Both fall back to an ordinary copy where cloning
    is not supported. */
async function cloneInto(files: string[], folder: string): Promise<void> {
  if (process.platform !== "darwin") {
    for (const file of files) await fs.copyFile(file, path.join(folder, path.basename(file)), fs.constants.COPYFILE_FICLONE);
    return;
  }
  // Absolute paths, so no name can read as an option. Chunked to stay far below the argument length limit.
  for (let start = 0; start < files.length; start += CLONES_PER_CP) await exec("cp", ["-c", ...files.slice(start, start + CLONES_PER_CP), folder]);
}

// The baseline is the trust root for the later three-way merge back into the project: the full content of every copied file plus a hash
// manifest, so any node can diff3 without a git history.
export async function captureBaseline(workspace: string, allowed: (root: string, file: string) => boolean = copyAllowed, skipTopLevel: string[] = []): Promise<string> {
  const baseline = path.join(workspace, TICKET_BASELINE_DIR);
  await fs.rm(baseline, { recursive: true, force: true });
  await fs.mkdir(baseline, { recursive: true });
  // Walk the just-written copy, not the live source: concurrent edits to the
  // project during creation can otherwise leave workspace and baseline disagreeing.
  const entries = (await listTreeEntries(workspace)).filter((entry) => {
    const top = path.relative(workspace, entry.path).split(path.sep)[0];
    return top !== TICKET_BASELINE_DIR && !skipTopLevel.includes(top) && allowed(workspace, entry.path);
  });
  // The manifest keeps the walk's order, so its digest does not depend on which folder finished first.
  const recorded: Array<[string, { sha256: string; mode: number } | { symlink: true }]> = new Array(entries.length);
  const byFolder = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    const relative = path.relative(workspace, entry.path).split(path.sep).join("/");
    if (entry.symlink) { recorded[index] = [relative, { symlink: true }]; return; }
    recorded[index] = [relative, { sha256: "", mode: 0 }];
    const folder = path.dirname(path.join(baseline, relative));
    byFolder.set(folder, [...byFolder.get(folder) ?? [], index]);
  });
  // Folders cloned BASELINE_COPIES at a time.
  const folders = [...byFolder];
  let next = 0;
  const copy = async (): Promise<void> => {
    while (next < folders.length) {
      const [folder, indexes] = folders[next++];
      await fs.mkdir(folder, { recursive: true });
      await cloneInto(indexes.map((index) => entries[index].path), folder);
      for (const index of indexes) {
        // Hashing the clone, not the source, keeps the manifest true to the stored bytes if the source changed meanwhile.
        const [bytes, info] = await Promise.all([fs.readFile(path.join(folder, path.basename(entries[index].path))), fs.stat(entries[index].path)]);
        recorded[index][1] = { sha256: createHash("sha256").update(bytes).digest("hex"), mode: info.mode & 0o7777 };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(BASELINE_COPIES, folders.length) }, copy));
  const files: Record<string, { sha256: string; mode: number } | { symlink: true }> = Object.fromEntries(recorded);
  const manifest = `${JSON.stringify({ version: 1, files }, null, 2)}\n`;
  await fs.writeFile(path.join(baseline, "manifest.json"), manifest);
  return createHash("sha256").update(manifest).digest("hex");
}
