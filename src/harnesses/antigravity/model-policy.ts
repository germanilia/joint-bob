// Orchestrator models also use Gemini IDs, even when their labels omit Gemini.
export function isAntigravityGoogleModel(modelId: string): boolean {
  return modelId.startsWith("gemini-");
}
