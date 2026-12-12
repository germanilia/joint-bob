import type { GuardianVerdict } from "./check.js";
import type { GuardianRequest, ToolCategory } from "./rules.js";

type Check = (request: GuardianRequest) => Promise<GuardianVerdict>;

export async function guardedCodexTool<T extends Record<string, unknown>>(
  tool: string,
  category: ToolCategory,
  args: Record<string, unknown>,
  execute: (args: Record<string, unknown>) => Promise<T>,
  check: Check,
) {
  const blocked = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
  let input: GuardianVerdict;
  try { input = await check({ kind: "tool", tool, category, input: args }); }
  catch { return blocked("Guardian could not check this tool, so it was not run."); }
  if (input.action === "block") return blocked(input.reason);
  const result = await execute(input.action === "replace" && input.input ? input.input : args);
  let output: GuardianVerdict;
  try { output = await check({ kind: "outgoing", source: `the output of ${tool}`, text: JSON.stringify(result) }); }
  catch { return blocked("Guardian could not check this output, so it was withheld."); }
  if (output.action === "block") return blocked(output.reason);
  if (output.action === "replace" && output.text !== undefined) return { content: [{ type: "text" as const, text: output.text }] };
  return result;
}
