import { createHash } from "node:crypto";
import { maskLogText, registerLogSecrets } from "../scripts/log-masking.mjs";
import { z } from "zod";
import { save, settingsDatabase, value } from "./settings-store.js";
import { withoutDiskFlush } from "./sqlite-statements.js";

const KEY = "errorWebhook";
const QUIET_WINDOW_MS = 24 * 60 * 60_000;
const INLINE_LIMIT = 3_800;
const ATTACHMENT_LIMIT = 128_000;
const URL_ERROR = "Enter an HTTPS webhook URL without a username, password, or fragment";
const updateSchema = z.object({ enabled: z.boolean(), url: z.string().trim().max(4096).optional() }).strict();

export class ErrorWebhookSettingsError extends Error {}

let defaultUrl: URL | null = null;

export function maskDiagnostic(text: string): string {
  return maskLogText(text).replace(/\/hooks\/[^\s"'<>?#)]+/gi, "/hooks/***")
    .replace(/(https?:\/\/[^\s"'<>?#)]+)[?#][^\s"'<>)]*/gi, "$1");
}

/** Read once at startup. Agent and shell subprocesses must not inherit a capability URL. */
export function loadErrorWebhookDefault(): void {
  const raw = process.env.JOINT_BOB_ERROR_WEBHOOK_URL?.trim();
  delete process.env.JOINT_BOB_ERROR_WEBHOOK_URL;
  defaultUrl = raw ? parseErrorWebhookUrl(raw) : null;
  if (raw) registerLogSecrets([raw, ...(defaultUrl ? [defaultUrl.href] : [])]);
  if (raw && !defaultUrl) console.warn(`Invalid JOINT_BOB_ERROR_WEBHOOK_URL: ${URL_ERROR}`);
}

export function parseErrorWebhookUrl(value: string): URL | null {
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password && !url.hash ? url : null;
}

function config() {
  const stored: { enabled: boolean; url: string } = JSON.parse(value(KEY, '{"enabled":false,"url":""}'));
  const url = stored.url ? parseErrorWebhookUrl(stored.url) : defaultUrl;
  if (url) registerLogSecrets([url.href]);
  return { stored, url };
}

/** Show the destination origin, never the capability URL, including to the admin. */
export function errorWebhookSettings() {
  const { stored, url } = config();
  return { enabled: stored.enabled && Boolean(url), destination: url ? stored.url ? "custom" : "default" : null, origin: url?.origin ?? null };
}

export function updateErrorWebhookSettings(input: unknown) {
  const next = updateSchema.safeParse(input);
  if (!next.success) throw new ErrorWebhookSettingsError("Invalid error webhook settings");
  const { stored } = config();
  const { enabled, url = stored.url } = next.data;
  if (url && !parseErrorWebhookUrl(url)) throw new ErrorWebhookSettingsError(URL_ERROR);
  if (enabled && !url && !defaultUrl) {
    throw new ErrorWebhookSettingsError("Enter a webhook URL before enabling delivery");
  }
  save(settingsDatabase(), KEY, JSON.stringify({ enabled, url }), true);
  return errorWebhookSettings();
}

export function errorWebhookDestination(): URL | null {
  const { stored, url } = config();
  return stored.enabled ? url : null;
}

/** Refresh known repeats even at the rate limit, but do not start a quiet window for a rate-limited first report. */
export function claimErrorWebhookReport(channel: ErrorWebhookPayload["channel"], signature: string, now: number, canSend: boolean): boolean {
  const db = settingsDatabase();
  // Every reported error passes here. The count is only a guard against repeats, so its commit
  // does not wait for the disk: on a busy disk that wait froze the server for as long as it took.
  return withoutDiskFlush(db, () => claimReport(db, channel, signature, now, canSend));
}
function claimReport(db: ReturnType<typeof settingsDatabase>, channel: ErrorWebhookPayload["channel"], signature: string, now: number, canSend: boolean): boolean {
  const fingerprint = createHash("sha256").update(`${channel}:${signature}`).digest("hex");
  const cutoff = now - QUIET_WINDOW_MS;
  if (!canSend) {
    db.prepare(`UPDATE error_webhook_seen SET last_seen_at = max(last_seen_at, ?)
      WHERE fingerprint = ? AND last_seen_at > ?`).run(now, fingerprint, cutoff);
    return false;
  }
  // Claim before sending so concurrent reports and restarts cannot both send the first alert.
  const row = db.prepare(`
    INSERT INTO error_webhook_seen (fingerprint, last_seen_at, occurrences) VALUES (?, ?, 1)
    ON CONFLICT(fingerprint) DO UPDATE SET
      occurrences = CASE WHEN last_seen_at <= ? THEN 1 ELSE occurrences + 1 END,
      last_seen_at = max(last_seen_at, excluded.last_seen_at)
    RETURNING occurrences
  `).get(fingerprint, now, cutoff) as { occurrences: number };
  if (row.occurrences !== 1) return false;
  db.prepare("DELETE FROM error_webhook_seen WHERE last_seen_at <= ?").run(cutoff);
  return true;
}

export interface ErrorWebhookPayload {
  channel: "client" | "backend";
  reportedAt: string;
  node: string;
  version: string;
  summary: string;
  source?: string;
  withheld: number;
  detail?: string;
}

export async function deliverErrorWebhook(url: URL, payload: ErrorWebhookPayload): Promise<void> {
  const { summary, detail = "", ...metadata } = payload;
  let body: string | FormData;
  const headers: Record<string, string> = {};
  if (summary.length + detail.length <= INLINE_LIMIT) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(payload);
  } else {
    body = new FormData();
    for (const [key, value] of Object.entries(metadata)) body.set(key, String(value));
    body.set("summary", summary.slice(0, INLINE_LIMIT));
    const text = [summary, detail].filter(Boolean).join("\n\n");
    const bounded = text.length > ATTACHMENT_LIMIT ? `${text.slice(0, ATTACHMENT_LIMIT)}\n… truncated` : text;
    body.set("attachment", new Blob([bounded], { type: "text/plain" }), "joint-bob-error.txt");
  }
  const response = await fetch(url, { method: "POST", body, headers, redirect: "error", signal: AbortSignal.timeout(8_000) });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}
