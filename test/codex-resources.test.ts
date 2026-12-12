import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { runAsAccount, type ActingAccount } from "../src/account-context.js";
import { codexMcpServers } from "../src/harnesses/codex/mcp.js";
import { managedMcpStore } from "../src/mcp/agent.js";
import { setActivationPreference } from "../src/resource-activation.js";

function account(): ActingAccount {
  return { accountId: randomUUID(), username: "fixture", role: null, isRemoteLogin: false, homeNodeId: null };
}

const options = { cwd: process.cwd(), projectId: randomUUID(), sessionId: randomUUID() };

test("Codex bridges only enabled, node-local MCP servers belonging to the acting account", async () => {
  const owner = account(), other = account();
  managedMcpStore(owner.accountId).install({
    "fixture-shared": { url: "http://127.0.0.1:17731" },
    "fixture-blocked": { url: "http://127.0.0.1:17732" },
    "fixture-native": { url: "http://127.0.0.1:17733", authMode: "native" },
  });
  managedMcpStore(other.accountId).install({ "fixture-other": { url: "http://127.0.0.1:17734" } });
  setActivationPreference("mcp", "fixture-blocked", "codex", false);
  const configured = await runAsAccount(owner, () => codexMcpServers(options, { unmanaged: { command: "/usr/bin/false", args: ["never-launch"] } }));
  assert.deepEqual(configured.unmanaged, { enabled: false });
  assert.deepEqual(Object.keys(configured).sort(), ["jb_managed_fixture-shared", "jb_managed_joint_bob", "unmanaged"]);
  assert.deepEqual(configured["jb_managed_fixture-shared"], {
    command: process.execPath, args: [new URL("../bin/joint-bob-mcp.mjs", import.meta.url).pathname, "fixture-shared"], env_vars: ["JOINT_BOB_MCP_API", "JOINT_BOB_MCP_TOKEN"],
  });
  await assert.rejects(runAsAccount(owner, () => codexMcpServers(options, { "jb_managed_fixture-shared": { command: "/usr/bin/false" } })), /conflicts with managed MCP server/);
});
