import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";

function inside(root, target) {
  const rel = path.relative(root, target);
  return Boolean(rel) && !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

async function workspaceFile(request) {
  const root = await realpath(process.cwd());
  const file = path.resolve(root, request.path);
  if (!inside(root, file) || !inside(root, path.join(await realpath(path.dirname(file)), path.basename(file)))) throw Error("File is outside the worktree.");
  if (request.operation === "write") {
    const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    try { await handle.writeFile(request.text, "utf8"); }
    finally { await handle.close(); }
    return `Created ${request.path}.`;
  }
  if (!(await lstat(file)).isFile()) throw Error("Path must be a regular file, not a symbolic link.");
  const handle = await open(file, (request.operation === "read" ? constants.O_RDONLY : constants.O_RDWR) | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 1024 * 1024) throw Error("Path must be a text file no larger than 1 MiB.");
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await handle.readFile());
    if (content.includes("\0")) throw Error("Path must be a text file.");
    if (request.operation === "read") {
      const lines = content.split("\n");
      return lines.slice(request.line - 1, request.line + request.lines - 1).join("\n").slice(0, 100_000);
    }
    const at = content.indexOf(request.oldText);
    if (at < 0 || content.indexOf(request.oldText, at + 1) !== -1) throw Error("oldText must match exactly once.");
    const updated = content.slice(0, at) + request.newText + content.slice(at + request.oldText.length);
    const bytes = Buffer.from(updated);
    if (bytes.length > 1024 * 1024) throw Error("Edited file would exceed 1 MiB.");
    // readFile advances the descriptor. Rewrite from offset 0 rather than appending.
    for (let offset = 0; offset < bytes.length;) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, offset);
      if (!bytesWritten) throw Error("Could not finish editing the file.");
      offset += bytesWritten;
    }
    await handle.truncate(bytes.length);
    return `Edited ${request.path}.`;
  } finally { await handle.close(); }
}

try {
  const parts = [];
  for await (const chunk of process.stdin) parts.push(chunk);
  process.stdout.write(await workspaceFile(JSON.parse(Buffer.concat(parts).toString("utf8"))));
} catch (error) {
  const reason = error.code === "EEXIST" ? "File already exists; use the edit tool." : error.code ? `File operation failed (${error.code}).` : error.message;
  process.stderr.write(reason);
  process.exitCode = 1;
}
