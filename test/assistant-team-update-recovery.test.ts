import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { acceptTeamAssignment, delegateTeamAssignment, readTeamWork, recoverTeamWork, routeTeamAssignment, teamDispatchActive } from '../src/assistant-teams/assignments.js';
import { finishTeamEvent, listPendingTeamEvents } from '../src/assistant-teams/conversations.js';
import { deliveryDatabase, deliverTeamOutbox, enqueueTeamOutput, listTeamOutbox } from '../src/assistant-teams/delivery.js';
import { teamAssignmentDestination } from '../src/assistant-teams/runtime.js';
import { getTeamAssignment } from '../src/assistant-teams/store.js';
import { promptEnded, promptStarted } from '../src/assistant-collaboration/bridge-tools.js';
import { resolveDataDirectory } from '../src/data-directory.js';
import { getHarness, getHarnessRuntime } from '../src/harnesses.js';
import { beginPersonalAssistantTurn, finishPersonalAssistantTurn, getPersonalAssistantTurn, savePersonalAssistant } from '../src/personal-assistants.js';
import { harnessSessionKey, harnessSessions } from '../src/server/harness-sessions.js';
import { prepareForUpdate } from '../src/server/realtime.js';
import { flags, server } from '../src/server/state.js';
import { recoverPendingUpdateRuns } from '../src/server/update-recovery-runs.js';
import { beginTurnRecovery, recoverInterruptedTurns, trackRecoveryTools, turnRecoveryOutcome } from '../src/update-recovery.js';
import type { ChatMessage } from '../src/types.js';
import { fixture } from './assistant-team-fixture.js';
import { nativePiSessionFixture } from './native-pi-session-fixture.js';

test('a delegated turn aborted for an update resumes from its checkpoint and unblocks the coordinator', { timeout: 15_000 }, async (t) => {
  const f = await fixture();
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, result: { message_id: 100 } }));
  const [initial] = await acceptTeamAssignment(f.member, await f.message('/bob inspect'), ['bob'], null);
  for (const event of await listPendingTeamEvents(f.team.id)) await finishTeamEvent(f.team.id, event.id, 'decided');
  await routeTeamAssignment(initial.id, { kind: 'new' });
  const parent = (await getTeamAssignment(initial.id))!;
  const coordinator = await teamAssignmentDestination(parent);
  await beginPersonalAssistantTurn(coordinator.profile.accountId, coordinator.profile.id, parent.requestId, `pi:${coordinator.destination.sessionId}`, 'inspect', 'assistant');
  promptStarted(f.team.projectId, coordinator.destination.sessionId, parent.requestId);
  const child = await delegateTeamAssignment(parent.id, 'qa', 'Read-only inspection');
  promptEnded(f.team.projectId, coordinator.destination.sessionId, parent.requestId);
  await finishPersonalAssistantTurn(coordinator.profile.accountId, coordinator.profile.id, parent.requestId, '');
  f.db.prepare("UPDATE assistant_team_work SET phase='dispatched' WHERE assignment_id=?").run(parent.id);

  const { profile, destination } = await teamAssignmentDestination(child);
  const settings = { harnessId: 'pi', provider: 'test', modelId: 'test', reasoning: 'off' } as const;
  await savePersonalAssistant(profile.accountId, { ...profile, executionSettings: settings }, profile.id);
  const runtime = await getHarnessRuntime('pi');
  t.mock.method(runtime, 'readiness', async () => []);
  t.mock.method(runtime, 'validateSettings', async () => {});
  t.mock.method(getHarness('pi'), 'models', async () => [{ provider: settings.provider, id: settings.modelId, name: 'Test', thinkingLevels: [settings.reasoning] }]);
  const { sessionId } = destination;
  const projectId = f.team.projectId;
  const file = path.join(resolveDataDirectory(), `${sessionId}.jsonl`);
  const key = harnessSessionKey(projectId, 'pi', sessionId);
  const receipt = () => getPersonalAssistantTurn(profile.accountId, profile.id, child.requestId);
  const outcome = () => turnRecoveryOutcome(projectId, sessionId, child.requestId);
  const sockets = new WebSocketServer({ noServer: true });
  // Replace only the harness transport. Dispatch and assistant receipt handling use their real local socket client.
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    sockets.handleUpgrade(request, socket, head, ws => sockets.emit('connection', ws));
  };
  const started = Promise.withResolvers<void>();
  sockets.on('connection', ws => {
    ws.on('message', async raw => {
      try {
        const prompt = JSON.parse(String(raw));
        assert.equal(prompt.requestId, child.requestId);
        const queueId = randomUUID(), createdAt = new Date().toISOString();
        const cwd = path.dirname(file);
        const trackProcess = await beginTurnRecovery({
          id: queueId, projectId, engine: 'pi', kind: 'chat', cwd, sessionId, sessionPath: file,
          queuedPrompts: [], model: null, effort: null, createdAt,
          checkpoint: { conversationId: sessionId, requestId: child.requestId,
            assistant: { team: true, id: profile.id, accountId: profile.accountId, authorAccountId: f.member.accountId } },
        });
        trackProcess(2_000_000_000, false);
        (await trackRecoveryTools(queueId))();
        await writeFile(file, [
          { type: 'session', version: 3, id: sessionId, timestamp: createdAt, cwd },
          { type: 'message', id: 'user', parentId: null, timestamp: createdAt, message: { role: 'user', content: [{ type: 'text', text: prompt.message }], timestamp: Date.now() } },
        ].map(record => JSON.stringify(record)).join('\n') + '\n');
        const old = nativePiSessionFixture({ projectId, id: sessionId, file, busy: true, abort: async () => {
          ws.send(JSON.stringify({ type: 'promptFailed', queueId, error: 'This operation was aborted' }));
        } });
        harnessSessions.set(key, old.shared);
        ws.send(JSON.stringify({ type: 'userMessage', queued: true, queueId, requestId: child.requestId }));
        ws.send(JSON.stringify({ type: 'promptStarted', queueId }));
        started.resolve();
      } catch (error) { started.reject(error); }
    });
    ws.send(JSON.stringify({ type: 'ready' }));
  });
  // The server's default upgrade handler expects full app startup. Keep this fixture at the transport boundary.
  const listeners = server.listeners('upgrade');
  server.removeAllListeners('upgrade');
  server.on('upgrade', onUpgrade);
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    flags.updateStopping = false;
    flags.updatePreparing = false;
    flags.updatePreparation = null;
    harnessSessions.delete(key);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.off('upgrade', onUpgrade);
    for (const listener of listeners) server.on('upgrade', listener as typeof onUpgrade);
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, 'listening');
  await recoverTeamWork(f.team.id);
  await Promise.race([started.promise, delay(4_000, undefined, { ref: false }).then(() => assert.fail('delegated turn did not reach harness'))]);
  assert.equal((await receipt())?.status, 'running');
  assert.equal(await prepareForUpdate(), 1);
  for (let attempt = 0; teamDispatchActive(child.id) && attempt < 100; attempt++) await delay(10);
  assert.equal(teamDispatchActive(child.id), false);

  flags.updateStopping = false;
  flags.updatePreparing = false;
  flags.updatePreparation = null;
  await recoverInterruptedTurns();
  const interruptedStatus = (await receipt())?.status;
  await recoverTeamWork(f.team.id);
  const pendingWork = await readTeamWork(f.team.id);
  const resumed = nativePiSessionFixture({ projectId, id: sessionId, file });
  resumed.shared.conversationId = sessionId;
  const messages: ChatMessage[] = [];
  Object.defineProperty(resumed.session, 'messages', { get: () => messages });
  t.mock.method(resumed.session, 'preflight', async () => {});
  t.mock.method(resumed.session, 'tools', () => []);
  t.mock.method(resumed.session, 'setTools', async () => {});
  const continuation = t.mock.method(resumed.session, 'prompt', async input => {
    await input.beforeStart?.();
    assert.match(input.text, /Do not repeat an action whose outcome is uncertain/);
    messages.push({ id: 'answer', role: 'assistant', text: 'Inspection complete' });
  });
  harnessSessions.set(key, resumed.shared);
  await recoverPendingUpdateRuns();
  assert.deepEqual({ ...await outcome() }, { status: 'completed', error: null });
  assert.equal(interruptedStatus, 'running');
  assert.equal(pendingWork.find(item => item.assignmentId === child.id)?.phase, 'dispatched');
  assert.equal(pendingWork.find(item => item.assignmentId === parent.id)?.reason, 'waiting_for_children');
  assert.equal(continuation.mock.callCount(), 1);
  assert.equal((await receipt())?.response, 'Inspection complete');
  // One pass reconciles the child receipt. The next gives the coordinator its result.
  await recoverTeamWork(f.team.id);
  await recoverTeamWork(f.team.id);
  const work = await readTeamWork(f.team.id);
  assert.equal((await getTeamAssignment(child.id))?.state, 'completed');
  assert.equal(work.find(item => item.assignmentId === child.id)?.consumed, true);
  assert.notEqual((await getTeamAssignment(parent.id))?.requestId, parent.requestId, 'the coordinator gets a follow-up turn');
  assert.notEqual((await getTeamAssignment(parent.id))?.state, 'waiting_for_human');
  assert.ok(!(await listTeamOutbox(f.team.id)).some(row => row.id === `${child.id}:stopped:0`));
});

test('update shutdown leaves a new Telegram notice pending for startup delivery', { timeout: 10_000 }, async (t) => {
  const f = await fixture();
  const enqueue = async (id: string) => enqueueTeamOutput(await deliveryDatabase(), {
    id, teamId: f.team.id, rootId: 'update', assignmentId: null, kind: 'notice', text: id,
    chatId: '-1', threadId: null, replyTo: 0, requestedBy: f.member.accountId, role: 'bob', subjectId: null,
  });
  const inFlight = Promise.withResolvers<void>();
  const finishSend = Promise.withResolvers<Response>();
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { text } = JSON.parse(String(init?.body));
    if (text === 'already sending') {
      inFlight.resolve();
      return finishSend.promise;
    }
    if (flags.updatePreparing) throw new Error('This operation was aborted');
    return Response.json({ ok: true, result: { message_id: 102 } });
  });
  await enqueue('already sending');
  const sending = deliverTeamOutbox(f.team.id);
  await inFlight.promise;
  const noticeChecked = Promise.withResolvers<void>();
  const duringShutdown = nativePiSessionFixture({ projectId: 'outbox-update', file: '/tmp/update.jsonl', busy: true, abort: async () => {
    await enqueue('shutdown notice');
    await deliverTeamOutbox(f.team.id);
    noticeChecked.resolve();
  } });
  const key = harnessSessionKey(duringShutdown.shared.projectId, 'pi', duringShutdown.session.id);
  harnessSessions.set(key, duringShutdown.shared);
  const states = async () => (await listTeamOutbox(f.team.id)).map(({ state, receiptId }) => ({ state, receiptId }));
  t.after(async () => {
    finishSend.resolve(Response.json({ ok: true, result: { message_id: 101 } }));
    await sending;
    flags.updateStopping = false;
    flags.updatePreparing = false;
    flags.updatePreparation = null;
    harnessSessions.delete(key);
  });
  let prepared = false;
  const preparing = prepareForUpdate().then(() => { prepared = true; });
  await noticeChecked.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  try {
    assert.deepEqual(await states(), [{ state: 'sending', receiptId: null }, { state: 'pending', receiptId: null }]);
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(prepared, false);
  } finally {
    finishSend.resolve(Response.json({ ok: true, result: { message_id: 101 } }));
    await Promise.all([preparing, sending]);
  }
  flags.updateStopping = false;
  flags.updatePreparing = false;
  flags.updatePreparation = null;
  await recoverTeamWork(f.team.id);
  assert.deepEqual(await states(), [{ state: 'sent', receiptId: 101 }, { state: 'sent', receiptId: 102 }]);
  assert.equal(fetch.mock.callCount(), 2);
});
