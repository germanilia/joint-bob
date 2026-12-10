import { multiUserEnabled } from "../../account-runtime.js";
import { projectFolderConfined, runtimeForProject } from "../../project-runtime.js";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, type Dirent } from "node:fs";
import { copyFile, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Request, Response } from "express";
import { z } from "zod";
import WordExtractor from "word-extractor";
import { type ClusterPeer, getClusterNode } from "../../cluster.js";
import { isPeerUnreachable } from "../peer-availability.js";
import { getRuntimePeer, runtimeFetch } from "../runtime-peers.js";
import { ConversationOwnershipError } from "../../conversation-ownership.js";
import { listHarnessSessions } from "../../harnesses.js";
import { streamBody } from "../../response-stream.js";
import { getProject } from "../../store.js";
import { expectedWorktreePath, projectWorktreeRoot, ProjectWorktreeError, worktreeRoot } from "../../project-worktrees.js";
import { TICKET_BASELINE_DIR, TICKET_MERGE_DIR } from "../../task-workspaces.js";
import { worktreeHeavyDirectories, worktreeLinkedDirectories } from "../../worktree-filters.js";
import type { ProjectRecord } from "../../types.js";
import { sendError } from "../http-auth.js";
import { assertProjectEditable } from "../projects.js";
import { projectFileCopySchema, projectFileDeleteSchema, projectFileUpdateSchema, TEXT_FILE_LIMIT } from "../schemas.js";
import { requireLocalConversationOwner } from "../sessions-helpers.js";
import { app } from "../state.js";

export class ProjectFileError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

interface ProjectFileResolution {
  path: string;
  viewUrl: string;
  downloadUrl: string;
  contentUrl: string;
  browserUrl: string;
}

type ProjectFileMode = "view" | "download" | "browser";

function projectFileMode(query: Request["query"]): ProjectFileMode {
  if (query.download === "1") return "download";
  return query.browser === "1" ? "browser" : "view";
}

function projectPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function portablePathParts(value: string): string[] {
  return value.replace(/\\/g, "/").split("/").filter((part) => part && part !== ".");
}

function matchingPathSuffix(candidateParts: string[], requestedParts: string[]): number {
  let matched = 0;
  while (matched < candidateParts.length && matched < requestedParts.length && candidateParts[candidateParts.length - matched - 1] === requestedParts[requestedParts.length - matched - 1]) matched += 1;
  return matched;
}

async function verifiedProjectFile(projectRoot: string, candidate: string): Promise<{ resolved: string; info: Awaited<ReturnType<typeof stat>> } | null> {
  let resolved: string;
  try { resolved = candidate === projectRoot ? projectRoot : await realpath(candidate); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
  if (!projectPathInside(projectRoot, resolved)) throw new ProjectFileError(403, "File is outside the project directory");
  const info = await stat(resolved);
  if (!info.isFile()) throw new ProjectFileError(400, "Path is not a file");
  return { resolved, info };
}

/** Installed dependencies and git's own store: a link names a file in them by its path, never by its name alone. */
const SEARCHED_ONLY_WHEN_NAMED = new Set<string>([".git", ...worktreeLinkedDirectories]);
/** Build, cache and scratch folders can hold what an agent made, so they are searched too, after the rest found nothing. */
const SEARCHED_LAST = new Set<string>(worktreeHeavyDirectories.filter((name) => !SEARCHED_ONLY_WHEN_NAMED.has(name)));
/**
 * A file link answers within this, found or not. The search used to list every folder of the project, `.git` and its
 * dependencies included, one at a time, before looking at a name. On the Contigos EC2 node on 2026-12-10 that ran past
 * the 30 s the asking machine waits, four times in a row, and the link said "The machine holding this file did not answer".
 */
const SEARCH_LIMIT_MS = 10_000;
/** Folders read at once: enough to keep libuv's four file threads busy. */
const SEARCH_READERS = 8;
type SearchStep = "now" | "later" | "never";

/**
 * The files named `basename` under `folders`, read level by level, SEARCH_READERS folders at a time. A folder `step`
 * puts off is handed back in `later`. Agents create and remove temporary folders while they work: one removed between
 * being listed and being read is skipped, where `readdir(root, { recursive: true })` fails the whole search with ENOENT.
 */
async function filesNamed(folders: string[], basename: string | undefined, step: (name: string, parent: string) => SearchStep, deadline: number): Promise<{ files: string[]; later: string[] }> {
  const files: string[] = [], later: string[] = [];
  let level = folders;
  while (level.length) {
    const current = level, next: string[] = [];
    let index = 0;
    const read = async (): Promise<void> => {
      while (index < current.length) {
        if (Date.now() > deadline) throw new ProjectFileError(404, `File not found: stopped looking after ${SEARCH_LIMIT_MS / 1000} seconds`);
        const folder = current[index++];
        let listed: Dirent[];
        try { listed = await readdir(folder, { withFileTypes: true }); }
        catch (error) {
          if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
          throw error;
        }
        for (const entry of listed) {
          if (entry.isFile()) { if (entry.name === basename) files.push(path.join(folder, entry.name)); continue; }
          if (!entry.isDirectory()) continue;
          const decided = step(entry.name, folder);
          if (decided === "now") next.push(path.join(folder, entry.name));
          else if (decided === "later") later.push(path.join(folder, entry.name));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SEARCH_READERS, current.length) }, read));
    level = next;
  }
  return { files, later };
}

async function searchProjectFile(projectRoot: string, requestedPath: string, deadline = Date.now() + SEARCH_LIMIT_MS): Promise<{ resolved: string; relativePath: string; info: Awaited<ReturnType<typeof stat>> }> {
  const requestedParts = portablePathParts(requestedPath);
  const basename = requestedParts.at(-1);
  const named = new Set(requestedParts.slice(0, -1));
  const step = (name: string, parent: string): SearchStep => {
    if (named.has(name)) return "now";
    // The baseline snapshot and merge staging area mirror the whole tree; a
    // basename match inside them is a copy of the real file, never the answer.
    if (parent === projectRoot && (name === TICKET_BASELINE_DIR || name === TICKET_MERGE_DIR)) return "never";
    if (SEARCHED_ONLY_WHEN_NAMED.has(name)) return "never";
    return SEARCHED_LAST.has(name) ? "later" : "now";
  };
  const first = await filesNamed([projectRoot], basename, step, deadline);
  let matches = await scoredMatches(projectRoot, first.files, requestedParts);
  if (!matches.length && first.later.length) {
    const rest = await filesNamed(first.later, basename, (name, parent) => step(name, parent) === "never" ? "never" : "now", deadline);
    matches = await scoredMatches(projectRoot, rest.files, requestedParts);
  }
  if (!matches.length) throw new ProjectFileError(404, "File not found");
  const score = Math.max(...matches.map((match) => match.score));
  const best = matches.filter((match) => match.score === score).sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  if (best.length > 1) throw new ProjectFileError(409, `File reference is ambiguous: ${best.slice(0, 5).map((match) => match.relativePath).join(", ")}`);
  return best[0];
}

async function scoredMatches(projectRoot: string, candidates: string[], requestedParts: string[]): Promise<Array<{ resolved: string; relativePath: string; info: Awaited<ReturnType<typeof stat>>; score: number }>> {
  const matches: Array<{ resolved: string; relativePath: string; info: Awaited<ReturnType<typeof stat>>; score: number }> = [];
  for (const candidate of candidates) {
    const verified = await verifiedProjectFile(projectRoot, candidate);
    if (!verified) continue;
    const relativePath = path.relative(projectRoot, verified.resolved).split(path.sep).join("/");
    matches.push({ ...verified, relativePath, score: matchingPathSuffix(portablePathParts(relativePath), requestedParts) });
  }
  return matches;
}

async function existingRealpath(file: string): Promise<string | null> {
  try { return await realpath(file); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

/** `<any root>/<projectId>/<worktreeId>/<rest>` mapped into this machine's worktree root, or null when the path names no worktree. */
function localWorktreeCopy(projectId: string, absolute: string): string | null {
  const parts = portablePathParts(absolute);
  const at = parts.lastIndexOf(projectId);
  if (at < 0 || parts.length < at + 3) return null;
  try { return path.join(expectedWorktreePath(projectId, parts[at + 1]), ...parts.slice(at + 2)); }
  catch (error) {
    if (error instanceof ProjectWorktreeError) return null;
    throw error;
  }
}

/** The project's worktree folder that holds `file`, or null when it is in none of them. */
async function worktreeContaining(projectId: string, file: string): Promise<string | null> {
  const base = path.resolve(worktreeRoot());
  const projectWorktrees = path.resolve(projectWorktreeRoot(projectId));
  if (!projectWorktrees.startsWith(`${base}${path.sep}`)) return null;
  let root: string;
  try { root = await realpath(projectWorktrees); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const relative = path.relative(root, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return path.join(root, relative.split(path.sep)[0]);
}

async function resolveProjectFile(projectId: string, requestedPath: string, deadline?: number): Promise<{ project: ProjectRecord; resolved: string; relativePath: string; info: Awaited<ReturnType<typeof stat>> }> {
  const project = await getProject(projectId);
  if (!project) throw new ProjectFileError(404, "Project not found");
  const pathValue = requestedPath.trim();
  if (!pathValue) throw new ProjectFileError(400, "File path is required");
  if (pathValue.length > 2000) throw new ProjectFileError(400, "File path is too long");
  if (portablePathParts(pathValue).includes("..")) throw new ProjectFileError(403, "File is outside the project directory");
  const projectRoot = await resolutionRoot(projectId, project.path);
  const directPath = pathValue.replace(/\\/g, path.sep);
  // An absolute path only resolves directly when its REALPATH is inside the
  // root: comparing the literal string lets a symlinked prefix (/var vs
  // /private/var on macOS) fake an escape and push an exact workspace path into
  // the fuzzy search. Absolute paths pointing elsewhere (an agent quoting
  // another checkout) still fall back to the suffix search; relative paths go
  // through verifiedProjectFile, which 403s symlink escapes.
  let direct: Awaited<ReturnType<typeof verifiedProjectFile>> = null;
  if (path.isAbsolute(directPath)) {
    const named = path.resolve(directPath);
    let resolvedAbsolute = await existingRealpath(named);
    // A path recorded on another machine (its home differs) names the same file in this machine's copy of the worktree.
    const local = resolvedAbsolute ? null : localWorktreeCopy(projectId, named);
    if (local) resolvedAbsolute = await existingRealpath(local);
    const absolute = local ?? named;
    if (resolvedAbsolute && projectPathInside(projectRoot, resolvedAbsolute)) direct = await verifiedProjectFile(projectRoot, absolute);
    else if (resolvedAbsolute) {
      // A conversation that runs in a worktree keeps its attachments there, outside the project folder.
      const worktree = await worktreeContaining(projectId, resolvedAbsolute);
      if (worktree) {
        const verified = await verifiedProjectFile(worktree, absolute);
        if (verified) return { project, resolved: verified.resolved, relativePath: verified.resolved, info: verified.info };
      }
    }
  } else {
    direct = await verifiedProjectFile(projectRoot, path.resolve(projectRoot, directPath));
  }
  if (direct) {
    const relativePath = path.relative(projectRoot, direct.resolved).split(path.sep).join("/");
    return { project, resolved: direct.resolved, relativePath, info: direct.info };
  }
  const match = await searchProjectFile(projectRoot, pathValue, deadline);
  return { project, resolved: match.resolved, relativePath: match.relativePath, info: match.info };
}

export async function resolutionRoot(projectId: string, projectPath: string): Promise<string> {
  // In multi-user mode the service serves a folder only while it stays in its owner's home.
  if (multiUserEnabled() && !await projectFolderConfined(await runtimeForProject(projectId), projectPath, projectId)) throw new ProjectFileError(409, "This project's folder is outside its owner's home");
  return await realpath(projectPath);
}

async function projectFileResolution(projectId: string, requestedPath: string, worktreeId: string): Promise<{ path: string }> {
  const pathValue = requestedPath.trim();
  // The worktree and then the project folder are searched within one limit.
  const deadline = Date.now() + SEARCH_LIMIT_MS;
  if (worktreeId && pathValue && !path.isAbsolute(pathValue) && !portablePathParts(pathValue).includes("..")) {
    const inWorktree = await worktreeFileResolution(projectId, pathValue, worktreeId, deadline);
    if (inWorktree) return inWorktree;
  }
  return { path: (await resolveProjectFile(projectId, requestedPath, deadline)).relativePath };
}

/**
 * A conversation in a worktree names files relative to that worktree, which can hold files the project folder
 * lacks. The absolute path is returned so the file links open it through the worktree branch of resolveProjectFile.
 * Null sends the caller back to the project folder: the worktree is gone (removed after its run) or lacks the file.
 */
async function worktreeFileResolution(projectId: string, requestedPath: string, worktreeId: string, deadline: number): Promise<{ path: string } | null> {
  if (!await getProject(projectId)) throw new ProjectFileError(404, "Project not found");
  let root: string;
  try { root = await realpath(expectedWorktreePath(projectId, worktreeId)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const direct = await verifiedProjectFile(root, path.resolve(root, requestedPath.replace(/\\/g, path.sep)));
    return { path: (direct ?? await searchProjectFile(root, requestedPath, deadline)).resolved };
  } catch (error) {
    // Not found here, or a link out of the worktree (its node_modules points at the project folder's).
    if (error instanceof ProjectFileError && [403, 404].includes(error.status)) return null;
    throw error;
  }
}

function projectFileLinks(projectId: string, relativePath: string, nodeId?: string): ProjectFileResolution {
  const makeUrl = (route: string, mode: ProjectFileMode = "view"): string => {
    const url = new URL(`/api/projects/${encodeURIComponent(projectId)}/${route}`, "http://joint-bob.local");
    url.searchParams.set("path", relativePath);
    if (nodeId) url.searchParams.set("nodeId", nodeId);
    if (mode !== "view") url.searchParams.set(mode, "1");
    return `${url.pathname}${url.search}`;
  };
  return { path: relativePath, viewUrl: makeUrl("file"), downloadUrl: makeUrl("file", "download"), contentUrl: makeUrl("file-content"), browserUrl: makeUrl("file", "browser") };
}

function fileVersion(bytes: Buffer): string { return createHash("sha256").update(bytes).digest("hex"); }

/** The file's text, or null when it is not UTF-8 text and can only be handed over raw. */
function readableText(bytes: Buffer): string | null {
  try { return textFile(bytes); } catch { return null; }
}

function textFile(bytes: Buffer): string {
  if (bytes.includes(0)) throw new ProjectFileError(415, "File is not valid UTF-8 text");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new ProjectFileError(415, "File is not valid UTF-8 text"); }
}

// Browsers refuse to render a response whose Content-Type is wrong because every response
// carries `X-Content-Type-Options: nosniff`, so a bad guess shows an empty page. Extension
// lookup is no help for source code: `.ts` maps to video/mp2t and `.py` maps to nothing at
// all. Only the types a browser genuinely displays keep their own type; everything else is
// served as plain text so the View link shows the file.
const INLINE_PROJECT_FILE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mov": "video/quicktime",
};

function projectFileContentType(resolved: string): string {
  return INLINE_PROJECT_FILE_TYPES[path.extname(resolved).toLowerCase()] ?? "text/plain; charset=utf-8";
}

// A text file served as text/plain is browser-default black-on-white with none of the
// app's typography or theme, and markdown is additionally a wall of raw syntax. The View
// link instead serves a page that renders the file with the same renderer the chat uses:
// markdown as prose, anything else as a highlighted code block. `script-src 'self'`
// forbids an inline script, so the source travels inside a hidden <pre> and
// /file-view.js renders it.
const MARKDOWN_FILE_EXTENSIONS = new Set([".md", ".markdown", ".mdown", ".mkd", ".mkdn"]);
const WORD_FILE_EXTENSIONS = new Set([".doc", ".docx"]);

// The language label a rendered code block carries. An extension that is not listed
// still renders as a code block, just without a language name.
const VIEW_LANGUAGES: Record<string, string> = {
  ".ts": "typescript", ".tsx": "tsx", ".js": "javascript", ".jsx": "jsx", ".mjs": "javascript",
  ".cjs": "javascript", ".json": "json", ".py": "python", ".rb": "ruby", ".go": "go",
  ".rs": "rust", ".java": "java", ".kt": "kotlin", ".swift": "swift", ".c": "c", ".h": "c",
  ".cpp": "cpp", ".hpp": "cpp", ".cs": "csharp", ".php": "php", ".sh": "bash", ".bash": "bash",
  ".zsh": "bash", ".fish": "fish", ".sql": "sql", ".html": "html", ".css": "css",
  ".scss": "scss", ".yml": "yaml", ".yaml": "yaml", ".toml": "toml", ".ini": "ini",
  ".xml": "xml", ".tf": "terraform", ".lua": "lua", ".pl": "perl", ".r": "r",
  ".dockerfile": "dockerfile", ".gradle": "gradle", ".makefile": "makefile",
};

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The page renders "markdown" as prose and every other language as a code block. An
 * unrecognised extension is still a code block, just without a language name. */
function fileViewLanguage(resolved: string): string {
  const extension = path.extname(resolved).toLowerCase();
  if (MARKDOWN_FILE_EXTENSIONS.has(extension)) return "markdown";
  return VIEW_LANGUAGES[extension] ?? VIEW_LANGUAGES[`.${path.basename(resolved).toLowerCase()}`] ?? "";
}

function fileViewPage(fileName: string, language: string, source: string): string {
  const title = escapeHtml(fileName);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>${title}</title>
    <meta name="theme-color" content="#f2f2f0" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <script src="/boot.js"></script>
    <link rel="stylesheet" href="/styles.css" />
    <script type="module" src="/file-view.js"></script>
  </head>
  <body class="file-view">
    <main class="file-view-page">
      <p class="file-view-path" data-testid="file-view-path">${title}</p>
      <pre id="fileViewSource" data-language="${escapeHtml(language)}" hidden>${escapeHtml(source)}</pre>
      <div id="fileViewBody" class="message-content md" data-testid="file-view-markdown"></div>
    </main>
  </body>
</html>
`;
}

// "Open in browser" shows an HTML file as the page it is. It runs from the app's own
// origin, so the sandbox directive gives it an opaque origin instead: its scripts run,
// but they cannot read the app's cookies, storage, or authenticated API responses.
const BROWSER_FILE_EXTENSIONS = new Set([".html", ".htm"]);
const BROWSER_FILE_CSP = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads";

async function sendProjectFile(response: Response, projectId: string, requestedPath: string, mode: ProjectFileMode): Promise<void> {
  const download = mode === "download";
  try {
    const { resolved, info } = await resolveProjectFile(projectId, requestedPath);
    const fileName = path.basename(resolved).replace(/["\r\n]/g, "");
    if (mode === "browser" && BROWSER_FILE_EXTENSIONS.has(path.extname(resolved).toLowerCase())) {
      response.setHeader("Content-Security-Policy", BROWSER_FILE_CSP);
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
      response.setHeader("Content-Length", String(info.size));
      createReadStream(resolved).pipe(response);
      return;
    }
    const extension = path.extname(resolved).toLowerCase();
    if (mode === "view" && WORD_FILE_EXTENSIONS.has(extension)) {
      if (info.size > 20 * 1024 * 1024) throw new ProjectFileError(413, "Document is too large to preview");
      try {
        const document = await new WordExtractor().extract(resolved);
        const page = fileViewPage(fileName, "word", document.getBody());
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.setHeader("Content-Length", String(Buffer.byteLength(page)));
        response.end(page);
      } catch { throw new ProjectFileError(415, "Cannot preview this Word document"); }
      return;
    }
    // Only text renders on the page. A binary or oversized file falls through to the
    // byte stream below, which is what an image or a PDF needs anyway.
    const viewable = !download && !INLINE_PROJECT_FILE_TYPES[extension] && info.size <= TEXT_FILE_LIMIT && !WORD_FILE_EXTENSIONS.has(extension);
    const source = viewable ? readableText(await readFile(resolved)) : null;
    if (source !== null) {
      const page = fileViewPage(fileName, fileViewLanguage(resolved), source);
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Content-Length", String(Buffer.byteLength(page)));
      response.end(page);
      return;
    }
    response.setHeader("Content-Type", projectFileContentType(resolved));
    response.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${fileName}"`);
    if (!download && projectFileContentType(resolved).startsWith("video/")) {
      await new Promise<void>((resolve, reject) => {
        response.sendFile(resolved, { dotfiles: "allow" }, (error) => error ? reject(error) : resolve());
      });
      return;
    }
    response.setHeader("Content-Length", String(info.size));
    createReadStream(resolved).pipe(response);
  } catch (error) {
    if (error instanceof ProjectFileError) { sendError(response, error.status, error.message); return; }
    throw error;
  }
}

async function projectFileContent(projectId: string, requestedPath: string): Promise<{ path: string; content: string; version: string }> {
  const { resolved, relativePath, info } = await resolveProjectFile(projectId, requestedPath);
  if (info.size > TEXT_FILE_LIMIT) throw new ProjectFileError(413, "File is too large to edit");
  const bytes = await readFile(resolved);
  return { path: relativePath, content: textFile(bytes), version: fileVersion(bytes) };
}

async function assertProjectFileConversationOwner(project: ProjectRecord, sessionId: string): Promise<void> {
  const session = (await listHarnessSessions(project, [], [], Infinity, { usage: false })).find((candidate) => candidate.id === sessionId);
  if (!session) throw new ProjectFileError(409, "Conversation was not found on this node");
  try {
    await requireLocalConversationOwner(session.harnessId, session.id);
  } catch (error) {
    if (error instanceof ConversationOwnershipError) throw new ProjectFileError(409, error.message);
    throw error;
  }
}

async function updateProjectFileContent(projectId: string, requestedPath: string, payload: z.infer<typeof projectFileUpdateSchema>): Promise<{ path: string; version: string }> {
  const { project, resolved, relativePath, info } = await resolveProjectFile(projectId, requestedPath);
  await assertProjectEditable(project);
  await assertProjectFileConversationOwner(project, payload.sessionId);
  const nextBytes = Buffer.from(payload.content, "utf8");
  if (nextBytes.length > TEXT_FILE_LIMIT) throw new ProjectFileError(413, "File is too large to edit");
  const current = await readFile(resolved);
  if (fileVersion(current) !== payload.version) throw new ProjectFileError(409, "File changed since it was opened");
  textFile(current);
  const temporary = path.join(path.dirname(resolved), `.${path.basename(resolved)}.${randomUUID()}.tmp`);
  try { await writeFile(temporary, nextBytes, { mode: Number(info.mode) }); await rename(temporary, resolved); }
  catch (error) {
    try { await unlink(temporary); }
    catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupError;
    }
    throw error;
  }
  return { path: relativePath, version: fileVersion(nextBytes) };
}

/**
 * For a read from the peer holding a file: a peer that dropped off the network, or did not answer
 * within the read's time limit, is a 503 the person can act on, not a 500 "fetch failed" or "TimeoutError".
 */
function peerFileFailure(error: unknown): never {
  if (isPeerUnreachable(error)) throw new ProjectFileError(503, "The machine holding this file did not answer; try again when it is back");
  throw error;
}

async function proxyProjectFileResolution(peer: ClusterPeer, projectId: string, requestedPath: string, worktreeId: string): Promise<{ path: string }> {
  const url = new URL("/api/cluster/project-file-resolution", peer.url);
  url.searchParams.set("projectId", projectId);
  url.searchParams.set("path", requestedPath);
  if (worktreeId) url.searchParams.set("worktreeId", worktreeId);
  const routed = await runtimeFetch(url, { signal: AbortSignal.timeout(30_000) }).catch(peerFileFailure);
  const body = await routed.json().catch(() => null) as { path?: unknown; error?: unknown } | null;
  if (!routed.ok) {
    if (typeof body?.error === "string") throw new ProjectFileError(routed.status, body.error);
    throw new ProjectFileError(502, "File node returned an invalid response");
  }
  if (!body || typeof body.path !== "string") throw new ProjectFileError(502, "File node returned an invalid response");
  return { path: body.path };
}

async function proxyProjectFile(response: Response, peer: ClusterPeer, projectId: string, requestedPath: string, mode: ProjectFileMode, range?: string): Promise<void> {
  const url = new URL("/api/cluster/project-file", peer.url);
  url.searchParams.set("projectId", projectId);
  url.searchParams.set("path", requestedPath);
  if (mode !== "view") url.searchParams.set(mode, "1");
  const routed = await runtimeFetch(url, { headers: range ? { Range: range } : {}, signal: AbortSignal.timeout(30_000) }).catch(peerFileFailure);
  // The peer's sandbox policy must replace this node's own CSP, or the page is held
  // to the app's script-src 'self'.
  const headers = ["content-type", "content-disposition", "content-length", "accept-ranges", "content-range", ...(mode === "browser" ? ["content-security-policy"] as const : [])];
  for (const header of headers) {
    const value = routed.headers.get(header);
    if (value) response.setHeader(header, value);
  }
  response.status(routed.status);
  if (!routed.body) { response.end(); return; }
  await streamBody(routed.body, response);
}

app.get("/api/cluster/project-file-resolution", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const projectId = typeof request.query.projectId === "string" ? request.query.projectId : "";
    const requestedPath = typeof request.query.path === "string" ? request.query.path : "";
    const worktreeId = typeof request.query.worktreeId === "string" ? request.query.worktreeId : "";
    response.json(await projectFileResolution(projectId, requestedPath, worktreeId));
  } catch (error) {
    if (error instanceof ProjectFileError || error instanceof ProjectWorktreeError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.get("/api/cluster/project-file", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const projectId = typeof request.query.projectId === "string" ? request.query.projectId : "";
    const requestedPath = typeof request.query.path === "string" ? request.query.path : "";
    await sendProjectFile(response, projectId, requestedPath, projectFileMode(request.query));
  } catch (error) { next(error); }
});

app.get("/api/projects/:projectId/file-resolution", async (request, response, next) => {
  try {
    const requestedPath = typeof request.query.path === "string" ? request.query.path : "";
    const requestedNodeId = typeof request.query.nodeId === "string" ? request.query.nodeId : "";
    // The conversation's worktree, when it runs in one: its agent names files relative to that folder.
    const worktreeId = typeof request.query.worktreeId === "string" ? request.query.worktreeId : "";
    const local = await getClusterNode();
    if (requestedNodeId && requestedNodeId !== local.id) {
      const peer = await getRuntimePeer(requestedNodeId);
      if (!peer) { sendError(response, 404, "File node not found"); return; }
      const resolution = await proxyProjectFileResolution(peer, request.params.projectId, requestedPath, worktreeId);
      response.json(projectFileLinks(request.params.projectId, resolution.path, requestedNodeId));
      return;
    }
    const resolution = await projectFileResolution(request.params.projectId, requestedPath, worktreeId);
    response.json(projectFileLinks(request.params.projectId, resolution.path, undefined));
  } catch (error) {
    if (error instanceof ProjectFileError || error instanceof ProjectWorktreeError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.get("/api/projects/:projectId/file", async (request, response, next) => {
  try {
    const requestedPath = typeof request.query.path === "string" ? request.query.path : "";
    const requestedNodeId = typeof request.query.nodeId === "string" ? request.query.nodeId : "";
    const local = await getClusterNode();
    if (requestedNodeId && requestedNodeId !== local.id) {
      const peer = await getRuntimePeer(requestedNodeId);
      if (!peer) { sendError(response, 404, "File node not found"); return; }
      await proxyProjectFile(response, peer, request.params.projectId, requestedPath, projectFileMode(request.query), request.headers.range);
      return;
    }
    await sendProjectFile(response, request.params.projectId, requestedPath, projectFileMode(request.query));
  } catch (error) {
    if (error instanceof ProjectFileError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

async function proxyProjectFileContent(response: Response, peer: ClusterPeer, projectId: string, requestedPath: string, request?: Request): Promise<void> {
  const url = new URL("/api/cluster/project-file-content", peer.url);
  url.searchParams.set("projectId", projectId);
  url.searchParams.set("path", requestedPath);
  const routed = await runtimeFetch(url, {
    method: request?.method ?? "GET",
    headers: { ...(request ? { "Content-Type": "application/json" } : {}) },
    ...(request ? { body: JSON.stringify(request.body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const contentType = routed.headers.get("content-type");
  if (contentType) response.setHeader("Content-Type", contentType);
  response.status(routed.status).send(await routed.text());
}

async function sendProjectFileContent(response: Response, projectId: string, requestedPath: string, payload?: z.infer<typeof projectFileUpdateSchema>): Promise<void> {
  try { response.json(payload ? await updateProjectFileContent(projectId, requestedPath, payload) : await projectFileContent(projectId, requestedPath)); }
  catch (error) {
    if (error instanceof ProjectFileError) { sendError(response, error.status, error.message); return; }
    throw error;
  }
}

app.get("/api/cluster/project-file-content", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    await sendProjectFileContent(response, String(request.query.projectId ?? ""), String(request.query.path ?? ""), undefined);
  } catch (error) { next(error); }
});

app.put("/api/cluster/project-file-content", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    await sendProjectFileContent(response, String(request.query.projectId ?? ""), String(request.query.path ?? ""), projectFileUpdateSchema.parse(request.body));
  } catch (error) { next(error); }
});

for (const method of ["get", "put"] as const) {
  app[method]("/api/projects/:projectId/file-content", async (request, response, next) => {
    try {
      const requestedPath = typeof request.query.path === "string" ? request.query.path : "";
      const nodeId = typeof request.query.nodeId === "string" ? request.query.nodeId : "";
      const local = await getClusterNode();
      if (nodeId && nodeId !== local.id) {
        const peer = await getRuntimePeer(nodeId);
        if (!peer) { sendError(response, 404, "File node not found"); return; }
        await proxyProjectFileContent(response, peer, request.params.projectId, requestedPath, method === "put" ? request : undefined);
        return;
      }
      await sendProjectFileContent(response, request.params.projectId, requestedPath, method === "put" ? projectFileUpdateSchema.parse(request.body) : undefined);
    } catch (error) { next(error); }
  });
}

interface ProjectFileEntry { name: string; path: string; type: "directory" | "file"; size: number | null }

async function resolveProjectDirectory(projectId: string, requestedDir: string): Promise<{ project: ProjectRecord; projectRoot: string; resolved: string; relativePath: string }> {
  const project = await getProject(projectId);
  if (!project) throw new ProjectFileError(404, "Project not found");
  const dirValue = requestedDir.trim();
  if (dirValue.length > 2000) throw new ProjectFileError(400, "Directory path is too long");
  if (portablePathParts(dirValue).includes("..")) throw new ProjectFileError(403, "Directory is outside the project directory");
  const projectRoot = await resolutionRoot(projectId, project.path);
  const candidate = path.resolve(projectRoot, dirValue.replace(/\\/g, path.sep) || ".");
  if (candidate !== projectRoot && !candidate.startsWith(`${projectRoot}${path.sep}`)) throw new ProjectFileError(403, "Directory is outside the project directory");
  let resolved: string;
  try { resolved = candidate === projectRoot ? projectRoot : await realpath(candidate); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new ProjectFileError(404, "Directory not found");
    throw error;
  }
  if (!projectPathInside(projectRoot, resolved)) throw new ProjectFileError(403, "Directory is outside the project directory");
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new ProjectFileError(400, "Path is not a directory");
  const relativePath = path.relative(projectRoot, resolved).split(path.sep).join("/");
  return { project, projectRoot, resolved, relativePath };
}

async function listProjectFiles(projectId: string, requestedDir: string): Promise<{ path: string; entries: ProjectFileEntry[] }> {
  const { resolved, relativePath } = await resolveProjectDirectory(projectId, requestedDir);
  const dirents = await readdir(resolved, { withFileTypes: true });
  const entries: ProjectFileEntry[] = [];
  for (const entry of dirents) {
    // A symlink can point anywhere, including outside the project; the explorer only walks
    // real files and directories.
    if (!entry.isFile() && !entry.isDirectory()) continue;
    const entryPath = relativePath ? `${relativePath}/${entry.name}` : entry.name;
    const size = entry.isFile() ? (await stat(path.join(resolved, entry.name))).size : null;
    entries.push({ name: entry.name, path: entryPath, type: entry.isDirectory() ? "directory" : "file", size });
  }
  entries.sort((left, right) => (left.type === right.type ? left.name.localeCompare(right.name) : left.type === "directory" ? -1 : 1));
  return { path: relativePath, entries };
}

// Delete and copy act on the exact path the explorer shows. The fuzzy suffix search used
// for chat references could pick a same-named file somewhere else, which must never
// happen for a destructive operation.
async function resolveExactProjectFile(projectId: string, requestedPath: string): Promise<{ project: ProjectRecord; resolved: string; relativePath: string }> {
  const project = await getProject(projectId);
  if (!project) throw new ProjectFileError(404, "Project not found");
  const pathValue = requestedPath.trim();
  if (!pathValue) throw new ProjectFileError(400, "File path is required");
  if (pathValue.length > 2000) throw new ProjectFileError(400, "File path is too long");
  if (path.isAbsolute(pathValue)) throw new ProjectFileError(400, "File path must be relative");
  if (portablePathParts(pathValue).includes("..")) throw new ProjectFileError(403, "File is outside the project directory");
  const projectRoot = await resolutionRoot(projectId, project.path);
  const direct = await verifiedProjectFile(projectRoot, path.resolve(projectRoot, pathValue.replace(/\\/g, path.sep)));
  if (!direct) throw new ProjectFileError(404, "File not found");
  const relativePath = path.relative(projectRoot, direct.resolved).split(path.sep).join("/");
  return { project, resolved: direct.resolved, relativePath };
}

async function deleteProjectFile(projectId: string, requestedPath: string, payload: z.infer<typeof projectFileDeleteSchema>): Promise<{ path: string }> {
  const { project, resolved, relativePath } = await resolveExactProjectFile(projectId, requestedPath);
  await assertProjectEditable(project);
  await assertProjectFileConversationOwner(project, payload.sessionId);
  await unlink(resolved);
  return { path: relativePath };
}

async function copyProjectFile(projectId: string, requestedPath: string, payload: z.infer<typeof projectFileCopySchema>): Promise<{ path: string }> {
  const source = await resolveExactProjectFile(projectId, requestedPath);
  await assertProjectEditable(source.project);
  await assertProjectFileConversationOwner(source.project, payload.sessionId);
  const destination = await resolveProjectDirectory(projectId, payload.destinationDir);
  const fileName = path.basename(source.resolved);
  try { await copyFile(source.resolved, path.join(destination.resolved, fileName), constants.COPYFILE_EXCL); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ProjectFileError(409, "A file with that name already exists in the destination");
    throw error;
  }
  return { path: destination.relativePath ? `${destination.relativePath}/${fileName}` : fileName };
}

async function proxyProjectFileJson(response: Response, peer: ClusterPeer, clusterRoute: string, query: Record<string, string>, request?: Request): Promise<void> {
  const url = new URL(clusterRoute, peer.url);
  for (const [key, value] of Object.entries(query)) if (value) url.searchParams.set(key, value);
  const routed = await runtimeFetch(url, {
    method: request?.method ?? "GET",
    headers: { ...(request ? { "Content-Type": "application/json" } : {}) },
    ...(request ? { body: JSON.stringify(request.body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const contentType = routed.headers.get("content-type");
  if (contentType) response.setHeader("Content-Type", contentType);
  response.status(routed.status).send(await routed.text());
}

app.get("/api/cluster/project-files", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    response.json(await listProjectFiles(String(request.query.projectId ?? ""), String(request.query.dir ?? "")));
  } catch (error) {
    if (error instanceof ProjectFileError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.post("/api/cluster/project-file-delete", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    response.json(await deleteProjectFile(String(request.query.projectId ?? ""), String(request.query.path ?? ""), projectFileDeleteSchema.parse(request.body)));
  } catch (error) {
    if (error instanceof ProjectFileError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.post("/api/cluster/project-file-copy", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    response.json(await copyProjectFile(String(request.query.projectId ?? ""), String(request.query.path ?? ""), projectFileCopySchema.parse(request.body)));
  } catch (error) {
    if (error instanceof ProjectFileError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.get("/api/projects/:projectId/files", async (request, response, next) => {
  try {
    const dir = typeof request.query.dir === "string" ? request.query.dir : "";
    const nodeId = typeof request.query.nodeId === "string" ? request.query.nodeId : "";
    const local = await getClusterNode();
    if (nodeId && nodeId !== local.id) {
      const peer = await getRuntimePeer(nodeId);
      if (!peer) { sendError(response, 404, "File node not found"); return; }
      await proxyProjectFileJson(response, peer, "/api/cluster/project-files", { projectId: request.params.projectId, dir });
      return;
    }
    response.json(await listProjectFiles(request.params.projectId, dir));
  } catch (error) {
    if (error instanceof ProjectFileError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

for (const [route, clusterRoute, handler] of [
  ["/api/projects/:projectId/file-delete", "/api/cluster/project-file-delete", (projectId: string, requestedPath: string, body: unknown) => deleteProjectFile(projectId, requestedPath, projectFileDeleteSchema.parse(body))],
  ["/api/projects/:projectId/file-copy", "/api/cluster/project-file-copy", (projectId: string, requestedPath: string, body: unknown) => copyProjectFile(projectId, requestedPath, projectFileCopySchema.parse(body))],
] as const) {
  app.post(route, async (request, response, next) => {
    try {
      const requestedPath = typeof request.query.path === "string" ? request.query.path : "";
      const nodeId = typeof request.query.nodeId === "string" ? request.query.nodeId : "";
      const local = await getClusterNode();
      if (nodeId && nodeId !== local.id) {
        const peer = await getRuntimePeer(nodeId);
        if (!peer) { sendError(response, 404, "File node not found"); return; }
        await proxyProjectFileJson(response, peer, clusterRoute, { projectId: request.params.projectId, path: requestedPath }, request);
        return;
      }
      response.json(await handler(request.params.projectId, requestedPath, request.body));
    } catch (error) {
      if (error instanceof ProjectFileError) { sendError(response, error.status, error.message); return; }
      next(error);
    }
  });
}
