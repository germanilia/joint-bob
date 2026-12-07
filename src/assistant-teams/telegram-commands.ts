import { secretAccountVariable } from '../secrets.js';
import { telegramSetCommands, TELEGRAM_TOKEN_VARIABLE } from '../webhook-telegram.js';
import { getPersonalAssistantById } from '../personal-assistants.js';
import { getTeam, listTeamAgents, teamCoordinator } from './store.js';
import { teamTelegramConnection } from './telegram-store.js';

/** Rebuilds the bot's "/" menu from the member list: one command per role. */
export async function refreshTeamCommands(teamId: string): Promise<void> {
  const known = await teamTelegramConnection(teamId);
  if (!known) return;
  const token = secretAccountVariable([known.token_account_id], TELEGRAM_TOKEN_VARIABLE);
  if (!token) throw new Error('Team bot secret unavailable');
  const team = await getTeam(teamId), coordinator = await teamCoordinator(team);
  const commands = await Promise.all((await listTeamAgents(teamId)).map(async member => {
    const name = (await getPersonalAssistantById(member.assistantId))?.name ?? member.role;
    return { command: member.role, description: `${name}${member.role === coordinator ? ' (coordinator)' : ''}`.slice(0, 256) };
  }));
  const own = [{ command: 'status', description: 'What the team is doing' }, { command: 'cancel', description: 'Stop a request' }, { command: 'retry', description: 'Run a stopped request again' }, { command: 'help', description: 'What the team can do' }];
  // A menu set earlier for group chats (by @BotFather or the bot's earlier owner) wins over the default there, so both are set.
  await telegramSetCommands(token, [...commands, ...own]);
  await telegramSetCommands(token, [...commands, ...own], { type: 'all_group_chats' });
}
