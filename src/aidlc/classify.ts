import { decisionModelTarget } from "../classifiers/conversation-routing.js";
import { askSystemOneChoices } from "../classifiers/typesafe.js";
import { systemDecisionKeyOrRelay } from "../decision-relay-proxy.js";
import { systemAiSettings } from "../system-ai-config.js";
import { suggestAidlcRoles, suggestAidlcSetup, type AidlcSuggestion } from "./launch.js";
import { AIDLC_WORK_TYPES, type AidlcConfig, type AidlcWorkType } from "./schema.js";

type ConcreteWorkType = Exclude<AidlcWorkType, "auto">;
export type WorkTypeAsker = (initialSpecs: string, criteria: Record<string, string>) => Promise<{ choice: string; confidence: number }>;

/** Asks the decision model chosen in Settings → System AI one question about a text. */
export async function askDecisionModel(text: string, instructions: string, criteria: Record<string, string>): Promise<{ choice: string; confidence: number }> {
  const model = systemAiSettings().decision.model;
  const selected = await decisionModelTarget(model, await systemDecisionKeyOrRelay(model));
  if (!selected) throw new Error("The System AI decision model is not available");
  const answers = await askSystemOneChoices(selected.target, text.slice(0, selected.target.stateCharacters), { answer: { instructions, criteria } }, selected.apiKey);
  if (!answers) throw new Error("The System AI decision model did not answer");
  return answers.answer;
}

const askWorkType: WorkTypeAsker = (initialSpecs, criteria) => askDecisionModel(initialSpecs, "What type of software work does this request describe?", criteria);

/** Classifies the request with the decision model. Without one, keywords decide and the reason says so. */
export async function classifyAidlcWork(initialSpecs: string, config: AidlcConfig, ask: WorkTypeAsker = askWorkType): Promise<AidlcSuggestion> {
  if (!initialSpecs.trim()) return suggestAidlcSetup(initialSpecs, config);
  const offered = AIDLC_WORK_TYPES.filter((item) => item.id !== "auto" && config.enabledScopes.includes(item.id));
  const criteria = Object.fromEntries(offered.map((item) => [item.id, `${item.summary} Example: ${item.example}`]));
  try {
    const answer = await ask(initialSpecs, criteria);
    const workType = answer.choice as ConcreteWorkType;
    return {
      workType,
      roles: suggestAidlcRoles(workType, initialSpecs, config),
      reason: `Classified by Joint Bob's decision model, ${Math.round(answer.confidence * 100)}% sure.`,
    };
  } catch (error) {
    console.warn("AI-DLC classification fell back to keywords", error);
    const byKeywords = suggestAidlcSetup(initialSpecs, config);
    return { ...byKeywords, reason: `${byKeywords.reason} Matched by keywords only, because the decision model in Settings → System AI is not available.` };
  }
}
