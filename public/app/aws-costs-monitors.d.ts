// What the server uses of the monitors (../../src/aws-costs/config.ts, ../../src/aws-costs/health.ts).
import type { AlertRule, Condition } from "../../src/aws-costs/config.js";
export type Statistic = "Average" | "Maximum" | "Minimum" | "Sum";
export interface MonitorMetric { namespace: string; by: string[]; name: string; stat: Statistic; of?: string; factor?: number; lasting?: boolean }
export interface MonitorCheck { says: string; note?: string; limit?: number; minutes?: number; off?: boolean; title?: string; metrics?: MonitorMetric[]; below?: boolean; total?: boolean; least?: number }
export interface CheckNumbers { limit?: number; minutes?: number }
export const MONITORS: Record<string, { one: string; kind?: string; checks: Record<string, MonitorCheck> }>;
export function manyOf(type: string): string;
export function filled(text: string, values: Record<string, string | number>): string;
export function numbersIn(check: MonitorCheck): CheckNumbers;
export function isMonitor(rule: Pick<AlertRule, "condition">): boolean;
export function numbersOf(check: MonitorCheck, chosen: CheckNumbers): Required<CheckNumbers>;
export function checkWords(type: string, id: string, chosen: CheckNumbers): string;
export const STATISTICS: Record<Statistic, string>;
export function metricWords(metric: { namespace: string; metric: string; stat: Statistic; above: boolean; limit: number; minutes: number }): string;
export function monitorOf(type: string): Extract<Condition, { kind: "health" }>;
