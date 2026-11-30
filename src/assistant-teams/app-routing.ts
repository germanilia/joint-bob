// Which of a team's open conversations a message typed in the app belongs to.
import { systemAiSettings } from '../system-ai-config.js';
import { systemDecisionKeyOrRelay } from '../decision-relay-proxy.js';
import { decisionModelTarget } from '../classifiers/conversation-routing.js';
import { askSystemOneChoices } from '../classifiers/typesafe.js';
import { teamSubjectQuestion } from './questions.js';
import type { TeamRoute, TeamSubject } from './store.js';

/** How sure the decision model must be before a message is filed without asking the person. */
export const ROUTING_CONFIDENCE = 0.6;
/** Conversations older than this are not offered: a message then starts a new one. */
export const OPEN_CONVERSATION_DAYS = 7;

/** One open conversation as the decision model sees it: its title, then what was last asked and answered. */
export interface OpenConversation { id: string; title: string; lastAsked: string; lastAnswer: string }

/**
 * Picks the conversation for `message`: a new one when none is open, otherwise the decision model's choice.
 * `clarify` means the person is asked, which is also the answer when the model is unsure or cannot be reached.
 */
export async function routeAppMessage(teamId: string, message: string, open: OpenConversation[]): Promise<TeamRoute> {
  if (!open.length) return { kind: 'new' };
  const subjects: TeamSubject[] = open.map(item => ({
    id: item.id, teamId, title: item.title.slice(0, 160),
    summary: `Last asked: ${item.lastAsked.slice(0, 300)}\nLast answer: ${item.lastAnswer.slice(0, 300)}`,
  }));
  try {
    const model = systemAiSettings().decision.model;
    const selected = await decisionModelTarget(model, await systemDecisionKeyOrRelay(model));
    if (!selected) return { kind: 'clarify' };
    const question = teamSubjectQuestion(subjects);
    const state = JSON.stringify({ message: { sender: 'human', text: message.slice(0, 4000) }, history: [], subjects });
    if (state.length > selected.target.stateCharacters) return { kind: 'clarify' };
    const answer = (await askSystemOneChoices(selected.target, state, { subject: question }, selected.apiKey))?.subject;
    if (!answer || !Object.hasOwn(question.criteria, answer.choice) || !(answer.confidence >= ROUTING_CONFIDENCE)) return { kind: 'clarify' };
    if (answer.choice === 'new') return { kind: 'new' };
    if (answer.choice === 'clarify') return { kind: 'clarify' };
    return { kind: 'continue', subjectId: subjects[Number(answer.choice.slice('subject_'.length))].id };
  } catch (error) {
    console.warn('Team message routing asked the person:', error instanceof Error ? error.message : error);
    return { kind: 'clarify' };
  }
}
