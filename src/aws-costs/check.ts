// One check of a project's AWS account: reads everything this feature shows and keeps it. The parts are independent, so
// credentials that may not read one of them still get the rest, and the page says what was refused and why.
import type { DatabaseSync } from "node:sqlite";
import { mapWithConcurrency } from "../concurrency.js";
import { isSecretAccountAllowedForProject } from "../secrets.js";
import { callerIdentity } from "./access.js";
import { awsClient, type AwsClient } from "./aws-client.js";
import { continueDaily, dailyAnomalies, fromAws, liveAnomalies, mergeAnomalies, newRegions, type Anomaly } from "./anomalies.js";
import { readAwsAnomalies, readAwsForecast, readBilledCosts, type BilledRow, type BillingScope } from "./billing.js";
import type { AwsCostSettings } from "./config.js";
import { assumedSamples } from "./costs.js";
import { credentialsFrom } from "./credentials.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, HOUR_MS, monthOf, monthStart, settledThrough } from "./days.js";
import { byRegion, enabledRegions, readInventory, type InventoryFailure, type Meter, type Resource } from "./inventory.js";
import { liveRate, priceResources, resourceChanges, type LiveRate, type ResourceChange } from "./live.js";
import { billedUsage, priceKey, publicPrice, type BilledUsage } from "./prices.js";
import { knownDays } from "./snapshot.js";
import { forgetHistory, getMonitor, NO_LIMIT, putEntry, readBilled, readEntries, readEntry, readLive, readPrice, readSamples, replaceBilled, saveLive, savePrice, saveSample, saveState, severalAccounts, tidyHistory, type Monitor, type MonitorState, type Source } from "./store.js";
import { CHANGES_MADE, costEvents, eventBehind, readTrail, type TrailEvent } from "./trail.js";
import { calibrateUnits, driversIn, readMeteredUsage, typicalCost, WORTH_FOLLOWING_USD, type MeteredUsage, type UnitCost } from "./usage.js";

const HOME_REGION = "us-east-1";
/** The settled days a price, a unit cost and a usual day are taken from: the last three and the week before them. */
const RATE_DAYS = 10;
/** After this long without a reading, the last one says little about the time since. */
const GAP_MS = 3 * HOUR_MS;
/** CloudWatch counts in steps of five minutes, so more often tells nothing new. It charges for every metric, so where hundreds of tables or load balancers are followed, usage is read less often: three seconds for each metric are at most $9 a month. */
const USAGE_MS = 5 * 60_000, USAGE_MS_PER_METRIC = 3000;
/** The hourly look at everything else has such a limit too, at a quarter of that price. */
export const PROBE_MS_PER_METRIC = 12_000;

export interface Check { db: DatabaseSync; projectId: string; settings: AwsCostSettings; state: MonitorState; aws: AwsClient; now: number }
export const checkOf = (db: DatabaseSync, { projectId, settings, state }: Monitor, now: number): Check => ({ db, projectId, settings, state, aws: awsClient(() => credentialsFrom(settings.credentials)), now });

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

/** Reads a source region by region. One that is refused or does not answer is told about until it is read again, and the others count. */
async function acrossRegions<T>({ state, now }: Check, source: "usage" | "activity", regions: string[], read: (region: string) => Promise<T[]>): Promise<T[]> {
  const failures = state.unread[source].filter((failure) => !regions.includes(failure.region));
  const found = await mapWithConcurrency(regions, 20, async (region) => {
    try { return await read(region); }
    catch (error) { failures.push({ region, error: (error as Error).message }); return []; }
  });
  state.unread[source] = byRegion(failures);
  state.sources[source] = { at: now, error: failures.length ? `${failures.length === 1 ? "One region" : `${failures.length} regions`} could not be read. ${failures[0].region}: ${failures[0].error}` : null };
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

export const billingScope = ({ costBasis, includeCredits, tag, accounts }: AwsCostSettings): BillingScope => ({ costBasis, includeCredits, tag, accounts });
const scoped = (settings: AwsCostSettings): boolean => settings.tag !== null || settings.accounts.length > 0;
/** Whether the account the credentials belong to is among those followed. When it is not, there is nothing to list, and every cost comes from the bill. */
const ownInScope = ({ settings, state }: Pick<Check, "settings" | "state">): boolean => !settings.accounts.length || settings.accounts.includes(state.account!.id);

/** The last days whose bill is complete. */
function rateDays(state: MonitorState): string[] {
  const last = settledThrough(state.billedAt!);
  return daysBetween(addDays(last, 1 - RATE_DAYS), addDays(last, 1));
}

const minus = (row: BilledRow): BilledRow => ({ ...row, unblended: -row.unblended, amortized: -row.amortized, quantity: -row.quantity });

/** What the usage types cost in those days: in all that is followed, in this account alone, and in an organization's other accounts. */
function recentUsage({ db, projectId, settings, state }: Check): { all: BilledUsage[]; own: BilledUsage[]; elsewhere: BilledUsage[] } {
  if (!state.billedAt) return { all: [], own: [], elsewhere: [] };
  const days = rateDays(state), usage = (rows: BilledRow[]) => billedUsage(rows, settings.costBasis, days);
  const read = (dimension: string) => readBilled(db, projectId, dimension, days[0], addDays(days[days.length - 1], 1));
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
  const { db, projectId, settings, state, aws, now } = check, today = dayOf(now), to = addDays(today, 1), scope = billingScope(settings);
  const tags = settings.breakdownTags.map((tag) => `tag:${tag}`);
  for (const dimension of Object.keys(state.billedBy)) if (dimension.startsWith("tag:") && !tags.includes(dimension)) delete state.billedBy[dimension];
  const read = async (dimension: string, group = dimension, readScope = scope): Promise<void> => {
    const from = state.billedBy[dimension] && state.billedAt ? rereadFrom(state, today) : monthStart(today, -3);
    const { rows, accountNames, requests } = await readBilledCosts(aws, readScope, group, from, to);
    countPaid(check, requests);
    replaceBilled(db, projectId, dimension, from, to, rows);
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

/** The bill, and what is derived from it: AWS's forecast, AWS's anomalies and what a unit of usage cost. */
async function refreshBilling(check: Check): Promise<Anomaly[]> {
  const { settings, state, aws, now } = check, today = dayOf(now), scope = billingScope(settings);
  await part(check, "billing", () => readBill(check));
  if (state.sources.billing?.error) { state.billingFailures = (state.billingFailures ?? 0) + 1; return []; }
  delete state.billingFailures;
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
  const { db, projectId, settings: { regions }, state, aws, now } = check;
  if (!ownInScope(check)) return { read: [], known: [], every: false };
  if (now - state.closed.at >= DAY_MS) state.closed = { at: now, regions: [] };
  if (regions.mode === "chosen") return { read: regions.chosen, known: regions.chosen, every: true };
  const moved = readEntries<TrailEvent>(db, projectId, "event", { since: now - HOUR_MS, limit: NO_LIMIT });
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
function publicPrices({ db, state, aws, now }: Check): (region: string, meter: Meter) => Promise<number | null> {
  const asked = new Map<string, Promise<number | null>>();
  state.sources.prices = { at: now, error: null };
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

/** Whether what CloudWatch was asked for is read again: after `least`, or later when it took many metrics. */
export const due = (last: { at: number; metrics: number } | undefined, now: number, least: number, perMetric: number): boolean => !last || now - last.at >= Math.max(least, last.metrics * perMetric);

/** What to ask CloudWatch about in a region: what is followed, and in a look at everything also the cheap services and, at a typical price, those that are not on the bill. */
function unitsToRead({ settings, state }: Check, region: string, everything: boolean): UnitCost[] {
  const known = state.unitCosts.filter((cost) => cost.region === region && (cost.followed || everything));
  // What the account uses says nothing about a part of it, unless the bill does.
  if (!everything || scoped(settings)) return known;
  return [...known, ...driversIn(region).filter((driver) => !known.some((cost) => cost.driver === driver.id)).map((driver) => typicalCost(driver, region))];
}

/** What the services billed by use cost now. With every region, once an hour, everything is looked at. */
async function readUsage(check: Check, { read: regions, every }: Regions, previous: LiveRate | null): Promise<MeteredUsage[]> {
  const { state, aws, now } = check, probe = every && due(state.probed, now, HOUR_MS, PROBE_MS_PER_METRIC);
  if (previous && !probe && !due(state.usageRead, now, USAGE_MS, USAGE_MS_PER_METRIC)) return previous.usage;
  const wanted = new Map(regions.map((region) => [region, unitsToRead(check, region, probe)]));
  let asked = 0;
  const usage = await acrossRegions(check, "usage", regions.filter((region) => wanted.get(region)!.length), async (region) => {
    const costs = wanted.get(region)!, { usage: read, metrics } = await readMeteredUsage(aws, region, costs, now);
    countPaid(check, 0, metrics);
    asked += metrics;
    if (probe) costs.forEach((cost, index) => { cost.followed = Math.max(cost.billedHourly, read[index].hourly) >= WORTH_FOLLOWING_USD; });
    state.unitCosts.push(...costs.filter((cost) => cost.followed && !state.unitCosts.includes(cost)));
    return read.filter((_, index) => costs[index].followed);
  });
  // What was not paid for can be asked again with the next check.
  if (!asked) return usage;
  if (probe) state.probed = { at: now, metrics: asked };
  // A look at everything does not tell how many metrics the next reading takes.
  state.usageRead = { at: now, metrics: probe ? state.usageRead?.metrics ?? 0 : asked };
  return usage;
}

/** What to say about the lists that could not be read. A closed region is worth a word where it matters: chosen by hand, with something on the bill, or when no other is left. */
function listProblem({ settings: { regions }, state }: Check, billed: BilledUsage[], known: string[], failures: InventoryFailure[]): string | null {
  const wanted = regions.mode === "chosen" ? regions.chosen : billed.filter((line) => line.usd > 0).map((line) => line.region), first = failures[0];
  const closed = state.closed.regions.filter((region) => !known.length || wanted.includes(region));
  return [
    ...(state.sweepError ? [`The account's regions could not be listed: ${state.sweepError}`] : []),
    ...(closed.length ? [`Your organization keeps ${closed.join(", ")} closed with a service control policy, so what runs there cannot be listed. What is billed there counts at its usual day.`] : []),
    ...(first ? [`${failures.length === 1 ? "One list" : `${failures.length} lists`} could not be read. ${first.kind} in ${first.region}: ${first.error}`] : []),
  ].join(" ") || null;
}

/** Lists what runs, meters what is used, and puts a price on both. */
async function readLiveRate(check: Check, previous: LiveRate | null): Promise<{ live: LiveRate; regions: string[] }> {
  const { settings, state, aws, now } = check, { own, elsewhere } = recentUsage(check);
  const chosen = await chooseRegions(check, own, previous), inventory = await readInventory(aws, open(state, chosen.read), settings.tag);
  state.closed.regions.push(...inventory.closed);
  const read = open(state, chosen.read), known = open(state, chosen.known);
  for (const source of ["usage", "activity"] as const) state.unread[source] = state.unread[source].filter((failure) => known.includes(failure.region));
  const failures = byRegion([...(previous?.failures ?? []).filter((failure) => known.includes(failure.region) && !read.includes(failure.region)), ...inventory.failures]);
  state.sources.resources = { at: now, error: listProblem(check, own, known, failures) };
  const usage = await readUsage(check, { ...chosen, read }, previous), resources = await priceResources(inventory.resources, own, publicPrices(check));
  return { live: liveRate({ at: now, resources, regions: known, failures, usage, billed: own, elsewhere }), regions: read };
}

/** Keeps the events that move the bill and were not known yet, and answers them. */
export function keepEvents(db: DatabaseSync, { projectId, settings }: Pick<Monitor, "projectId" | "settings">, events: TrailEvent[], resources: Array<Pick<Resource, "id" | "name">>): TrailEvent[] {
  // With a tag, only what was done to the project's own resources is its business.
  const names = new Set(resources.flatMap((resource) => [resource.id, resource.name])), concerns = (event: TrailEvent): boolean => !settings.tag || event.resources.some((name) => names.has(name));
  return events.filter((event) => {
    if (readEntry(db, projectId, "event", event.id) || !concerns(event)) return false;
    putEntry(db, projectId, "event", event.id, event.at, event);
    return true;
  });
}

/** The changes people and services made, unless the watch reads them (watch.ts): CloudTrail answers only twice a second. And which of them is behind what started and stopped. */
async function readActivity(check: Check, regions: string[], changes: ResourceChange[], live: LiveRate, previous: LiveRate | null): Promise<TrailEvent[]> {
  const { db, projectId, settings, state, aws, now } = check;
  if (settings.security.enabled) { delete state.sources.activity; state.unread.activity = []; }
  const read = settings.security.enabled ? [] : await acrossRegions(check, "activity", regions, async (region) => {
    const { records, position } = await readTrail(aws, region, CHANGES_MADE, state.trail[region], now);
    state.trail[region] = position;
    return costEvents(records);
  });
  const events = keepEvents(db, check, read, [...live.resources, ...(previous?.resources ?? [])]);
  const recent = readEntries<TrailEvent>(db, projectId, "event", { since: now - 3 * HOUR_MS });
  for (const change of [...changes, ...readEntries<ResourceChange>(db, projectId, "change", { since: now - 2 * HOUR_MS }).filter((item) => !item.actor)]) {
    const event = eventBehind(change, recent);
    if (event) { change.actor = event.actor; change.event = event.name; }
    putEntry(db, projectId, "change", change.id, change.at, change);
  }
  return events;
}

/** What each service costs on a usual day by the bill. */
function usualDays(check: Check): Record<string, number> {
  const usual: Record<string, number> = {};
  for (const line of recentUsage(check).all) usual[line.service] = (usual[line.service] ?? 0) + line.usualDay;
  return usual;
}

/** Fills the hours nobody read since the last bill with what is known about them, until their own bill is complete. */
function fillGap(check: Check, live: LiveRate, previous: LiveRate | null): void {
  const { db, projectId, state, now } = check;
  if (!state.billedAt) return;
  const unbilled = dayStart(addDays(settledThrough(state.billedAt), 1)), from = previous ? Math.max(unbilled, previous.at + HOUR_MS) : unbilled;
  if (now - from < GAP_MS) return;
  for (const sample of assumedSamples(from, usualDays(check), previous, live)) saveSample(db, projectId, sample, { assumed: true });
}

function findAnomalies(check: Check, live: LiveRate, reported: Anomaly[], billedNow: boolean): { all: Anomaly[]; found: Anomaly[] } {
  const { db, projectId, settings, state, now } = check, known = readEntries<Anomaly>(db, projectId, "anomaly", { since: now - 60 * DAY_MS, limit: NO_LIMIT });
  const changes = readEntries<ResourceChange>(db, projectId, "change", { since: now - 45 * DAY_MS, limit: 5000 }), limits = settings.anomalies, basis = settings.costBasis;
  const current = liveAnomalies(live, readSamples(db, projectId, now - 7 * DAY_MS), usualDays(check), known.filter((item) => item.source === "live" && item.to === null), changes, limits);
  const daily: Anomaly[] = [];
  if (billedNow) {
    const days = knownDays(db, { projectId, settings, state }, now), read = (dimension: string) => readBilled(db, projectId, dimension, days[0].day, addDays(dayOf(now), 1));
    daily.push(...continueDaily(known, [...dailyAnomalies({ days, rows: read("usage"), basis, changes, limits }), ...newRegions(read("region"), basis, days.filter((day) => day.state === "billed").map((day) => day.day), limits)], now));
  }
  const before = new Map(known.map((item) => [item.id, JSON.stringify(item)])), all = mergeAnomalies(known, [...current, ...daily, ...reported]);
  for (const item of all) if (before.get(item.id) !== JSON.stringify(item)) putEntry(db, projectId, "anomaly", item.id, item.from, item);
  return { all, found: all.filter((item) => !before.has(item.id)) };
}

/** An account in Secrets can be taken away from a project after its costs were set up. */
function assertAvailable({ credentials }: AwsCostSettings, projectId: string): void {
  if (credentials.kind === "account" && !isSecretAccountAllowedForProject(credentials.accountId, projectId)) throw new Error("The AWS account in Secrets is not available to this project any more");
}

/** Who the credentials belong to. Costs of another account must not be mixed into what was kept so far. */
async function identify(check: Check): Promise<void> {
  const account = await callerIdentity(check.aws);
  if (check.state.account && check.state.account.id !== account.id) {
    forgetHistory(check.db, check.projectId);
    check.state = getMonitor(check.db, check.projectId)!.state;
  }
  check.state.account = account;
}

/** Whether the bill is read again. Each request to Cost Explorer costs money, so one that fails is asked again after an hour, then after two, four and more. */
function billingDue({ state, settings, now }: Check): boolean {
  if (state.billingFailures) return now - state.sources.billing!.at >= Math.min(2 ** (state.billingFailures - 1), settings.billingHours) * HOUR_MS;
  return !state.billedAt || now - state.billedAt >= settings.billingHours * HOUR_MS;
}

/** A check that somebody asks for looks at every region, also those that were found closed, and at every service. */
function lookEverywhere({ state, now }: Check): void {
  delete state.sweptAt;
  delete state.probed;
  state.closed = { at: now, regions: [] };
}

/** Reads the account once. Throws when nothing can be read at all: no credentials, or AWS refuses them. */
export async function readAwsCosts(db: DatabaseSync, monitor: Monitor, forceBilling: boolean, now: number): Promise<Reading> {
  const { projectId, settings } = monitor, check = checkOf(db, monitor, now);
  try {
    assertAvailable(settings, projectId);
    await identify(check);
    if (forceBilling) lookEverywhere(check);
    const billedNow = forceBilling || billingDue(check), reported = billedNow ? await refreshBilling(check) : [];
    const previous = readLive(db, projectId), { live, regions } = await readLiveRate(check, previous);
    const changes = previous ? resourceChanges(previous, live) : [];
    const events = await readActivity(check, regions, changes, live, previous);
    fillGap(check, live, previous);
    saveLive(db, projectId, live);
    const { all, found } = findAnomalies(check, live, reported, billedNow && !check.state.sources.billing!.error);
    tidyHistory(db, projectId, now);
    check.state.check = { at: now, ms: Date.now() - now, error: null };
    delete check.state.failing;
    return { live, changes, events, anomalies: all, found, regions };
  } catch (error) {
    check.state.check = { at: now, ms: Date.now() - now, error: (error as Error).message };
    check.state.failing ??= { since: now, told: false };
    throw error;
  } finally {
    monitor.state = check.state;
    saveState(db, projectId, check.state);
  }
}
