// What Bedrock's tokens cost, model by model. CloudWatch counts the tokens of each model, and the price list has what one
// costs. The list calls the models by other names, and has requests that may run anywhere in the world apart from the others.
import type { AwsClient } from "./aws-client.js";
import { readSeries } from "./metrics.js";

/** How the prices of the four kinds of token relate for most models. */
export const TOKENS = { InputTokenCount: 1, OutputTokenCount: 5, CacheReadInputTokenCount: 0.1, CacheWriteInputTokenCount: 1.25 };
type Kind = keyof typeof TOKENS;
const KINDS = Object.keys(TOKENS) as Kind[];
const LISTED: Record<string, Kind> = { "Input tokens": "InputTokenCount", "Output tokens": "OutputTokenCount", "Prompt cache read input tokens": "CacheReadInputTokenCount", "Prompt cache write input tokens": "CacheWriteInputTokenCount" };

export interface TokenUse { model: string; kind: Kind; /** The beginning of the time they were used in. */ at: number; tokens: number }

/** How many tokens each model took, period by period, and how many metrics CloudWatch charges for. Where no model is used that is none. */
export async function readTokens(aws: AwsClient, region: string, from: number, to: number, periodSeconds: number): Promise<{ uses: TokenUse[]; metrics: number }> {
  const series = await readSeries(aws, region, KINDS.map((kind) => ({ Id: kind[0].toLowerCase() + kind.slice(1), Expression: `SEARCH('{AWS/Bedrock,ModelId} MetricName="${kind}"', 'Sum', ${periodSeconds})`, Label: "${PROP('Dim.ModelId')}" })), from, to);
  return { metrics: series.length, uses: series.flatMap(({ Id, Label, Timestamps, Values }) => Values.map((tokens, index) => ({ model: Label!, kind: Id[0].toUpperCase() + Id.slice(1) as Kind, at: Timestamps[index] * 1000, tokens }))) };
}

/** "us.anthropic.claude-sonnet-4-5-20250929-v1:0" and "Claude Sonnet 4.5" as one word each, the second a part of the first. */
const plain = (name: string): string => name.toLowerCase().replace(/-v\d+(:\w+)*$/, "").replace(/-\d{8}/, "").replace(/\.0\b/g, "").replace(/[^a-z0-9]/g, "");

/** What a token costs, by "model|kind", and with "|global" behind it where requests may run anywhere. */
export type TokenPrices = Record<string, number>;

interface ListedPrice { product: { attributes: { model?: string; inferenceType?: string; usagetype: string } }; terms: { OnDemand?: Record<string, { priceDimensions: Record<string, { unit: string; pricePerUnit: { USD?: string } }> }> } }

/** The token prices of a region, out of the two lists Bedrock has: its own, and that of the models sold by others. */
export async function readTokenPrices(aws: AwsClient, region: string): Promise<TokenPrices> {
  const prices: TokenPrices = {};
  for (const ServiceCode of ["AmazonBedrock", "AmazonBedrockFoundationModels"]) {
    let NextToken: string | undefined;
    do {
      const page: { PriceList: string[]; NextToken?: string } = await aws.json("pricing", "us-east-1", "AWSPriceListService.GetProducts", { ServiceCode, MaxResults: 100, NextToken,
        Filters: Object.entries({ regionCode: region, feature: "On-demand Inference" }).map(([Field, Value]) => ({ Type: "TERM_MATCH", Field, Value })) });
      for (const item of page.PriceList) {
        const { product: { attributes: { model, inferenceType = "", usagetype } }, terms } = JSON.parse(item) as ListedPrice, kind = LISTED[inferenceType];
        // What is kept for an hour has a price of its own, and nothing says how many of the tokens that were.
        if (!model || !kind || /1h/i.test(usagetype)) continue;
        const [{ unit, pricePerUnit }] = Object.values(Object.values(terms.OnDemand!)[0].priceDimensions), key = `${plain(model)}|${kind}${/global/i.test(usagetype) ? "|global" : ""}`, usd = Number(pricePerUnit.USD) / (/^1M/i.test(unit) ? 1_000_000 : 1000);
        prices[key] = Math.min(prices[key] ?? Infinity, usd);
      }
      NextToken = page.NextToken;
    } while (NextToken);
  }
  return prices;
}

/** What a token of a model costs; null for a model that is not on the list. */
export function tokenPrice(prices: TokenPrices, model: string, kind: Kind): number | null {
  const name = plain(model), listed = Object.keys(prices).map((key) => key.split("|")[0]).filter((item) => name.includes(item)).sort((left, right) => right.length - left.length)[0];
  if (!listed) return null;
  return (model.startsWith("global.") ? prices[`${listed}|${kind}|global`] : undefined) ?? prices[`${listed}|${kind}`] ?? null;
}
