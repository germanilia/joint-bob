import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { fixture } from './assistant-team-fixture.js';
import { listTeamRequests, publishTeamResult } from '../src/assistant-teams/assignments.js';
import { createTeamReportLink, createTeamReturnLink, reportToTeam, revokeTeamReportLink } from '../src/assistant-teams/reports.js';
import { requestInterceptors } from '../src/server/state.js';
import '../src/server/routes/assistant-team-reports.js';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createAutomationExecution, transitionAutomationExecution } from '../src/automation-executions.js';
import { setAutomationTeamReport } from '../src/server/automation-team-reports.js';

// A report reaches the team's Chief as a request in the team's "Reports" conversation, and the Chief's answer is
// posted to the team's Telegram groups on its own, not as a reply to anything.

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** The Chief's part of a request is done with this answer. */
function answer(f: Fixture, assignmentId: string, result: string): void {
  const row = f.db.prepare('SELECT record FROM assistant_team_work WHERE assignment_id=?').get(assignmentId) as { record: string };
  f.db.prepare('UPDATE assistant_team_work SET phase=?, record=? WHERE assignment_id=?').run('done', JSON.stringify({ ...JSON.parse(row.record), phase: 'done', result }), assignmentId);
  f.db.prepare("UPDATE assistant_team_assignments SET record=json_set(record,'$.state','completed') WHERE id=?").run(assignmentId);
}

/** Telegram answers every call; the bodies sent to it are kept. */
function fakeTelegram(sent: Record<string, unknown>[]): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = /\/bot[^/]+\/(\w+)$/.exec(String(url))?.[1];
    if (String(url).startsWith('http://127.0.0.1:')) return original(url, init);
    if (!method) throw new Error(`unexpected call to ${String(url)}`);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (method === 'sendMessage') sent.push(body);
    return Response.json({ ok: true, result: method === 'sendMessage' ? { message_id: 900 + sent.length, ...body } : true });
  };
  return () => { globalThis.fetch = original; };
}

async function hookServer(): Promise<{ server: Server; post: (path: string, body: string, type?: string) => Promise<{ status: number; body: Record<string, unknown> }> }> {
  const server = createServer((request, response) => {
    if (!requestInterceptors.some(intercept => intercept(request, response))) response.writeHead(418).end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: string, type = 'text/plain') => {
    const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': type }, body });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { server, post };
}

test('a report becomes a request in the Reports conversation and its answer is announced to the group', async () => {
  const f = await fixture(), sent: Record<string, unknown>[] = [], restore = fakeTelegram(sent);
  try {
    const request = await reportToTeam(f.team.id, { text: 'The sign-in bug is fixed', from: 'automation "nightly"', id: 'run-1' });
    assert.equal(request.text, 'Report from automation "nightly":\nThe sign-in bug is fixed');
    assert.deepEqual(request.subject, { id: `reports-${f.team.id}`, title: 'Reports' });
    const again = await reportToTeam(f.team.id, { text: 'The sign-in bug is fixed', from: 'automation "nightly"', id: 'run-1' });
    assert.equal(again.id, request.id, 'the same report sent twice is one request');
    await assert.rejects(reportToTeam(f.team.id, { text: '   ' }), { status: 400 });

    answer(f, request.assignments[0].id!, 'Sign-in works again.');
    await publishTeamResult(request.assignments[0].id!);
    assert.equal(sent.length, 1, `one notice: ${JSON.stringify(sent)}`);
    assert.equal(sent[0].chat_id, '-1');
    assert.match(String(sent[0].text), /Sign-in works again\./);
    assert.equal(sent[0].reply_parameters, undefined, 'a notice replies to nothing');
    await publishTeamResult(request.assignments[0].id!);
    assert.equal(sent.length, 1, 'a notice is posted once');
  } finally { restore(); }
});

test('a report link takes plain text and JSON, and a report-back link takes one report', async () => {
  const f = await fixture(), restore = fakeTelegram([]);
  const { server, post } = await hookServer();
  try {
    const secret = await createTeamReportLink(f.team.id);
    const plain = await post(`/hooks/teamreport-${secret}`, 'Deploy finished');
    assert.equal(plain.status, 202);
    const json = await post(`/hooks/teamreport-${secret}`, JSON.stringify({ message: 'Backup done', from: 'cron', id: 'b-1' }), 'application/json');
    assert.equal(json.status, 202);
    const repeat = await post(`/hooks/teamreport-${secret}`, JSON.stringify({ message: 'Backup done', from: 'cron', id: 'b-1' }), 'application/json');
    assert.equal(repeat.body.requestId, json.body.requestId, 'the same id is the same report');
    assert.equal((await post(`/hooks/teamreport-${secret}`, JSON.stringify({ message: 'x', extra: 1 }), 'application/json')).status, 400);
    const texts = (await listTeamRequests(f.member)).map(r => r.text);
    assert.ok(texts.includes('Report:\nDeploy finished') && texts.includes('Report from cron:\nBackup done'), texts.join(' | '));

    const newer = await createTeamReportLink(f.team.id);
    assert.equal((await post(`/hooks/teamreport-${secret}`, 'old link')).status, 404, 'a new link replaces the old one');
    await revokeTeamReportLink(f.team.id);
    assert.equal((await post(`/hooks/teamreport-${newer}`, 'turned off')).status, 404);

    const back = await createTeamReturnLink(f.team.id, 'fix the login timeout in the billing app');
    assert.equal((await post(`/hooks/teamreport-${back}`, 'Fixed in PR 12')).status, 202);
    assert.ok((await listTeamRequests(f.member)).some(r => r.text.includes('Fixed in PR 12') && r.text.includes('fix the login timeout in the billing app')), 'the report says what work it answers');
    assert.equal((await post(`/hooks/teamreport-${back}`, 'again')).status, 404, 'a report-back link works once');
    assert.equal((await post(`/hooks/teamreport-${'x'.repeat(43)}`, 'guess')).status, 404);
  } finally { server.close(); restore(); }
});

test('an automation set to report to a team hands each ended run to the Chief once', async () => {
  const f = await fixture(), restore = fakeTelegram([]), runs = new DatabaseSync(':memory:');
  try {
    const sourceId = randomUUID(), requestId = randomUUID();
    await setAutomationTeamReport('scheduled', sourceId, f.team.id, null, 'Post only the error count.');
    createAutomationExecution(runs, { id: randomUUID(), sourceKind: 'scheduled', sourceId, sourceName: 'Nightly fix', workspaceId: 'w', projectId: 'p', ownerNodeId: randomUUID(), engine: 'pi', requestId, sessionId: null, tags: [], status: 'queued', error: null, acceptedAt: new Date().toISOString(), startedAt: null, finishedAt: null });
    transitionAutomationExecution(runs, requestId, 'running');
    assert.equal((await listTeamRequests(f.member)).length, 0, 'nothing is reported while the run goes on');
    transitionAutomationExecution(runs, requestId, 'failed', 'the model was down');
    let requests = await listTeamRequests(f.member);
    for (let i = 0; i < 50 && !requests.length; i++) { await new Promise(resolve => setTimeout(resolve, 20)); requests = await listTeamRequests(f.member); }
    assert.equal(requests.length, 1);
    assert.match(requests[0].text, /^Report from automation "Nightly fix":\nThe scheduled task "Nightly fix" finished \(failed\)\.\n\nThe run failed: the model was down\n\nHow to write the note \(set on the automation by its owner\):\nPost only the error count\.$/, 'the Chief gets the automation\'s instructions with the report');

    await setAutomationTeamReport('scheduled', sourceId, null);
    const later = randomUUID();
    createAutomationExecution(runs, { id: randomUUID(), sourceKind: 'scheduled', sourceId, sourceName: 'Nightly fix', workspaceId: 'w', projectId: 'p', ownerNodeId: randomUUID(), engine: 'pi', requestId: later, sessionId: null, tags: [], status: 'queued', error: null, acceptedAt: new Date().toISOString(), startedAt: null, finishedAt: null });
    transitionAutomationExecution(runs, later, 'failed', 'again');
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal((await listTeamRequests(f.member)).length, 1, 'turning the choice off stops the reports');
  } finally { runs.close(); restore(); }
});

test("direct reports use exact text without invoking the Chief and deduplicate receipts",async()=>{
  const f=await fixture(), sent:Record<string,unknown>[]=[],restore=fakeTelegram(sent);
  try {
    const {sendRunAnswer}=await import("../src/server/automation-team-reports.js");
    const request=randomUUID();
    await setAutomationTeamReport("webhook",randomUUID(),f.team.id,"-1",null,true);
    f.db.prepare("INSERT INTO report_ledger VALUES(?,?,?,NULL,?,'run finished',?,?,1)").run(request,"Job",f.team.id,"**as written**",Date.now(),"-1");
    await sendRunAnswer(request);
    await sendRunAnswer(request);
    assert.equal(sent.length,1);
    assert.equal(sent[0].text,"**as written**");
    assert.equal(sent[0].parse_mode,undefined);
    assert.equal(f.db.prepare("SELECT step FROM report_ledger WHERE request=?").get(request)!.step,"confirmed");
    assert.equal((await listTeamRequests(f.member)).length,0);
  } finally {restore();}
});

test("AgentCore reports only on request, once per event, and returns the Telegram receipt", async () => {
  const f = await fixture(), sent: Record<string, unknown>[] = [], restore = fakeTelegram(sent);
  try {
    const { reportEndedRun, requestedReport } = await import("../src/server/automation-team-reports.js");
    const sourceId = randomUUID();
    const grant = { kind: "scheduled" as const, sourceId, name: "Review", teamId: f.team.id, chatId: "-1" };
    await setAutomationTeamReport("scheduled", sourceId, f.team.id, "-1", null, false, true);
    await reportEndedRun({ sourceKind: "scheduled", sourceId, sourceName: "Review", projectId: "p",
      requestId: randomUUID(), sessionId: null, engine: "pi", status: "failed", error: "do not post failures" });
    assert.equal(sent.length, 0);
    const query = { action: "status" as const, key: "review-today" };
    assert.equal((await requestedReport(grant, query)).state, "absent");
    const send = { action: "send" as const, key: query.key, text: "Needs attention" };
    const receipt = await requestedReport(grant, send);
    assert.equal(receipt.state, "confirmed");
    assert.equal(receipt.receipts.length, 1);
    assert.deepEqual(await requestedReport(grant, query), receipt);
    assert.deepEqual(await requestedReport(grant, send), receipt);
    await assert.rejects(requestedReport(grant, { ...send, text: "Different message" }), /different report/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat_id, "-1");
    assert.equal(sent[0].parse_mode, "HTML");
    const telegram = globalThis.fetch;
    let attempts = 0;
    globalThis.fetch = async () => { attempts++; throw new Error("lost the Telegram response"); };
    try {
      const uncertain = { ...send, key: "missing-receipt" };
      assert.equal((await requestedReport(grant, uncertain)).state, "uncertain");
      assert.equal((await requestedReport(grant, uncertain)).state, "uncertain");
      assert.equal(attempts, 1);
    } finally { globalThis.fetch = telegram; }
    await setAutomationTeamReport("scheduled", sourceId, null);
    await assert.rejects(requestedReport(grant, { ...send, key: "tomorrow" }), /no longer enabled/);
    assert.equal(sent.length, 1);
  } finally { restore(); }
});
