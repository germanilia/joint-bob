import { promisify } from "node:util";
import { z } from "zod";
import { currentRuntime, runtimeCommand, runtimeEnvironment } from "../../account-runtime.js";
import { guardedCodexTool } from "../../guardian/codex-tool.js";
import { execFile } from "../../subprocess.js";

const execute = promisify(execFile);
const inputSchema = z.object({ command: z.string().trim().min(1).max(64_000) }).strict();

export const codexShellTool = {
  type: "function", name: "joint_bob_bash", description: "Run a shell command in the current Joint Bob project or worktree.",
  inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false },
};

function text(text: string, success: boolean) { return { success, contentItems: [{ type: "inputText", text }] }; }

export async function callCodexShell(raw: unknown, cwd: string, environment: NodeJS.ProcessEnv, check: Parameters<typeof guardedCodexTool>[4], signal: AbortSignal) {
  if (signal.aborted) return text("This turn was stopped.", false);
  const input = inputSchema.safeParse(raw);
  if (!input.success) return text("Provide one nonempty shell command.", false);
  const result = await guardedCodexTool(codexShellTool.name, "commands", input.data, async (approved) => {
    if (signal.aborted) return { isError: true, content: [{ type: "text", text: "This turn was stopped." }] };
    const { command } = inputSchema.parse(approved);
    const shell = environment.JOINT_BOB_TASK_SHELL;
    if (!shell) throw new Error("Joint Bob’s supervised shell is unavailable.");
    const runtime = currentRuntime();
    const running = runtimeCommand(runtime, cwd, process.execPath, [shell, "-c", command]);
    const env = runtimeEnvironment(runtime, environment);
    try {
      const { stdout, stderr } = await execute(running.command, running.args, { cwd: runtime.name ? runtime.home : cwd, env, signal, maxBuffer: 1024 * 1024 });
      return { content: [{ type: "text", text: stdout + stderr }] };
    } catch (error) {
      const failure = error as { name?: string; code?: string | number; stdout?: string; stderr?: string };
      const output = [failure.stdout, failure.stderr].filter(Boolean).join("\n");
      const reason = signal.aborted ? "This turn was stopped." : typeof failure.code === "number" ? `Command exited ${failure.code}.` : "Joint Bob could not complete the command.";
      return { isError: true, content: [{ type: "text", text: output ? `${output}\n${reason}` : reason }] };
    }
  }, check);
  return text(result.content.map((part) => part.text).join("\n"), !("isError" in result && result.isError));
}
