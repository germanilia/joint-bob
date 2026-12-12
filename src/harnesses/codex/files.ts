import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { currentRuntime, runtimeCommand, runtimeEnvironment } from "../../account-runtime.js";
import { guardedCodexTool } from "../../guardian/codex-tool.js";
import { execFile } from "../../subprocess.js";

const script = fileURLToPath(new URL("../../../scripts/codex-workspace-file.mjs", import.meta.url));
const execute = promisify(execFile);
const filePath = z.string().min(1).max(4_096);
const readInput = z.object({ path: filePath, line: z.number().int().min(1).default(1), lines: z.number().int().min(1).max(500).default(200) }).strict();
const writeInput = z.object({ path: filePath, text: z.string().max(256_000) }).strict();
const editInput = z.object({ path: filePath, oldText: z.string().min(1).max(256_000), newText: z.string().max(256_000) }).strict();

export const codexFileTools = [
  { type: "function", name: "joint_bob_read", description: "Read lines from a UTF-8 file inside the current project or worktree.", inputSchema: z.toJSONSchema(readInput) },
  { type: "function", name: "joint_bob_write", description: "Create a UTF-8 file inside the current project or worktree. Existing files are not overwritten.", inputSchema: z.toJSONSchema(writeInput) },
  { type: "function", name: "joint_bob_edit", description: "Replace one exact text match in an existing UTF-8 file in the current project or worktree.", inputSchema: z.toJSONSchema(editInput) },
] as const;
export type CodexFileToolName = (typeof codexFileTools)[number]["name"];

function text(text: string, success: boolean) { return { success, contentItems: [{ type: "inputText", text }] }; }

async function run(operation: "read" | "write" | "edit", input: Record<string, unknown>, cwd: string, signal: AbortSignal) {
  const runtime = currentRuntime();
  const command = runtimeCommand(runtime, cwd, process.execPath, [script]);
  const env = runtimeEnvironment(runtime, { PATH: process.env.PATH, HOME: runtime.home });
  const pending = execute(command.command, command.args, { cwd: runtime.name ? runtime.home : cwd, env, signal, maxBuffer: 1024 * 1024 });
  pending.child.stdin?.on("error", () => {});
  pending.child.stdin?.end(JSON.stringify({ operation, ...input }));
  try {
    const { stdout } = await pending;
    return { content: [{ type: "text", text: stdout }] };
  } catch (error) {
    const failure = error as { code?: string | number; stderr?: string };
    const reason = signal.aborted ? "This turn was stopped." : failure.code === 1 && failure.stderr?.trim() ? failure.stderr.trim() : "Joint Bob could not complete the file operation.";
    return { isError: true, content: [{ type: "text", text: reason }] };
  }
}

export async function callCodexFile(tool: CodexFileToolName, raw: unknown, cwd: string, check: Parameters<typeof guardedCodexTool>[4], signal: AbortSignal) {
  if (signal.aborted) return text("This turn was stopped.", false);
  const [operation, schema] = tool === "joint_bob_read" ? ["read", readInput] as const : tool === "joint_bob_write" ? ["write", writeInput] as const : ["edit", editInput] as const;
  const input = schema.safeParse(raw);
  if (!input.success) return text("Invalid file arguments.", false);
  const result = await guardedCodexTool(tool, operation === "read" ? "other" : "file-changes", input.data, async (approved) => {
    if (signal.aborted) return { isError: true, content: [{ type: "text", text: "This turn was stopped." }] };
    return run(operation, schema.parse(approved), cwd, signal);
  }, check);
  return text(result.content.map((part) => part.text).join("\n"), !("isError" in result && result.isError));
}
