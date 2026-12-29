// AWS costs read by another machine: one with a role that may read the account. The same person sets them up from their
// laptop, and everybody who has the project changes them, as far as the machine that reads them lets theirs.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { addPerson, joinCluster, listen, makeCluster, saveKey, shareKey, shareProject, standIns, until, visit, type Machine } from "./aws-costs-cluster.js";
import { buildAccount, OPENAI_KEY, sampleAccount, sampleOrganization } from "./aws-costs-sample.js";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment } from "./dev-nodes.js";
import { startFakeAws, type FakeAws } from "./fake-aws.js";
import { startFakeOpenAi, type FakeOpenAi } from "./fake-openai.js";

const ORGANIZATION = "0c1d2e3f-0000-4000-8000-00000000a1b2", LOOK_ONLY = "The machine that reads these costs lets other machines only look. Its admin can change that there in Settings → Node.", NO_KILL = "A kill switch is for whoever set these costs up and for the admins of the machines that have this project", ROLE = "arn:aws:iam::777788889999:role/joint-bob";
/** `instance` reads the costs, `laptop` is its twin, and `maya` is somebody else's machine in the same cluster. */
let root: string, fake: FakeAws, openAi: FakeOpenAi, instance: Machine, laptop: Machine, maya: Machine, /** Maya, signed in on the instance itself. */ visitor: Machine, /** One more person of the instance. */ bea: Machine, clusterId: string, project: { id: string; name: string }, other: { id: string }, onLaptop: Awaited<ReturnType<typeof listen>>, onMaya: typeof onLaptop;
const children: ChildProcess[] = [];

/** Asks the instance, from any of the machines. */
const ask = ({ node, session }: Machine, body: object, projectId = project.id) => api<any>(node, session, "POST", `/aws-costs?nodeId=${instance.node.nodeId}`, { projectId, ...body });
async function done(machine: Machine, body: object, projectId = project.id): Promise<any> {
  const answer = await ask(machine, body, projectId);
  assert.equal(answer.status, 200, `${JSON.stringify(body).slice(0, 200)}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}
const board = (machine: Machine, projectId = project.id) => done(machine, { action: "board", accounts: [], period: "last-7-days", watching: false }, projectId);
/** Saves some settings of the board from one of the machines. */
const save = async (machine: Machine, changes: object) => { const { settings, savedAt } = (await board(machine)).costs; return ask(machine, { action: "save", settings: { ...settings, ...changes }, replaces: savedAt }); };
const machines = async ({ node, session }: Machine): Promise<any[]> => (await api<any>(node, session, "GET", `/aws-costs/machines?projectId=${project.id}`)).body.machines;
/** The projects in the left bar of one of the machines. */
const everywhere = async ({ node, session }: Machine) => { const { projects, complete } = (await api<any>(node, session, "GET", "/aws-costs/projects")).body; return { complete, ids: projects.map(({ projectId }: any) => projectId).sort() }; };
/** When the first account on a board was read, or 0 while it is. */
const readAt = async (machine: Machine, projectId = project.id): Promise<number> => { const { costs } = await board(machine, projectId); return costs.working.check ? 0 : costs.accounts[0].check?.at ?? 0; };
/** An account as the page would have it, without anything made in AWS. */
const followed = (account: any, name: string, credentials: object) => ({ ...account, id: randomUUID(), name, credentials, bill: { enabled: true, hours: 8 }, security: { ...account.security, instant: false } });
const titles = ({ heard }: typeof onLaptop) => heard.filter(({ type }) => type === "awsCostAlert").map(({ title }) => title);

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-costs-machines-"));
  [fake, openAi] = await Promise.all([startFakeAws(sampleAccount(), buildAccount()), startFakeOpenAi(sampleOrganization())]);
  const [mine, team] = await Promise.all([seedDevEnvironment(path.join(root, "alex"), 2), seedDevEnvironment(path.join(root, "maya"), 1, { username: "maya" })]), [first, second] = mine.nodes;
  const enter = async (environment: DevEnvironment, node: typeof first): Promise<Machine> => ({ node, session: await signIn(environment, node) });
  children.push(await startDevNode(mine, first, { ...standIns(fake), JOINT_BOB_OPENAI_API: openAi.url, JOINT_BOB_TEST_MULTI_USER_READY: "1" }), ...await Promise.all([startDevNode(mine, second), startDevNode(team, team.nodes[0], { JOINT_BOB_TEST_MULTI_USER_READY: "1" })]));
  project = first.projects.find((item) => item.name === "Internal Assistant")!;
  other = first.projects.find((item) => item.id !== project.id)!;
  // Costs that were set up before the machines were paired, which gives a person another account id.
  instance = await enter(mine, first);
  const { defaults, account } = await done(instance, { action: "options", timezone: "UTC" });
  await done(instance, { action: "save", settings: { ...defaults, accounts: [followed(account, "Production", { kind: "instance-role" })] }, replaces: null }, other.id);
  await until(() => readAt(instance, other.id), Boolean, "the check before the pairing");
  await pairTwinNodes(mine);
  [instance, laptop, maya] = await Promise.all([enter(mine, first), enter(mine, second), enter(team, team.nodes[0])]);
  clusterId = await makeCluster(instance, maya);
  await shareProject(instance, clusterId, project.id, maya);
  visitor = await visit(team, first);
  [onLaptop, onMaya] = await Promise.all([listen(laptop, project.id), listen(maya, project.id)]);
});
after(async () => {
  for (const page of [onLaptop, onMaya]) page?.close();
  await Promise.all(children.map(stopDevNode));
  await Promise.all([fake?.close(), openAi?.close()]);
  await rm(root, { recursive: true, force: true });
});

test("costs that were set up before a machine got a twin go on", async () => {
  const before = await readAt(instance, other.id);
  await done(instance, { action: "check", accounts: [] }, other.id);
  await until(() => readAt(instance, other.id), (at) => at > before, "a check after the pairing");
});

test("a twin sets them up with the role of the machine that reads them", async () => {
  assert.deepEqual((await machines(laptop)).map((item) => [item.id, item.local, item.costs, item.error]), [[laptop.node.nodeId, true, null, null], [instance.node.nodeId, false, null, null]]);
  assert.deepEqual(await everywhere(laptop), { complete: true, ids: [other.id] });
  const { machineCredentials, account, defaults: { analysis, ...defaults } } = await done(laptop, { action: "options", timezone: "UTC" });
  assert.equal(machineCredentials, true, "a twin's admin is the instance's admin too");
  assert.equal((await done(laptop, { action: "test-access", credentials: { kind: "instance-role" }, region: "eu-central-1", bill: true })).account.id, "111122223333");
  await done(laptop, { action: "save", settings: { ...defaults, accounts: [followed(account, "Production", { kind: "instance-role" })], analysis: { ...analysis, instructions: "Mind the training machines." } }, replaces: null });
  const { canChange, costs } = await until(() => board(laptop), (answer) => answer.costs.accounts[0].check && answer.costs.runs.analysis && !answer.costs.working.check, "the first check on the instance");
  assert.deepEqual([canChange, costs.accounts[0].awsId, costs.accounts[0].check.error], [true, "111122223333", null]);
  assert.equal((await api<any>(laptop.node, laptop.session, "POST", "/aws-costs", { action: "status", projectId: project.id })).body, null, "the laptop itself follows nothing");
  await until(() => titles(onLaptop), (heard) => heard.length, "the alert about what is unusual to be shown on the laptop");
  assert.deepEqual([titles(onLaptop).filter((title) => !title.startsWith("Internal Assistant: ")), titles(onMaya)], [[], []], "and nobody else is told");
});

test("somebody at another machine of the cluster changes them with what is meant for the project, and nothing else of the machine", async () => {
  const [own, team] = await Promise.all([saveKey(instance, "My own key", "AKIASAMPLE"), saveKey(instance, "Team key", "AKIABUILD")]);
  await shareKey(instance, clusterId, team, maya);
  const { canChange, costs: { settings } } = await board(maya), { secrets, machineCredentials, profiles, telegram, account } = await done(maya, { action: "options", timezone: "UTC" });
  assert.deepEqual([canChange, secrets, machineCredentials, profiles, telegram], [true, [{ id: team, label: "Team key", ofProject: true, attached: false }], false, [], []]);
  const role = { kind: "role", roleArn: ROLE, externalId: "costs-of-build" };
  for (const [credentials, status, error] of [
    [{ kind: "profile", name: "default" }, 403, "Only this machine's admin can use its AWS role or its AWS profiles. Choose an access key from Secrets."],
    [{ ...role, base: { kind: "instance-role" } }, 403, "Only this machine's admin can use its AWS role or its AWS profiles. Choose an access key from Secrets."],
    [{ kind: "account", accountId: own }, 400, "This AWS account in Secrets is not available to this project"],
    [{ ...role, base: { kind: "account", accountId: own } }, 400, "This AWS account in Secrets is not available to this project"],
  ] as const) {
    const refused = await save(maya, { accounts: [...settings.accounts, followed(account, "Build", credentials)] }), tried = await ask(maya, { action: "test-access", credentials, region: null, bill: false });
    assert.deepEqual([refused.status, refused.body.error, tried.status, tried.body.error], [status, error, status, error]);
  }
  // Too little is on the first day of a week to be over the amount, so it is about what everything costs right now.
  const rule = { ...settings.rules[0], id: randomUUID(), name: "Too much", condition: { kind: "rate", usdPerHour: 0.01, service: "" } };
  const saved = await save(maya, { accounts: [...settings.accounts, followed(account, "Build", { kind: "account", accountId: team })], monthlyBudgetUsd: 700, rules: [...settings.rules, rule] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const { costs } = await until(() => board(laptop), (answer) => answer.costs.accounts.every(({ check }: any) => check) && !answer.costs.working.check, "both accounts to be read");
  assert.deepEqual(costs.accounts.map(({ name, awsId, check }: any) => [name, awsId, check.error]), [["Production", "111122223333", null], ["Build", "777788889999", null]], "the role of the machine stays where it was");
  assert.equal(costs.settings.monthlyBudgetUsd, 700);
});

test("an organization of OpenAI is added from another machine: its key stays on the one that reads it, for this project", async () => {
  const { accountId } = await done(maya, { action: "save-key", label: "Shop admin key", key: OPENAI_KEY }), { openAiKeys, openAiAccount } = await done(maya, { action: "options", timezone: "UTC" });
  assert.deepEqual(openAiKeys, [{ id: accountId, label: "Shop admin key", ofProject: true, attached: false }]);
  const { settings } = (await board(maya)).costs, saved = await save(maya, { accounts: [...settings.accounts, { ...openAiAccount, id: ORGANIZATION, name: "OpenAI", credentials: { kind: "account", accountId }, kill: { credentials: null, keep: ["Production"] } }] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const { costs } = await until(() => board(laptop), (answer) => answer.costs.accounts[2].check && !answer.costs.working.check, "the organization to be read");
  assert.deepEqual([costs.accounts[2].service, costs.accounts[2].awsId, costs.accounts[2].check.error], ["openai", "org-shop", null]);
  const { targets, missing } = await done(maya, { action: "kill-preview", account: ORGANIZATION });
  assert.deepEqual([targets.filter(({ kept }: any) => kept).map(({ name }: any) => name), missing], [["Production", "Joint Bob"], []]);
  const accounts: any[] = (await api<any>(maya.node, maya.session, "GET", "/secrets")).body.accounts;
  assert.ok(!accounts.some(({ provider }) => provider === "openai"), "nothing of it is on her own machine");
});

test("an alert is shown on every machine that the costs were saved from", async () => {
  await done(laptop, { action: "check", accounts: [] });
  const isTold = (heard: string[]) => heard.some((title) => title.includes("an hour"));
  await Promise.all([until(() => titles(onLaptop), isTold, "the alert on the laptop"), until(() => titles(onMaya), isTold, "the alert on Maya's machine")]);
  const { deliveries } = (await board(laptop)).costs.alerts.find(({ rule }: any) => rule === "Too much");
  assert.deepEqual(deliveries, [{ channel: "inApp", status: "sent" }, { channel: "push", status: "failed", error: "No device is set to get this project's notifications" }]);
});

test("everybody who has the project changes the costs wherever they sit, and a kill switch is for the admins of its machines", async () => {
  const noa = await addPerson(maya, "noa");
  await joinCluster(instance, clusterId, noa);
  assert.deepEqual((await everywhere(visitor)).ids, [project.id], "somebody who is at home elsewhere has the list too");
  const kills = async () => (await board(maya)).costs.settings.accounts.map(({ kill }: any) => kill?.keep), before = await kills();
  assert.deepEqual(before, [undefined, undefined, ["Production"]]);
  for (const [person, monthlyBudgetUsd] of [[noa, 710], [visitor, 720]] as const) {
    const { canChange, costs } = await board(person), options = await done(person, { action: "options", timezone: "UTC" });
    assert.deepEqual([canChange, options.killPolicy, options.machineCredentials, options.telegram, options.secrets.map(({ label }: any) => label)], [true, null, false, [], ["Team key"]]);
    assert.deepEqual([costs.accounts.map(({ kill }: any) => kill), costs.settings.accounts.some((account: any) => "kill" in account)], [[null, null, null], false]);
    const saved = await save(person, { monthlyBudgetUsd });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual([(await board(laptop)).costs.settings.monthlyBudgetUsd, await kills()], [monthlyBudgetUsd, before], "the kill switch that they do not see stays as it is");
    assert.equal((await save(person, { accounts: costs.settings.accounts.map((account: any) => ({ ...account, kill: { credentials: null, keep: [] } })) })).status, 200);
    assert.deepEqual(await kills(), before, "and they can neither change one nor set one up");
    for (const body of [{ action: "kill-preview", account: ORGANIZATION }, { action: "kill", account: ORGANIZATION, confirm: "OpenAI" }]) {
      const refused = await ask(person, body);
      assert.deepEqual([refused.status, refused.body.error], [403, NO_KILL], body.action);
    }
    const role = await ask(person, { action: "test-access", credentials: { kind: "instance-role" }, region: "eu-central-1", bill: true });
    assert.equal(role.status, 403, "what the machine itself has is for its admin");
  }
  const { openAiKeys: [{ id }] } = await done(visitor, { action: "options", timezone: "UTC" });
  assert.deepEqual(await done(visitor, { action: "save-key", label: "Again", key: OPENAI_KEY }), { accountId: id });
});

test("a machine that takes no work from others is only looked at from there", async () => {
  const allow = async (automations: boolean) => assert.equal((await api(instance.node, instance.session, "PUT", "/settings", { runnerAccess: { conversations: true, automations } })).status, 200);
  await allow(false);
  const [mine, theirs, listed] = [await board(laptop), await board(maya), await machines(maya)];
  assert.deepEqual([mine.canChange, theirs.canChange, theirs.costs.accounts[0].awsId], [true, false, "111122223333"], "a twin always may");
  assert.deepEqual([...new Set(mine.costs.settings.rules.map((rule: any) => typeof rule.channels))], ["object"]);
  assert.deepEqual(theirs.costs.settings.rules.map((rule: any) => [rule.name, rule.channels]), ["Something suspicious", "Costs jump", "Unusual spending", "Forecast over budget", "Too much"].map((name) => [name, undefined]));
  assert.ok(!/training machines|instance-role/.test(JSON.stringify(theirs.costs.settings)), "neither the credentials nor what the AI is asked");
  assert.deepEqual([mine, theirs].map(({ costs }) => costs.accounts.map(({ kill }: any) => kill)), [[null, null, { going: false, last: null }], [null, null, null]], "whoever may only look does not hear of a kill switch");
  assert.ok(!/"kill":\{|"keep"/.test(JSON.stringify(theirs.costs.settings)));
  assert.equal(listed.find((item) => item.id === instance.node.nodeId).costs.accounts, 3);
  for (const body of [{ action: "save", settings: mine.costs.settings, replaces: mine.costs.savedAt }, { action: "remove" }, { action: "check", accounts: [] }, { action: "options", timezone: "UTC" }, { action: "ask", accounts: [], question: "How much is it?" }, { action: "test-access", credentials: { kind: "instance-role" }, region: "eu-central-1", bill: true }, { action: "save-key", label: "Mine", key: OPENAI_KEY }, { action: "kill-preview", account: ORGANIZATION }, { action: "kill", account: ORGANIZATION, confirm: "OpenAI" }]) {
    const refused = await ask(maya, body);
    assert.deepEqual([refused.status, refused.body.error], [403, LOOK_ONLY], body.action);
  }
  assert.equal((await ask(maya, { action: "board", accounts: [], period: "last-7-days", watching: false }, other.id)).status, 404, "a project that is not shared does not exist for her");
  await allow(true);
});

test("a report made on the instance opens on the others", async () => {
  await done(laptop, { action: "create-report", content: { name: "This week", accounts: [], period: "last-7-days", sections: ["services"] } });
  const { costs } = await until(() => board(laptop), (answer) => answer.costs.reports.length, "the report");
  for (const { node, session } of [laptop, maya]) {
    const page = await fetch(`${node.url}/api/aws-costs/reports/${costs.reports[0].id}?projectId=${project.id}&nodeId=${instance.node.nodeId}&format=html`, { headers: { Cookie: session.cookie } });
    assert.match(await page.text(), /<title>This week: Internal Assistant<\/title>/);
  }
});

test("a machine that is slow to answer is waited for, as it may follow a project by now", async () => {
  children[0].kill("SIGSTOP");
  setTimeout(() => children[0].kill("SIGCONT"), 1_500);
  const [listed, bar] = await Promise.all([machines(laptop), everywhere(laptop)]);
  assert.deepEqual([listed.find(({ id }) => id === instance.node.nodeId).costs?.accounts, bar.ids], [3, [project.id, other.id].sort()]);
});

test("a machine lists the projects that any machine follows, each with its host, and only those it shares", async () => {
  assert.deepEqual(await everywhere(maya), { complete: true, ids: [project.id] });
  const { projects } = (await api<any>(laptop.node, laptop.session, "GET", "/aws-costs/projects")).body;
  assert.deepEqual(projects.map(({ projectId, nodeId, machine, via }: any) => [projectId, nodeId, machine, via]).sort(), [project.id, other.id].sort().map((id) => [id, instance.node.nodeId, instance.node.name, undefined]));
});

test("somebody else in the cluster can stop them there, and set them up anew", async () => {
  await done(maya, { action: "remove" });
  assert.deepEqual([(await board(laptop)).costs, (await machines(maya)).find((item) => item.id === instance.node.nodeId).costs], [null, null]);
  const { secrets: [{ id: accountId }], defaults, account } = await done(maya, { action: "options", timezone: "UTC" });
  await done(maya, { action: "save", settings: { ...defaults, accounts: [followed(account, "Build", { kind: "account", accountId })] }, replaces: null });
  const { canChange, costs } = await until(() => board(maya), (answer) => answer.costs.accounts[0].check && !answer.costs.working.check, "the first check");
  assert.deepEqual([canChange, costs.accounts[0].awsId, costs.accounts[0].check.error], [true, "777788889999", null]);
});

test("costs set up from another machine use what the cluster shares, whoever of this one saved it, for as long as it is shared", async () => {
  bea = await addPerson(instance, "bea");
  await joinCluster(instance, clusterId, bea);
  const key = await saveKey(bea, "Bea's key", "AKIASAMPLE");
  await shareKey(bea, clusterId, key, maya);
  assert.deepEqual((await done(maya, { action: "options", timezone: "UTC" })).secrets.map(({ label }: any) => label), ["Bea's key", "Team key"]);
  const { settings } = (await board(maya)).costs, [build] = settings.accounts, saved = await save(maya, { accounts: [build, { ...build, id: randomUUID(), name: "Shop", credentials: { kind: "account", accountId: key } }] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const shop = async () => { const { accounts: [, { awsId, check }], working } = (await board(maya)).costs; return check && !working.check ? [awsId, check.error] : null; };
  assert.deepEqual(await until(shop, Boolean, "Bea's account to be read"), ["111122223333", null]);
  assert.equal((await api(bea.node, bea.session, "PUT", `/secrets/accounts/${key}/sharing`, { grants: [] })).status, 200);
  await done(maya, { action: "check", accounts: [] });
  assert.deepEqual(await until(shop, (seen) => seen?.[1], "the key to be gone"), ["111122223333", "The AWS account in Secrets is not available to this project any more"]);
  assert.equal((await save(maya, { accounts: [build] })).status, 200);
});

test("costs stay with whoever set them up when others change them, and whoever takes them over needs credentials of their own", async () => {
  const [{ id }] = maya.node.projects, here = (machine: Machine, body: object) => api<any>(machine.node, machine.session, "POST", "/aws-costs", { projectId: id, ...body }), costs = async () => (await here(instance, { action: "board", accounts: [], period: "last-7-days", watching: false })).body.costs;
  const change = async (machine: Machine, changes: object) => { const { settings, savedAt } = await costs(); return here(machine, { action: "save", settings: { ...settings, ...changes }, replaces: savedAt }); };
  await shareProject(maya, clusterId, id, bea);
  const cem = await addPerson(instance, "cem");
  await joinCluster(instance, clusterId, cem);
  const { defaults, account } = (await here(bea, { action: "options", timezone: "UTC" })).body, shop = followed(account, "Shop", { kind: "account", accountId: await saveKey(bea, "Only Bea's", "AKIASAMPLE") }), byRole = { accounts: [{ ...shop, credentials: { kind: "instance-role" } }] };
  assert.equal((await here(bea, { action: "save", settings: { ...defaults, accounts: [shop] }, replaces: null })).status, 200);
  for (const [machine, monthlyBudgetUsd] of [[cem, 400], [instance, 500]] as const) assert.equal((await change(machine, { monthlyBudgetUsd })).status, 200);
  assert.ok(!(await here(cem, { action: "options", timezone: "UTC" })).body.secrets.some(({ label }: any) => label === "Only Bea's"), "her key is not offered to others");
  assert.equal((await change(cem, byRole)).status, 403);
  const before = (await until(costs, ({ working, accounts: [{ check }] }) => check && !working.check, "the first check")).accounts[0].check.at;
  await here(cem, { action: "check", accounts: [] });
  const { settings, accounts: [{ check }] } = await until(costs, ({ working, accounts: [item] }) => item.check.at > before && !working.check, "a check after the changes");
  assert.deepEqual([settings.monthlyBudgetUsd, check.error], [500, null], "it goes on with her key");

  assert.equal((await api(bea.node, bea.session, "POST", `/clusters/${clusterId}/leave`, { expectedEpoch: 1 })).status, 200);
  const refused = await change(instance, { monthlyBudgetUsd: 600 });
  assert.deepEqual([refused.status, refused.body.error], [409, "An AWS access key chosen from Secrets was deleted, or you may not use it. Choose other credentials for that account."]);
  assert.equal((await change(instance, byRole)).status, 200);
});

test("while the instance is off, its last word stays and a request says who did not answer", async () => {
  const onInstance = async () => (await machines(laptop)).find((item) => item.id === instance.node.nodeId);
  await until(onInstance, ({ costs }) => costs?.account === "777788889999", "what the instance says last");
  await stopDevNode(children[0]);
  const offline = await onInstance();
  assert.deepEqual([offline.costs?.account, offline.error], ["777788889999", null]);
  const unanswered = await ask(laptop, { action: "board", accounts: [], period: "last-7-days", watching: true });
  assert.deepEqual([unanswered.status, unanswered.body.error], [503, `${instance.node.name} did not answer`]);
});
