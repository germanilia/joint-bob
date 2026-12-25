// AWS costs read by another machine: one with a role that may read the account. The same person sets them up from their
// laptop, and a teammate whose machine shares the project may look and not change.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { sampleAccount } from "./aws-costs-sample.js";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode, type SeededNode, type SignedIn } from "./dev-nodes.js";
import { startFakeAws } from "./fake-aws.js";

async function until<T>(read: () => Promise<T>, ready: (value: T) => unknown, what: string): Promise<T> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 500)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

test("costs read by a machine with a role are set up from a twin and only read by a teammate", { timeout: 180_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-costs-machines-")), fake = await startFakeAws(sampleAccount()), children: Array<Awaited<ReturnType<typeof startDevNode>>> = [];
  try {
    const [mine, team] = await Promise.all([seedDevEnvironment(path.join(root, "alex"), 2), seedDevEnvironment(path.join(root, "maya"), 1, { username: "maya" })]);
    const [instance, laptop] = mine.nodes, maya = team.nodes[0], stand = { AWS_ENDPOINT_URL: fake.url, AWS_EC2_METADATA_SERVICE_ENDPOINT: fake.url, JOINT_BOB_AWS_COSTS_AGENT: path.resolve("test/fixtures/aws-costs-agent.mjs") };
    children.push(await startDevNode(mine, instance, stand), ...await Promise.all([startDevNode(mine, laptop), startDevNode(team, maya)]));
    const project = instance.projects.find((item) => item.name === "Internal Assistant")!, other = instance.projects.find((item) => item.id !== project.id)!;
    // Costs that were set up before the machines were paired.
    const early = { projectId: other.id }, before = await signIn(mine, instance), { defaults, account } = (await api<any>(instance, before, "POST", "/aws-costs", { ...early, action: "options", timezone: "UTC" })).body;
    /** The account that the instance's own role may read, with its bill. */
    const shop = () => ({ ...account, id: randomUUID(), name: "Production", credentials: { kind: "instance-role" }, bill: { enabled: true, hours: 8 }, security: { ...account.security, instant: false } });
    assert.equal((await api<any>(instance, before, "POST", "/aws-costs", { ...early, action: "save", settings: { ...defaults, accounts: [shop()] }, replaces: null })).status, 200);
    const checkedAt = async (session: SignedIn): Promise<number> => { const { costs } = (await api<any>(instance, session, "POST", "/aws-costs", { ...early, action: "board", accounts: [], period: "last-7-days", watching: false })).body; return costs.working.check ? 0 : costs.accounts[0].check?.at ?? 0; };
    const first = await until(() => checkedAt(before), Boolean, "the check before the pairing");
    await pairTwinNodes(mine);
    const [onInstance, onLaptop, onMaya] = await Promise.all([signIn(mine, instance), signIn(mine, laptop), signIn(team, maya)]);
    await api(instance, onInstance, "POST", "/aws-costs", { ...early, action: "check", accounts: [] });
    await until(() => checkedAt(onInstance), (at) => at > first, "a check after the pairing, which gives a person another account id");
    const ask = (node: SeededNode, session: SignedIn, body: object, projectId = project.id) => api<any>(node, session, "POST", `/aws-costs?nodeId=${instance.nodeId}`, { projectId, ...body });
    const machines = async (node: SeededNode, session: SignedIn) => (await api<any>(node, session, "GET", `/aws-costs/machines?projectId=${project.id}`)).body.machines;

    const created = await api<{ snapshot: { body: { clusterId: string } } }>(instance, onInstance, "POST", "/clusters", { name: "Team" }), clusterId = created.body.snapshot.body.clusterId;
    const invitation = await api<{ link: string }>(instance, onInstance, "POST", `/clusters/${clusterId}/invitations`, { expectedEpoch: 1 });
    assert.equal((await api(maya, onMaya, "POST", "/clusters/join", { link: invitation.body.link, requestId: randomUUID() })).status, 201);
    assert.equal((await api(instance, onInstance, "PUT", `/clusters/${clusterId}/sharing`, { projectIds: [project.id], workspaceIds: [], confirmOwnedData: true })).status, 200);
    await until(async () => (await api<any>(maya, onMaya, "GET", "/projects?syncStatus=false")).body.projects, (projects) => projects?.some((item: any) => item.id === project.id), "the teammate to receive the project");

    // From the laptop: the instance's own role, tried and saved there.
    assert.deepEqual((await machines(laptop, onLaptop)).map((item: any) => [item.id, item.local, item.twin, item.costs, item.error]), [[laptop.nodeId, true, true, null, null], [instance.nodeId, false, true, null, null]]);
    const options = await ask(laptop, onLaptop, { action: "options", timezone: "UTC" });
    assert.equal(options.body.machineCredentials, true, "a twin's admin is the instance's admin too");
    assert.equal((await ask(laptop, onLaptop, { action: "test-access", credentials: { kind: "instance-role" }, region: "eu-central-1", bill: true })).body.account.id, "111122223333");
    const { analysis, ...others } = options.body.defaults;
    const saved = await ask(laptop, onLaptop, { action: "save", settings: { ...others, accounts: [shop()], analysis: { ...analysis, instructions: "Mind the training machines." } }, replaces: null });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const board = (node: SeededNode, session: SignedIn) => async () => (await ask(node, session, { action: "board", accounts: [], period: "last-7-days", watching: true })).body;
    const seen = await until(board(laptop, onLaptop), ({ costs }) => costs?.accounts[0].check && costs.runs.analysis && !costs.working.check, "the first check on the instance");
    assert.deepEqual([seen.canChange, seen.costs.accounts[0].awsId, seen.costs.accounts[0].check.error], [true, "111122223333", null]);
    assert.equal((await api<any>(laptop, onLaptop, "POST", "/aws-costs", { action: "status", projectId: project.id })).body, null, "the laptop itself follows nothing");

    // The teammate looks.
    const theirs = (await board(maya, onMaya)()), listed = await machines(maya, onMaya);
    assert.deepEqual([theirs.canChange, theirs.costs.accounts[0].awsId], [false, "111122223333"]);
    assert.deepEqual(seen.costs.settings.rules.map((rule: any) => typeof rule.channels), ["object", "object", "object", "object"]);
    assert.deepEqual(theirs.costs.settings.rules.map((rule: any) => [rule.name, rule.channels]), [["Something suspicious", undefined], ["Costs jump", undefined], ["Unusual spending", undefined], ["Forecast over budget", undefined]]);
    assert.ok(!/training machines|instance-role/.test(JSON.stringify(theirs.costs.settings)), "neither the credentials nor what the AI is asked");
    assert.deepEqual(listed.find((item: any) => item.id === instance.nodeId) && [listed.find((item: any) => item.id === instance.nodeId).twin, listed.find((item: any) => item.id === instance.nodeId).costs.account], [false, "111122223333"]);
    for (const body of [{ action: "save", settings: seen.costs.settings, replaces: seen.costs.savedAt }, { action: "remove" }, { action: "check", accounts: [] }, { action: "options", timezone: "UTC" }, { action: "ask", accounts: [], question: "How much is it?" }, { action: "test-access", credentials: { kind: "instance-role" }, region: "eu-central-1", bill: true }]) {
      const refused = await ask(maya, onMaya, body);
      assert.deepEqual([refused.status, refused.body.error], [403, "Only the person who set up these costs, or this machine's admin, can do that"], body.action);
    }
    assert.equal((await ask(maya, onMaya, { action: "board", accounts: [], period: "last-7-days", watching: false }, other.id)).status, 404, "a project that is not shared does not exist for the teammate");

    // A report made on the instance opens on both.
    await ask(laptop, onLaptop, { action: "create-report", content: { name: "This week", accounts: [], period: "last-7-days", sections: ["services"] } });
    const { costs } = await until(board(laptop, onLaptop), (answer) => answer.costs.reports.length, "the report");
    for (const [node, session] of [[laptop, onLaptop], [maya, onMaya]] as const) {
      const page = await fetch(`${node.url}/api/aws-costs/reports/${costs.reports[0].id}?projectId=${project.id}&nodeId=${instance.nodeId}&format=html`, { headers: { Cookie: session.cookie } });
      assert.match(await page.text(), /<title>This week: Internal Assistant<\/title>/);
    }

    // The left bar of each machine names the projects that are followed anywhere, and only those the machine shares.
    const everywhere = async (node: SeededNode, session: SignedIn) => (await api<any>(node, session, "GET", "/aws-costs/projects?everywhere=1")).body;
    const names = ({ projects }: any) => projects.map((item: any) => item.projectId).sort();
    assert.deepEqual(names(await everywhere(laptop, onLaptop)), [project.id, other.id].sort());
    assert.deepEqual([names(await everywhere(maya, onMaya)), (await everywhere(maya, onMaya)).complete], [[project.id], true], "a project that is not shared is not named");
    assert.deepEqual(names((await api<any>(laptop, onLaptop, "GET", "/aws-costs/projects")).body), [], "the laptop itself follows none");

    // While the instance is off, its last word stays and a request says who did not answer.
    const onInstanceNow = async () => (await machines(laptop, onLaptop)).find((item: any) => item.id === instance.nodeId);
    assert.equal((await onInstanceNow()).costs.account, "111122223333");
    await stopDevNode(children[0]);
    const offline = await onInstanceNow();
    assert.deepEqual([offline.costs?.account, offline.error], ["111122223333", null]);
    const unanswered = await ask(laptop, onLaptop, { action: "board", accounts: [], period: "last-7-days", watching: true });
    assert.deepEqual([unanswered.status, unanswered.body.error], [503, `${instance.name} did not answer`]);
  } finally {
    await Promise.all(children.map(stopDevNode));
    await fake.close();
    await rm(root, { recursive: true, force: true });
  }
});
