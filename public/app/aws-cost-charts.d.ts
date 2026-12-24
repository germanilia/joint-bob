// What the server uses of the charts (../../src/aws-costs/report.ts).
export interface Markup { toString(): string }
export function markup(strings: TemplateStringsArray, ...values: unknown[]): Markup;
export const COLOURED: number;
export const OTHER: string;
export function dollars(value: number): string;
export function shortDollars(value: number): string;
export function dayLabel(day: string): string;
export interface Spot { x: number; width: number; middle: number }
export interface DayPart { name: string; series: string; value: number }
export function columnChart(chart: { days: Array<{ day: string; open: boolean; parts: DayPart[] }>; width: number; height: number; label: string }): { svg: Markup; spots: Spot[] };
export function monthChart(chart: { days: Array<{ day: string; usd: number; low: number; high: number; kind: string }>; budget: number | null; width: number; height: number; label: string }): { svg: Markup; spots: Spot[]; totals: Array<{ day: string; kind: string; total: number; low: number; high: number }> };
export function daySpan(from: number, to: number | null): string;
export function rateChart(chart: { points: Array<{ at: number; value: number }>; width: number; height: number; label: string; time(at: number): string }): { svg: Markup; spots: Spot[] };
export function sparkline(values: number[], width?: number, height?: number): Markup;
export function legend(items: Array<{ name: string; series: string; open?: boolean }>): Markup;
export function seriesOf(ranked: string[], name: string): string;
export function dayParts(rows: Array<{ name: string; days: number[] }>, ranked: string[], index: number): DayPart[];
