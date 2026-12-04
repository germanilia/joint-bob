/** Releases removed from new model selections and automatic routing. Existing sessions may still resume. */
const retired = [
  /^claude-opus-(?:4-[5-8](?:-|$)|5$)/i,
  /^claude-sonnet-(?:4-6|5)$/i,
  /^claude-fable-5(?:[.-]1)?$/i,
  /^gpt-(?:4(?:\.|o(?:-|$))|5(?:$|-(?:mini|nano|pro)$|[.-](?:[1-5](?:[.-]|$)|6(?:[.-]|$))))/i,
  /^gpt-6-(?:astra|luna|sol)(?:-|$)/i,
  /^gpt-6\.1-(?:sol|terra)(?:-|$)/i,
  /^gemini-(?:2\.5|3(?:[.-]|$)|3\.[1-8](?:[.-]|$))/i,
  /^glm-(?:4\.7|5\.[23])(?:-|$)/i,
  /^grok-4\.(?:3|5|6)(?:-|$)/i,
  /^(?:(?:kimi-)?k3(?:-|$)|MiniMax-M2\.7(?:-|$))/i,
];

export function isRetiredModel(_provider: string, modelId: string): boolean {
  return retired.some((pattern) => pattern.test(modelId));
}
