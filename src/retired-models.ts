/** A retired release, and the current model a saved choice of it runs on instead. Retiring a model means naming its
    replacement: Joint Bob moves every saved choice over, so none is left pointing at a model nothing offers. */
type Replacement = { provider?: string; modelId: string };
type Retired = [release: RegExp, replacement: (modelId: string, provider: string) => Replacement];

const to = (modelId: string) => (): Replacement => ({ modelId });
/** Kiro and Antigravity have their own model lists, so a release from another list moves to their own default. */
const ownList = (provider: string) => provider === "kiro" || provider === "antigravity";
/** Claude gets the family's alias, which its CLI resolves to the newest release the account has; other providers need a
    full model ID. */
const claude = (alias: string, release: string) => (_modelId: string, provider: string): Replacement => {
  if (ownList(provider)) return { modelId: "default" };
  return { modelId: provider === "claude" || !provider ? alias : release };
};
/** The current release of the same GPT tier. */
const gpt = (modelId: string, provider: string): Replacement => {
  if (ownList(provider)) return { modelId: "default" };
  if (/astra/i.test(modelId)) return { modelId: "gpt-6.3-astra" };
  if (/terra/i.test(modelId)) return { modelId: "gpt-6.1-terra" };
  return { modelId: /luna|mini|nano/i.test(modelId) ? "gpt-6-luna" : "gpt-6.2-sol" };
};
/** Families with no newer release to name move to Pi's routing model. */
const glm = (_modelId: string, provider: string): Replacement => ownList(provider) ? { modelId: "default" } : { provider: "zai", modelId: "glm-5.4" };

const retired: Retired[] = [
  [/^claude-opus-(?:4-[5-8](?:-|$)|5$)/i, claude("opus", "claude-opus-5-6")],
  [/^claude-sonnet-(?:4-6|5)$/i, claude("sonnet", "claude-sonnet-5-6")],
  [/^claude-fable-5(?:[.-]1)?$/i, claude("fable", "claude-fable-5-2")],
  // Hyphenated IDs only: Kiro lists dotted claude-opus-5.5 and claude-sonnet-5.5 and has no 5.6 yet.
  [/^claude-opus-5-5(?:-\d{8})?$/i, claude("opus", "claude-opus-5-6")],
  [/^claude-sonnet-5-5(?:-\d{8})?$/i, claude("sonnet", "claude-sonnet-5-6")],
  // Haiku 5.5 is listed; Kiro keeps its own dotted claude-haiku-4.5.
  [/^claude-haiku-4-5(?:-\d{8})?$/i, claude("haiku", "claude-haiku-5-5")],
  [/^gpt-(?:4(?:\.|o(?:-|$))|5(?:$|-(?:mini|nano|pro)$|[.-](?:[1-5](?:[.-]|$)|6(?:[.-]|$))))/i, gpt],
  // Luna and Terra have no 6.2 release: gpt-6-luna and gpt-6.1-terra are the current ones of their tier and stay selectable.
  // fix: they were retired with their Sol and Astra siblings and vanished from the Pi model list (ilia-mac-2, 2026-12-09).
  [/^gpt-6-(?:astra|sol)(?:-|$)/i, gpt],
  [/^gpt-6\.1-sol(?:-|$)/i, gpt],
  [/^gemini-(?:2\.5|3(?:[.-]|$)|3\.[1-8](?:[.-]|$))/i, to("gemini-4-neon")],
  [/^glm-(?:4\.7|5\.[23])(?:-|$)/i, glm],
  [/^grok-4\.(?:3|5|6)(?:-|$)/i, glm],
  [/^(?:(?:kimi-)?k3(?:-|$)|MiniMax-M2\.7(?:-|$))/i, glm],
];
/** Kiro lists GPT-6.2 Astra and has no 6.3 yet. */
const retiredOutsideKiro: Retired = [/^gpt-6\.2-astra$/i, gpt];

function retirement(provider: string, modelId: string): Retired | undefined {
  if (provider !== "kiro" && retiredOutsideKiro[0].test(modelId)) return retiredOutsideKiro;
  return retired.find(([release]) => release.test(modelId));
}

export function isRetiredModel(provider: string, modelId: string): boolean {
  return Boolean(retirement(provider, modelId));
}

/**
 * The model a saved choice runs on today: itself, or a retired release's replacement, so a stale default, pool choice,
 * queued prompt or conversation runs and shows the same model as everything else.
 * fix: new conversations opened on "Opus 5.5" from a saved default while the CLI offered Opus 5.6 (Mac, 2026-12-24).
 * fix: AI-DLC failed with "Model not found: openai-codex/gpt-6-astra" from a saved Pi default (ilia-mac-2, 2026-12-30).
 */
export function currentModel(provider: string, modelId: string): { provider: string; modelId: string } {
  const found = retirement(provider, modelId);
  if (!found) return { provider, modelId };
  const next = found[1](modelId, provider);
  return { provider: next.provider ?? provider, modelId: next.modelId };
}

export function currentClaudeModel(modelId: string): string {
  if (!/^claude-/i.test(modelId)) return modelId;
  return currentModel("claude", modelId).modelId;
}
