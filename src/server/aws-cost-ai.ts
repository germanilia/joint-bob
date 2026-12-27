// The AI's part of a project's AWS costs: the analysis, answers to questions, and a person's words turned into a
// schedule or an alert. Everything was read and computed before; one request without tools gets it as text.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { Anomaly } from "../aws-costs/anomalies.js";
import { alertSchema, analysisAnswerSchema, analysisFacts, analysisPrompt, changePrompt, draftPrompt, draftSchemas, parseAnswer, questionPrompt, splitId, type AlertChange, type Analysis, type Answer, type Draft } from "../aws-costs/analysis.js";
import { factsFor, knownAccounts, pickedAccounts, rankedNames, snapshot } from "../aws-costs/snapshot.js";
import { getBoard, monitorsOf, putEntry, readEntry, saveBoardRun, type Board, type Monitor } from "../aws-costs/store.js";
import type { Suspicion } from "../aws-costs/suspicions.js";
import { currentBackgroundAgent } from "../background-agent.js";
import { getSettings } from "../settings.js";
import { withSystemAiProfile } from "../system-ai.js";
import type { HarnessId } from "../types.js";
import { raiseAlerts } from "./aws-cost-alerts.js";
import { asBoardOwner, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";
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

/** Has the AI look at some accounts of a board. */
export async function writeAnalysis(db: DatabaseSync, board: Board, monitors: Monitor[], project: string, reason: Analysis["reason"]): Promise<Analysis> {
  const now = Date.now(), facts = factsFor(db, board, monitors, project, now);
  const { value: answer, model } = await askFor(board.projectId, analysisAnswerSchema, analysisPrompt(board.settings, facts), analysisFacts(facts));
  return { id: randomUUID(), at: now, reason, model, answer };
}

/** Puts what the AI says about something beside it. Only what is on this board can be meant. */
function explain(db: DatabaseSync, monitors: Monitor[], { answer }: Analysis): void {
  const isHere = (account: string): boolean => monitors.some((monitor) => monitor.id === account);
  for (const { id: shared, explanation } of answer.anomalies) {
    const [account, id] = splitId(shared), anomaly = isHere(account) && readEntry<Anomaly>(db, account, "anomaly", id);
    if (anomaly) putEntry(db, account, "anomaly", id, anomaly.from, { ...anomaly, explanation });
  }
  for (const { id: shared, explanation } of answer.suspicions) {
    const [account, id] = splitId(shared), suspicion = isHere(account) && readEntry<Suspicion>(db, account, "suspicion", id);
    if (suspicion) putEntry(db, account, "suspicion", id, suspicion.last, { ...suspicion, explanation });
  }
}

async function analyse(db: DatabaseSync, board: Board, project: string, reason: Analysis["reason"]): Promise<Analysis> {
  const { projectId, settings } = board, monitors = knownAccounts(pickedAccounts(monitorsOf(db, board), [])), analysis = await writeAnalysis(db, board, monitors, project, reason);
  putEntry(db, projectId, "analysis", analysis.id, analysis.at, analysis);
  explain(db, monitors, analysis);
  const asked = settings.rules.filter((rule) => rule.condition.kind === "question");
  if (asked.length) await raiseAlerts(db, board, project, asked, { answers: Object.fromEntries(analysis.answer.rules.map((item) => [item.id, item])) });
  return analysis;
}

/** Analyses a project's costs, or joins the analysis under way. A failure is kept for the page; the next one runs as scheduled. */
export function analyseCosts(projectId: string, reason: Analysis["reason"]): Promise<Analysis | undefined> {
  const going = analyses.get(projectId);
  if (going) return going.done;
  const done = (async () => {
    const at = Date.now();
    let error: string | null = null;
    try { return await asBoardOwner(projectId, (db, board, project) => analyse(db, board, project, reason)); }
    catch (failure) { error = (failure as Error).message; return undefined; }
    finally {
      saveBoardRun(await awsCostDatabase(), projectId, (runs) => { runs.analysis = { at, error }; });
      analyses.delete(projectId);
      await awsCostsChanged(projectId);
    }
  })();
  analyses.set(projectId, { reason, done });
  void awsCostsChanged(projectId);
  return done;
}

export const answeringQuestion = (projectId: string): boolean => questions.has(projectId);

/** Answers a question about the costs of some accounts of a board. The answer, or why there is none, joins the analyses. */
export async function answerCostQuestion(projectId: string, question: string, picked: string[]): Promise<void> {
  questions.set(projectId, question);
  void awsCostsChanged(projectId);
  const answer: Answer = { id: randomUUID(), at: Date.now(), reason: "question", model: "", question, text: "", error: null };
  try {
    const result = await asBoardOwner(projectId, (db, board, project) => ask(projectId, questionPrompt(question), analysisFacts(factsFor(db, board, knownAccounts(pickedAccounts(monitorsOf(db, board), picked)), project, answer.at))));
    if (result) Object.assign(answer, result);
  } catch (error) { answer.error = (error as Error).message; }
  putEntry(await awsCostDatabase(), projectId, "analysis", answer.id, answer.at, answer);
  questions.delete(projectId);
  await awsCostsChanged(projectId);
}

/** What a person says they want, and the alert they want changed when it is about one that is there. */
export interface Wish { what: keyof typeof draftSchemas; words: string; timezone: string; rule?: AlertChange["rule"]; issue?: string }

/** A person's words as a schedule or an alert, for them to check and save. `places` is where an alert can go. */
export async function draftFromWords(projectId: string, { what, words, timezone, rule, issue }: Wish, places: Pick<AlertChange, "ntfy" | "telegram">): Promise<Draft> {
  const db = await awsCostDatabase(), board = getBoard(db, projectId), now = Date.now(), services = board ? rankedNames(db, snapshot(db, knownAccounts(monitorsOf(db, board)), null, now), "usage") : [];
  if (rule && board) return (await askFor(projectId, alertSchema, changePrompt({ rule, issue, accounts: board.settings.accounts.map(({ id, name }) => ({ id, name })), ...places }, now, services), { words })).value;
  return (await askFor(projectId, draftSchemas[what], draftPrompt(what, timezone, now, services, issue), { words })).value as Draft;
}
