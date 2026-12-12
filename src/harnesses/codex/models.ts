import type { HarnessModel } from "../runtime.js";
import type { connectCodex } from "./transport.js";

export const codexProvider = { id: "openai-codex", label: "OpenAI Codex" };
type Connection = Pick<ReturnType<typeof connectCodex>, "request">;
interface CodexModelPage {
  data: Array<{
    id: string;
    model: string;
    displayName: string;
    hidden: boolean;
    supportedReasoningEfforts: Array<{ reasoningEffort: string }>;
  }>;
  nextCursor: string | null;
}

export async function discoverCodexModels(connection: Connection, strict = true): Promise<HarnessModel[]> {
  const account = await connection.request<{ account: object | null; requiresOpenaiAuth: boolean }>("account/read", { refreshToken: false });
  if (!account.account && account.requiresOpenaiAuth) {
    if (strict) throw new Error("Sign in to native Codex on this execution node in Settings → Connections → OpenAI Codex.");
    return [];
  }
  const models: HarnessModel[] = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: CodexModelPage = await connection.request("model/list", { limit: 100, includeHidden: false, cursor });
    for (const model of page.data) {
      if (model.hidden) continue;
      models.push({ provider: codexProvider.id, id: model.id, label: model.displayName,
        ...(model.model !== model.id ? { resolvedModelId: model.model } : {}),
        thinkingLevels: model.supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort) });
    }
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error("Codex model catalog repeated a page cursor.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return models;
}
