// Which of a team's open conversations a message typed in the app belongs to.
import { systemAiSettings } from '../system-ai-config.js';
import { systemDecisionKeyOrRelay } from '../decision-relay-proxy.js';
import { decisionModelTarget } from '../classifiers/conversation-routing.js';
import { askSystemOneChoices } from '../classifiers/typesafe.js';
import { teamSubjectQuestion } from './questions.js';
import type { TeamRoute, TeamSubject } from './store.js';

/** Conversations older than this are not offered: a message then starts a new one. */
export const OPEN_CONVERSATION_DAYS = 7;

/** One open conversation as the decision model sees it: its title, then what was last asked and answered. */
export interface OpenConversation { id: string; title: string; lastAsked: string; lastAnswer: string }

/**
 * Picks the conversation for `message`: a new one when none is open, otherwise the decision model's choice.
 * The person is never asked. Without a choice from the model the message continues the most recently
 * active conversation, which is the first of `open`.
 */
export async function routeAppMessage(teamId: string, message: string, open: OpenConversation[]): Promise<Exclude<TeamRoute, { kind: 'clarify' }>> {
  if (!open.length) return { kind: 'new' };
  const latest = { kind: 'continue', subjectId: open[0].id } as const;
  const subjects: TeamSubject[] = open.map(item => ({
    id: item.id, teamId, title: item.title.slice(0, 160),
    summary: `Last asked: ${item.lastAsked.slice(0, 300)}\nLast answer: ${item.lastAnswer.slice(0, 300)}`,
  }));
  try {
    const model = systemAiSettings().decision.model;
    const selected = await decisionModelTarget(model, await systemDecisionKeyOrRelay(model));
    if (!selected) return latest;
    const question = teamSubjectQuestion(subjects);
    const state = JSON.stringify({ message: { sender: 'human', text: message.slice(0, 4000) }, history: [], subjects });
    if (state.length > selected.target.stateCharacters) return latest;
    const choice = (await askSystemOneChoices(selected.target, state, { subject: question }, selected.apiKey))?.subject?.choice;
    if (!choice || !Object.hasOwn(question.criteria, choice) || choice === 'clarify') return latest;
    if (choice === 'new') return { kind: 'new' };
    return { kind: 'continue', subjectId: subjects[Number(choice.slice('subject_'.length))].id };
  } catch (error) {
    console.warn('Team message routing continued the latest conversation:', error instanceof Error ? error.message : error);
    return latest;
  }
}
