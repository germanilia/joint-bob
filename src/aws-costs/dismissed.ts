// What people put away on a project's page: an alert, something unusual, a change, or something the AI said. It is kept with
// the board, so it is gone on every device, and the AI is told not to bring it up again.
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Analysis, Answer } from "./analysis.js";
import { deleteEntry, NO_LIMIT, putEntry, readEntries } from "./store.js";

/** `id` is that of the item, within its account when it is in one. The AI's findings have none: it is their analysis and title. A notice's is what it says. */
export const dismissedItemSchema = z.object({
  what: z.enum(["alert", "anomaly", "suspicion", "change", "finding", "answer", "notice"]), account: z.string().max(100).nullable(), id: z.string().min(1).max(500), title: z.string().trim().min(1).max(500),
}).strict();
export type DismissedItem = z.infer<typeof dismissedItemSchema>;
type Kept = DismissedItem & { at: number };

const keyOf = ({ what, account, id }: Omit<DismissedItem, "title">): string => `${what}/${account ?? ""}/${id}`;

export const dismiss = (db: DatabaseSync, projectId: string, item: DismissedItem, now: number): void => putEntry(db, projectId, "dismissed", keyOf(item), now, { ...item, at: now });
export const putBack = (db: DatabaseSync, projectId: string, item: DismissedItem): boolean => deleteEntry(db, projectId, "dismissed", keyOf(item));

/** Tells whether an item still shows. One that went on after it was put away, by its `latest`, is news again. */
export function stillShown(db: DatabaseSync, projectId: string): (what: DismissedItem["what"], item: { account?: string; id: string }, latest?: number) => boolean {
  const dismissed = new Map(readEntries<Kept>(db, projectId, "dismissed", { limit: NO_LIMIT }).map((item) => [keyOf(item), item.at]));
  return (what, { account, id }, latest = 0) => {
    const at = dismissed.get(keyOf({ what, account: account ?? null, id }));
    return at === undefined || latest > at;
  };
}

/** The notices over the page that were put away. The page writes them itself, so it leaves them out itself. */
export const dismissedNotices = (db: DatabaseSync, projectId: string): Array<Pick<DismissedItem, "account" | "id">> =>
  readEntries<Kept>(db, projectId, "dismissed", { limit: NO_LIMIT }).filter(({ what }) => what === "notice").map(({ account, id }) => ({ account, id }));

export const findingId = (analysisId: string, title: string): string => `${analysisId}/${title}`;

/** An analysis without the findings that were put away; undefined for an answer that was. */
export function shownOf(item: Analysis | Answer, isShown: ReturnType<typeof stillShown>): Analysis | Answer | undefined {
  if (item.reason === "question") return isShown("answer", item) ? item : undefined;
  return { ...item, answer: { ...item.answer, findings: item.answer.findings.filter(({ title }) => isShown("finding", { id: findingId(item.id, title) })) } };
}

const TOLD_MS = 30 * 86_400_000, TOLD = 40;
/** What the AI said that nobody wants to read again. */
export const dismissedFindings = (db: DatabaseSync, projectId: string, now: number): Array<{ title: string; at: number }> =>
  readEntries<Kept>(db, projectId, "dismissed", { since: now - TOLD_MS }).filter(({ what }) => what === "finding").slice(0, TOLD).map(({ title, at }) => ({ title, at }));
