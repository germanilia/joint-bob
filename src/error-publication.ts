import { randomUUID } from "node:crypto";
import os from "node:os";
import { z } from "zod";
import { registerLogSecrets } from "../scripts/log-masking.mjs";
import { asNode } from "./account-context.js";
import { appVersion } from "./changelog.js";
import { deliverErrorWebhook, maskDiagnostic } from "./error-webhook.js";
import { getNtfyService } from "./ntfy.js";
import { ntfyTopicName } from "./ntfy-admin.js";
import { publishNtfyMessage, savedNtfyServer } from "./ntfy-publish.js";
import { save, settingsDatabase, value } from "./settings-store.js";

const key = "manualErrorDestinations";
const reference = z.string().uuid();
const nameFields = { id: reference.optional(), name: z.string().trim().min(1).max(100), label: z.string().trim().max(120).default("") };
const destinationSchema = z.discriminatedUnion("type", [
  z.object({ ...nameFields, type: z.literal("ntfy"), serviceId: reference, topic: ntfyTopicName }).strict(),
  z.object({ ...nameFields, type: z.literal("teams"), url: z.string().trim().max(4096).optional() }).strict(),
  z.object({ ...nameFields, type: z.literal("slack"), url: z.string().trim().max(4096).optional() }).strict(),
  z.object({ ...nameFields, type: z.literal("custom"), url: z.string().trim().max(4096).optional() }).strict(),
]);
const defaultsSchema = z.object({ conversation: reference.nullable(), system: reference.nullable() }).strict();
type Input = z.infer<typeof destinationSchema>;
type Destination = (Extract<Input, { type: "ntfy" }> | (Exclude<Input, { type: "ntfy" }> & { url: string })) & { id: string };
type Config = { destinations: Destination[]; defaults: z.infer<typeof defaultsSchema> };
export type ErrorCause = "provider" | "infrastructure" | "application" | "unknown";
export interface PublishableError {
  id: string; scope: "conversation" | "system"; cause: ErrorCause; summary: string; at: string;
  node: string; version: string; source?: string; link?: string;
}
export class ErrorPublicationError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function config(): Config {
  const stored = JSON.parse(value(key, '{"destinations":[],"defaults":{"conversation":null,"system":null}}')) as Config;
  for (const entry of stored.destinations) if (entry.type !== "ntfy") registerLogSecrets([entry.url]);
  return stored;
}

function store(settings: Config) { save(settingsDatabase(), key, JSON.stringify(settings), true); }

export function listErrorDestinations(admin = false) {
  const { destinations, defaults } = config();
  return { defaults, destinations: destinations.map(entry => {
    const common = { id: entry.id, type: entry.type, name: entry.name, label: entry.label };
    if (!admin) return common;
    return entry.type === "ntfy" ? { ...common, serviceId: entry.serviceId, topic: entry.topic } : { ...common, origin: new URL(entry.url).origin };
  }) };
}

export function saveErrorDestination(input: unknown) {
  const next = destinationSchema.parse(input);
  const settings = config();
  const previous = next.id ? settings.destinations.find(entry => entry.id === next.id) : undefined;
  if (next.id && !previous) throw new ErrorPublicationError("Destination not found", 404);
  if (!previous && settings.destinations.length >= 30) throw new ErrorPublicationError("Remove a destination before adding another");
  const id = next.id ?? randomUUID();
  let entry: Destination;
  if (next.type === "ntfy") {
    if (!getNtfyService(next.serviceId)) throw new ErrorPublicationError("Choose a saved ntfy service");
    entry = { ...next, id };
  } else {
    const raw = next.url || (previous?.type === next.type ? previous.url : "");
    const url = URL.parse(raw);
    if (url?.protocol !== "https:" || url.username || url.password || url.hash) throw new ErrorPublicationError("Enter an HTTPS webhook URL without a username, password, or fragment");
    registerLogSecrets([raw, url.href]);
    entry = { ...next, id, url: url.href };
  }
  const index = settings.destinations.findIndex(item => item.id === id);
  if (index === -1) settings.destinations.push(entry);
  else settings.destinations[index] = entry;
  store(settings);
  return { id };
}

export function removeErrorDestination(id: string) {
  const settings = config();
  settings.destinations = settings.destinations.filter(entry => entry.id !== id);
  for (const scope of ["conversation", "system"] as const) if (settings.defaults[scope] === id) settings.defaults[scope] = null;
  store(settings);
}

export function saveErrorDefaults(input: unknown) {
  const defaults = defaultsSchema.parse(input);
  const settings = config();
  for (const id of Object.values(defaults)) if (id && !settings.destinations.some(entry => entry.id === id)) throw new ErrorPublicationError("Choose a saved destination");
  store({ ...settings, defaults });
  return { defaults };
}

function causeOf(summary: string, source?: string): ErrorCause {
  if (/\brate[_ -]?limit|\bquota[_ -]?(?:exceeded|exhausted)|usage limit|hit your [\w -]*limit|too many requests|insufficient_quota|\b429\b|model unavailable|provider authentication/i.test(summary)) return "provider";
  if (/\b(?:SQLITE_\w+|ECONN\w+|EPIPE|ENOSPC|ETIMEDOUT)\b|database|could not reach relay|node is (?:offline|unreachable)|network/i.test(summary)) return "infrastructure";
  return source === "client" || /\b(?:TypeError|ReferenceError|SyntaxError|AssertionError)\b/.test(summary) ? "application" : "unknown";
}

export function manualError(scope: PublishableError["scope"], id: string, diagnostic: string, at: string, source?: string, cause?: ErrorCause): PublishableError {
  // Only share a bounded first line, never a stack, request body or transcript.
  const summary = maskDiagnostic(diagnostic.split(/\r?\n/, 1)[0])
    .replace(/https?:\/\/[^\s<>"']+/gi, "[URL]")
    .replace(/(?:[A-Za-z]:\\[^\s<>"']+|\/(?:[\w.-]+\/)+[^\s<>"']*)/g, "[path]")
    .replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 600);
  return { id, scope, cause: cause ?? causeOf(summary, source), summary: summary || "No error summary recorded", at, node: os.hostname(), version: appVersion(), ...(source ? { source } : {}) };
}

function publicationDb() {
  const db = settingsDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS manual_system_errors (sequence INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, report TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS manual_error_deliveries (error_key TEXT NOT NULL, destination TEXT NOT NULL, state TEXT NOT NULL, started_at INTEGER NOT NULL, PRIMARY KEY (error_key, destination));`);
  return db;
}

export function recordSystemError(channel: "client" | "backend", summary: string, now = Date.now()): void {
  const report = manualError("system", randomUUID(), summary, new Date(now).toISOString(), channel);
  const db = publicationDb();
  db.prepare("INSERT INTO manual_system_errors (id, report) VALUES (?, ?)").run(report.id, JSON.stringify(report));
  db.exec("DELETE FROM manual_error_deliveries WHERE error_key IN (SELECT 'system:' || id FROM manual_system_errors WHERE sequence <= (SELECT max(sequence) - 100 FROM manual_system_errors)); DELETE FROM manual_system_errors WHERE sequence <= (SELECT max(sequence) - 100 FROM manual_system_errors)");
}

export function recentSystemErrors(): PublishableError[] {
  return publicationDb().prepare("SELECT report FROM manual_system_errors ORDER BY sequence DESC").all().map(row => JSON.parse(String(row.report)) as PublishableError);
}

export function getSystemError(id: string): PublishableError | undefined {
  const row = publicationDb().prepare("SELECT report FROM manual_system_errors WHERE id = ?").get(id);
  return row ? JSON.parse(String(row.report)) as PublishableError : undefined;
}

const causeLabels: Record<ErrorCause, string> = { provider: "LLM / provider", infrastructure: "Infrastructure", application: "Application", unknown: "Unknown cause" };
export function errorMessageLines(report: PublishableError): string[] {
  return [`Joint Bob ${report.scope} error · ${causeLabels[report.cause]}`, report.summary, `${report.node} · ${report.at} · v${report.version}${report.source ? ` · ${report.source}` : ""}`];
}

function escapeMarkup(text: string) { return text.replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!); }
export function renderErrorMessage(type: "teams" | "slack" | "custom", report: PublishableError) {
  const lines = errorMessageLines(report);
  if (type === "teams") return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null,
    content: { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.2",
      body: lines.map((text, index) => ({ type: "TextBlock", text: text.replace(/[\\`*_{}\[\]<>]/g, "\\$&"), wrap: true, ...(index === 0 ? { weight: "Bolder" } : {}) })),
      ...(report.link ? { actions: [{ type: "Action.OpenUrl", title: "Open conversation", url: report.link }] } : {}) } }] };
  if (type === "slack") return { text: escapeMarkup(lines.join("\n")), blocks: [
    ...lines.map(text => ({ type: "section", text: { type: "plain_text", text } })),
    ...(report.link ? [{ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open conversation" }, url: report.link, action_id: "open_conversation" }] }] : []),
  ] };
  return { ...report, reportedAt: report.at, channel: report.source === "client" ? "client" as const : "backend" as const, withheld: 0 };
}

async function deliver(destination: Destination, report: PublishableError): Promise<void> {
  if (destination.type === "ntfy") {
    const [title, ...lines] = errorMessageLines(report);
    await publishNtfyMessage(asNode(() => savedNtfyServer(destination.serviceId)), destination.topic, { title, message: [...lines, ...(report.link ? [report.link] : [])].join("\n"), tags: ["warning"] });
  } else if (destination.type === "custom") {
    await deliverErrorWebhook(new URL(destination.url), { ...report, reportedAt: report.at, channel: report.source === "client" ? "client" : "backend", withheld: 0 });
  } else {
    const response = await fetch(destination.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(renderErrorMessage(destination.type, report)), redirect: "error", signal: AbortSignal.timeout(8_000) });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }
}

type Delivery = "accepted" | "sending" | "uncertain";
export async function publishOccurrence(report: PublishableError, destinationId: string, send: () => Promise<void>): Promise<Delivery> {
  const db = publicationDb();
  const errorKey = `${report.scope}:${report.id}`;
  const now = Date.now();
  const inserted = db.prepare("INSERT OR IGNORE INTO manual_error_deliveries VALUES (?, ?, 'sending', ?)").run(errorKey, destinationId, now);
  if (!inserted.changes) {
    const existing = db.prepare("SELECT state, started_at FROM manual_error_deliveries WHERE error_key = ? AND destination = ?").get(errorKey, destinationId) as { state: Delivery; started_at: number };
    return existing.state === "sending" && now - existing.started_at > 60_000 ? "uncertain" : existing.state;
  }
  let state: Delivery;
  try { await send(); state = "accepted"; }
  catch { state = "uncertain"; }
  db.prepare("UPDATE manual_error_deliveries SET state = ? WHERE error_key = ? AND destination = ?").run(state, errorKey, destinationId);
  return state;
}

export async function publishManualError(report: PublishableError, id: string, test = false) {
  const destination = config().destinations.find(entry => entry.id === id);
  if (!destination) throw new ErrorPublicationError("Destination not found", 404);
  if (destination.type === "ntfy" && !asNode(() => getNtfyService(destination.serviceId))) throw new ErrorPublicationError("The saved ntfy service was removed. Edit this destination in Settings.");
  const state = test ? await deliver(destination, report).then(() => "accepted", () => "uncertain") : await publishOccurrence(report, id, () => deliver(destination, report));
  return { state, name: destination.name, type: destination.type };
}
