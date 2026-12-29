// AWS costs that are read by a machine which some of the project's machines have no line to, because the project is shared with
// each of them through another cluster. The machine that shares it passes on what they ask: a server at home shows, and changes,
// what a server in AWS reads.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { makeCluster, saveKey, shareKey, shareProject, standIns, until, type Machine } from "./aws-costs-cluster.js";
import { sampleAccount } from "./aws-costs-sample.js";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment } from "./dev-nodes.js";
import { startFakeAws, type FakeAws } from "./fake-aws.js";

/** `host` reads the costs of a project of `desk`. `attic` is the twin of the desk, and `sami` somebody in another one of its clusters. */
let root: string, fake: FakeAws, host: Machine, desk: Machine, attic: Machine, sami: Machine, project: { id: string; name: string }, /** The one with Sami. */ samis: string;
const children: ChildProcess[] = [];

const through = () => `nodeId=${host.node.nodeId}&via=${desk.node.nodeId}`;
/** Asks the host, through the desk where there is no line to it. */
const ask = (machine: Machine, body: object, address = machine === desk ? `nodeId=${host.node.nodeId}` : through()) => api<any>(machine.node, machine.session, "POST", `/aws-costs?${address}`, { projectId: project.id, ...body });
async function done(machine: Machine, body: object): Promise<any> {
  const answer = await ask(machine, body);
  assert.equal(answer.status, 200, `${JSON.stringify(body).slice(0, 200)}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}
const board = (machine: Machine) => done(machine, { action: "board", accounts: [], period: "last-7-days", watching: false });
const save = async (machine: Machine, changes: object) => { const { settings, savedAt } = (await board(machine)).costs; return ask(machine, { action: "save", settings: { ...settings, ...changes }, replaces: savedAt }); };
const listed = async ({ node, session }: Machine) => (await api<any>(node, session, "GET", "/aws-costs/projects")).body.projects.map(({ name, machine, nodeId, via }: any) => [name, machine, nodeId, via]);
const machines = async ({ node, session }: Machine) => (await api<any>(node, session, "GET", `/aws-costs/machines?projectId=${project.id}`)).body.machines;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-costs-far-"));
  fake = await startFakeAws(sampleAccount());
  const seeded = (username: string, count: 1 | 2) => seedDevEnvironment(path.join(root, username), count, { username });
  const [mine, hugo, other] = await Promise.all([seeded("olga", 2), seeded("hugo", 1), seeded("sami", 1)]), enter = async (environment: DevEnvironment, index = 0): Promise<Machine> => ({ node: environment.nodes[index], session: await signIn(environment, environment.nodes[index]) });
  children.push(...await Promise.all([startDevNode(hugo, hugo.nodes[0], standIns(fake)), ...[mine.nodes[0], mine.nodes[1]].map((node) => startDevNode(mine, node, standIns(fake))), startDevNode(other, other.nodes[0])]));
  project = mine.nodes[0].projects[0];
  await pairTwinNodes(mine);
  [desk, attic, host, sami] = await Promise.all([enter(mine), enter(mine, 1), enter(hugo), enter(other)]);
  const clusterId = await makeCluster(desk, host);
  await shareProject(desk, clusterId, project.id, host);
  samis = await makeCluster(desk, sami);
  await shareProject(desk, samis, project.id, sami);
  const key = await saveKey(host, "Shop", "AKIASAMPLE");
  await shareKey(host, clusterId, key, desk);
  const { defaults, account } = await done(desk, { action: "options", timezone: "UTC" });
  await done(desk, { action: "save", settings: { ...defaults, accounts: [{ ...account, id: randomUUID(), name: "Shop", credentials: { kind: "account", accountId: key }, security: { ...account.security, instant: false }, kill: { credentials: null, keep: ["dana"] } }] }, replaces: null });
  await until(() => board(desk), ({ costs }) => costs.accounts[0].check && !costs.working.check, "the first check");
});
after(async () => {
  await Promise.all(children.map(stopDevNode));
  await fake?.close();
  await rm(root, { recursive: true, force: true });
});

test("every machine that has the project knows who hosts its costs, also one that has no line to the host", async () => {
  assert.deepEqual(await listed(desk), [[project.name, host.node.name, host.node.nodeId, undefined]]);
  for (const machine of [attic, sami]) {
    assert.deepEqual(await listed(machine), [[project.name, host.node.name, host.node.nodeId, desk.node.nodeId]]);
    const all = await machines(machine), last = all.at(-1);
    assert.deepEqual(all.map(({ id, costs }: any) => [id, costs?.accounts]), [[machine.node.nodeId, undefined], [desk.node.nodeId, undefined], [host.node.nodeId, 1]]);
    assert.deepEqual([last.name, last.via, last.local, last.error], [host.node.name, desk.node.nodeId, false, null]);
  }
  assert.ok((await machines(desk)).every(({ via }: any) => via === undefined), "whoever can ask the host asks it");
});

test("they show the costs and change them, and the admin of a twin is the desk's admin there too", async () => {
  for (const [machine, monthlyBudgetUsd, leads] of [[attic, 410, true], [sami, 420, false]] as const) {
    const { canChange, costs } = await board(machine), { killPolicy } = await done(machine, { action: "options", timezone: "UTC" });
    assert.deepEqual([canChange, costs.accounts[0].awsId, costs.accounts[0].kill !== null, killPolicy !== null], [true, "111122223333", leads, leads]);
    const saved = await save(machine, { monthlyBudgetUsd });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const { settings } = (await board(desk)).costs;
    assert.deepEqual([settings.monthlyBudgetUsd, settings.accounts[0].kill.keep], [monthlyBudgetUsd, ["dana"]]);
    assert.equal((await ask(machine, { action: "kill", account: settings.accounts[0].id, confirm: "not its name" })).status, leads ? 400 : 403);
  }
});

test("a report opens there", async () => {
  await done(attic, { action: "create-report", content: { name: "This week", accounts: [], period: "last-7-days", sections: ["services"] } });
  const { costs } = await until(() => board(attic), (answer) => answer.costs.reports.length, "the report");
  const page = await fetch(`${attic.node.url}/api/aws-costs/reports/${costs.reports[0].id}?projectId=${project.id}&${through()}&format=html`, { headers: { Cookie: attic.session.cookie } });
  assert.match(await page.text(), /<title>This week: /);
});

test("nothing is passed on about another project, or to a machine that does not have this one", async () => {
  const [, secret] = desk.node.projects, status = { action: "status", projectId: secret.id };
  assert.equal((await ask(sami, status)).status, 404, "a project that is not shared does not exist there");
  const unknown = await ask(attic, { action: "status" }, `nodeId=${randomUUID()}&via=${desk.node.nodeId}`), twinOnly = await ask(attic, status);
  assert.deepEqual([unknown.status, unknown.body.error, twinOnly.status], [403, "That machine does not share this project", 403]);
});

test("a host that takes no work from others is only looked at, through the desk too", async () => {
  assert.equal((await api(host.node, host.session, "PUT", "/settings", { runnerAccess: { conversations: true, automations: false } })).status, 200);
  for (const machine of [desk, attic, sami]) {
    const { canChange, costs } = await board(machine);
    assert.deepEqual([canChange, costs.accounts[0].awsId, costs.settings.accounts[0].credentials], [false, "111122223333", undefined]);
    assert.equal((await ask(machine, { action: "check", accounts: [] })).status, 403);
  }
});

test("a twin that takes no work from others is only looked at by somebody else, though its own twin passes that on", async () => {
  const [, second] = desk.node.projects, [here, there] = [`nodeId=${attic.node.nodeId}`, `nodeId=${attic.node.nodeId}&via=${desk.node.nodeId}`];
  const about = async ({ node, session }: Machine, address: string, body: object) => api<any>(node, session, "POST", `/aws-costs?${address}`, { projectId: second.id, ...body }), look = { action: "board", accounts: [], period: "last-7-days", watching: false };
  await shareProject(desk, samis, second.id, sami);
  const key = await saveKey(attic, "Shop", "AKIASAMPLE"), { defaults, account } = (await about(attic, here, { action: "options", timezone: "UTC" })).body;
  assert.equal((await about(attic, here, { action: "save", settings: { ...defaults, accounts: [{ ...account, id: randomUUID(), name: "Shop", credentials: { kind: "account", accountId: key }, security: { ...account.security, instant: false } }] }, replaces: null })).status, 200);
  assert.equal((await about(sami, there, { action: "analyse" })).status === 403, false, "it takes work from everybody until it is told not to");
  assert.equal((await api(attic.node, attic.session, "PUT", "/settings", { runnerAccess: { conversations: true, automations: false } })).status, 200);
  const [desks, others] = await Promise.all([about(desk, here, look), about(sami, there, look)]);
  assert.deepEqual([desks.body.canChange, others.status, others.body.canChange], [true, 200, false]);
  assert.deepEqual([(await about(desk, here, { action: "check", accounts: [] })).status, (await about(sami, there, { action: "check", accounts: [] })).status], [200, 403]);
});
