// What an hour of a running resource costs. The bill of the last days is asked first: what this account really paid for
// that usage type, discounts and free tier included. A usage type the bill has not seen yet has the public price.
import type { AwsClient } from "./aws-client.js";
import type { BilledRow } from "./billing.js";
import type { Meter } from "./inventory.js";
import { median } from "./numbers.js";
import { billedUsageTypes, splitUsageType } from "./regions.js";
import { xmlList, xmlText } from "./xml.js";

export const HOURS_PER_MONTH = 730;

/** What one usage type of one service cost in one region over a number of whole days. */
export interface BilledUsage {
  service: string; region: string; usage: string; usd: number; quantity: number;
  /** The cost of a usual day, for what is not listed or measured itself. */
  usualDay: number;
}

/**
 * What a usual day costs. The median of a week leaves out a yearly fee and a one-day job, but follows what began or ended
 * only on its fourth day. Before that it shows as two or three days that are all clearly above or below the whole week
 * before them, and then the last day says what a day costs now.
 */
function usualDay(costs: number[]): number {
  const changed = [2, 3].some((count) => {
    const latest = costs.slice(-count), week = costs.slice(-count - 7, -count);
    return Math.min(...latest) > 1.2 * Math.max(...week) || Math.max(...latest) < 0.8 * Math.min(...week);
  });
  return changed ? costs[costs.length - 1] : median(costs.slice(-7));
}

export function billedUsage(rows: BilledRow[], basis: "unblended" | "amortized", days: string[]): BilledUsage[] {
  const found = new Map<string, { usage: Omit<BilledUsage, "usualDay">; byDay: Map<string, number> }>();
  for (const row of rows) {
    const key = `${row.name}|${row.detail}`;
    const entry = found.get(key) ?? { usage: { service: row.name, ...splitUsageType(row.detail), usd: 0, quantity: 0 }, byDay: new Map<string, number>() };
    entry.usage.usd += row[basis];
    entry.usage.quantity += row.quantity;
    entry.byDay.set(row.day, (entry.byDay.get(row.day) ?? 0) + row[basis]);
    found.set(key, entry);
  }
  return [...found.values()].map(({ usage, byDay }) => ({ ...usage, usualDay: usualDay(days.map((day) => byDay.get(day) ?? 0)) }));
}

/** What a line of the bill is for. Services share usage types: GameLift and EMR bill "BoxUsage", too. */
export const lineKey = ({ service, usage }: Pick<BilledUsage, "service" | "usage">): string => `${service}|${usage}`;

interface PriceListProduct { terms: { OnDemand?: Record<string, { priceDimensions: Record<string, { beginRange?: string; pricePerUnit: { USD?: string } }> }> } }

/** The first price that is not a free tier. */
function onDemandPrice(product: PriceListProduct): number | null {
  const prices = Object.values(product.terms.OnDemand ?? {}).flatMap((term) => Object.values(term.priceDimensions))
    .sort((left, right) => Number(left.beginRange ?? 0) - Number(right.beginRange ?? 0)).map((dimension) => Number(dimension.pricePerUnit.USD ?? 0));
  return prices.find((price) => price > 0) ?? null;
}

async function spotPrice(aws: AwsClient, region: string, instanceType: string, product: string): Promise<number | null> {
  const answer = await aws.query("ec2", region, "DescribeSpotPriceHistory", "2016-11-15", { "InstanceType.1": instanceType, "ProductDescription.1": product, StartTime: new Date().toISOString() });
  const prices = xmlList(answer, "spotPriceHistorySet").map((item) => Number(xmlText(item, "spotPrice")));
  return prices.length ? prices.reduce((total, price) => total + price, 0) / prices.length : null;
}

/** The public price of one unit of a meter, or null when AWS lists none for it. */
export async function publicPrice(aws: AwsClient, region: string, meter: Meter): Promise<number | null> {
  if (!meter.offer) return null;
  if (meter.offer === "spot") return spotPrice(aws, region, meter.match!.instanceType, meter.match!.product);
  for (const usagetype of billedUsageTypes(region, meter.usage)) {
    const { PriceList } = await aws.json<{ PriceList: string[] }>("pricing", "us-east-1", "AWSPriceListService.GetProducts", {
      ServiceCode: meter.offer, MaxResults: 100,
      Filters: Object.entries({ usagetype, ...meter.match }).map(([Field, Value]) => ({ Type: "TERM_MATCH", Field, Value })),
    });
    const found = PriceList.map((item) => onDemandPrice(JSON.parse(item) as PriceListProduct)).find((price) => price !== null);
    if (found) return found;
  }
  return null;
}

/** What a price is kept under. */
export const priceKey = (region: string, meter: Meter): string => [meter.offer, region, meter.usage, ...Object.values(meter.match ?? {})].join("|");
