// What an organization of OpenAI costs. Its bill has a day's use soon after it happened, so what was spent is taken from there.
// What it costs right now is worked out: the tokens of the last hour, each kind at the price it has on the organization's
// own bill, and everything else at its usual billed day. All of it is free to read.
import type { AccessResult } from "./access.js";
import { NO_REGION, type BilledRow, type ForecastDay } from "./billing.js";
import type { Check } from "./check.js";
import { adminKeyFrom, type CredentialSource } from "./credentials.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, HOUR_MS, monthStart } from "./days.js";
import { sum } from "./numbers.js";
import { openAiClient, type Asked, type OpenAiClient } from "./openai-client.js";
import { readKeys } from "./openai-keys.js";
import type { BilledUsage } from "./prices.js";
import { firstBilledDays, readBilled, readBilledTotals, replaceBilled, type MonitorState } from "./store.js";
import type { MeteredUsage } from "./usage.js";

/** The organization an admin key belongs to: its id, and what its people call it. */
export async function organizationBehind(openAi: OpenAiClient): Promise<{ id: string; arn: string }> {
  const { id, title, name } = await openAi.get<{ id: string; title: string | null; name: string | null }>("");
  return { id, arn: title ?? name ?? id };
}

/** Only some projects, where the board is about those. */
const ofProjects = (members: string[]): Asked => members.length ? { project_ids: members } : {};

/** Each model counts as a service of its own, so that one nobody used before is told like a new service. The date at the end of some names is only a version. */
const serviceOfModel = (model: string): string => `OpenAI ${model.replace(/-\d{4}-\d{2}-\d{2}$/, "")}`;
/** The kinds of tokens that have a price of their own, by what the bill calls them. */
const TOKENS: Record<string, string> = { input: "input tokens", output: "output tokens", input_cached: "cached input tokens", input_cache_write_30m: "input tokens cached for 30 minutes", input_cache_write_12h: "input tokens cached for 12 hours", total: "tokens" };

// ---- the bill ----

interface Cost { amount: { value: number }; line_item: string; project_id: string | null; model?: string | null; token_type?: string | null; quantity?: number | null; quantity_unit?: string | null }

/** A line of the bill as a service, and what of it was used: "gpt-6.3-astra, input_tokens" are input tokens of that model, and "web search" is a service without a model. */
function lineOf({ line_item: item, model, token_type: token }: Cost): { name: string; detail: string } {
  return model ? { name: serviceOfModel(model), detail: TOKENS[token ?? ""] ?? item.replace(`${model}, `, "") } : { name: `OpenAI ${item}`, detail: item };
}

const unitsOf = ({ quantity, quantity_unit: unit }: Cost): Pick<BilledRow, "quantity" | "unit"> => unit === "1000_tokens" ? { quantity: (quantity ?? 0) * 1000, unit: "tokens" } : { quantity: quantity ?? 0, unit: unit?.replaceAll("_", " ") ?? "" };

/** The bill in the ways the board breaks it down: by what was used, by region, which OpenAI has none of, and by project. */
function rowsOf(days: Array<{ at: number; results: Cost[] }>): Record<"usage" | "region" | "account", BilledRow[]> {
  const rows = { usage: new Map<string, BilledRow>(), region: new Map<string, BilledRow>(), account: new Map<string, BilledRow>() };
  const add = (dimension: keyof typeof rows, { day, name, detail, unblended, quantity, unit }: Omit<BilledRow, "dimension" | "amortized">): void => {
    const key = `${day}|${name}|${detail}`, known = rows[dimension].get(key), cost = (known?.unblended ?? 0) + unblended;
    rows[dimension].set(key, { dimension, day, name, detail, unblended: cost, amortized: cost, quantity: (known?.quantity ?? 0) + quantity, unit });
  };
  for (const { at, results } of days) for (const cost of results) {
    const { name, detail } = lineOf(cost), part = { day: dayOf(at), unblended: Number(cost.amount.value) };
    add("usage", { ...part, name, detail, ...unitsOf(cost) });
    // Tokens, images and hours of one service do not add up.
    add("region", { ...part, name: NO_REGION, detail: name, quantity: 0, unit: "" });
    add("account", { ...part, name: cost.project_id ?? "No project", detail: name, quantity: 0, unit: "" });
  }
  return { usage: [...rows.usage.values()], region: [...rows.region.values()], account: [...rows.account.values()] };
}

const WEEK = 7;

/** What each day to come costs, if it is like the last seven. OpenAI makes no forecast, and an hour says little about a day: models are used when people work. Without a whole day there is nothing to go by. */
function forecastByWeek({ db, id, now }: Pick<Check, "db" | "id" | "now">): ForecastDay[] {
  const today = dayOf(now), [first] = firstBilledDays(db, id, "usage").map(({ day }) => day).sort(), days = first ? daysBetween(first, today).slice(-WEEK) : [];
  if (!days.length) return [];
  const usd = sum(readBilledTotals(db, id, "usage", days[0], today).map((row) => row.unblended)) / days.length;
  return daysBetween(today, monthStart(today, 2)).map((day) => ({ day, usd, low: usd, high: usd }));
}

/** The most days OpenAI answers at once. */
const BILL_PAGE = 180;

/** Reads the bill from a day on, and with it what the projects are called. */
export async function readOpenAiBill({ db, id, settings: { members }, state, openAi, now }: Check, from: string): Promise<void> {
  const [days, projects] = await Promise.all([
    openAi.buckets<Cost>("/costs", { start_time: dayStart(from) / 1000, bucket_width: "1d", limit: BILL_PAGE, group_by: ["line_item", "project_id"], ...ofProjects(members) }),
    openAi.list<{ id: string; name: string }>("/projects", { include_archived: true }),
  ]);
  for (const [dimension, rows] of Object.entries(rowsOf(days))) {
    replaceBilled(db, id, dimension, from, addDays(dayOf(now), 1), rows);
    state.billedBy[dimension] ??= from;
  }
  for (const project of projects) state.accountNames[project.id] = project.name;
  Object.assign(state, { billedAt: now, fullReadOn: dayOf(now), forecast: forecastByWeek({ db, id, now }) });
}

// ---- what it costs now ----

interface Used { model: string; input_tokens: number; input_uncached_tokens?: number; input_cached_tokens?: number; input_cache_write_30m_tokens?: number | null; input_cache_write_12h_tokens?: number; output_tokens?: number }

/** The tokens by the kinds that have a price of their own. What was cached is among the input tokens, too. */
const kindsIn = (used: Used): Array<[kind: string, tokens: number]> => [["input", used.input_uncached_tokens ?? used.input_tokens - (used.input_cached_tokens ?? 0)], ["input_cached", used.input_cached_tokens ?? 0],
  ["input_cache_write_30m", used.input_cache_write_30m_tokens ?? 0], ["input_cache_write_12h", used.input_cache_write_12h_tokens ?? 0], ["output", used.output_tokens ?? 0]];

/** How many tokens of each kind every model used since a time. */
async function readTokens({ openAi, settings: { members } }: Check, from: number, bucket: { bucket_width: "1m" | "1d"; limit: number }): Promise<Array<{ service: string; kind: string; tokens: number }>> {
  const asked = { ...bucket, start_time: Math.floor(from / 60_000) * 60, group_by: ["model"], ...ofProjects(members) }, found = new Map<string, { service: string; kind: string; tokens: number }>();
  const answers = await Promise.all(["completions", "embeddings"].map((what) => openAi.buckets<Used>(`/usage/${what}`, asked)));
  for (const used of answers.flat().flatMap(({ results }) => results)) for (const [kind, tokens] of kindsIn(used)) {
    const service = serviceOfModel(used.model), key = `${service}|${kind}`;
    if (tokens) found.set(key, { service, kind, tokens: (found.get(key)?.tokens ?? 0) + tokens });
  }
  return [...found.values()];
}

/** How far back it is looked which models were used, and on how many days a price is taken from. */
const MODELS_DAYS = 30, PRICE_DAYS = 10;

/** What the tokens of the last hour cost, at the price they have on the bill. Those that the bill has no price of yet are told, and count nothing. */
export async function readOpenAiUsage(check: Check): Promise<MeteredUsage[]> {
  const { db, id, state, now } = check, today = dayOf(now), billed = readBilled(db, id, "usage", addDays(today, -PRICE_DAYS), addDays(today, 1));
  state.models ??= [...new Set((await readTokens(check, now - MODELS_DAYS * DAY_MS, { bucket_width: "1d", limit: MODELS_DAYS + 1 })).map(({ service }) => service))];
  const used = await readTokens(check, now - HOUR_MS, { bucket_width: "1m", limit: 1440 });
  const priceOf = (service: string, kind: string): number | null => {
    const lines = billed.filter((row) => row.name === service && row.quantity > 0), alike = lines.filter((row) => row.detail === TOKENS[kind]), known = alike.length ? alike : lines.filter((row) => row.detail === TOKENS.total);
    return known.length ? sum(known.map((row) => row.unblended)) / sum(known.map((row) => row.quantity)) : null;
  };
  const priced = used.map((item) => ({ ...item, price: priceOf(item.service, item.kind) })), unpriced = priced.filter(({ price }) => price === null).map(({ service, kind }) => `${service} (${TOKENS[kind]})`);
  state.sources.prices = { at: now, error: unpriced.length ? `The bill has no price yet of ${unpriced.join(", ")}, so what they cost right now is not counted.` : null };
  return priced.map(({ service, kind, tokens, price }) => ({ driver: `${service}|${kind}`, what: `${service}: ${TOKENS[kind]}`, region: NO_REGION, hourly: tokens * (price ?? 0), source: "billed", shares: { [service]: 1 } }));
}

const TOKEN_WORDS = new Set(Object.values(TOKENS));
/** Whether what a line of the bill is for shows in the tokens of the last hour. Models for speech and pictures are billed by tokens too, but OpenAI does not tell those by the minute. */
export const isMetered = ({ models = [] }: MonitorState, { service, usage, quantity }: BilledUsage): boolean => TOKEN_WORDS.has(usage) && quantity > 0 && models.includes(service);

// ---- a test of the key ----

/** Asks for a little of everything a check reads. Throws when the key is not accepted at all. */
export async function testOpenAiAccess(credentials: CredentialSource): Promise<AccessResult> {
  const openAi = openAiClient(() => adminKeyFrom(credentials)), account = await organizationBehind(openAi), since = { start_time: dayStart(dayOf(Date.now())) / 1000, limit: 1 };
  const tries: Array<[keyof AccessResult["sources"], Promise<unknown>]> = [["billing", openAi.get("/costs", since)], ["usage", openAi.get("/usage/completions", since)], ["security", readKeys(openAi, [])], ["activity", openAi.get("/audit_logs", { limit: 1 })]];
  const results = await Promise.all(tries.map(async ([source, answer]) => [source, await answer.then(() => null, (error: Error) => error.message)] as const));
  return { account, region: "", sources: Object.fromEntries(results) as AccessResult["sources"] };
}
