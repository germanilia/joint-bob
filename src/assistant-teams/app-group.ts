// With a default Telegram group, the team's chat in the app and that group are one conversation. A message typed in the
// app is posted to the group by the team's bot, signed with the writer's name, and then handled exactly as a message
// written in the group: the same reply setting, the same decision, the same answer, seen in both places.
import { createHash } from 'node:crypto';
import { listLocalUsers, replicatedUserByAccount } from '../auth.js';
import { secretAccountVariable } from '../secrets.js';
import { TELEGRAM_TOKEN_VARIABLE, telegramParts } from '../webhook-telegram.js';
import { recheckTeamActor, requireTeamExecution, type TeamMember } from './access.js';
import { conversationDatabase, getTeamMessage, persistTeamMessage, type StoredTeamMessage, type TeamAttachment } from './conversations.js';
import { attachmentLabel } from './app-files.js';
import { APP_SENDER, teamDefaultChat, teamTelegramConnection } from './telegram-store.js';
import { TeamError, type TeamRole } from './store.js';

export interface TeamAppMessage { id: string; chatId: string; telegramMessageId: number }
export interface TeamAppMessageInput { role: TeamRole | null; message: string; requestId: string; subjectId: string | null; attachments?: TeamAttachment[] }

/** The newest message of a conversation in the group, so a reply from the app continues that conversation there. */
function latestInSubject(chatId: string, teamId: string, subjectId: string, db: Awaited<ReturnType<typeof conversationDatabase>>): number {
  if (!db.prepare('SELECT 1 FROM assistant_team_subjects WHERE team_id=? AND id=? AND chat_id=?').get(teamId, subjectId, chatId)) throw new TeamError('Unknown conversation', 404);
  const row = db.prepare(`SELECT MAX(m.message_id) latest FROM assistant_team_messages m WHERE m.team_id=? AND m.chat_id=? AND (
    m.id IN (SELECT message_id FROM assistant_team_message_subjects WHERE team_id=? AND subject_id=?)
    OR EXISTS (SELECT 1 FROM assistant_team_outputs o WHERE o.team_id=m.team_id AND o.chat_id=m.chat_id AND o.message_id=m.message_id AND o.subject_id=?))`).get(teamId, chatId, teamId, subjectId, subjectId) as { latest: number | null };
  if (!row.latest) throw new TeamError('This conversation has nothing in the group to reply to', 409);
  return row.latest;
}

/** Telegram's updates are positive; a message from the app gets a negative one, the same for the same request. */
const appUpdateId = (requestId: string): number => -Number.parseInt(createHash('sha256').update(requestId).digest('hex').slice(0, 13), 16);

/** Sends one message to the group, as a reply when given one; its Telegram message ID. */
async function sendToGroup(token: string, chatId: string, text: string, replyTo: number | null): Promise<number> {
  const response = await fetch(`${process.env.JOINT_BOB_TELEGRAM_API || 'https://api.telegram.org'}/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ chat_id: chatId, text, ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}) }),
  });
  const answer = await response.json().catch(() => ({})) as { ok?: boolean; description?: string; result?: { message_id?: number } };
  const messageId = answer.result?.message_id;
  if (!answer.ok || !Number.isSafeInteger(messageId) || messageId! <= 0) throw new TeamError(`Telegram did not take the message: ${answer.description ?? `status ${response.status}`}`, 502);
  return messageId!;
}

/** Posts the person's message to the group and hands it to the team. The same request ID is posted once. */
export async function postAppMessageToTeamGroup(member: TeamMember, chatId: string, input: TeamAppMessageInput): Promise<TeamAppMessage> {
  await recheckTeamActor(member); await requireTeamExecution(member.teamId, member.accountId);
  const known = await getTeamMessage(member.teamId, input.requestId);
  if (known) {
    if (known.accountId !== member.accountId || known.chatId !== chatId) throw new TeamError('Request ID belongs to another message', 409);
    return { id: known.id, chatId, telegramMessageId: known.telegramMessageId };
  }
  const db = await conversationDatabase();
  const replyTo = input.subjectId ? latestInSubject(chatId, member.teamId, input.subjectId, db) : null;
  // A member chosen in the app is called as it would be in the group.
  // The group sees a file by name; the team reads it whole from the stored attachment.
  const attachments = input.attachments ?? [];
  const text = [`${input.role ? `/${input.role} ` : ''}${input.message}`, ...attachments.map(attachmentLabel)].join('\n');
  const connection = await teamTelegramConnection(member.teamId);
  const token = connection && secretAccountVariable([connection.token_account_id], TELEGRAM_TOKEN_VARIABLE);
  if (!token) throw new TeamError("The team's Telegram bot is not connected, so the message could not reach its group", 409);
  // fix: Telegram takes at most 4096 characters, so a long app message was refused ("message is too long", Contigos
  // 2026-12-08). It goes in parts; the team reads the whole text, kept on the first part, which later replies answer.
  let messageId: number | undefined;
  for (const part of telegramParts(`${member.username} (app): ${text}`)) {
    const sent = await sendToGroup(token, chatId, part, messageId ?? replyTo);
    messageId ??= sent;
  }
  const message: StoredTeamMessage = {
    id: input.requestId, teamId: member.teamId, accountId: member.accountId, telegramUserId: `${APP_SENDER}${member.accountId}`, chatId,
    telegramMessageId: messageId!, threadId: null, replyToMessageId: replyTo, text, revision: 1, createdAt: new Date().toISOString(),
    entities: [], attachments, albumId: null, unsupported: [], output: false, senderName: member.username, origin: 'app',
  };
  await persistTeamMessage(message, appUpdateId(input.requestId), false);
  return { id: message.id, chatId, telegramMessageId: messageId! };
}

/** A message of the group that is not a request: people talking, or what the team posted on its own. */
export interface TeamChatEntry { id: string; author: string; role: TeamRole | null; mine: boolean; text: string; createdAt: string }
/** What the app shows beside the requests: the default group, its other messages, and who wrote each request. */
export interface TeamChatView { defaultChat: string | null; messages: TeamChatEntry[]; authors: Record<string, { name: string | null; mine: boolean; messageId?: string }> }
/** What the team posts that the app does not already show with a request: its own notes and its questions. */
const SHOWN_OUTPUTS = ['notice', 'clarify', 'inquiry', 'signin'];
const CHAT_MESSAGES = 200;

export async function teamChatView(member: TeamMember): Promise<TeamChatView> {
  const db = await conversationDatabase(), chatId = await teamDefaultChat(member.teamId);
  const enrolled = new Map((db.prepare('SELECT account_id accountId,telegram_id telegramId,name FROM assistant_team_telegram_members WHERE team_id=?').all(member.teamId) as { accountId: string; telegramId: string; name: string }[]).map(row => [row.telegramId, row]));
  const myTelegram = [...enrolled.values()].find(row => row.accountId === member.accountId)?.telegramId;
  const accountName = (accountId: string): string | null => accountId === member.accountId ? member.username
    : replicatedUserByAccount(accountId)?.username ?? listLocalUsers().find(user => user.accountId === accountId)?.username ?? null;
  const said = (source: StoredTeamMessage | (Partial<StoredTeamMessage> & { accountId: string; chatId: string })) => {
    if (source.chatId === 'browser') return { name: accountName(source.accountId), mine: source.accountId === member.accountId };
    const sender = source.telegramUserId ?? '';
    return { name: source.senderName ?? enrolled.get(sender)?.name ?? null, mine: sender === `${APP_SENDER}${member.accountId}` || (!!myTelegram && sender === myTelegram) };
  };
  const roots = db.prepare("SELECT id,record FROM assistant_team_roots WHERE team_id=?").all(member.teamId) as { id: string; record: string }[];
  const authors: TeamChatView['authors'] = {}, sources = new Set<string>();
  for (const row of roots) {
    const source = (JSON.parse(row.record) as { source: StoredTeamMessage }).source;
    authors[row.id] = { ...said(source), messageId: source.id }; sources.add(source.id);
  }
  if (!chatId) return { defaultChat: null, messages: [], authors };
  const kinds = new Map<number, string>();
  for (const row of db.prepare("SELECT record FROM assistant_team_outbox WHERE team_id=? AND state='sent'").all(member.teamId) as { record: string }[]) {
    const sent = JSON.parse(row.record) as { id: string; chatId: string; receiptId: number | null; kind: string };
    // A report/automation/subteam announcement (:notice:) mirrors a request answer already shown in requests.
    if (sent.chatId === chatId && sent.receiptId && !sent.id.includes(':notice:')) kinds.set(sent.receiptId, sent.kind);
  }
  const roles = new Map((db.prepare('SELECT message_id messageId,role FROM assistant_team_outputs WHERE team_id=? AND chat_id=?').all(member.teamId, chatId) as { messageId: number; role: string }[]).map(row => [row.messageId, row.role]));
  const stored = (db.prepare('SELECT record FROM assistant_team_messages WHERE team_id=? AND chat_id=? ORDER BY rowid DESC LIMIT ?').all(member.teamId, chatId, CHAT_MESSAGES) as { record: string }[])
    .map(row => JSON.parse(row.record) as StoredTeamMessage).reverse();
  const messages: TeamChatEntry[] = [];
  for (const message of stored) {
    if (message.output) {
      if (!SHOWN_OUTPUTS.includes(kinds.get(message.telegramMessageId) ?? '')) continue;
      const role = roles.get(message.telegramMessageId) ?? null;
      messages.push({ id: message.id, author: role ?? 'team', role, mine: false, text: message.text, createdAt: message.createdAt });
    } else if (!sources.has(message.id) && message.text.trim()) {
      const who = said(message);
      messages.push({ id: message.id, author: who.name ?? 'Someone in the group', role: null, mine: who.mine, text: message.text, createdAt: message.createdAt });
    }
  }
  return { defaultChat: chatId, messages, authors };
}
