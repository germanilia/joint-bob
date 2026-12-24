// Sends an alert or a report about a project's AWS costs to the channels Joint Bob already has. A channel that fails
// does not keep the others from being tried, and how each one took it is kept with what was sent.
import { userIdForAccount } from "../auth.js";
import type { Channels } from "../aws-costs/config.js";
import type { Alert } from "../aws-costs/rules.js";
import { getClusterNode } from "../cluster.js";
import { publishNtfyMessage, savedNtfyServer } from "../ntfy-publish.js";
import { adminAccountId } from "../ownership.js";
import { notifyProject } from "../push.js";
import { sendTelegram } from "./telegram-delivery.js";
import { projectAudience } from "./realtime.js";

/** `page` is the tab of the AWS costs page it opens. */
export interface CostMessage { title: string; text: string; page: string }
export type Delivery = Alert["deliveries"][number];

/** ntfy and Telegram take about 4,000 characters; a phone's notification shows far fewer. */
const MESSAGE_LIMIT = 3_500;
const PUSH_LIMIT = 300;
const cut = (text: string, limit: number): string => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

const pagePath = (projectId: string, page: string): string => `/?${new URLSearchParams({ projectId, awsCosts: page })}`;

const TELEGRAM_FAILURES: Record<string, string> = { blocked: "The Telegram bot or group is not connected to its assistant any more", rejected: "Telegram refused the message" };

async function attempt(channel: string, send: () => Promise<Omit<Delivery, "channel">>): Promise<Delivery> {
  try { return { channel, ...await send() }; }
  catch (error) { return { channel, status: "failed", error: (error as Error).message }; }
}

/** Sends to every channel at once. Runs as the person who set the costs up, whose ntfy servers and devices are used. */
export async function deliverCostMessage(projectId: string, ownerAccountId: string | null, channels: Channels, message: CostMessage): Promise<Delivery[]> {
  const path = pagePath(projectId, message.page), { url } = await getClusterNode(), text = cut(`${message.text}${url ? `\n\n${url.replace(/\/$/, "")}${path}` : ""}`, MESSAGE_LIMIT);
  const { ntfy, telegram } = channels, sends: Array<Promise<Delivery>> = [];
  if (channels.inApp) sends.push(attempt("inApp", async () => {
    (await projectAudience(projectId))({ type: "awsCostAlert", projectId, title: message.title, text: message.text, page: message.page });
    return { status: "sent" };
  }));
  if (channels.push) sends.push(attempt("push", async () => {
    const userId = userIdForAccount(ownerAccountId ?? adminAccountId() ?? "");
    const reached = Boolean(userId) && await notifyProject(userId!, projectId, message.title, cut(message.text, PUSH_LIMIT), path);
    return reached ? { status: "sent" } : { status: "failed", error: "No device is set to get this project's notifications" };
  }));
  if (ntfy) sends.push(attempt("ntfy", async () => {
    await publishNtfyMessage(savedNtfyServer(ntfy.serviceId), ntfy.topic, { title: message.title, message: text, tags: ["money_with_wings"] });
    return { status: "sent" };
  }));
  if (telegram) sends.push(attempt("telegram", async () => {
    const outcome = await sendTelegram(telegram.teamId, telegram.chatId, `${message.title}\n\n${text}`);
    if (outcome === "sent" || outcome === "uncertain") return { status: outcome };
    return { status: "failed", error: TELEGRAM_FAILURES[outcome] };
  }));
  return Promise.all(sends);
}

const LISTED = 10;

/** One message for everything a rule found in one check, however much that was. */
export function alertMessage(project: string, alerts: Alert[]): CostMessage {
  const [first] = alerts, page = "alerts";
  if (alerts.length === 1) return { title: `${project}: ${first.title}`, text: first.text, page };
  const more = alerts.length - LISTED;
  return { title: `${project}: ${first.rule} (${alerts.length})`, text: [...alerts.slice(0, LISTED).map((alert) => `• ${alert.title}`), ...(more > 0 ? [`and ${more} more`] : [])].join("\n"), page };
}
