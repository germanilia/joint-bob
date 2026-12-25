/**
 * Agent capability tokens last 30 days and only a deletion revokes them sooner, so a conversation's agents reuse one
 * for a day instead of minting one at every turn. Minting writes node.db on the main thread: on 2026-12-25 the Mac
 * froze 5.5 s while a turn deleted expired webhook-title and MCP tokens (90,000 and 10,700 kept) and wrote new ones.
 */
const REUSE_MS = 24 * 60 * 60_000;
const KEPT = 2_000;

interface MintedToken { token: string; at: number; projectId: string; conversationId: string }

export class ReusedAgentTokens {
  private readonly minted = new Map<string, MintedToken>();

  /** `key` names everything the token stands for, including the project and conversation. */
  token(projectId: string, conversationId: string, key: string, mint: () => string): string {
    const now = Date.now();
    const kept = this.minted.get(key);
    if (kept && now - kept.at < REUSE_MS) return kept.token;
    const token = mint();
    this.minted.delete(key);
    this.minted.set(key, { token, at: now, projectId, conversationId });
    // Oldest first: past KEPT conversations, the one minted longest ago mints again when it next runs.
    if (this.minted.size > KEPT) this.minted.delete(this.minted.keys().next().value!);
    return token;
  }

  /** Called with the revocation, so a deleted conversation's next agent mints a new token. */
  forget(projectId: string, conversationId?: string): void {
    for (const [key, minted] of this.minted) {
      if (minted.projectId === projectId && (conversationId === undefined || minted.conversationId === conversationId)) this.minted.delete(key);
    }
  }
}
