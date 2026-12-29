// Sends an alert or a report about a project's AWS costs to the channels Joint Bob already has. A channel that fails
// does not keep the others from being tried, and how each one took it is kept with what was sent.
import { z } from "zod";
import { adviceOn, kindOf } from "../../public/app/aws-costs-advice.js";
import { userIdForAccount } from "../auth.js";
import type { AlertRule, Channels } from "../aws-costs/config.js";
import type { Alert } from "../aws-costs/rules.js";
import type { Owner } from "../aws-costs/store.js";
import { getClusterNode } from "../cluster.js";
import { publishNtfyMessage, savedNtfyServer } from "../ntfy-publish.js";
import { adminAccountId } from "../ownership.js";
import { notifyProject } from "../push.js";
import { ALERTS, askMachine } from "./aws-cost-link.js";
import { whilePeerOptional } from "./peer-availability.js";
import { projectAudience } from "./realtime.js";
import { listRuntimePeers } from "./runtime-peers.js";
import { sendTelegram } from "./telegram-delivery.js";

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

/** Shows a message on the open pages of everyone here who sees the project. */
async function showHere(projectId: string, { title, text, page }: CostMessage): Promise<void> {
  (await projectAudience(projectId))({ type: "awsCostAlert", projectId, title, text, page });
}

/** Sends a message to the devices of someone here, or of the admin. Answers whether it reached one. */
async function pushHere(projectId: string, accountId: string | null, { title, text, page }: CostMessage): Promise<boolean> {
  const userId = userIdForAccount(accountId ?? adminAccountId() ?? "");
  return Boolean(userId) && notifyProject(userId!, projectId, title, cut(text, PUSH_LIMIT), pagePath(projectId, page));
}

/** A message about costs that another machine reads, for the people of this one, where its admin saved their settings. */
export const takenAlertSchema = z.object({ projectId: z.string().min(1).max(200), channel: z.enum(["inApp", "push"]), title: z.string().max(MESSAGE_LIMIT), text: z.string().max(MESSAGE_LIMIT), page: z.string().max(40) }).strict();
type TakenAlert = z.infer<typeof takenAlertSchema>;

/** Answers whether it reached them. An open page is not waited for. */
export async function takeAlert({ projectId, channel, ...message }: TakenAlert): Promise<boolean> {
  if (channel === "push") return pushHere(projectId, null, message);
  await showHere(projectId, message);
  return true;
}

/** Whose costs a message is about, and who is told. */
type Addressee = Owner & { projectId: string };
/** What follows an alert waits no longer than this for a machine that sleeps, and one that is known to be away is only asked now and then. */
const THERE_MS = 5_000;

/** Has the other machines that the costs were saved from tell their people. Answers what each of them said. */
async function tellThere({ projectId, nodeIds }: Addressee, channel: TakenAlert["channel"], { title, text, page }: CostMessage): Promise<Array<{ reached: boolean }>> {
  if (!nodeIds.length) return [];
  const alert: TakenAlert = { projectId, channel, title: cut(title, MESSAGE_LIMIT), text: cut(text, MESSAGE_LIMIT), page }, peers = (await listRuntimePeers(projectId)).filter(({ id }) => nodeIds.includes(id));
  return whilePeerOptional(() => Promise.all(peers.map((peer) => askMachine(peer, ALERTS, alert, THERE_MS) as Promise<{ reached: boolean }>)));
}

/** Sends to every channel at once. Runs as the person who set the costs up, whose ntfy servers and devices are used. */
export async function deliverCostMessage(to: Addressee, channels: Channels, message: CostMessage): Promise<Delivery[]> {
  const { projectId } = to, { url } = await getClusterNode(), text = cut(`${message.text}${url ? `\n\n${url.replace(/\/$/, "")}${pagePath(projectId, message.page)}` : ""}`, MESSAGE_LIMIT);
  const { ntfy, telegram } = channels, sends: Array<Promise<Delivery>> = [];
  if (channels.inApp) sends.push(attempt("inApp", async () => {
    await showHere(projectId, message);
    await tellThere(to, "inApp", message);
    return { status: "sent" };
  }));
  if (channels.push) sends.push(attempt("push", async () => {
    // A phone can be known to several machines, and gets it once.
    const reached = await pushHere(projectId, to.ownerAccountId, message) || (await tellThere(to, "push", message)).some((there) => there.reached);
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

/** One message for everything a rule found in one check, however much that was. What to do comes first, because a phone shows only the beginning. */
export function alertMessage(project: string, { condition }: Pick<AlertRule, "condition">, alerts: Alert[]): CostMessage {
  const [first] = alerts, page = "alerts";
  if (alerts.length === 1) return { title: `${project}: ${first.title}`, text: `${adviceOn(kindOf(first, condition.kind), `${first.title}\n${first.text}`).advice}\n\n${first.text}`, page };
  const more = alerts.length - LISTED;
  return { title: `${project}: ${first.rule} (${alerts.length})`, text: [...alerts.slice(0, LISTED).map((alert) => `• ${alert.title}`), ...(more > 0 ? [`and ${more} more`] : [])].join("\n"), page };
}
