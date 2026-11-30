import { privateConversationVisible } from "./conversation-privacy.js";
import { activeRoutingConfig, DEFAULT_ROUTING_CONFIG_ID, listRoutingConfigs, routingConfigDatabase, selectedRoutingConfigId } from "./routing-configs.js";
import { readRoutingDefaults } from "./routing-policy.js";
import { usageDatabase } from "./usage-ledger.js";
import type { UsageDifficulty } from "./usage-types.js";

/** Bounded evidence, from the same recorded choices routing reviews already use. */
function recentDecisions(projectIds: string[]) {
  const rows = usageDatabase().prepare(`SELECT payload FROM usage_difficulty WHERE project_id=? AND occurred_at>=? ORDER BY occurred_at DESC LIMIT 20`);
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  return projectIds.flatMap((id) => (rows.all(id, since) as Array<{ payload: string }>).map(({ payload }) => JSON.parse(payload) as UsageDifficulty))
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
    .filter(({ conversationId, sessionId }) => privateConversationVisible(conversationId) && (sessionId === conversationId || privateConversationVisible(sessionId)))
    .slice(0, 30)
    .map(({ projectId, engine, occurredAt, status, level, outcome, reason, decisionSource, provider, modelId, thinkingLevel, candidateIndex }) => ({ projectId, engine, occurredAt, status, level, outcome, reason, decisionSource, provider, modelId, thinkingLevel, candidateIndex }));
}

export function learningRoutingView(projectIds: string[] = []) {
  const db = routingConfigDatabase();
  const active = activeRoutingConfig(db);
  return { active, selectedId: selectedRoutingConfigId(db),
    options: [{ id: "", name: "Keep the conversation's model" }, { id: DEFAULT_ROUTING_CONFIG_ID, name: "Joint Bob default" }, ...listRoutingConfigs(db).map(({ id, name, ownerNodeId, shared, revision, updatedAt }) => ({ id, name, ownerNodeId, shared, revision, updatedAt }))],
    defaultsReviewedAt: readRoutingDefaults().reviewedAt,
    decisions: recentDecisions(projectIds),
  };
}
