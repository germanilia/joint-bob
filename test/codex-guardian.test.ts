import assert from "node:assert/strict";
import test from "node:test";
import { guardedCodexTool } from "../src/guardian/codex-tool.js";

test("Codex managed tools are refused before execution if Guardian blocks or fails", async () => {
  let executions = 0;
  const execute = async () => { executions++; return { content: [{ type: "text", text: "ran" }] }; };
  const blocked = await guardedCodexTool("mcp_fixture", "other", { text: "input" }, execute, async () => ({ action: "block", reason: "Not approved" }));
  assert.deepEqual(blocked, { isError: true, content: [{ type: "text", text: "Not approved" }] });
  const failed = await guardedCodexTool("mcp_fixture", "other", {}, execute, async () => { throw new Error("fixture connection failure"); });
  assert.equal(failed.isError, true);
  assert.equal(executions, 0);
});

test("Codex executes replacement args once and withholds or substitutes the entire tool response", async () => {
  const execute = async (args: Record<string, unknown>) => {
    assert.deepEqual(args, { allowed: true });
    return { content: [{ type: "text", text: "raw" }], structuredContent: { raw: "private fixture" } };
  };
  const replaced = await guardedCodexTool("mcp_fixture", "other", {}, execute, async (request) => {
    if (request.kind === "tool") return { action: "replace", input: { allowed: true } };
    assert.match(request.text, /private fixture/);
    return { action: "replace", text: "approved result" };
  });
  assert.deepEqual(replaced, { content: [{ type: "text", text: "approved result" }] });
});
