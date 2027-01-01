import type { DifficultyClassification, DifficultyClassifier, DifficultyClassifierContext } from "./contract.js";
import { DIFFICULTY_LEVELS, DIFFICULTY_RUBRIC, type SystemOneChoice, type SystemOneQuestion } from "./typesafe.js";

const DEFAULT_OPENAI_DECISIONS_ENDPOINT = "https://api.openai.com/v1/decisions";
export const OPENAI_DECISIONS_ENDPOINT = process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT || DEFAULT_OPENAI_DECISIONS_ENDPOINT;
export const OPENAI_DECISIONS_MODEL = "gpt-6-luna";

const STATE_CHARACTER_LIMIT = 120_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 2;

const CHOICE_INSTRUCTIONS =
  "Classify the work requested by the latest User message, reading earlier messages for context. A short reply (yes, an option letter, 'do both', 'continue') asks for the work the previous Assistant message proposed or asked about. Approving or narrowing a plan the Assistant already wrote asks for carrying it out, not for more planning. A message saying a problem is still there or an earlier answer was wrong, or asking why something fails or is missing, asks for debugging however short it is. Which configured option best fits? Choose `none` only when none fits.";
const SCORE_INSTRUCTIONS =
  "How complex is this software development request for a coding agent to execute, based on the work it describes?";
const NONE_CHOICE_DESCRIPTION =
  "None of the configured options fits. Keep the conversation's current model and reasoning.";

interface RawDecisionAnswer {
  type?: unknown;
  name?: unknown;
  score?: unknown;
  choice?: unknown;
  confidence?: unknown;
  probability?: unknown;
  probabilities?: unknown;
  answer?: unknown;
}

export function openAiDecisionsEndpoint(): string {
  return process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT || DEFAULT_OPENAI_DECISIONS_ENDPOINT;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizedOptions(context: string | DifficultyClassifierContext): Array<{ level: number; description: string }> {
  if (typeof context === "string") return [];
  const options = new Map<number, string>();
  for (const option of context.options ?? []) {
    const description = option.description.trim();
    if (Number.isInteger(option.level) && option.level >= 1 && option.level <= DIFFICULTY_LEVELS && description) {
      options.set(option.level, description);
    }
  }
  return [...options].sort(([left], [right]) => left - right).map(([level, description]) => ({ level, description }));
}

function complexityQuestionFor(context: string | DifficultyClassifierContext): Record<string, unknown> {
  const options = normalizedOptions(context);
  if (!options.length) {
    return { type: "score", name: "complexity", instructions: SCORE_INSTRUCTIONS, levels: [...DIFFICULTY_RUBRIC] };
  }
  return {
    type: "choice",
    name: "complexity",
    instructions: CHOICE_INSTRUCTIONS,
    choices: [
      ...options.map(({ level, description }) => ({ value: `level_${level}`, description })),
      { value: "none", description: NONE_CHOICE_DESCRIPTION },
    ],
  };
}

function levelFromScoreAnswer(answer: RawDecisionAnswer): DifficultyClassification | null {
  const score = finiteNumber(answer.score);
  const confidence = finiteNumber(answer.confidence);
  if (score === undefined || confidence === undefined || confidence < 0 || confidence > 1) return null;
  let level = Math.min(DIFFICULTY_LEVELS, Math.max(1, Math.round(score) + 1));
  if (answer.probabilities && typeof answer.probabilities === "object" && !Array.isArray(answer.probabilities)) {
    const probs = answer.probabilities as Record<string, unknown>;
    let best = -1;
    for (let index = 0; index < DIFFICULTY_LEVELS; index += 1) {
      const probability = finiteNumber(probs[DIFFICULTY_RUBRIC[index]]) ?? finiteNumber(probs[String(index)]);
      if (probability !== undefined) {
        if (probability < 0 || probability > 1) return null;
        if (probability > best) {
          best = probability;
          level = index + 1;
        }
      }
    }
  }
  return { level, score: score + 1, confidence };
}

function choiceFromAnswer(answer: RawDecisionAnswer): DifficultyClassification | null {
  const confidence = finiteNumber(answer.confidence);
  if (typeof answer.choice !== "string" || confidence === undefined || confidence < 0 || confidence > 1) return null;
  if (answer.choice === "none") return { level: 1, score: 1, confidence, abstained: true };
  const match = /^level_(10|[1-9])$/.exec(answer.choice);
  if (!match) return null;
  const level = Number(match[1]);
  return { level, score: level, confidence };
}

function indexAnswersByName(body: unknown): Map<string, RawDecisionAnswer> | null {
  const answers = (body as { answers?: unknown } | null)?.answers;
  if (!Array.isArray(answers)) return null;
  const byName = new Map<string, RawDecisionAnswer>();
  for (const item of answers) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as RawDecisionAnswer;
    if (typeof record.name === "string") byName.set(record.name, record);
  }
  return byName;
}

async function postDecisions(
  payload: Record<string, unknown>,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  logRetries = false,
): Promise<{ response?: Response; error?: unknown }> {
  const endpoint = openAiDecisionsEndpoint();
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok || (response.status !== 429 && response.status < 500) || attempt === MAX_ATTEMPTS) {
        return { response };
      }
      if (logRetries) console.warn(`OpenAI Decisions attempt ${attempt} got HTTP ${response.status}; retrying`);
    } catch (error) {
      lastError = error;
      if (attempt === MAX_ATTEMPTS) return { error };
      if (logRetries) {
        const cause = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "unknown error";
        console.warn(`OpenAI Decisions attempt ${attempt} failed (${cause}); retrying`);
      }
    }
  }
  return { error: lastError };
}

/** Evaluates prompt difficulty through OpenAI Decisions (`POST /v1/decisions`).
    Returns null on any failure: missing key, network error, timeout, non-2xx status, or malformed answer. */
export async function classifyWithOpenAiDecisions(
  text: string,
  apiKey: string,
  context: string | DifficultyClassifierContext = "",
  fetchImpl: typeof fetch = fetch,
): Promise<DifficultyClassification | null> {
  if (!apiKey || !text.trim()) return null;
  const endpoint = openAiDecisionsEndpoint();
  const fail = (cause: string): null => {
    console.warn(`Difficulty classification failed (${endpoint}): ${cause}`);
    return null;
  };
  const payload = {
    model: OPENAI_DECISIONS_MODEL,
    input: text.slice(-STATE_CHARACTER_LIMIT),
    questions: [complexityQuestionFor(context)],
  };
  const { response, error } = await postDecisions(payload, apiKey, fetchImpl, REQUEST_TIMEOUT_MS, true);
  if (error) {
    const cause = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "unknown error";
    return fail(`request error: ${cause}`);
  }
  if (!response) return fail("no response");
  if (!response.ok) return fail(`HTTP ${response.status} ${(await response.text().catch(() => "")).slice(0, 200)}`);
  let body: unknown;
  try { body = await response.json(); } catch { return fail("response is not JSON"); }
  const answers = indexAnswersByName(body);
  if (!answers) return fail("response has no answers array");
  const answer = answers.get("complexity");
  if (!answer) return fail("response has no complexity answer");
  return answer.type === "choice" ? choiceFromAnswer(answer) : levelFromScoreAnswer(answer);
}

/** Evaluates multiple choice questions in one OpenAI Decisions request.
    Returns null unless every question has a valid in-catalog answer. */
export async function askOpenAiDecisionsChoices(
  state: string,
  questions: Record<string, SystemOneQuestion>,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, SystemOneChoice> | null> {
  const ids = Object.keys(questions);
  if (!apiKey || !state.trim() || state.length > STATE_CHARACTER_LIMIT || !ids.length
    || ids.some((id) => !Object.keys(questions[id].criteria).length)) return null;
  const payload = {
    model: OPENAI_DECISIONS_MODEL,
    input: state,
    questions: ids.map((id) => ({
      type: "choice",
      name: id,
      instructions: questions[id].instructions,
      choices: Object.entries(questions[id].criteria).map(([value, description]) => ({ value, description })),
    })),
  };
  const { response } = await postDecisions(payload, apiKey, fetchImpl, REQUEST_TIMEOUT_MS);
  if (!response?.ok) return null;
  let body: unknown;
  try { body = await response.json(); } catch { return null; }
  const answers = indexAnswersByName(body);
  if (!answers) return null;
  const result: Record<string, SystemOneChoice> = {};
  for (const id of ids) {
    const answer = answers.get(id);
    if (!answer || answer.type !== "choice" || typeof answer.choice !== "string"
      || !Object.hasOwn(questions[id].criteria, answer.choice)) return null;
    const confidence = finiteNumber(answer.confidence);
    if (confidence === undefined || confidence < 0 || confidence > 1) return null;
    result[id] = { choice: answer.choice, confidence };
  }
  return result;
}

function predicateProbability(answer: RawDecisionAnswer): number | undefined {
  const direct = finiteNumber(answer.probability);
  if (direct !== undefined) return direct;
  if (answer.answer && typeof answer.answer === "object" && !Array.isArray(answer.answer)) {
    return finiteNumber((answer.answer as { probability?: unknown }).probability);
  }
  return undefined;
}

/** Evaluates predicate questions in one OpenAI Decisions request.
    Throws on missing key, HTTP/network errors, or missing/invalid probabilities. */
export async function askOpenAiDecisionsPredicates(
  state: string,
  questions: Record<string, string>,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<Record<string, number>> {
  if (!apiKey) throw new Error("Missing OpenAI API key for OpenAI Decisions");
  const ids = Object.keys(questions);
  if (!ids.length) return {};
  const payload = {
    model: OPENAI_DECISIONS_MODEL,
    input: state.slice(-STATE_CHARACTER_LIMIT),
    questions: ids.map((name) => ({ type: "predicate", name, instructions: questions[name] })),
  };
  const { response, error } = await postDecisions(payload, apiKey, fetchImpl, timeoutMs);
  if (error) {
    throw error instanceof Error ? error : new Error("OpenAI Decisions predicate request failed");
  }
  if (!response) throw new Error("OpenAI Decisions returned no response");
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    throw new Error(`OpenAI Decisions HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  let body: unknown;
  try { body = await response.json(); } catch { throw new Error("OpenAI Decisions response is not valid JSON"); }
  const answers = indexAnswersByName(body);
  if (!answers) throw new Error("OpenAI Decisions response has no answers array");
  const result: Record<string, number> = {};
  for (const name of ids) {
    const answer = answers.get(name);
    if (!answer) throw new Error(`OpenAI Decisions response missing predicate answer for "${name}"`);
    const probability = predicateProbability(answer);
    if (probability === undefined || probability < 0 || probability > 1) {
      throw new Error(`OpenAI Decisions returned invalid probability for "${name}"`);
    }
    result[name] = probability;
  }
  return result;
}

export const openaiDecisionsClassifier: DifficultyClassifier = {
  id: "openai-decisions",
  label: "OpenAI Decisions (gpt-6-luna)",
  variableName: "OPENAI_API_KEY",
  classify: (text, apiKey, context) => classifyWithOpenAiDecisions(text, apiKey, context),
};
