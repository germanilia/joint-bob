// What the server uses of the advice (../../src/aws-costs/rules.ts, ../../src/server/aws-cost-delivery.ts).
import type { Alert } from "../../src/aws-costs/rules.js";
import type { Condition, SuspicionKind } from "../../src/aws-costs/config.js";
export const SUSPICIONS: Record<SuspicionKind, string>;
export function kindOf(alert: Pick<Alert, "account" | "subject" | "resolvedAt">, waitsFor: Condition["kind"] | undefined): string;
export function adviceOn(kind: string, words: string): { advice: string; steps: Array<{ label: string; order: string }> };
