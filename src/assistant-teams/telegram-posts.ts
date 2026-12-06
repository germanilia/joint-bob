// The Chief posts to the team's Telegram groups by choice: a team can be linked to several groups, and an answer
// normally goes only to the group it was asked in. These let the Chief see the groups and post to any of them.
import { createHash } from 'node:crypto';
import { secretAccountVariable } from '../secrets.js';
import { TELEGRAM_TOKEN_VARIABLE } from '../webhook-telegram.js';
import { deliverTeamOutbox, deliveryDatabase, enqueueTeamOutput, noticeSubject } from './delivery.js';
import { telegramDatabase, teamTelegramConnection } from './telegram-store.js';
import { TeamError, type TeamAssignment } from './store.js';

export interface TeamTelegramGroup { chatId: string; title: string | null }

/** The groups linked to the team, each with its title as Telegram gives it now (null when Telegram does not answer). */
export async function listTeamTelegramGroups(teamId: string): Promise<TeamTelegramGroup[]> {
  const connection = await teamTelegramConnection(teamId);
  if (!connection) throw new TeamError('This team is not connected to Telegram', 409);
  const token = secretAccountVariable([connection.token_account_id], TELEGRAM_TOKEN_VARIABLE);
  const chats = (await telegramDatabase()).prepare('SELECT chat_id chatId FROM assistant_team_telegram_groups WHERE team_id=? ORDER BY rowid').all(teamId) as { chatId: string }[];
  return Promise.all(chats.map(async ({ chatId }) => {
    if (!token) return { chatId, title: null };
    try {
      const response = await fetch(`${process.env.JOINT_BOB_TELEGRAM_API || 'https://api.telegram.org'}/bot${token}/getChat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chatId }), signal: AbortSignal.timeout(10_000) });
      const answer = await response.json() as { ok?: boolean; result?: { title?: string } };
      return { chatId, title: answer.ok ? answer.result?.title ?? null : null };
    } catch { return { chatId, title: null }; }
  }));
}

/** Posts the text to the chosen groups (all linked groups when none are named). The same text to the same group in one request is posted once. */
export async function postToTeamTelegramGroups(a: TeamAssignment, text: string, chatIds: string[] | null): Promise<string[]> {
  const linked = ((await telegramDatabase()).prepare('SELECT chat_id chatId FROM assistant_team_telegram_groups WHERE team_id=?').all(a.teamId) as { chatId: string }[]).map(row => row.chatId);
  if (!linked.length) throw new TeamError('This team has no linked Telegram group', 409);
  const unknown = (chatIds ?? []).filter(id => !linked.includes(id));
  if (unknown.length) throw new TeamError(`Not a group of this team: ${unknown.join(', ')}. Use team_telegram_groups to see its groups.`, 400);
  const targets = chatIds?.length ? [...new Set(chatIds)] : linked;
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 16);
  const db = await deliveryDatabase();
  for (const chatId of targets) {
    const id = `${a.id}:post:${digest}:${chatId}`;
    enqueueTeamOutput(db, { id, teamId: a.teamId, rootId: a.rootId, kind: 'notice', text, assignmentId: a.id, role: a.role, subjectId: noticeSubject(db, a.teamId, id, chatId, text), chatId, threadId: null, replyTo: 0, requestedBy: a.requestedBy });
  }
  await deliverTeamOutbox(a.teamId);
  return targets;
}
