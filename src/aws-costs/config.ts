// The settings of a project's cost board, as its page saves them: the accounts on it, of AWS or of OpenAI, and what is said about all of them.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MONITORS } from "../../public/app/aws-costs-monitors.js";
import { scheduleSchema, type Schedule } from "../schedule.js";
import { credentialSourceSchema } from "./credentials.js";
import { addDays, HOUR_MS, monthStart } from "./days.js";
import { isNameOrAddress } from "./expected.js";
import { regionSchema } from "./regions.js";

/** The page's fields have the same limits (public/app/aws-costs-fields.js). */
const money = z.number().min(0.01).max(1_000_000_000);
const service = z.string().trim().max(200).default("");
const label = z.string().trim().min(1).max(120);
const uniqueIds = (items: Array<{ id: string }>): boolean => new Set(items.map((item) => item.id)).size === items.length;

/** Where an alert or a report goes: the channels Joint Bob already has. */
export const channelsSchema = z.object({
  inApp: z.boolean(),
  /** Devices that asked for this project's notifications. */
  push: z.boolean(),
  ntfy: z.object({ serviceId: z.string().uuid(), topic: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, "A topic has letters, digits, _ and -") }).strict().nullable(),
  telegram: z.object({ teamId: z.string().uuid(), chatId: z.string().regex(/^-?\d{1,20}$/) }).strict().nullable(),
}).strict();
export type Channels = z.infer<typeof channelsSchema>;

/** What suspicious things are called (suspicions.ts), and how bad they can be. */
export const SUSPICION_KINDS = ["new", "gpu", "usage", "address", "secrets", "database", "identity", "signin", "refused", "protection", "public", "guardduty"] as const;
export type SuspicionKind = typeof SUSPICION_KINDS[number];
export const SEVERITIES = ["low", "medium", "high"] as const;
export type Severity = typeof SEVERITIES[number];

/** What an alert leaves out: names, or parts of them, of users, roles, resources, services, regions and addresses. An alert that leaves nothing out has no list, which a machine with an earlier version takes too. */
const except = z.array(z.string().trim().min(2, "What an alert leaves out needs at least two characters").max(200)).max(50).optional();

/** Which resources a monitor means: names, or parts of them; all when there is none. */
const names = z.array(z.string().trim().min(1).max(200)).max(50).default([]);
/** The numbers of one check of a monitor. */
const checkNumbers = z.object({ limit: z.number().min(0).max(1_000_000_000_000).optional(), minutes: z.number().int().min(1).max(1440).optional() }).strict();
/** A name of CloudWatch's. It goes into a search, so nothing in it may end that. */
const metricName = z.string().trim().min(1).max(255).regex(/^[\w .:/#-]+$/, "CloudWatch's names have letters, digits, spaces and . : / # _ -");

export const conditionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("spend"), period: z.enum(["day", "week", "month"]), usd: money, service }).strict(),
  /** Over an amount, or over a share of the project's monthly budget. */
  z.object({ kind: z.literal("forecast"), usd: money.nullable(), percentOfBudget: z.number().int().min(1).max(1000).nullable() }).strict()
    .refine((value) => value.usd !== null || value.percentOfBudget !== null, "Enter an amount or a percentage of the budget"),
  z.object({ kind: z.literal("rate"), usdPerHour: money, service }).strict(),
  /** What everything costs an hour went up by this much within some minutes. */
  z.object({ kind: z.literal("spike"), usdPerHour: money, percent: z.number().int().min(1).max(10_000), minutes: z.number().int().min(5).max(1440), except }).strict(),
  /** Yesterday against the average of the seven days before it. */
  z.object({ kind: z.literal("increase"), percent: z.number().int().min(1).max(10_000), minUsd: z.number().min(0).max(1_000_000), service }).strict(),
  z.object({ kind: z.literal("anomaly"), minUsd: z.number().min(0).max(1_000_000), except }).strict(),
  /** Something looks suspicious, from a severity on; every kind when none is named. */
  z.object({ kind: z.literal("suspicion"), kinds: z.array(z.enum(SUSPICION_KINDS)).max(SUSPICION_KINDS.length).default([]), severity: z.enum(SEVERITIES), except }).strict(),
  /** Something new runs. */
  z.object({ kind: z.literal("resource"), text: z.string().trim().max(200).default(""), minUsdPerHour: z.number().min(0).max(1_000_000), except }).strict(),
  /** Someone made a change CloudTrail recorded. */
  z.object({ kind: z.literal("event"), names: z.array(z.string().trim().min(1).max(100)).min(1).max(40), actor: z.string().trim().max(200).default(""), except }).strict(),
  /** Something is wrong with a resource of a type (public/app/aws-costs-monitors.js): what to look for, by its id, with its numbers. */
  z.object({ kind: z.literal("health"), type: z.string(), checks: z.record(z.string(), checkNumbers), names, except }).strict()
    .refine(({ type, checks }) => Object.hasOwn(MONITORS, type) && Object.keys(checks).length > 0 && Object.keys(checks).every((id) => Object.hasOwn(MONITORS[type].checks, id)), "Choose what to watch, and at least one thing to look for"),
  /** A metric of CloudWatch is over a limit, or below it, for some minutes; a sum within them. `by` are its dimensions, and each of their values is watched by itself. */
  z.object({ kind: z.literal("metric"), namespace: metricName, metric: metricName, by: z.array(metricName).max(10), stat: z.enum(["Average", "Maximum", "Minimum", "Sum"]), above: z.boolean(), limit: z.number().min(-1_000_000_000_000).max(1_000_000_000_000_000), minutes: z.number().int().min(5).max(1440), names, except }).strict(),
  /** The AI answers it from the collected numbers, each time it analyses them. */
  z.object({ kind: z.literal("question"), text: z.string().trim().min(5).max(1000) }).strict(),
]);
export type Condition = z.infer<typeof conditionSchema>;

/** Which of the board's accounts something is about; all of them when none is named. */
const chosenAccounts = z.array(z.string().uuid()).max(50).default([]);

export const ruleSchema = z.object({
  id: z.string().uuid(), name: label, enabled: z.boolean(), accounts: chosenAccounts, condition: conditionSchema, channels: channelsSchema,
  /** Says it again after this many hours while it still holds; once when null. */
  repeatHours: z.number().int().min(1).max(720).nullable(),
}).strict();
export type AlertRule = z.infer<typeof ruleSchema>;

export const PERIODS = ["yesterday", "last-7-days", "last-30-days", "last-90-days", "this-month", "last-month"] as const;
export type Period = typeof PERIODS[number];
/** The first and the last day of a period; one that is still going on ends today. */
export function periodDays(period: Period, today: string): { from: string; to: string } {
  switch (period) {
    case "yesterday": return { from: addDays(today, -1), to: addDays(today, -1) };
    case "last-7-days": return { from: addDays(today, -6), to: today };
    case "last-30-days": return { from: addDays(today, -29), to: today };
    case "last-90-days": return { from: addDays(today, -89), to: today };
    case "this-month": return { from: monthStart(today), to: today };
    case "last-month": return { from: monthStart(today, -1), to: addDays(monthStart(today), -1) };
  }
}

export const REPORT_SECTIONS = ["summary", "forecast", "trend", "services", "regions", "accounts", "anomalies", "changes", "resources", "idle", "alerts"] as const;
export const reportContentSchema = z.object({ name: label, accounts: chosenAccounts, period: z.enum(PERIODS), sections: z.array(z.enum(REPORT_SECTIONS)).min(1).max(REPORT_SECTIONS.length) }).strict();
export const reportPlanSchema = reportContentSchema.extend({ id: z.string().uuid(), enabled: z.boolean(), schedule: scheduleSchema, channels: channelsSchema }).strict();
export type ReportContent = z.infer<typeof reportContentSchema>;
export type ReportPlan = z.infer<typeof reportPlanSchema>;

export const WIDGETS = ["month", "watched", "daily", "live", "services", "regions", "accounts", "resources", "idle", "anomalies", "activity", "analysis", "alerts"] as const;
const widgetSchema = z.object({ id: z.enum(WIDGETS), width: z.enum(["half", "full"]) }).strict();

/** What the accounts on a board can be of, and what each of them is called. */
export const SERVICE_NAMES = { aws: "AWS", openai: "OpenAI" } as const;
export type Service = keyof typeof SERVICE_NAMES;

/** One account on a project's board: how to get in, what of it counts, and how it is watched. */
export const followedSchema = z.object({
  id: z.string().uuid(),
  /** What the person calls it. */
  name: label,
  /** An account of AWS does not have it, so that a machine with an earlier version takes a board of those too. */
  service: z.literal("openai").optional(),
  enabled: z.boolean(),
  credentials: credentialSourceSchema,
  regions: z.object({ mode: z.enum(["active", "all", "chosen"]), chosen: z.array(regionSchema).max(50) }).strict()
    .refine((value) => value.mode !== "chosen" || value.chosen.length > 0, "Choose at least one region"),
  /** What belongs to this project in the account: everything, or what carries a tag. */
  tag: z.object({ key: z.string().trim().min(1).max(128), values: z.array(z.string().max(256)).min(1).max(50) }).strict().nullable(),
  /** Of an organization's bill, only these of its accounts, or projects of OpenAI; all of them when none is named. */
  members: z.array(z.string().regex(/^(\d{12}|proj_\w+)$/, "An AWS account number has 12 digits, and the id of a project of OpenAI begins with proj_")).max(100),
  /** How many seconds after a scan the next one begins; by the schedule when null. A scan reads what runs, what is used and what was done. */
  scanSeconds: z.number().int().min(10).max(86_400).nullable(),
  schedule: scheduleSchema,
  /** Scans it as often as the page is refreshed while someone looks at it. */
  live: z.boolean(),
  /** CloudWatch charges for what it is asked, so how much is used is read less often than what runs. */
  usageMinutes: z.number().int().min(1).max(60),
  /** Whether AWS's own bill is read, and how often. Each request to Cost Explorer costs money. Without it everything is calculated from what runs and is used. */
  bill: z.object({ enabled: z.boolean(), hours: z.number().int().min(1).max(24) }).strict(),
  /** Whether what people and programs do in the account is watched, whether AWS brings it at once (instant.ts), and who and what is expected there: names, addresses and ranges of addresses. */
  security: z.object({ enabled: z.boolean(), instant: z.boolean(), expected: z.array(z.string().trim().min(1).max(200).refine(isNameOrAddress, "A range of addresses looks like 203.0.113.0/24")).max(100) }).strict(),
  /** The kill switch (kill.ts), where the account has one: what it gets in with, which is what the account is read with when null, and whom it leaves alone, by their exact names. */
  kill: z.object({ credentials: credentialSourceSchema.nullable(), keep: z.array(z.string().trim().min(1).max(200)).max(200) }).strict().optional(),
}).strict().refine(({ service, credentials, kill }) => !service || [credentials, kill?.credentials ?? credentials].every(({ kind }) => kind === "account"), "An organization of OpenAI is read with an admin key in Secrets");
export type Followed = z.infer<typeof followedSchema>;
export const serviceOf = ({ service }: Pick<Followed, "service">): Service => service ?? "aws";
/** How long the bill of an account is good for. OpenAI's costs nothing to read, but those who ask from the same network share a limit. */
export const billEvery = ({ service, bill }: Pick<Followed, "service" | "bill">): number => service === "openai" ? HOUR_MS / 6 : bill.hours * HOUR_MS;

/** A project's board. */
export const awsCostSettingsSchema = z.object({
  enabled: z.boolean(),
  accounts: z.array(followedSchema).min(1, "Choose at least one account").max(50).refine(uniqueIds, "Two accounts have the same id"),
  costBasis: z.enum(["unblended", "amortized"]),
  includeCredits: z.boolean(),
  monthlyBudgetUsd: money.nullable(),
  /** Tags to break the cost down by. AWS bills by a tag only once it is activated as a cost allocation tag. */
  breakdownTags: z.array(z.string().trim().min(1).max(128)).max(3),
  anomalies: z.object({ minUsdPerDay: z.number().min(0).max(1_000_000), minPercent: z.number().int().min(1).max(10_000) }).strict(),
  analysis: z.object({ enabled: z.boolean(), schedule: scheduleSchema, onAnomaly: z.boolean(), instructions: z.string().max(4000) }).strict(),
  rules: z.array(ruleSchema).max(50).refine(uniqueIds, "Two alerts have the same id"),
  reports: z.array(reportPlanSchema).max(20).refine(uniqueIds, "Two reports have the same id"),
  widgets: z.array(widgetSchema).max(WIDGETS.length).refine((items) => uniqueIds(items), "A panel is on the page twice"),
}).strict().refine(({ accounts, rules, reports }) => [...rules, ...reports].every((item) => item.accounts.every((id) => accounts.some((account) => account.id === id))), "An alert or a report is about an account that is not on the board");
export type AwsCostSettings = z.infer<typeof awsCostSettingsSchema>;
/** What the check of one account goes by: its own settings, and what the board says about all of them. */
export type AccountSettings = Followed & Pick<AwsCostSettings, "costBasis" | "includeCredits" | "breakdownTags" | "anomalies" | "rules">;
export const accountSettings = ({ enabled, costBasis, includeCredits, breakdownTags, anomalies, rules }: AwsCostSettings, account: Followed): AccountSettings =>
  ({ ...account, enabled: enabled && account.enabled, costBasis, includeCredits, breakdownTags, anomalies, rules });
/** Whether an alert or a report is about an account of the board. */
export const isAbout = ({ accounts }: Pick<AlertRule | ReportPlan, "accounts">, account: string): boolean => !accounts.length || accounts.includes(account);

const everyMinutes = (intervalMinutes: number, timezone: string): Schedule => ({ frequency: "minutely", intervalMinutes, hour: 0, minute: 0, weekday: 0, timezone });
const dailyAt = (hour: number, timezone: string): Schedule => ({ frequency: "daily", hour, minute: 0, weekday: 0, timezone });

/** What an account starts with; the person picks the credentials. */
export const defaultAccount = (timezone: string): Omit<Followed, "id" | "name" | "credentials"> => ({
  enabled: true, regions: { mode: "active", chosen: [] }, tag: null, members: [], scanSeconds: 60, schedule: everyMinutes(5, timezone), live: true, usageMinutes: 5, bill: { enabled: false, hours: 8 }, security: { enabled: true, instant: true, expected: [] },
});
/** The same for an organization of OpenAI. It has no regions and no tags, nothing brings its events at once, and its bill is always read. */
export const defaultOpenAiAccount = (timezone: string): Omit<Followed, "id" | "name" | "credentials"> => ({ ...defaultAccount(timezone), service: "openai", bill: { enabled: true, hours: 1 }, security: { enabled: true, instant: false, expected: [] } });

/** What a board starts with, before there are accounts on it. */
export function defaultSettings(timezone: string): AwsCostSettings {
  const channels: Channels = { inApp: true, push: true, ntfy: null, telegram: null };
  return {
    enabled: true, accounts: [], costBasis: "unblended", includeCredits: false, monthlyBudgetUsd: null, breakdownTags: [], anomalies: { minUsdPerDay: 5, minPercent: 40 },
    analysis: { enabled: true, schedule: dailyAt(8, timezone), onAnomaly: true, instructions: "" },
    rules: [
      { id: randomUUID(), name: "Something suspicious", enabled: true, accounts: [], condition: { kind: "suspicion", kinds: [], severity: "medium" }, channels, repeatHours: null },
      { id: randomUUID(), name: "Costs jump", enabled: true, accounts: [], condition: { kind: "spike", usdPerHour: 0.5, percent: 20, minutes: 15 }, channels, repeatHours: null },
      { id: randomUUID(), name: "Unusual spending", enabled: true, accounts: [], condition: { kind: "anomaly", minUsd: 5 }, channels, repeatHours: null },
      { id: randomUUID(), name: "Forecast over budget", enabled: true, accounts: [], condition: { kind: "forecast", usd: null, percentOfBudget: 100 }, channels, repeatHours: null },
    ],
    reports: [],
    widgets: [
      { id: "month", width: "full" }, { id: "watched", width: "full" }, { id: "live", width: "half" }, { id: "analysis", width: "half" }, { id: "daily", width: "full" }, { id: "services", width: "half" }, { id: "anomalies", width: "half" },
      { id: "activity", width: "half" }, { id: "regions", width: "half" }, { id: "resources", width: "full" },
    ],
  };
}
