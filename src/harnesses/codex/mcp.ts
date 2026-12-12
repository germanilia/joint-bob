import { actingAccount } from "../../account-context.js";
import { JOINT_BOB_TOOL_SERVER } from "../../assistant-collaboration/bridge-tools.js";
import { assertClusterResourcesPresent } from "../../cluster-agent-resources.js";
import { managedMcpBridgeConfigs } from "../../mcp/agent.js";
import { personalAssistantSettings } from "../../personal-assistants.js";
import { activeMcpServers } from "../../resource-activation.js";
import type { HarnessOpenOptions } from "../runtime.js";

type ServerOverride = { enabled: false } | { command: string; args: string[]; env_vars: string[] };

export async function codexMcpServers(options: HarnessOpenOptions, native: Record<string, unknown>) {
  const { projectId, conversationId = options.sessionId } = options;
  const account = actingAccount();
  const assistant = account && await personalAssistantSettings(account.accountId, projectId, "codex", conversationId);
  const managed = managedMcpBridgeConfigs();
  const allowed = Object.keys(activeMcpServers("codex", managed, projectId))
    .filter((name) => name === JOINT_BOB_TOOL_SERVER || !assistant?.mcpServerNames || assistant.mcpServerNames.includes(name));
  assertClusterResourcesPresent(projectId, "codex", "mcp", allowed);
  // Codex merges config tables rather than replacing them. Disable all existing names and use
  // disjoint names for app-owned bridges, so native args, headers and env cannot merge into them.
  const servers: Record<string, ServerOverride> = Object.fromEntries(Object.keys(native).map((name) => [name, { enabled: false as const }]));
  for (const name of allowed) {
    const alias = `jb_managed_${name}`;
    if (Object.hasOwn(servers, alias)) throw new Error(`Codex configuration conflicts with managed MCP server ${name}. Remove the native entry and try again.`);
    const { command, args } = managed[name];
    servers[alias] = { command, args, env_vars: ["JOINT_BOB_MCP_API", "JOINT_BOB_MCP_TOKEN"] };
  }
  return servers;
}
