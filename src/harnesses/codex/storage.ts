import { rm, truncate, appendFile, lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseCompletedJsonl } from "../../jsonl.js";
import { isInternalSession } from "../../internal-sessions.js";
import type { ChatMessage, ContextUsage, SessionSummary } from "../../types.js";
import type { HarnessProject } from "../contract.js";
import type { HarnessModelSettings, HarnessOpenOptions } from "../runtime.js";
import { sessionCwds } from "../shared-paths.js";
import { codexTranscriptName, codexTranscriptRoot, ownsCodexTranscript } from "../codex.harness.js";

type Header = { type: "joint-bob-codex"; id: string; cwd: string; createdAt: string; settings: HarnessModelSettings };
type Entry = { type: "message"; message: ChatMessage } | { type: "settings"; settings: HarnessModelSettings }
  | { type: "title"; title: string } | { type: "thread"; threadId: string; nativePath: string; managedTools?: true; contextUsage?: ContextUsage };

async function checkedFile(file: string) {
  if (!ownsCodexTranscript(file)) throw new Error("Codex transcript is outside its configured root.");
  const root = codexTranscriptRoot();
  if (!(await lstat(root)).isDirectory() || await realpath(path.dirname(file)) !== await realpath(root) || !(await lstat(file)).isFile()) {
    throw new Error("Codex transcript must be a regular file inside its configured root.");
  }
  return file;
}

export async function createCodexTranscript(options: HarnessOpenOptions, settings: HarnessModelSettings) {
  const file = path.join(codexTranscriptRoot(), `${options.sessionId}.jsonl`);
  if (!ownsCodexTranscript(file) || path.basename(file, ".jsonl") !== options.sessionId) throw new Error("Invalid Codex session ID.");
  await mkdir(path.dirname(file), { mode: 0o700, recursive: true });
  if (!(await lstat(path.dirname(file))).isDirectory()) throw new Error("Codex transcript root must not be a symlink.");
  const header: Header = { type: "joint-bob-codex", id: options.sessionId, cwd: options.cwd, createdAt: new Date().toISOString(), settings };
  await writeFile(file, `${JSON.stringify(header)}\n`, { mode: 0o600, flag: "wx" });
  return file;
}

export async function codexCheckpointSize(file: string) {
  return (await lstat(await checkedFile(file))).size;
}

export async function rollbackCodexTranscript(file: string, size: number | undefined) {
  const target = await checkedFile(file);
  if (size === undefined) await rm(target);
  else await truncate(target, size);
}

export async function appendCodexEntry(file: string, entry: Entry) {
  await appendFile(await checkedFile(file), `${JSON.stringify(entry)}\n`);
}

export async function readCodexTranscript(file: string) {
  const [header, ...entries] = parseCompletedJsonl(await readFile(await checkedFile(file), "utf8")) as [Header, ...Entry[]];
  if (header?.type !== "joint-bob-codex" || `${header.id}.jsonl` !== path.basename(file) || !path.isAbsolute(header.cwd)) throw new Error("Invalid Codex transcript header.");
  const result = { ...header, messages: [] as ChatMessage[], thread: undefined as Extract<Entry, { type: "thread" }> | undefined, title: undefined as string | undefined };
  for (const entry of entries) {
    switch (entry.type) {
      case "message": result.messages.push(entry.message); break;
      case "settings": result.settings = entry.settings; break;
      case "thread": result.thread = entry; break;
      case "title": result.title = entry.title; break;
      default: throw new Error("Unknown Codex transcript entry.");
    }
  }
  return result;
}

export async function codexTranscriptCwd(file: string) {
  try { return (await readCodexTranscript(file)).cwd; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export async function listCodexSessions(project: HarnessProject, changed?: string[]): Promise<SessionSummary[]> {
  let files = changed;
  if (!files?.length) {
    try { files = (await readdir(codexTranscriptRoot(), { withFileTypes: true })).filter((entry) => entry.isFile() && codexTranscriptName.test(entry.name)).map((entry) => path.join(codexTranscriptRoot(), entry.name)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  const cwdSet = new Set(sessionCwds(project).map((cwd) => path.resolve(cwd)));
  const list: SessionSummary[] = [];
  for (const file of files.filter(ownsCodexTranscript)) {
    let session: Awaited<ReturnType<typeof readCodexTranscript>>;
    try { session = await readCodexTranscript(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    if (!cwdSet.has(path.resolve(session.cwd))) continue;
    const firstMessage = session.messages.find(({ role }) => role === "user")?.text;
    if (isInternalSession(session.id, firstMessage) || (!firstMessage && !project.includeUnstarted)) continue;
    list.push({ id: session.id, path: `codex:${file}`, harnessId: "codex", agentId: "codex", agentLabel: "OpenAI Codex", agentModel: session.settings.modelId,
      firstMessage, title: session.title ?? firstMessage?.split("\n")[0] ?? "OpenAI Codex conversation", createdAt: session.createdAt,
      updatedAt: session.messages.at(-1)?.timestamp ?? session.createdAt });
  }
  return list;
}
