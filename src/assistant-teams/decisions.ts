import { randomUUID } from 'node:crypto';
import { systemAiSettings, type DecisionModelId } from '../system-ai-config.js';
import { systemDecisionKeyOrRelay } from '../decision-relay-proxy.js';
import { decisionModelTarget } from '../classifiers/conversation-routing.js';
import { askSystemOneChoices, type SystemOneChoice, type SystemOneTarget, type SystemOneQuestion } from '../classifiers/typesafe.js';
import { getTeam, teamCoordinator, teamRolesSync, announceTeamChange, type AssistantTeam, type TeamMessage, type TeamRole, type TeamRoute, type TeamSettings, type TeamSubject } from './store.js';
import { conversationDatabase, getTeamMessage, listTeamHistory, directTeamTargets, teamReplyRoute, teamSubjectCandidates, type StoredTeamMessage } from './conversations.js';
import { authorizeTeamTelegram } from './telegram.js';
import { teamTelegramConnection } from './telegram-store.js';
import { validTeamThresholds, TEAM_ATTENTION_QUESTION, TEAM_MEMORY_QUESTION, teamSubjectQuestion } from './questions.js';

export interface TeamDecision { requestId?: string; attention: 'act' | 'ask' | 'silent' | 'direct'; targets: TeamRole[]; route: TeamRoute; learn: boolean }
export type TeamDecisionFailureCode = 'invalid_input' | 'invalid_settings' | 'access_denied' | 'credentials_unavailable' | 'target_unavailable' | 'evidence_unavailable' | 'decision_unavailable_or_invalid' | 'stale_input';
export interface TeamDecisionRecord {
  id: string; teamId: string; messageId: string; messageRevision: number; createdAt: string;
  model: DecisionModelId | null; target: SystemOneTarget | null;
  settingsRevision: number; settings: TeamSettings;
  evidenceMessageIds: string[]; evidenceRevisions: Record<string, number>; subjectIds: string[];
  answers: Record<string, SystemOneChoice> | null; result: TeamDecision | null;
  status: 'pending' | 'decided' | 'failed';
  waitingReason: 'subject_clarification' | 'decision_failed' | null;
  failure: { code: TeamDecisionFailureCode; message: string } | null;
}
export function proactiveDisposition(choice: 'act' | 'none', confidence: number, settings: TeamSettings): 'act' | 'ask' | 'silent' {
  if (!validTeamThresholds(settings) || !Number.isFinite(confidence) || confidence < 0 || confidence > 1 || choice !== 'act') return 'silent';
  return confidence > settings.actThreshold ? 'act' : confidence > settings.askThreshold ? 'ask' : 'silent';
}
async function decisionDatabase() {
  const db = await conversationDatabase();
  db.exec('CREATE TABLE IF NOT EXISTS assistant_team_decisions (id TEXT PRIMARY KEY, team_id TEXT NOT NULL, message_id TEXT NOT NULL, record TEXT NOT NULL)');
  return db;
}
async function persist(record: TeamDecisionRecord) {
  (await decisionDatabase()).prepare('INSERT INTO assistant_team_decisions VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(record.id, record.teamId, record.messageId, JSON.stringify(record));
  announceTeamChange(record.teamId);
}
/** Internal read seam; HTTP consumers must authorize team membership first. Newest attempts first. */
export async function listTeamDecisions(teamId: string, limit = 100): Promise<TeamDecisionRecord[]> {
  const count = Number.isSafeInteger(limit) ? Math.max(1, Math.min(1000, limit)) : 100;
  return (await decisionDatabase()).prepare('SELECT record FROM assistant_team_decisions WHERE team_id=? ORDER BY rowid DESC LIMIT ?').all(teamId, count).map(row => JSON.parse(row.record as string) as TeamDecisionRecord);
}
async function authorized(message: StoredTeamMessage): Promise<boolean> {
  if (message.output) return false;
  try { return (await authorizeTeamTelegram(message.teamId, message.chatId, message.telegramUserId)).accountId === message.accountId; }
  catch { return false; }
}
interface DecisionHistoryItem {
  message: StoredTeamMessage;
  sender: 'human' | 'team';
  role?: TeamRole;
  subjectId?: string;
}
interface PendingProposalBrief {
  id: string;
  summary: string;
  proposedByRole: TeamRole;
  createdAt: string;
}
// Projection only: the full source and edit versions remain in the conversation ledger.
/** Who the team is, so the model can tell a message meant for the team from talk between people. */
interface TeamIdentity { coordinator: TeamRole | null; roles: TeamRole[]; botName: string | null }
function evidence(message: StoredTeamMessage, history: DecisionHistoryItem[], candidates: TeamSubject[], pendingProposals: PendingProposalBrief[], budget: number, redact: (text: string) => string, team: TeamIdentity) {
  const projectMessage = (m: StoredTeamMessage, extra?: { sender: 'human' | 'team'; role?: TeamRole; subjectId?: string }) => ({
    id: m.id, revision: m.revision, accountId: m.accountId,
    ...(extra ? { sender: extra.sender, ...(extra.role ? { role: extra.role } : {}), ...(extra.subjectId ? { subjectId: extra.subjectId } : {}) } : { sender: 'human' as const }),
    text: redact(m.text).slice(0, 6000),
    attachments: m.attachments.slice(0, 10).map(a => ({ text: redact(a.extractedText ?? '').slice(0, 2000), problem: a.problem ? redact(a.problem) : undefined })),
  });
  const state = {
    team,
    message: projectMessage(message),
    history: history.map(item => projectMessage(item.message, { sender: item.sender, role: item.role, subjectId: item.subjectId })),
    subjects: candidates.map(s => ({ ...s, title: redact(s.title).slice(0, 160), summary: redact(s.summary).slice(0, 600) })),
    ...(pendingProposals.length ? { pendingProposals: pendingProposals.map(p => ({ ...p, summary: redact(p.summary).slice(0, 200) })) } : {}),
  };
  while (JSON.stringify(state).length > budget && state.history.length) state.history.shift();
  while (JSON.stringify(state).length > budget && state.subjects.length) state.subjects.pop();
  while (JSON.stringify(state).length > budget && state.pendingProposals?.length) state.pendingProposals.pop();
  while (JSON.stringify(state).length > budget && state.message.attachments.length) state.message.attachments.pop();
  while (JSON.stringify(state).length > budget && state.message.text.length) state.message.text = state.message.text.slice(0, Math.floor(state.message.text.length / 2));
  return { state: JSON.stringify(state), messages: [state.message, ...state.history], subjects: state.subjects };
}
function isWithinWindow(currentCreatedAt: string, priorCreatedAt: string, windowMs: number): boolean {
  const currentTs = Date.parse(currentCreatedAt);
  const priorTs = Date.parse(priorCreatedAt);
  if (!Number.isFinite(priorTs)) return false;
  if (Number.isFinite(currentTs) && currentTs >= priorTs) return currentTs - priorTs <= windowMs;
  // Synthetic test fixtures may use epoch timestamps on inbound updates while team outputs use wall-clock time.
  return Math.abs(Date.now() - priorTs) <= windowMs;
}
function safeTarget(target: SystemOneTarget): SystemOneTarget {
  const url = new URL(target.endpoint); url.username = ''; url.password = ''; url.search = ''; url.hash = '';
  return { ...target, endpoint: url.toString() };
}

/** Classification only: never accepts, acknowledges, dispatches or writes memory. */
export async function decideTeamMessage(team: AssistantTeam, input: TeamMessage): Promise<TeamDecision | null> {
  const record: TeamDecisionRecord = { id: randomUUID(), teamId: team.id, messageId: input.id, messageRevision: input.revision, createdAt: new Date().toISOString(), model: null, target: null, settingsRevision: team.revision, settings: team.settings, evidenceMessageIds: [], evidenceRevisions: {}, subjectIds: [], answers: null, result: null, status: 'pending', waitingReason: null, failure: null };
  let stage: TeamDecisionFailureCode = 'invalid_input';
  try {
    if (input.teamId !== team.id) throw new Error();
    const currentTeam = await getTeam(team.id);
    record.settings = currentTeam.settings; record.settingsRevision = currentTeam.revision;
    const message = await getTeamMessage(team.id, input.id);
    if (!message || message.revision !== input.revision || message.accountId !== input.accountId) throw new Error();
    stage = 'access_denied'; if (!await authorized(message)) throw new Error();
    stage = 'invalid_settings'; if (!validTeamThresholds(currentTeam.settings)) throw new Error();
    const targets = await directTeamTargets(message);
    const reply = await teamReplyRoute(message);
    stage = 'credentials_unavailable';
    const model = systemAiSettings().decision.model; record.model = model;
    const key = await systemDecisionKeyOrRelay(model);
    stage = 'target_unavailable';
    const selected = await decisionModelTarget(model, key); if (!selected) throw new Error();
    record.target = safeTarget(selected.target);
    stage = 'evidence_unavailable';
    const db = await conversationDatabase();
    const history: DecisionHistoryItem[] = [];
    for (const prior of await listTeamHistory(team.id, message.chatId, message.threadId, 20)) {
      if (prior.telegramMessageId >= message.telegramMessageId) continue;
      if (prior.output) {
        const out = db.prepare('SELECT role, subject_id subjectId FROM assistant_team_outputs WHERE team_id=? AND chat_id=? AND thread_id IS ? AND message_id=?').get(team.id, prior.chatId, prior.threadId, prior.telegramMessageId) as { role: TeamRole; subjectId: string } | undefined;
        history.push({ message: prior, sender: 'team', role: out?.role, subjectId: out?.subjectId });
      } else if (await authorized(prior)) {
        const bound = db.prepare('SELECT subject_id subjectId FROM assistant_team_message_subjects WHERE team_id=? AND message_id=?').get(team.id, prior.id) as { subjectId: string } | undefined;
        history.push({ message: prior, sender: 'human', subjectId: bound?.subjectId });
      }
    }
    const candidates = reply ? [] : await teamSubjectCandidates(team.id, message);
    const pendingProposals: PendingProposalBrief[] = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_team_proposals'").get()
      ? (await (await import('./proposals.js')).listTeamProposals(team.id, 10))
          .filter(p => p.state === 'pending')
          .map(p => ({ id: p.id, summary: p.summary, proposedByRole: p.proposedByRole, createdAt: p.createdAt }))
      : [];
    const redact = await (await import('./memory.js')).teamMemoryRedactor();
    const identity = teamRolesSync(db, team.id);
    const bounded = evidence(message, history, candidates, pendingProposals, Math.min(selected.target.stateCharacters, 24000), redact, { ...identity, botName: (await teamTelegramConnection(team.id))?.bot_username ?? null });
    if (bounded.state.length > selected.target.stateCharacters) throw new Error();
    const humanMessages = bounded.messages.filter(m => m.sender !== 'team');
    record.evidenceMessageIds = humanMessages.map(m => m.id);
    record.evidenceRevisions = Object.fromEntries(humanMessages.map(m => [m.id, m.revision]));
    record.subjectIds = bounded.subjects.map(s => s.id);
    const requests: import('./assignments.js').OpenTeamRequest[] = [];
    for (const candidate of (await (await import('./assignments.js')).openTeamRequests(message)).filter(r => r.messageId !== message.id).slice(-20)) {
      const source = await getTeamMessage(team.id, candidate.messageId);
      if (source && await authorized(source)) requests.push(candidate);
    }
    const requestCriteria = Object.fromEntries(requests.map((r,i)=>[`request_${i}`, `Additional evidence or continuation of this exact unfinished request, not merely the same broad topic: ${redact(r.text).slice(0,600)} (subject ${r.subjectId}, account ${r.accountId}, message ${r.messageId})`]));
    const questions: Record<string, SystemOneQuestion> = { ...(!targets.length ? { attention: TEAM_ATTENTION_QUESTION } : {}), ...(!reply ? { subject: teamSubjectQuestion(bounded.subjects) } : {}), memory: TEAM_MEMORY_QUESTION, ...(requests.length ? { request: { instructions: 'Is this evidence for an existing unfinished request, or genuinely separate work? Same subject alone does not mean the same request.', criteria: { separate: 'Genuinely separate work or discussion, or insufficient evidence to identify the exact request.', ...requestCriteria } } } : {}) };
    await persist(record);
    stage = 'decision_unavailable_or_invalid';
    const answers = await askSystemOneChoices(selected.target, bounded.state, questions, selected.apiKey);
    if (!answers) throw new Error();
    record.answers = answers;
    // The shared adapter validates the wire; keep this boundary failclosed as well.
    for (const [id, question] of Object.entries(questions)) {
      const answer = answers[id];
      if (!answer || !Object.hasOwn(question.criteria, answer.choice) || !Number.isFinite(answer.confidence) || answer.confidence < 0 || answer.confidence > 1) throw new Error();
    }
    stage = 'stale_input';
    if ((await getTeam(team.id)).revision !== record.settingsRevision || (await getTeamMessage(team.id, message.id))?.revision !== message.revision) throw new Error();
    stage = 'access_denied'; if (!await authorized(message)) throw new Error();
    const picked: TeamRoute = reply ?? (answers.subject.choice === 'new' ? { kind: 'new' } : answers.subject.choice === 'clarify' ? { kind: 'clarify' } : { kind: 'continue', subjectId: bounded.subjects[Number(answers.subject.choice.slice('subject_'.length))].id });
    const baseAttention = targets.length ? 'direct' : proactiveDisposition(answers.attention.choice as 'act' | 'none', answers.attention.confidence, currentTeam.settings);
    // In an active back-and-forth right after a team reply or while a proposal is pending, promote high-interest 'ask' (> askThreshold) to 'act' to avoid nagging on every turn.
    const latestHistory = history.at(-1);
    const activeTeamExchange = Boolean(
      (latestHistory?.sender === 'team' && isWithinWindow(message.createdAt, latestHistory.message.createdAt, 10 * 60_000))
      || (pendingProposals.length && [...history].reverse().some(item => item.sender === 'team' && isWithinWindow(message.createdAt, item.message.createdAt, 30 * 60_000))),
    );
    const attention = baseAttention === 'ask' && activeTeamExchange ? 'act' : baseAttention;
    // When the classifier says clarify on a message the team acts on, prefer continuing the recently active subject over spawning a blank conversation.
    const recentActiveSubjectId = !reply && picked.kind === 'clarify' && attention !== 'silent'
      ? [...history].reverse().find(item => item.subjectId && bounded.subjects.some(s => s.id === item.subjectId) && isWithinWindow(message.createdAt, item.message.createdAt, 30 * 60_000))?.subjectId
      : undefined;
    const route: TeamRoute = !reply && picked.kind === 'clarify' && attention !== 'silent'
      ? (recentActiveSubjectId ? { kind: 'continue', subjectId: recentActiveSubjectId } : { kind: 'new' })
      : picked;
    const requestId = requests.length && answers.request.choice !== 'separate' ? requests[Number(answers.request.choice.slice('request_'.length))].id : undefined;
    const coordinator = await teamCoordinator(currentTeam);
    record.result = { ...(requestId ? { requestId } : {}), attention, targets: targets.length ? targets : attention === 'silent' || !coordinator ? [] : [coordinator], route, learn: answers.memory.choice === 'learn' };
    record.status = 'decided'; record.waitingReason = route.kind === 'clarify' ? 'subject_clarification' : null;
    await persist(record); return record.result;
  } catch {
    record.status = 'failed'; record.result = null; record.waitingReason = 'decision_failed';
    record.failure = { code: stage, message: 'Team decision could not be completed; no work was dispatched. Resolve the failure before retrying routing.' };
    await persist(record); return null;
  }
}
