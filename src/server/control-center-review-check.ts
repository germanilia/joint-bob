import { randomUUID } from "node:crypto";
import { personalContinuationAllowed } from '../control-center/auto-respond.js';
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { AuthSession } from "../auth.js";
import { actingAccountFromSession, runAsAccount, type ActingAccount } from "../account-context.js";
import { askSystemOneChoices } from "../classifiers/typesafe.js";
import { BobActionError, bobSays, registerBobAction } from "../control-center/bob-actions.js";
import { appendBobMessage, askBobRecheck, bobDatabase, listBobAccounts, readBobSettings, type BobAction, type BobSettings } from "../control-center/bob-store.js";
import { isLeased } from "../control-center/leases.js";
import { createMoveEnvironment } from "../control-center/moves-runtime.js";
import { bobStarter } from "../control-center/started.js";
import {
  answerHash, goalBlockedVerdict, latestRequest, MAX_PUSHES, personSpokeSince, nextStep, PUSH_PREFIX, parseAgentVerdict, pushesSoFar, readReviewCheck, recordReviewSkip, recordReviewVerdict, reasonFromAnswer, REVIEW_INSTRUCTIONS, REVIEW_QUESTION, reviewState,
  verdictOf, writeReviewCheck, type ReviewCheck, type ReviewVerdict,
} from "../control-center/review-check.js";
import { getAutoRespond } from "../conversation-auto-respond.js";
import { conversationWaitActive } from "../conversation-waits.js";
import type { CloseoutFeedback } from "../conversation-closeout.js";
import { NotFoundError } from "../not-found.js";
import { storedDigest } from "../conversation-digest.js";
import { sessionDoneOverrides, sessionTitleOverrides } from "../names.js";
import { listQueuedPrompts } from "../prompt-queue.js";
import { getProject, projectVisible } from "../store.js";
import { bobDecisionModel } from "./bob.js";
import { titleOf } from "./control-center-start.js";
import { queueConversationPrompt, stopConversationTurn } from "./conversation-prompt.js";
import { runGitReview } from "./git-review-run.js";
import { harnessSessionBusy, onConversationMessage, type SharedHarnessSession } from "./harness-sessions.js";
import { agentFor } from "../background-agent.js";
import { projectsWithSharedNames } from "./projects.js";
import { announceToAllClients, broadcastToAllClients } from "./realtime.js";
import { markConversationDoneAsActor } from "./routes/projects.js";

/**
 * Bob looks soon after a turn ends, so the chat says what came of it at once. A queued message, auto respond and a running turn
 * are seen when he looks (he leaves the conversation to them), so a few seconds are enough for them to start. One still
 * settling is looked at again a while later.
 */
let firstCheckMs = 3_000;
let busyRetryMs = 20_000;
/** For tests that run a whole node. */
export function setReviewCheckDelay(ms: number): void { firstCheckMs = ms; busyRetryMs = ms; }

const pending = new Map<string, NodeJS.Timeout>();

const pushText = (reason: string): string => [
  `${PUSH_PREFIX}${reason ? ` (${reason.replace(/\.$/, "")})` : ""}.`,
  "Keep going until it is done, then say what you did. If you need something only I can decide, ask me.",
].join(" ");

/**
 * The push the person sends with Push it on. Their instructions come first: they are what the person asked for now, so the next
 * check judges the answer against them (Bob's own pushes, which start with PUSH_PREFIX, are passed over).
 */
const personPushText = (reason: string, instructions: string): string => instructions ? `${instructions}\n\n${pushText(reason)}` : pushText(reason);

export interface Conversation { projectId: string; projectName: string; conversationId: string; engine: string; sessionId: string; title: string }

/**
 * The verdict, and in `by` how it was reached, so the person can follow it: the agent's own BOB_GOAL_BLOCKED line decides
 * without a model; otherwise the decision model, with its answer, confidence and the threshold; below the threshold (or with
 * no model, or no answer) Bob's agent decides, and `by` names its model and what the decision model said first.
 */
async function decide(actor: ActingAccount, settings: BobSettings, conversation: Conversation, cwd: string, input: { request: string; summary: string | null; answer: string }): Promise<{ verdict: ReviewVerdict; reason: string; by: string } | null> {
  const blocked = goalBlockedVerdict(input.answer);
  if (blocked) return blocked;
  return runAsAccount(actor, async () => {
    const model = await bobDecisionModel(await projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }), settings);
    const name = settings.classifier === "typesafe" ? "TypeSafe" : "Laya";
    const threshold = Math.round(settings.threshold * 100);
    let first = "No decision model is set up";
    if (model) {
      const state = reviewState(input, model.target.stateCharacters);
      const answer = state ? await askSystemOneChoices(model.target, state, { verdict: REVIEW_QUESTION }, model.apiKey) : null;
      const verdict = answer?.verdict ? verdictOf(answer.verdict.choice) : null;
      if (answer?.verdict && verdict) {
        const confidence = Math.round(answer.verdict.confidence * 100);
        if (answer.verdict.confidence >= settings.threshold) {
          return { verdict, reason: reasonFromAnswer(input.answer), by: `Decision model ${confidence}% (${name} said ${verdict}; threshold ${threshold}%)` };
        }
        first = `Decision model (${name}) said ${verdict} at ${confidence}%, under the ${threshold}% threshold`;
      } else first = state ? `Decision model (${name}) gave no answer` : `The conversation was too long for the decision model (${name})`;
    }
    // The model is missing, could not answer, or was not sure enough: Bob's own agent reads the same and decides.
    const result = await runGitReview({
      projectId: conversation.projectId, cwd, ...agentFor(settings),
      selection: { scope: "context", label: "Bob review check" }, question: "",
      diff: JSON.stringify({ user_request: input.request, conversation_summary: input.summary, agent_last_message: input.answer.slice(-8000) }), instructions: REVIEW_INSTRUCTIONS,
    });
    const parsed = parseAgentVerdict(result.answer);
    const agent = [result.provider, result.modelId].filter(Boolean).join("/") || "its default model";
    if (!parsed) console.warn(`Bob's agent (${agent}) gave no verdict for "${conversation.title}" after: ${first}`);
    return parsed ? { ...parsed, reason: parsed.reason || reasonFromAnswer(input.answer), by: `${first}, so Bob's agent (${agent}) decided` } : null;
  });
}

async function push(actor: ActingAccount, conversation: Conversation, reason: string): Promise<void> {
  if (!await personalContinuationAllowed(conversation.projectId, conversation.conversationId)) throw new Error('Team continuation requires an explicit assignment');
  await runAsAccount(actor, () => queueConversationPrompt({
    projectId: conversation.projectId, engine: conversation.engine, sessionId: conversation.sessionId, message: pushText(reason),
    requestId: randomUUID(), label: "Bob", until: "started",
  }));
}

/** Send to the owner, or move an offline conversation only on a confirmed card reply. */
async function sendForPerson(session: AuthSession, ref: { projectId: string; conversationId: string }, text: string, reply?: { offlineOwnerNodeId?: string }): Promise<void> {
  await runAsAccount(actingAccountFromSession(session), async () => {
    if (!await personalContinuationAllowed(ref.projectId, ref.conversationId)) throw new Error('Team continuation requires an explicit assignment');
    const env = createMoveEnvironment(session);
    const found = await env.resolve(ref);
    if (!found) throw new NotFoundError("Conversation not found");
    const nodes = await env.nodes();
    const owner = nodes.find((node) => node.id === found.ownerNodeId);
    const local = nodes.find((node) => node.local)!;
    if (reply?.offlineOwnerNodeId) {
      if (reply.offlineOwnerNodeId !== found.ownerNodeId || owner?.online) {
        throw new BobActionError(409, "The owner changed or is reachable again. Send your answer without taking over.");
      }
      if (found.fixedReason) throw new BobActionError(409, found.fixedReason);
      await env.takeOwnership(found, local, reply.offlineOwnerNodeId);
      await env.sendMessage(found, local, text);
      return;
    }
    if (!owner?.online) {
      const details = reply && owner && !found.fixedReason ? { offlineOwner: { id: owner.id, name: owner.name }, takeoverNodeName: local.name } : undefined;
      throw new BobActionError(409, "The machine that owns this conversation is offline. Bring it online to send your answer.", details);
    }
    await env.sendMessage(found, owner, text);
  });
}

// The open button names the conversation, so Bob's chat can say which one a message is about.
const openAction = (conversation: Conversation): BobAction => ({ id: "open", label: "Open", data: { open: { projectId: conversation.projectId, conversationId: conversation.conversationId, title: conversation.title } } });
const pushAction = (conversation: Conversation): BobAction => ({ id: "review.push", label: "Push it on", style: "primary", data: { ...conversation } });
const doneAction = (conversation: Conversation): BobAction => ({ id: "conversation.done", label: "Done", data: { ...conversation } });
const abandonAction = (conversation: Conversation): BobAction => ({ id: "conversation.abandon", label: "Abandon", style: "warn", data: { ...conversation } });

function skip(shared: Pick<SharedHarnessSession, "projectId" | "conversationId">, reason: string): void {
  const at = new Date().toISOString();
  console.info(`Bob's review check passed over ${shared.projectId}:${shared.conversationId}: ${reason}`);
  // Kept on disk, so the reason for each turn is still there after a restart.
  void bobDatabase().then((db) => recordReviewSkip(db, shared.projectId, shared.conversationId, { reason, at }))
    .catch((error) => console.warn("Could not record why Bob passed over a turn", error instanceof Error ? error.message : error))
    // The open conversation reads it again, as it does after a check.
    .finally(() => announceToAllClients({ type: "controlCenterChanged" }));
}

/** Checks one conversation whose turn ended, as the person whose conversation it is, and acts on what is found. "busy" means the turn is still settling. */
async function check(shared: SharedHarnessSession, actor: ActingAccount, turnEndedAt: number): Promise<"busy" | void> {
  if (!await personalContinuationAllowed(shared.projectId, shared.conversationId)) return skip(shared, "it belongs to an assistant team, which continues only on an explicit assignment");
  const db = await bobDatabase();
  const settings = readBobSettings(db, actor.accountId);
  if (!settings.monitoring || settings.reviewCheck === "off") return skip(shared, "monitoring or the review check is off in Bob's settings");
  if (shared.turnInFlight > 0 || harnessSessionBusy(shared)) return "busy";
  // Closed while its last turn ended (Done on its card stops it first): nothing to judge, and it must not be pushed on.
  const done = await sessionDoneOverrides();
  if (done[shared.conversationId] || done[shared.session.id]) return skip(shared, "it was marked done");
  // Something else is moving it, or the person is in it: nothing to judge.
  if (conversationWaitActive(shared.projectId, shared.conversationId)) return skip(shared, "the conversation registered a wait");
  if (listQueuedPrompts(`${shared.projectId}:${shared.conversationId}`).length) return skip(shared, "a queued message was about to run");
  if (isLeased(shared.projectId, shared.conversationId)) return skip(shared, "someone had taken control of it");
  // Auto respond answers for the agent; when it stopped on this turn, it already brought the conversation to the person.
  const responder = await getAutoRespond(shared.projectId, shared.conversationId);
  if (responder?.status === "active") return skip(shared, "auto respond answers it");
  if (responder?.status === "stopped" && Date.parse(responder.updatedAt) >= turnEndedAt - AUTO_RESPOND_SLACK_MS) return skip(shared, "auto respond stopped on this turn and brought it to you");
  const messages = shared.session.messages;
  const answer = [...messages].reverse().find((message) => message.role === "assistant")?.text?.trim();
  if (!answer) return skip(shared, "the turn ended without an answer");
  const previous = readReviewCheck(db, shared.projectId, shared.conversationId);
  // Stepping in (a stop, an edited queued message) ends when the person asks for something new: that turn is judged again.
  if (previous?.by === TAKEN_OVER_BY && !personSpokeSince(messages, previous.checkedAt)) return skip(shared, "you stepped in, so Bob leaves it to you until you hand it back or write again");
  // The same words can end two turns ("Done."); the count of messages tells the turns apart.
  const hash = answerHash(`${messages.length}:${answer}`);
  if (previous?.answerHash === hash) return;
  const project = await getProject(shared.projectId);
  if (!project || !await runAsAccount(actor, () => projectVisible(project.id))) return skip(shared, "its project is not visible to the account Bob checks for");
  const request = latestRequest(messages);
  const conversation: Conversation = {
    projectId: project.id, projectName: project.name, conversationId: shared.conversationId, engine: shared.engine, sessionId: shared.session.id,
    title: (await sessionTitleOverrides())[shared.session.id] ?? titleOf(request || answer),
  };
  const decided = await decide(actor, settings, conversation, project.path, { request, summary: storedDigest(project.id, shared.conversationId)?.summary ?? null, answer });
  if (!decided) return skip(shared, "neither the decision model nor Bob's agent gave a verdict");
  const pushes = pushesSoFar(previous);
  const step = nextStep(decided.verdict, settings.reviewCheck, pushes);
  const record: ReviewCheck = {
    projectId: project.id, conversationId: shared.conversationId, accountId: actor.accountId, verdict: decided.verdict, reason: decided.reason, by: decided.by, answerHash: hash,
    pushes, pushPending: false, needsYou: step === "tell" || step === "ask", checkedAt: new Date().toISOString(),
  };
  recordReviewVerdict(db, project.id, shared.conversationId, { verdict: decided.verdict, reason: decided.reason, by: decided.by, pushes: step === "push" ? pushes + 1 : pushes, at: record.checkedAt });
  const label = { projectId: project.id, projectName: project.name, via: `Review check · ${decided.by}` };
  if (step === "push") {
    await push(actor, conversation, decided.reason);
    writeReviewCheck(db, { ...record, pushes: pushes + 1, pushPending: true });
    appendBobMessage(db, actor.accountId, { role: "bob", importance: "fyi", text: `"${conversation.title}" stopped before it was done, so I told it to go on (${pushes + 1} of ${MAX_PUSHES}).${decided.reason ? `\n${decided.reason}` : ""}`, actions: [openAction(conversation), abandonAction(conversation)], ...label });
  } else {
    writeReviewCheck(db, record);
    if (step === "ask") {
      appendBobMessage(db, actor.accountId, { role: "bob", importance: "needs-you", text: `"${conversation.title}" stopped before it was done.${decided.reason ? `\n${decided.reason}` : ""}\nShall I tell it to go on?`, actions: [pushAction(conversation), doneAction(conversation), abandonAction(conversation), openAction(conversation), { id: "review.leave", label: "Leave it", data: { projectId: project.id, conversationId: shared.conversationId } }], ...label });
    } else if (step === "tell") {
      const text = decided.verdict === "continue"
        ? `I told "${conversation.title}" to go on ${MAX_PUSHES} times and it is still not done.${decided.reason ? `\n${decided.reason}` : ""}`
        : `"${conversation.title}" waits for you.${decided.reason ? `\n${decided.reason}` : ""}`;
      appendBobMessage(db, actor.accountId, { role: "bob", importance: "needs-you", text, actions: [pushAction(conversation), doneAction(conversation), abandonAction(conversation), openAction(conversation)], ...label });
    }
  }
  broadcastToAllClients({ type: "controlCenterChanged" }, actor.accountId);
  // What Bob found settles his older items about it: a newer one replaces them, and a note that he pushed it on has its answer.
  askBobRecheck(actor.accountId);
}

/**
 * The person stepped into the conversation (they stopped it, or changed or removed what Bob queued): Bob leaves it to them and
 * does not push it on again until they press Push it on.
 */
export const TAKEN_OVER_BY = "you stepped in";

/** What stands for the answer's hash when the person stepped in before Bob had read any answer of the conversation. */
const NO_ANSWER_READ = "none";

export async function leaveToPerson(projectId: string, conversationId: string, accountId: string): Promise<void> {
  const db = await bobDatabase();
  const previous = readReviewCheck(db, projectId, conversationId);
  writeReviewCheck(db, {
    projectId, conversationId, accountId: previous?.accountId ?? accountId, verdict: "done", reason: "You stepped in, so Bob left it to you.", by: TAKEN_OVER_BY,
    answerHash: previous?.answerHash || NO_ANSWER_READ, pushes: 0, pushPending: false, needsYou: false, checkedAt: new Date().toISOString(),
  });
  broadcastToAllClients({ type: "controlCenterChanged" }, accountId);
  askBobRecheck(accountId);
}

/** The person handed the conversation to Bob again (delegated it, or put it under system control): his checks of it resume. */
export async function resumeBobChecks(projectId: string, conversationId: string): Promise<void> {
  const db = await bobDatabase();
  const previous = readReviewCheck(db, projectId, conversationId);
  if (previous?.by === TAKEN_OVER_BY) writeReviewCheck(db, { ...previous, by: "you", reason: "You handed it to Bob again." });
}

/** Background work and long steps keep a conversation busy well past its answer: Bob goes on looking for six hours at his usual pace. */
const BUSY_RETRIES = 6 * 60 * 3;
/** Auto respond stops a moment after the turn it judged; a stop this close to the turn's end is about that turn. */
const AUTO_RESPOND_SLACK_MS = 5_000;

/**
 * Whose conversation it is decides whose Bob checks it; nobody else's Bob acts on it. The person who sent the turn, or, for a
 * turn Bob sent (his push, or the brief of a conversation he started), the person he sent it for.
 */
async function ownerOf(shared: SharedHarnessSession, turnAccountId: string | null): Promise<ActingAccount | undefined> {
  const db = await bobDatabase();
  const accountId = turnAccountId ?? readReviewCheck(db, shared.projectId, shared.conversationId)?.accountId ?? await bobStarter(shared.projectId, shared.session.id);
  return accountId ? listBobAccounts(db).find((candidate) => candidate.accountId === accountId) : undefined;
}

function schedule(shared: SharedHarnessSession, turnAccountId: string | null, turnEndedAt: number, attempt: number): void {
  const key = `${shared.projectId}:${shared.conversationId}`;
  clearTimeout(pending.get(key));
  pending.set(key, setTimeout(() => {
    pending.delete(key);
    void (async () => {
      if (!await personalContinuationAllowed(shared.projectId, shared.conversationId)) return skip(shared, "it belongs to an assistant team, which continues only on an explicit assignment");
      const owner = await ownerOf(shared, turnAccountId);
      if (!owner) return skip(shared, "Bob has no account for the person this turn ran for");
      if (await check(shared, owner, turnEndedAt) !== "busy") return;
      if (attempt < BUSY_RETRIES) schedule(shared, turnAccountId, turnEndedAt, attempt + 1);
      else skip(shared, "it was still busy (a turn or background work running) after six hours");
    })().catch((error) => {
      skip(shared, `the check failed: ${error instanceof Error ? error.message : String(error)}`);
      console.warn("Bob's review check failed", error instanceof Error ? error.message : error);
    });
  }, attempt === 0 ? firstCheckMs : busyRetryMs).unref());
}

let started = false;

/** Starts checking conversations as their turns end. Safe to call more than once. */
export function startReviewChecks(): void {
  if (started) return;
  started = true;
  onConversationMessage((shared) => {
    if (shared.internalTurn) return;
    // Read now: the turn's person is forgotten once it ends.
    const turnAccountId = shared.turnAccountId ?? null;
    schedule(shared, turnAccountId, Date.now(), 0);
  });
}

const conversationData = z.object({ projectId: z.string().min(1), projectName: z.string(), conversationId: z.string().min(1), engine: z.string().min(1), sessionId: z.string().min(1), title: z.string() });

registerBobAction("review.push", async ({ db, session, action, note }) => {
  const conversation = conversationData.parse(action.data);
  if (isLeased(conversation.projectId, conversation.conversationId)) return [bobSays(db, session, `You are in "${conversation.title}" now, so I left it to you.`, { projectId: conversation.projectId, projectName: conversation.projectName })];
  const previous = readReviewCheck(db, conversation.projectId, conversation.conversationId);
  await sendForPerson(session, conversation, personPushText(previous && previous.by !== TAKEN_OVER_BY ? previous.reason : "", note));
  // Instructions are a message from the person: Bob's count of pushes in a row starts again.
  if (previous) writeReviewCheck(db, { ...previous, ...(previous.by === TAKEN_OVER_BY ? { by: "you" } : {}), pushes: note ? 1 : previous.pushes + 1, pushPending: true, needsYou: false });
  return [bobSays(db, session, note ? `Told "${conversation.title}" to go on, with your instructions.` : `Told "${conversation.title}" to go on.`, { importance: "done", projectId: conversation.projectId, projectName: conversation.projectName, via: "Review check · you pressed the button" })];
});

/**
 * Closes the conversation as the person, as marking it done in its project does; abandoning stops it first (its turn, auto
 * respond, a step waiting for an answer). Bob's check of it ends either way, and his other items about it are cleared. The
 * pressed item leaves the chat, which says it all: nothing new is written.
 */
export async function closeConversation(session: AuthSession, db: DatabaseSync, conversation: Conversation, abandoned: boolean): Promise<void> {
  await runAsAccount(actingAccountFromSession(session), async () => {
    if (abandoned) await stopConversationTurn({ projectId: conversation.projectId, engine: conversation.engine, sessionId: conversation.sessionId, label: "Bob" });
    await markConversationDoneAsActor(conversation.projectId, { engine: conversation.engine, sessionId: conversation.sessionId, done: true });
  });
  const previous = readReviewCheck(db, conversation.projectId, conversation.conversationId);
  if (previous) writeReviewCheck(db, { ...previous, verdict: "done", reason: abandoned ? "You abandoned it." : "You marked it done.", by: "you", needsYou: false, pushPending: false });
  broadcastToAllClients({ type: "controlCenterChanged" }, session.accountId);
  askBobRecheck(session.accountId);
}

/**
 * Done on a card on the board: a conversation that is working is stopped first, on whichever machine runs it, then it is
 * closed with the person's feedback, as its project's list does. Bob's check of it ends, and his items about it are cleared.
 */
export async function closeFromBoard(session: AuthSession, ref: { projectId: string; conversationId: string }, feedback: CloseoutFeedback): Promise<void> {
  const env = createMoveEnvironment(session);
  const conversation = await env.resolve(ref);
  if (!conversation) throw new NotFoundError("Conversation not found");
  await runAsAccount(actingAccountFromSession(session), async () => {
    if (conversation.turnRunning) await env.stopTurn(conversation, (await env.nodes()).find((node) => node.id === conversation.ownerNodeId) ?? null);
    await markConversationDoneAsActor(ref.projectId, { engine: conversation.harnessId, sessionId: ref.conversationId, done: true, feedback });
  });
  const db = await bobDatabase();
  const previous = readReviewCheck(db, ref.projectId, ref.conversationId);
  if (previous) writeReviewCheck(db, { ...previous, verdict: "done", reason: "You marked it done.", by: "you", needsYou: false, pushPending: false });
  broadcastToAllClients({ type: "controlCenterChanged" }, session.accountId);
  askBobRecheck(session.accountId);
}

/**
 * Push it on from a card (Home, the board), for a conversation that may have no message of Bob's to press: the same push
 * as the button in Bob's chat, with the person's instructions, found from the board's reference. A conversation the person
 * is in is left to them.
 */
export async function pushFromBoard(session: AuthSession, ref: { projectId: string; conversationId: string }, note: string): Promise<void> {
  if (isLeased(ref.projectId, ref.conversationId)) throw new BobActionError(409, "You are in this conversation now, so it is left to you");
  const db = await bobDatabase();
  const previous = readReviewCheck(db, ref.projectId, ref.conversationId);
  await sendForPerson(session, ref, personPushText(previous && previous.by !== TAKEN_OVER_BY ? previous.reason : "", note));
  if (previous) writeReviewCheck(db, { ...previous, ...(previous.by === TAKEN_OVER_BY ? { by: "you" } : {}), pushes: note ? 1 : previous.pushes + 1, pushPending: true, needsYou: false });
  broadcastToAllClients({ type: "controlCenterChanged" }, session.accountId);
  askBobRecheck(session.accountId);
}

/**
 * The person's own answer to a card, written on the card: sent to the conversation as it is (no push wording added), as when they
 * type it in the conversation. Bob's check of what it was waiting on ends, and he judges the turn that follows afresh.
 */
export async function replyFromBoard(session: AuthSession, ref: { projectId: string; conversationId: string }, message: string, offlineOwnerNodeId?: string): Promise<void> {
  if (isLeased(ref.projectId, ref.conversationId)) throw new BobActionError(409, "You are in this conversation now, so it is left to you");
  const db = await bobDatabase();
  const previous = readReviewCheck(db, ref.projectId, ref.conversationId);
  await sendForPerson(session, ref, message, { offlineOwnerNodeId });
  if (previous) writeReviewCheck(db, { ...previous, ...(previous.by === TAKEN_OVER_BY ? { by: "you" } : {}), verdict: "done", reason: "You answered it.", pushes: 0, pushPending: false, needsYou: false });
  broadcastToAllClients({ type: "controlCenterChanged" }, session.accountId);
  askBobRecheck(session.accountId);
}

registerBobAction("conversation.done", async ({ db, session, action }) => {
  await closeConversation(session, db, conversationData.parse(action.data), false);
});

registerBobAction("conversation.abandon", async ({ db, session, action }) => {
  await closeConversation(session, db, conversationData.parse(action.data), true);
});

registerBobAction("review.leave", async ({ db, action }) => {
  const { projectId, conversationId } = z.object({ projectId: z.string().min(1), conversationId: z.string().min(1) }).parse(action.data);
  const previous = readReviewCheck(db, projectId, conversationId);
  if (previous) writeReviewCheck(db, { ...previous, verdict: "done", reason: "You chose to leave it for review.", by: "you", needsYou: false, pushPending: false });
});
