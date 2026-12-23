/** Releases removed from new model selections and automatic routing. Existing sessions may still resume. */
const retired = [
  /^claude-opus-(?:4-[5-8](?:-|$)|5$)/i,
  /^claude-sonnet-(?:4-6|5)$/i,
  /^claude-fable-5(?:[.-]1)?$/i,
  // Hyphenated IDs only: Kiro lists dotted claude-opus-5.5 and claude-sonnet-5.5 and has no 5.6 yet.
  /^claude-(?:opus|sonnet)-5-5(?:-\d{8})?$/i,
  /^gpt-(?:4(?:\.|o(?:-|$))|5(?:$|-(?:mini|nano|pro)$|[.-](?:[1-5](?:[.-]|$)|6(?:[.-]|$))))/i,
  // Luna and Terra have no 6.2 release: gpt-6-luna and gpt-6.1-terra are the current ones of their tier and stay selectable.
  // fix: they were retired with their Sol and Astra siblings and vanished from the Pi model list (ilia-mac-2, 2026-12-09).
  /^gpt-6-(?:astra|sol)(?:-|$)/i,
  /^gpt-6\.1-sol(?:-|$)/i,
  /^gemini-(?:2\.5|3(?:[.-]|$)|3\.[1-8](?:[.-]|$))/i,
  /^glm-(?:4\.7|5\.[23])(?:-|$)/i,
  /^grok-4\.(?:3|5|6)(?:-|$)/i,
  /^(?:(?:kimi-)?k3(?:-|$)|MiniMax-M2\.7(?:-|$))/i,
];

export function isRetiredModel(provider: string, modelId: string): boolean {
  // Kiro lists GPT-6.2 Astra and has no 6.3 yet.
  if (provider !== "kiro" && /^gpt-6\.2-astra$/i.test(modelId)) return true;
  return retired.some((pattern) => pattern.test(modelId));
}
