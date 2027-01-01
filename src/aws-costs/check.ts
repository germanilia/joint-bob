// One check of an account: reads everything this feature shows and keeps it. The parts are independent, so credentials
// that may not read one of them still get the rest, and the page says what was refused and why. After something was done in
// an AWS account only the lists it can have changed are read again, which takes a second. What an organization of OpenAI is
// asked for is another matter (openai.ts), and what is made of the answers is the same.
import type { DatabaseSync } from "node:sqlite";
import { mapWithConcurrency } from "../concurrency.js";
import { isSecretAccountAllowedForProject, isSecretAccountMeantForProject } from "../secrets.js";
import { callerIdentity } from "./access.js";
import { awsClient, type AwsClient } from "./aws-client.js";
import { continueDaily, dailyAnomalies, fromAws, LIVE_WEEK_MS, liveAnomalies, mergeAnomalies, newRegions, type Anomaly } from "./anomalies.js";
import { readTokenPrices } from "./bedrock.js";
import { readAwsAnomalies, readAwsForecast, readBilledCosts, type BilledRow, type BillingScope } from "./billing.js";
import { rowsOf, spentBetween, spentSince } from "./calculated.js";
import { billEvery, isAbout, SERVICE_NAMES, serviceOf, type AccountSettings, type Service } from "./config.js";
import { assumedSamples } from "./costs.js";
import { adminKeyFrom, baseOf, credentialsFrom } from "./credentials.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, firstOfMonth, HOUR_MS, monthOf, monthStart, settledThrough } from "./days.js";
import { byRegion, COLLECTORS, enabledRegions, everythingIn, readInventory, type Inventory, type InventoryFailure, type Listing, type Meter, type RegionFailure, type Resource } from "./inventory.js";
import { readHealth } from "./health.js";
import { liveRate, priceResources, resourceChanges, type LiveRate, type PricedResource, type ResourceChange } from "./live.js";
import { sum } from "./numbers.js";
import { isMetered, organizationBehind, readOpenAiBill, readOpenAiUsage } from "./openai.js";
import { openAiClient, type OpenAiClient } from "./openai-client.js";
import { billedUsage, priceKey, publicPrice, type BilledUsage } from "./prices.js";
import { matchesEvent } from "./rules.js";
import { daysWithout, isScaled, readLimits, scalingGroups, type Limits } from "./scaling.js";
import { knownDays } from "./snapshot.js";
import { addCalculated, forgetHistory, getBoard, getMonitor, monitorsOf, NO_LIMIT, putEntry, readBilled, readEntries, readEntry, readLive, readPrice, readPrices, readSamples, replaceBilled, saveLive, savePrice, saveSample, saveState, severalAccounts, tidyHistory, type Monitor, type MonitorState, type Source } from "./store.js";
import { CHANGES_MADE, costEvents, eventBehind, readTrail, type TrailEvent, type TrailRecord } from "./trail.js";
import { calibrateUnits, driversIn, readMeteredUsage, typicalCost, WORTH_FOLLOWING_USD, type MeteredUsage, type TokenPriceOf, type UnitCost } from "./usage.js";

const HOME_REGION = "us-east-1";
/** The settled days a price, a unit cost and a usual day are taken from: the last three and the week before them. */
const RATE_DAYS = 10;
/** After this long without a reading, the last one says little about the time since. */
const GAP_MS = 3 * HOUR_MS;
/** CloudWatch charges for every metric, so where hundreds of tables or load balancers are followed, usage is read less often than the person wants it: three seconds for each metric are at most $9 a month. */
const USAGE_MS_PER_METRIC = 3000;
/** The hourly look at everything else has such a limit too, at a quarter of that price. */
export const PROBE_MS_PER_METRIC = 12_000;

/** An account is asked with one of the two clients, depending on its service. */
export interface Check { db: DatabaseSync; id: string; projectId: string; settings: AccountSettings; state: MonitorState; aws: AwsClient; openAi: OpenAiClient; now: number }
export const checkOf = (db: DatabaseSync, { id, projectId, settings, state }: Monitor, now: number): Check => ({ db, id, projectId, settings, state, aws: awsClient(() => credentialsFrom(settings.credentials)), openAi: openAiClient(() => adminKeyFrom(settings.credentials)), now });

/** Where something was just done: a service, as CloudTrail calls it, in a region. */
export interface Place { region: string; source: string }

export interface Reading {
  live: LiveRate; changes: ResourceChange[]; events: TrailEvent[]; anomalies: Anomaly[]; /** Anomalies that were not known before this check. */ found: Anomaly[];
  /** The regions that were read now. */
  regions: string[];
}

/** Runs one part of a check and records how it went. Its failure is shown, and the other parts go on. */
export async function part<T>({ state, now }: Check, source: Source, work: () => Promise<T>): Promise<T | undefined> {
  try {
    const value = await work();
    state.sources[source] = { at: now, error: null };
    return value;
  } catch (error) {
    state.sources[source] = { at: now, error: (error as Error).message };
    return undefined;
  }
}

export const notRead = (failures: RegionFailure[]): string | null => failures.length ? `${failures.length === 1 ? "One region" : `${failures.length} regions`} could not be read. ${failures[0].region}: ${failures[0].error}` : null;

/** Reads a source region by region. One that is refused or does not answer is told about until it is read again, and the others count. */
async function acrossRegions<T>({ state, now }: Check, source: "usage" | "activity", regions: string[], read: (region: string) => Promise<T[]>): Promise<T[]> {
  const failures = state.unread[source].filter((failure) => !regions.includes(failure.region));
  const found = await mapWithConcurrency(regions, 20, async (region) => {
    try { return await read(region); }
    catch (error) { failures.push({ region, error: (error as Error).message }); return []; }
  });
  state.unread[source] = byRegion(failures);
  state.sources[source] = { at: now, error: notRead(failures) };
  return found.flat();
}

/** Without the regions the company's organization keeps closed. */
export const open = ({ closed }: MonitorState, regions: string[]): string[] => regions.filter((region) => !closed.regions.includes(region));

export function countPaid({ state, now }: Check, costExplorer: number, metrics = 0): void {
  const month = monthOf(dayOf(now));
  if (state.paid.month !== month) state.paid = { month, costExplorer: 0, metrics: 0 };
  state.paid.costExplorer += costExplorer;
  state.paid.metrics += metrics;
}

const billingScope = ({ settings: { costBasis, includeCredits, tag, members }, state }: Check): BillingScope => ({ costBasis, includeCredits, tag, accounts: members, without: state.billedWithout ?? [] });
const scoped = (settings: AccountSettings): boolean => settings.tag !== null || settings.members.length > 0;
/** Whether the account the credentials belong to is among those followed. When it is not, there is nothing to list, and every cost comes from the bill. */
const ownInScope = ({ settings, state }: Pick<Check, "settings" | "state">): boolean => !settings.members.length || settings.members.includes(state.account!.id);

export const othersOnBoard = ({ db, id, projectId }: Pick<Check, "db" | "id" | "projectId">): Monitor[] => monitorsOf(db, getBoard(db, projectId)!).filter((other) => other.id !== id);
/** The accounts of this organization that are on the board themselves. Their costs are theirs. */
const countedElsewhere = (check: Check): string[] => othersOnBoard(check).map((other) => other.state.account?.id ?? "").filter((account) => check.state.accountNames[account] !== undefined);

/** The last days whose bill is complete. */
function rateDays(state: MonitorState): string[] {
  const last = settledThrough(state.billedAt!);
  return daysBetween(addDays(last, 1 - RATE_DAYS), addDays(last, 1));
}

const minus = (row: BilledRow): BilledRow => ({ ...row, unblended: -row.unblended, amortized: -row.amortized, quantity: -row.quantity });

/** What the usage types cost in those days: in all that is followed, in this account alone, and in an organization's other accounts. */
function recentUsage({ db, id, settings, state }: Check): { all: BilledUsage[]; own: BilledUsage[]; elsewhere: BilledUsage[] } {
  if (!state.billedAt) return { all: [], own: [], elsewhere: [] };
  const days = rateDays(state), usage = (rows: BilledRow[]) => billedUsage(rows, settings.costBasis, days);
  const read = (dimension: string) => readBilled(db, id, dimension, days[0], addDays(days[days.length - 1], 1));
  const rows = read("usage"), all = usage(rows);
  if (!ownInScope({ settings, state })) return { all, own: [], elsewhere: all };
  if (!severalAccounts(state)) return { all, own: all, elsewhere: [] };
  const own = read("own");
  return { all, own: usage(own), elsewhere: usage([...rows, ...own.map(minus)]) };
}

/** From which day a bill that is already known is read again: the start of the month once a day, the last days in between, and always what was not complete last time. AWS still corrects a month during the first week after it. */
function rereadFrom(state: MonitorState, today: string): string {
  const usual = state.fullReadOn === today ? addDays(today, -4) : monthStart(today, Number(today.slice(8)) <= 7 ? -1 : 0), incomplete = addDays(settledThrough(state.billedAt!), 1);
  return incomplete < usual ? incomplete : usual;
}

async function readBill(check: Check): Promise<void> {
  const { db, id, settings, state, aws, now } = check, today = dayOf(now), to = addDays(today, 1), without = countedElsewhere(check);
  // Every day is another one without an account that is on the board itself by now, or with one that is not any more.
  if (without.join() !== (state.billedWithout ?? []).join()) Object.assign(state, { billedWithout: without, billedAt: undefined, billedBy: {}, fullReadOn: undefined });
  const scope = billingScope(check);
  const tags = settings.breakdownTags.map((tag) => `tag:${tag}`);
  for (const dimension of Object.keys(state.billedBy)) if (dimension.startsWith("tag:") && !tags.includes(dimension)) delete state.billedBy[dimension];
  const read = async (dimension: string, group = dimension, readScope = scope): Promise<void> => {
    const from = state.billedBy[dimension] && state.billedAt ? rereadFrom(state, today) : monthStart(today, -3);
    const { rows, accountNames, requests } = await readBilledCosts(aws, readScope, group, from, to);
    countPaid(check, requests);
    replaceBilled(db, id, dimension, from, to, rows);
    state.billedBy[dimension] ??= from;
    if (dimension === "account") for (const { name } of rows) state.accountNames[name] = accountNames[name] ?? state.accountNames[name] ?? "";
  };
  // With a single account this only tells when it is joined by others, for which once a day is enough.
  if (severalAccounts(state) || state.fullReadOn !== today) await read("account");
  for (const dimension of ["usage", "region", ...tags]) await read(dimension);
  // Only this account's resources can be listed, so in an organization its own bill is needed to tell the two apart.
  if (severalAccounts(state) && ownInScope(check)) await read("own", "usage", { ...scope, accounts: [state.account!.id] });
  state.billedAt = now;
  state.fullReadOn = today;
}

/** Reads the bill. Answers whether that worked. */
async function billRead(check: Check, read: () => Promise<void>): Promise<boolean> {
  const { state } = check;
  await part(check, "billing", read);
  if (state.sources.billing!.error) state.billingFailures = (state.billingFailures ?? 0) + 1; else delete state.billingFailures;
  return !state.billingFailures;
}

/** The bill, and what is derived from it: AWS's forecast, AWS's anomalies and what a unit of usage cost. */
async function refreshBilling(check: Check): Promise<Anomaly[]> {
  const { settings, state, aws, now } = check, today = dayOf(now);
  if (!await billRead(check, () => readBill(check))) return [];
  const scope = billingScope(check);
  // Until there is a new forecast, the last one says more than the current rate.
  await part(check, "forecast", async () => {
    countPaid(check, 1);
    state.forecast = await readAwsForecast(aws, scope, today, monthStart(today, 2));
  });
  // AWS looks for anomalies in the whole account, so they say nothing about a part of it.
  const anomalies = scoped(settings) ? undefined : await part(check, "detector", async () => {
    countPaid(check, 1);
    return readAwsAnomalies(aws, addDays(today, -30), today);
  });
  await refreshUnitCosts(check);
  return (anomalies ?? []).map((item) => fromAws(item, today));
}

/** What a unit of usage cost in the last days. Where that cannot be read, what was known before stays. */
async function refreshUnitCosts(check: Check): Promise<void> {
  const { state, aws } = check, { own } = recentUsage(check), days = rateDays(state), before = state.unitCosts;
  const calibrated = await acrossRegions(check, "usage", open(state, [...new Set([HOME_REGION, ...own.map((line) => line.region)])]), async (region) => {
    const { costs, metrics } = await calibrateUnits(aws, region, own, days);
    countPaid(check, 0, metrics);
    return costs;
  });
  const among = (costs: UnitCost[], { driver, region }: UnitCost) => costs.find((item) => item.driver === driver && item.region === region), unread = state.unread.usage.map((failure) => failure.region);
  state.unitCosts = [...calibrated.map((cost) => ({ ...cost, followed: cost.followed || Boolean(among(before, cost)?.followed) })),
    ...before.filter((cost) => !among(calibrated, cost) && (cost.source === "typical" || unread.includes(cost.region)))];
}

interface Regions { /** Read now. */ read: string[]; /** Read now or within the last hour. */ known: string[]; every: boolean }

/** The regions to list now. Reading only those in use, and where something was just done, keeps a check quick; once an hour `every` region is looked at, so that whatever else runs is found. */
async function chooseRegions(check: Check, billed: BilledUsage[], previous: LiveRate | null): Promise<Regions> {
  const { db, id, settings: { regions }, state, aws, now } = check;
  if (!ownInScope(check)) return { read: [], known: [], every: false };
  if (now - state.closed.at >= DAY_MS) state.closed = { at: now, regions: [] };
  if (regions.mode === "chosen") return { read: regions.chosen, known: regions.chosen, every: true };
  const moved = readEntries<TrailEvent>(db, id, "event", { since: now - HOUR_MS, limit: NO_LIMIT });
  const active = [...new Set([HOME_REGION, ...billed.filter((line) => line.usd > 0).map((line) => line.region), ...[...(previous?.resources ?? []), ...moved].map((item) => item.region)])];
  if (regions.mode === "active" && state.sweptAt && now - state.sweptAt < HOUR_MS) return { read: active, known: [...new Set([...active, ...state.sweptRegions])], every: false };
  state.sweptAt = now;
  try {
    state.sweptRegions = await enabledRegions(aws);
    state.sweepError = null;
    return { read: state.sweptRegions, known: state.sweptRegions, every: true };
  } catch (error) {
    state.sweptRegions = [];
    state.sweepError = (error as Error).message;
    return { read: active, known: active, every: true };
  }
}

/** Prices from the price list, kept for a month; a spot price for an hour. */
export function publicPrices({ db, state, aws, now }: Check): (region: string, meter: Meter) => Promise<number | null> {
  const asked = new Map<string, Promise<number | null>>();
  if (state.sources.prices?.at !== now) state.sources.prices = { at: now, error: null };
  return (region, meter) => {
    const key = priceKey(region, meter), kept = readPrice(db, key), keep = meter.offer === "spot" ? HOUR_MS : kept?.usd === null ? DAY_MS : 30 * DAY_MS;
    if (kept && now - kept.readAt < keep) return Promise.resolve(kept.usd);
    const price = asked.get(key) ?? publicPrice(aws, region, meter).then(
      (found) => { savePrice(db, key, found, now); return found; },
      (error: Error) => { state.sources.prices = { at: now, error: error.message }; return kept?.usd ?? null; });
    asked.set(key, price);
    return price;
  };
}

const MONTH_MS = 30 * DAY_MS;

/** The token prices of a region, kept for a month. */
function tokenPrices({ db, aws, now, state }: Check): TokenPriceOf {
  return async (region) => {
    const key = `bedrock|${region}|`, kept = readPrices(db, key, now - MONTH_MS);
    if (Object.keys(kept).length) return kept;
    try {
      const prices = await readTokenPrices(aws, region);
      for (const [name, usd] of Object.entries(prices)) savePrice(db, key + name, usd, now);
      return prices;
    } catch (error) { state.sources.prices = { at: now, error: (error as Error).message }; return {}; }
  };
}

/** Whether what CloudWatch was asked for is read again: after `least`, or later when it took many metrics. */
export const due = (last: { at: number; metrics: number } | undefined, now: number, least: number, perMetric: number): boolean => !last || now - last.at >= Math.max(least, last.metrics * perMetric);

/** What to ask CloudWatch about in a region: what is followed, and in a look at everything also the cheap services and, at a typical price, those that are not on the bill. */
function unitsToRead({ settings, state }: Check, region: string, everything: boolean): UnitCost[] {
  const here = state.unitCosts.filter((cost) => cost.region === region), wanted = driversIn(region).filter((driver) => everything || driver.always || here.some((cost) => cost.driver === driver.id && cost.followed));
  // What the account uses says nothing about a part of it, unless the bill does.
  return wanted.flatMap((driver) => here.find((cost) => cost.driver === driver.id) ?? (scoped(settings) ? [] : [typicalCost(driver, region)]));
}

/** What the services billed by use cost now. With every region, once an hour, everything is looked at; what can cost a lot at once always is, wherever it is used. */
async function readUsage(check: Check, { known: regions, every }: Regions, previous: LiveRate | null): Promise<MeteredUsage[]> {
  const { state, settings, aws, now } = check, probe = every && due(state.probed, now, HOUR_MS, PROBE_MS_PER_METRIC);
  if (previous && !probe && !due(state.usageRead, now, settings.usageMinutes * 60_000, USAGE_MS_PER_METRIC)) return previous.usage;
  const wanted = new Map(regions.map((region) => [region, unitsToRead(check, region, probe)]));
  let asked = 0;
  const usage = await acrossRegions(check, "usage", regions.filter((region) => wanted.get(region)!.length), async (region) => {
    const costs = wanted.get(region)!, { usage: read, metrics } = await readMeteredUsage(aws, region, costs, now, tokenPrices(check)), costOf = ({ driver }: MeteredUsage): UnitCost => costs.find((cost) => cost.driver === driver)!;
    countPaid(check, 0, metrics);
    asked += metrics;
    // Between two looks at everything, what began to cost something is followed from then on.
    for (const cost of costs) cost.followed = Math.max(cost.billedHourly, sum(read.filter((item) => costOf(item) === cost).map((item) => item.hourly))) >= WORTH_FOLLOWING_USD || cost.followed && !probe;
    state.unitCosts.push(...costs.filter((cost) => cost.followed && !state.unitCosts.includes(cost)));
    // A bill has what is cheap at its usual day. Without one, what was measured is all there is.
    return read.filter((item) => costOf(item).followed || item.hourly > 0 && !settings.bill.enabled);
  });
  const isRead = ({ driver, region }: MeteredUsage): boolean => wanted.get(region)?.some((cost) => cost.driver === driver) === true && !state.unread.usage.some((failure) => failure.region === region);
  if (!settings.bill.enabled) usage.push(...(previous?.usage ?? []).filter((item) => regions.includes(item.region) && !isRead(item)));
  // What was not paid for can be asked again with the next check.
  if (!asked) return usage;
  if (probe) state.probed = { at: now, metrics: asked };
  // A look at everything does not tell how many metrics the next reading takes.
  state.usageRead = { at: now, metrics: probe ? state.usageRead?.metrics ?? 0 : asked };
  return usage;
}

const labelOf = (kind: string): string => COLLECTORS.find(({ id }) => id === kind)!.label;

/** What to say about the lists that could not be read. A closed region is worth a word where it matters: chosen by hand, with something on the bill, or when no other is left. */
function listProblem({ settings: { regions }, state }: Check, billed: BilledUsage[], known: string[], failures: InventoryFailure[]): string | null {
  const wanted = regions.mode === "chosen" ? regions.chosen : billed.filter((line) => line.usd > 0).map((line) => line.region), first = failures[0];
  const closed = state.closed.regions.filter((region) => !known.length || wanted.includes(region));
  return [
    ...(state.sweepError ? [`The account's regions could not be listed: ${state.sweepError}`] : []),
    ...(closed.length ? [`Your organization keeps ${closed.join(", ")} closed with a service control policy, so what runs there cannot be listed. What is billed there counts at its usual day.`] : []),
    ...(first ? [`${failures.length === 1 ? "One list" : `${failures.length} lists`} could not be read (${[...new Set(failures.map(({ kind }) => labelOf(kind)))].join(", ")}), so something that runs there can be missing. ${first.region}: ${first.error}`] : []),
  ].join(" ") || null;
}

/** The limits of what scales by itself, where something does. */
async function limitsNow({ aws, state, now }: Check, resources: PricedResource[], previous: LiveRate | null): Promise<Map<string, Limits>> {
  const groups = [...resources.flatMap(({ region, group }) => group ? [{ region, kind: group.kind }] : []), ...previous?.groups ?? []];
  if (!groups.length) { delete state.sources.scaling; return new Map(); }
  const { limits, failures } = await readLimits(aws, groups);
  state.sources.scaling = { at: now, error: notRead(byRegion(failures)) };
  return limits;
}

/** Lists what runs, meters what is used, and puts a price on both. */
async function readLiveRate(check: Check, previous: LiveRate | null): Promise<{ live: LiveRate; regions: string[] }> {
  const { settings, state, aws, now } = check, { own, elsewhere } = recentUsage(check);
  const chosen = await chooseRegions(check, own, previous), inventory = await readInventory(aws, everythingIn(open(state, chosen.read)), settings.tag, previous?.resources);
  state.closed.regions.push(...inventory.closed);
  const read = open(state, chosen.read), known = open(state, chosen.known);
  for (const source of ["usage", "activity"] as const) state.unread[source] = state.unread[source].filter((failure) => known.includes(failure.region));
  const failures = byRegion([...(previous?.failures ?? []).filter((failure) => known.includes(failure.region) && !read.includes(failure.region)), ...inventory.failures]);
  state.sources.resources = { at: now, error: listProblem(check, own, known, failures) };
  const usage = await readUsage(check, { ...chosen, known }, previous), resources = [...await priceResources(inventory.resources, own, publicPrices(check)), ...unreadBefore(check, inventory, previous)];
  return { live: liveRate({ at: now, ...scalingGroups(resources, previous, now, await limitsNow(check, resources, previous)), regions: known, failures, usage, billed: own, elsewhere }), regions: read };
}

/** What a list that cannot be read now had before. A bill still has it; without one it would seem to cost nothing. */
const unreadBefore = ({ settings }: Check, { failures }: Inventory, previous: LiveRate | null): PricedResource[] =>
  settings.bill.enabled ? [] : (previous?.resources ?? []).filter((resource) => failures.some(({ kind, region }) => kind === resource.kind && region === resource.region));

/** What an organization of OpenAI costs now. When it cannot be read how much is used, all of it counts at its usual billed day. */
async function readOpenAiRate(check: Check): Promise<{ live: LiveRate; regions: string[] }> {
  const { state, now } = check, { all } = recentUsage(check), usage = await part(check, "usage", () => readOpenAiUsage(check));
  return { live: liveRate({ at: now, resources: [], regions: [], failures: [], usage: usage ?? [], billed: all.filter((line) => !usage || !isMetered(state, line)), elsewhere: [] }), regions: [] };
}

/** What a check asks for, by the service: whose account it is, the bill with the anomalies the service itself found in it, and what everything costs now, with the regions that were read for that. */
const READERS: Record<Service, {
  identify(check: Check): Promise<{ id: string; arn: string }>;
  bill(check: Check): Promise<Anomaly[]>;
  rate(check: Check, previous: LiveRate | null): Promise<{ live: LiveRate; regions: string[] }>;
}> = {
  aws: { identify: ({ aws }) => callerIdentity(aws), bill: refreshBilling, rate: readLiveRate },
  openai: {
    identify: ({ openAi }) => organizationBehind(openAi), rate: readOpenAiRate,
    async bill(check) {
      const { state, now } = check, today = dayOf(now);
      await billRead(check, () => readOpenAiBill(check, state.billedAt ? rereadFrom(state, today) : monthStart(today, -3)));
      return [];
    },
  },
};

/** The lists that can be different after something was done at some places. */
const listsAt = (places: Place[], { regions }: LiveRate): Listing[] => regions.flatMap((region) =>
  COLLECTORS.filter(({ changedBy }) => places.some((place) => place.region === region && changedBy.includes(place.source))).map((collector) => ({ region, collector })));

/** Reads some lists again, and takes the rest from the last reading. */
async function readLists(check: Check, lists: Listing[], previous: LiveRate): Promise<LiveRate> {
  const { settings, aws, now } = check, { own, elsewhere } = recentUsage(check);
  const inventory = await readInventory(aws, lists, settings.tag, previous.resources), isRead = ({ kind, region }: { kind: string; region: string }): boolean => lists.some((list) => list.region === region && list.collector.id === kind);
  const resources = [...previous.resources.filter((resource) => !isRead(resource)), ...await priceResources(inventory.resources, own, publicPrices(check)), ...unreadBefore(check, inventory, previous)];
  return liveRate({ at: now, ...scalingGroups(resources, previous, now), regions: previous.regions, failures: byRegion([...previous.failures.filter((failure) => !isRead(failure)), ...inventory.failures]), usage: previous.usage, billed: own, elsewhere });
}

/** The events to keep: what moves the bill, and what a person wants to be told about, whatever service it is in. */
export function wantedEvents({ id, settings }: Pick<Monitor, "id" | "settings">, records: TrailRecord[]): TrailEvent[] {
  const costly = new Set(costEvents(records)), asked = settings.rules.flatMap((rule) => rule.enabled && isAbout(rule, id) && rule.condition.kind === "event" ? [rule.condition] : []);
  return records.filter(({ event, error }) => costly.has(event) || !error && asked.some((condition) => matchesEvent(condition, event))).map(({ event }) => event);
}

/** Keeps the events that were not known yet, and answers them. `resources` are those that run, or did a moment ago. */
export function keepEvents(db: DatabaseSync, { id, settings }: Pick<Monitor, "id" | "settings">, events: TrailEvent[], resources: Array<Pick<Resource, "id" | "name" | "group">>): TrailEvent[] {
  // With a tag, only what was done to the project's own resources is its business.
  const names = new Set(resources.flatMap((resource) => [resource.id, resource.name])), concerns = (event: TrailEvent): boolean => !settings.tag || event.resources.some((name) => names.has(name));
  // Whoever takes a machine away names only that, and not its group.
  const groups = new Map(resources.flatMap((resource) => resource.group ? [[resource.id, resource.group.id]] : [])), groupOf = ({ name, group, resources: named }: TrailEvent): string | undefined => group ?? (name === "TerminateInstances" ? named.map((one) => groups.get(one)).find(Boolean) : undefined);
  return events.flatMap((event) => {
    if (readEntry(db, id, "event", event.id) || !concerns(event)) return [];
    const group = groupOf(event), kept = group ? { ...event, group } : event;
    putEntry(db, id, "event", event.id, event.at, kept);
    return [kept];
  });
}

/** The changes people and services made, unless the watch reads them (watch.ts): CloudTrail answers only twice a second. And which of them is behind what started and stopped. */
async function readActivity(check: Check, regions: string[], changes: ResourceChange[], live: LiveRate, previous: LiveRate | null): Promise<TrailEvent[]> {
  const { db, id, settings, state, aws, now } = check;
  if (settings.security.enabled) { delete state.sources.activity; state.unread.activity = []; }
  const read = settings.security.enabled ? [] : await acrossRegions(check, "activity", regions, async (region) => {
    const { records, position } = await readTrail(aws, region, CHANGES_MADE, state.trail[region], now);
    state.trail[region] = position;
    return wantedEvents(check, records);
  });
  const events = keepEvents(db, check, read, [...live.resources, ...(previous?.resources ?? [])]);
  const recent = readEntries<TrailEvent>(db, id, "event", { since: now - 3 * HOUR_MS });
  for (const change of [...changes, ...readEntries<ResourceChange>(db, id, "change", { since: now - 2 * HOUR_MS }).filter((item) => !item.actor)]) {
    const event = eventBehind(change, recent);
    if (event) { change.actor = event.actor; change.event = event.name; }
    putEntry(db, id, "change", change.id, change.at, change);
  }
  return events;
}

/** What each service costs on a usual day by the bill; null without one. */
function usualDays(check: Check): Record<string, number> | null {
  if (!check.state.billedAt) return null;
  const usual: Record<string, number> = {};
  for (const line of recentUsage(check).all) usual[line.service] = (usual[line.service] ?? 0) + line.usualDay;
  return usual;
}

/** Fills the hours nobody read since the last bill with what is known about them, until their own bill is complete. */
function fillGap(check: Check, live: LiveRate, previous: LiveRate | null): void {
  const { db, id, state, now } = check;
  if (!state.billedAt) return;
  const unbilled = dayStart(addDays(settledThrough(state.billedAt), 1)), from = previous ? Math.max(unbilled, previous.at + HOUR_MS) : unbilled;
  if (now - from < GAP_MS) return;
  for (const sample of assumedSamples(from, usualDays(check)!, previous, live)) saveSample(db, id, sample, { assumed: true });
}

/** Without a bill, what everything has cost is added up here (calculated.ts). */
async function addUp(check: Check, live: LiveRate, previous: LiveRate | null): Promise<void> {
  const { db, id, settings, state, aws, now } = check;
  if (state.calculatedFrom && previous) { addCalculated(db, id, rowsOf(spentBetween(previous, live))); return; }
  // What the account used says nothing about a part of it.
  const from = firstOfMonth(dayOf(now)), { spent, metrics, failures } = await spentSince(aws, dayStart(from), scoped(settings) ? { ...live, regions: [] } : live, publicPrices(check), tokenPrices(check));
  countPaid(check, 0, metrics);
  addCalculated(db, id, rowsOf(spent));
  if (failures.length) state.sources.usage = { at: now, error: notRead(byRegion(failures)) };
  state.calculatedFrom = from;
}

function findAnomalies(check: Check, live: LiveRate, reported: Anomaly[], billedNow: boolean): { all: Anomaly[]; found: Anomaly[] } {
  const byPeaks = check.settings.service === "openai";
  const { db, id, settings, state, now } = check, known = readEntries<Anomaly>(db, id, "anomaly", { since: now - 60 * DAY_MS, limit: NO_LIMIT });
  const changes = readEntries<ResourceChange>(db, id, "change", { since: now - 45 * DAY_MS, limit: 5000 }), limits = settings.anomalies, basis = settings.costBasis;
  const current = liveAnomalies(live, readSamples(db, id, now - LIVE_WEEK_MS), byPeaks ? null : usualDays(check), known.filter((item) => item.source === "live" && item.to === null), changes, limits, byPeaks);
  const daily: Anomaly[] = [];
  if (billedNow) {
    const days = knownDays(db, { id, settings, state }, now), read = (dimension: string) => readBilled(db, id, dimension, days[0].day, addDays(dayOf(now), 1)), rows = read("usage"), groups = live.groups ?? [], scaled = rows.filter((row) => isScaled(row, groups));
    daily.push(...continueDaily(known, [...dailyAnomalies({ days: daysWithout(days, scaled, basis), rows: rows.filter((row) => !isScaled(row, groups)), basis, changes, limits, scaling: scaled.map(({ name }) => name) }), ...newRegions(read("region"), basis, days.filter((day) => day.state === "billed").map((day) => day.day), limits)], now));
  }
  const before = new Map(known.map((item) => [item.id, JSON.stringify(item)])), all = mergeAnomalies(known, [...current, ...daily, ...reported]);
  for (const item of all) if (before.get(item.id) !== JSON.stringify(item)) putEntry(db, id, "anomaly", item.id, item.from, item);
  return { all, found: all.filter((item) => !before.has(item.id)) };
}

/** An account in Secrets can be taken away from a project after its costs were set up. Where nobody of this machine set them up, it has to be meant for the project. */
export function assertAvailable({ projectId, ownerAccountId }: Pick<Monitor, "projectId" | "ownerAccountId">, { service, credentials }: Pick<AccountSettings, "service" | "credentials">): void {
  const source = baseOf(credentials), isAvailable = ownerAccountId === null ? isSecretAccountMeantForProject : isSecretAccountAllowedForProject;
  if (source.kind === "account" && !isAvailable(source.accountId, projectId)) throw new Error(`The ${SERVICE_NAMES[serviceOf({ service })]} account in Secrets is not available to this project any more`);
}

/** Who the credentials belong to. Costs of another account must not be mixed into what was kept so far, and those of an account that is on the board already are not counted twice. */
async function identify(check: Check): Promise<void> {
  const { db, id, settings } = check, account = await READERS[serviceOf(settings)].identify(check), same = othersOnBoard(check).find((other) => other.state.account?.id === account.id);
  if (same) throw new Error(`These credentials belong to ${settings.service ? `the organization ${account.arn}` : `AWS account ${account.id}`}, which is on this board already as "${same.settings.name}". So that nothing counts twice, it is not read here.`);
  if (check.state.account && check.state.account.id !== account.id) {
    forgetHistory(db, id, check.now);
    check.state = getMonitor(db, id)!.state;
  }
  check.state.account = account;
  // Another account of the board may be asking the same right now.
  saveState(db, id, check.state);
}

/** Whether the bill is read again. Each request to Cost Explorer costs money, so one that fails is asked again after an hour, then after two, four and more. */
function billingDue(check: Check): boolean {
  const { state, settings, now } = check, every = billEvery(settings);
  if (state.billingFailures) return now - state.sources.billing!.at >= Math.min(2 ** (state.billingFailures - 1) * HOUR_MS, every);
  return !state.billedAt || now - state.billedAt >= every || countedElsewhere(check).join() !== (state.billedWithout ?? []).join();
}

/** A check that somebody asks for looks at every region, also those that were found closed, and at every service. */
function lookEverywhere({ state, now }: Check): void {
  delete state.sweptAt;
  delete state.probed;
  state.closed = { at: now, regions: [] };
}

/** Compares a reading with the one before it, and keeps what it shows. */
async function keepReading(check: Check, live: LiveRate, previous: LiveRate | null, regions: string[], reported: Anomaly[], billedNow: boolean): Promise<Reading> {
  const { db, id, settings } = check, changes = previous ? resourceChanges(previous, live) : [];
  // Of OpenAI everything that was spent is on the bill, and what was done is read beside the check (openai-watch.ts).
  const events = settings.service ? [] : await readActivity(check, regions, changes, live, previous);
  if (!settings.service) { if (settings.bill.enabled) fillGap(check, live, previous); else await addUp(check, live, previous); }
  saveLive(db, id, live);
  const { all, found } = findAnomalies(check, live, reported, billedNow);
  return { live, changes, events, anomalies: all, found, regions };
}

/** Reads the account once. Throws when nothing can be read at all: no credentials, or they are refused. */
export async function readAwsCosts(db: DatabaseSync, monitor: Monitor, billing: boolean, now: number): Promise<Reading> {
  const check = checkOf(db, monitor, now), { id, settings } = check, reader = READERS[serviceOf(settings)];
  try {
    assertAvailable(monitor, monitor.settings);
    await identify(check);
    if (billing) lookEverywhere(check);
    const billedNow = settings.bill.enabled && (billing || billingDue(check)), reported = billedNow ? await reader.bill(check) : [];
    const previous = readLive(db, id), { live, regions } = await reader.rate(check, previous);
    if (!settings.service) await readHealth(check, live);
    const reading = await keepReading(check, live, previous, regions, reported, billedNow && !check.state.sources.billing!.error);
    tidyHistory(db, monitor, now);
    check.state.check = { at: now, ms: Date.now() - now, error: null };
    delete check.state.failing;
    return reading;
  } catch (error) {
    check.state.check = { at: now, ms: Date.now() - now, error: (error as Error).message };
    check.state.failing ??= { since: now, told: false };
    throw error;
  } finally {
    monitor.state = check.state;
    saveState(db, id, check.state);
  }
}

/** Reads only what can be different after something was done at some places. Null when that is nothing that is listed. */
export async function readChanged(db: DatabaseSync, monitor: Monitor, places: Place[], now: number): Promise<Reading | null> {
  const check = checkOf(db, monitor, now), previous = readLive(db, monitor.id), lists = previous ? listsAt(places, previous) : [];
  if (!lists.length) return null;
  const reading = await keepReading(check, await readLists(check, lists, previous!), previous, [], [], false);
  saveState(db, monitor.id, check.state);
  return reading;
}
