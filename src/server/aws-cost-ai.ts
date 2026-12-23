// The AI's part of a project's AWS costs: the analysis, answers to questions, and a person's words turned into a
// schedule or an alert. Everything was read and computed before; one request without tools gets it as text.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { Anomaly } from "../aws-costs/anomalies.js";
import { analysisAnswerSchema, analysisFacts, analysisPrompt, draftPrompt, draftSchemas, parseAnswer, questionPrompt, type Analysis, type Answer, type Draft } from "../aws-costs/analysis.js";
import { factsFor, rankedNames, snapshot } from "../aws-costs/snapshot.js";
import { getMonitor, putEntry, readEntry, saveRun, type Monitor } from "../aws-costs/store.js";
import type { Suspicion } from "../aws-costs/suspicions.js";
import { currentBackgroundAgent } from "../background-agent.js";
import { getSettings } from "../settings.js";
import { withSystemAiProfile } from "../system-ai.js";
import type { HarnessId } from "../types.js";
import { raiseAlerts } from "./aws-cost-alerts.js";
import { asCostOwner, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";
import { runGitReview } from "./git-review-run.js";

export type CostAgent = (request: { instructions: string; material: object }) => Promise<string>;

/** One request to the agent that does Joint Bob's background work, with no tools and nothing to change. */
async function ask(projectId: string, instructions: string, material: object): Promise<{ text: string; model: string }> {
  const override = process.env.JOINT_BOB_AWS_COSTS_AGENT;
  if (override) return { text: await (await import(override) as { default: CostAgent }).default({ instructions, material }), model: "test" };
  const { harnessId, provider, modelId, thinkingLevel } = await currentBackgroundAgent();
  const result = await withSystemAiProfile(harnessId, provider, () => runGitReview({
    projectId, cwd: getSettings().projects.homePath, harnessId: harnessId as HarnessId, provider, modelId, thinkingLevel,
    selection: { scope: "context", label: "AWS costs" }, question: "", diff: JSON.stringify(material), instructions }));
  return { text: result.answer, model: result.modelId };
}

/** An answer in an exact form. A model that missed the form is told what was wrong and asked once more. */
async function askFor<S extends z.ZodType>(projectId: string, schema: S, instructions: string, material: object): Promise<{ value: z.infer<S>; model: string }> {
  const first = await ask(projectId, instructions, material);
  try { return { value: parseAnswer(schema, first.text), model: first.model }; }
  catch (error) {
    const second = await ask(projectId, `${instructions}\nYour last answer could not be used: ${(error as Error).message} Answer again with only the JSON.`, material);
    return { value: parseAnswer(schema, second.text), model: second.model };
  }
}

interface Work { reason: Analysis["reason"]; done: Promise<Analysis | undefined> }
const analyses = new Map<string, Work>();
const questions = new Map<string, string>();

/** What the AI is busy with for a project, for its page. */
export const costAiWork = (projectId: string): { analysis: Analysis["reason"] | null; question: string | null } => ({ analysis: analyses.get(projectId)?.reason ?? null, question: questions.get(projectId) ?? null });

async function analyse(db: DatabaseSync, monitor: Monitor, project: string, reason: Analysis["reason"]): Promise<Analysis> {
  const { projectId, settings } = monitor, now = Date.now(), facts = factsFor(db, monitor, project, now);
  const { value: answer, model } = await askFor(projectId, analysisAnswerSchema, analysisPrompt(settings, facts), analysisFacts(facts));
  const analysis: Analysis = { id: randomUUID(), at: now, reason, model, answer };
  putEntry(db, projectId, "analysis", analysis.id, now, analysis);
  for (const { id, explanation } of answer.anomalies) {
    const anomaly = readEntry<Anomaly>(db, projectId, "anomaly", id);
    if (anomaly) putEntry(db, projectId, "anomaly", id, anomaly.from, { ...anomaly, explanation });
  }
  for (const { id, explanation } of answer.suspicions) {
    const suspicion = readEntry<Suspicion>(db, projectId, "suspicion", id);
    if (suspicion) putEntry(db, projectId, "suspicion", id, suspicion.last, { ...suspicion, explanation });
  }
  const asked = settings.rules.filter((rule) => rule.condition.kind === "question"), { days, forecast, live } = snapshot(db, monitor, now);
  if (asked.length && live) await raiseAlerts(db, monitor, project, asked, { days, before: [], forecast, live, anomalies: [], suspicions: [], changes: [], events: [], answers: Object.fromEntries(answer.rules.map((item) => [item.id, item])), now });
  return analysis;
}

/** Analyses a project's costs, or joins the analysis under way. A failure is kept for the page; the next one runs as scheduled. */
export function analyseCosts(projectId: string, reason: Analysis["reason"]): Promise<Analysis | undefined> {
  const going = analyses.get(projectId);
  if (going) return going.done;
  const done = (async () => {
    const at = Date.now();
    let error: string | null = null;
    try { return await asCostOwner(projectId, (db, monitor, project) => analyse(db, monitor, project, reason)); }
    catch (failure) { error = (failure as Error).message; return undefined; }
    finally {
      saveRun(await awsCostDatabase(), projectId, (runs) => { runs.analysis = { at, error }; });
      analyses.delete(projectId);
      await awsCostsChanged(projectId);
    }
  })();
  analyses.set(projectId, { reason, done });
  void awsCostsChanged(projectId);
  return done;
}

export const answeringQuestion = (projectId: string): boolean => questions.has(projectId);

/** Answers a question about a project's costs. The answer, or why there is none, joins the analyses. */
export async function answerCostQuestion(projectId: string, question: string): Promise<void> {
  questions.set(projectId, question);
  void awsCostsChanged(projectId);
  const answer: Answer = { id: randomUUID(), at: Date.now(), reason: "question", model: "", question, text: "", error: null };
  try {
    const result = await asCostOwner(projectId, (db, monitor, project) => ask(projectId, questionPrompt(question), analysisFacts(factsFor(db, monitor, project, answer.at))));
    if (result) Object.assign(answer, result);
  } catch (error) { answer.error = (error as Error).message; }
  putEntry(await awsCostDatabase(), projectId, "analysis", answer.id, answer.at, answer);
  questions.delete(projectId);
  await awsCostsChanged(projectId);
}

/** A person's words as a schedule or an alert, for them to check and save. */
export async function draftFromWords(projectId: string, what: keyof typeof draftSchemas, words: string, timezone: string): Promise<Draft> {
  const db = await awsCostDatabase(), monitor = getMonitor(db, projectId), now = Date.now(), services = monitor ? rankedNames(db, monitor, snapshot(db, monitor, now).days, "usage", now) : [];
  return (await askFor(projectId, draftSchemas[what], draftPrompt(what, timezone, now, services), { words })).value as Draft;
}
