// What Amazon GuardDuty found, in the regions where it is switched on. It sees what CloudTrail's event history does not
// have: sign-ins inside databases, reads of single files, traffic to addresses known to be bad, and malware.
import { AwsError, NO_SUCH_HOST, type AwsClient } from "./aws-client.js";
import type { Severity } from "./config.js";
import { textOf } from "./deeds.js";
import type { Suspicion } from "./suspicions.js";

export interface Finding { id: string; type: string; title: string; description: string; severity: number; region: string; createdAt: string; updatedAt: string; resource: unknown; service: { eventFirstSeen?: string; eventLastSeen?: string } }

/** GuardDuty rates from 1 to 10. */
const severityOf = (rating: number): Severity => rating >= 7 ? "high" : rating >= 4 ? "medium" : "low";

export function findingOf({ id, type, title, description, severity, region, createdAt, updatedAt, resource, service }: Finding): Suspicion {
  return { id: `guardduty|${id}`, kind: "guardduty", subject: id, severity: severityOf(severity), title, text: `${description} (${type})`, at: Date.parse(service.eventFirstSeen ?? createdAt), last: Date.parse(service.eventLastSeen ?? updatedAt),
    actor: textOf(resource, "userName"), from: textOf(service, "ipAddressV4"), region, service: "guardduty", events: [] };
}

/** A region's findings that changed since a time and were not put away. The newest fifty are enough. */
async function readFindings(aws: AwsClient, region: string, since: number): Promise<Suspicion[]> {
  const { detectorIds } = await aws.rest<{ detectorIds: string[] }>("guardduty", region, "GET", "/detector"), found: Suspicion[] = [];
  for (const detector of detectorIds) {
    const { findingIds } = await aws.rest<{ findingIds: string[] }>("guardduty", region, "POST", `/detector/${detector}/findings`, {
      findingCriteria: { criterion: { updatedAt: { greaterThanOrEqual: since }, "service.archived": { equals: ["false"] } } }, sortCriteria: { attributeName: "updatedAt", orderBy: "DESC" }, maxResults: 50 });
    if (!findingIds.length) continue;
    found.push(...(await aws.rest<{ findings: Finding[] }>("guardduty", region, "POST", `/detector/${detector}/findings/get`, { findingIds })).findings.map(findingOf));
  }
  return found;
}

export async function readGuardDuty(aws: AwsClient, region: string, since: number): Promise<Suspicion[]> {
  try { return await readFindings(aws, region, since); }
  catch (error) { if (error instanceof AwsError && error.code === NO_SUCH_HOST) return []; throw error; }
}
