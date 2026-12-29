// A project's costs through the API of a running machine: keys from Secrets, stand-ins for AWS, for OpenAI, for the AI and for
// an ntfy server, and an open page that listens.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import WebSocket from "ws";
import type { BoardRuns } from "../src/aws-costs/store.js";
import { openNodeDatabase } from "../src/node-database.js";
import { BEDROCK, EC2, GLUE, OPENAI_KEY, sampleAccount, sampleOrganization, SUSPICIOUS } from "./aws-costs-sample.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode, type SignedIn } from "./dev-nodes.js";
import { startFakeAws, type FakeAws } from "./fake-aws.js";
import { usersIn } from "./fake-iam.js";
import { startFakeOpenAi, type FakeOpenAi } from "./fake-openai.js";

/** `SHOP` is the AWS account on the board, and `ORGANIZATION` one of OpenAI beside it. */
const OTHER_ID = "11111111-1111-4111-8111-111111111111", SHOP = "6d1f0a3e-5b7c-4d2a-9e8f-0c1b2a3d4e5f", ORGANIZATION = "7e20fb4f-6c8d-4e3b-8f90-1dc3b4e5f6a7", TIMEZONE = "Asia/Jerusalem";
let root: string, environment: DevEnvironment, node: SeededNode, session: SignedIn, child: ChildProcess, fake: FakeAws, openAi: FakeOpenAi, ntfy: Server, page: WebSocket;
let project: SeededNode["projects"][number], keyId: string, ntfyId: string, settings: any;
const notices: Array<{ topic: string; title: string; message: string }> = [], heard: Array<Record<string, any>> = [];

const ask = (body: object, as = session) => api<any>(node, as, "POST", "/aws-costs", { projectId: project.id, ...body });
const board = async (period = "last-30-days") => (await ask({ action: "board", accounts: [], period, watching: false })).body.costs;
async function done(body: object): Promise<any> {
  const answer = await ask(body);
  assert.equal(answer.status, 200, `${JSON.stringify(body).slice(0, 200)}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}
async function until<T>(read: () => Promise<T>, ready: (value: T) => unknown, what: string): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = await read();
    if (ready(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
/** Saves as the page does: in place of the settings it last read. */
const save = async (changes: object = {}) => ask({ action: "save", settings: { ...settings, ...changes }, replaces: (await board())?.savedAt ?? null });
async function saved(changes: object): Promise<void> {
  const answer = await save(changes);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  settings = { ...settings, ...changes };
}
const quiet = () => until(board, ({ accounts: [{ check }], working }) => check && !working.check && !working.analysis && !working.question && !working.report, "the work to end");
/** The machine's own database. The machine writes to it too, so a write waits its turn. */
function openDatabase() {
  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  db.exec("PRAGMA busy_timeout = 10000");
  return db;
}
const saveKey = async (as: SignedIn, label: string, accessKeyId: string) => (await api<any>(node, as, "POST", "/secrets/accounts", { label, provider: "aws", replicate: false,
  variables: [{ name: "AWS_ACCESS_KEY_ID", kind: "value", value: accessKeyId }, { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: "secret" }] })).body.account.id as string;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-costs-api-"));
  [environment, fake, openAi] = await Promise.all([seedDevEnvironment(root, 1), startFakeAws(sampleAccount()), startFakeOpenAi(sampleOrganization())]);
  node = environment.nodes[0];
  project = node.projects[0];
  ntfy = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    notices.push(JSON.parse(text));
    response.end("{}");
  });
  await new Promise<void>((resolve) => ntfy.listen(0, "127.0.0.1", resolve));
  await mkdir(path.join(environment.home, ".aws"), { recursive: true });
  await writeFile(path.join(environment.home, ".aws", "config"), "[default]\nregion = eu-central-1\n[profile build]\nregion = us-east-1\n");
  child = await startDevNode(environment, node, { AWS_ENDPOINT_URL: fake.url, AWS_EC2_METADATA_SERVICE_ENDPOINT: fake.url, JOINT_BOB_OPENAI_API: openAi.url, JOINT_BOB_AWS_COSTS_AGENT: path.resolve("test/fixtures/aws-costs-agent.mjs"), JOINT_BOB_TEST_MULTI_USER_READY: "1" });
  session = await signIn(environment, node);
  keyId = await saveKey(session, "Costs", "AKIASAMPLE");
  ntfyId = (await api<any>(node, session, "POST", "/ntfy/services", { name: "Phone", url: `http://127.0.0.1:${(ntfy.address() as AddressInfo).port}` })).body.service.id;
  page = new WebSocket(`${node.url.replace(/^http/, "ws")}/ws?projectId=${project.id}&sessionPath=watch`, { origin: node.url, headers: { Cookie: session.cookie } });
  page.on("message", (raw) => heard.push(JSON.parse(String(raw))));
  await until(async () => heard, (messages) => messages.some((message) => message.type === "watchReady"), "the page to listen");
});
after(async () => {
  page?.close();
  if (child) await stopDevNode(child);
  await Promise.all([fake?.close(), openAi?.close()]);
  await new Promise((resolve) => ntfy.close(resolve));
  await rm(root, { recursive: true, force: true });
});

test("nobody gets an answer without signing in, and only machines may use the address for machines", async () => {
  for (const [method, address] of [["POST", "/api/aws-costs"], ["GET", `/api/aws-costs/machines?projectId=${project.id}`], ["GET", "/api/aws-costs/projects"], ["GET", `/api/aws-costs/reports/${OTHER_ID}?projectId=${project.id}&format=html`], ["POST", "/api/cluster/v2/aws-costs"]])
    assert.equal((await fetch(`${node.url}${address}`, { method })).status, 401, address);
  assert.ok([401, 403].includes((await api(node, session, "POST", "/cluster/v2/aws-costs", { command: { action: "status", projectId: project.id }, admin: true })).status));
});

test("a project that is not set up has no costs, and the settings page has what it needs to set it up", async () => {
  assert.deepEqual(await done({ action: "board", accounts: [], period: "last-30-days", watching: true }), { canChange: true, costs: null });
  assert.equal((await ask({ action: "status" })).body, null);
  assert.equal((await ask({ action: "check", accounts: [] })).status, 404);
  const options = await done({ action: "options", timezone: TIMEZONE }), [other] = node.projects.filter(({ id }) => id !== project.id);
  assert.deepEqual(options.secrets, [{ id: keyId, label: "Costs", ofProject: false, attached: false }]);
  const ofProject = async (projectId: string) => (await done({ action: "options", projectId, timezone: TIMEZONE })).secrets.map((secret: any) => secret.ofProject);
  assert.equal((await api(node, session, "PUT", `/secrets/scopes/project/${project.id}`, { accountIds: [keyId] })).status, 200);
  assert.deepEqual([await ofProject(project.id), await ofProject(other.id)], [[true], [false]], "a key is of the project it is attached to");
  assert.deepEqual([options.machineCredentials, options.profiles, options.ntfy, options.telegram], [true, ["build", "default"], [{ id: ntfyId, name: "Phone" }], []]);
  assert.deepEqual([options.defaults.analysis.schedule.timezone, options.account.schedule.timezone], [TIMEZONE, TIMEZONE]);
  assert.ok(options.policy.Statement[0].Action.includes("ce:GetCostAndUsage"));
  // With its bill, and by its schedule, so that a check has a reason each time.
  const { defaults, account } = options, shop = { ...account, id: SHOP, name: "Production", credentials: { kind: "account", accountId: keyId }, scanSeconds: null, bill: { enabled: true, hours: 8 }, security: { ...account.security, instant: false } };
  settings = { ...defaults, accounts: [shop], monthlyBudgetUsd: 1500, breakdownTags: ["team"] };
  settings.rules.push({ id: randomUUID(), name: "GPU machines", enabled: true, accounts: [], condition: { kind: "resource", text: "p5", minUsdPerHour: 1 }, channels: { inApp: true, push: true, ntfy: { serviceId: ntfyId, topic: "aws-costs" }, telegram: null }, repeatHours: null });
});

test("credentials can be tried before they are saved, and say what they may not read", async () => {
  const [{ credentials }] = settings.accounts, good = await done({ action: "test-access", credentials, region: null, bill: true });
  assert.equal(good.account.id, "111122223333");
  assert.equal(good.region, "eu-central-1", "where most is billed");
  assert.deepEqual(Object.values(good.sources), Object.values(good.sources).map(() => null));
  fake.refused.add("cloudtrail:LookupEvents").add("rds:DescribeDBInstances");
  const role = await done({ action: "test-access", credentials: { kind: "instance-role" }, region: "eu-central-1", bill: true });
  fake.refused.clear();
  fake.closed.add("us-west-2");
  const closed = await done({ action: "test-access", credentials, region: "us-west-2", bill: true });
  fake.closed.clear();
  assert.equal(closed.sources.resources, "Your organization keeps us-west-2 closed with a service control policy");
  assert.match(role.sources.activity, /not authorized to perform: cloudtrail:LookupEvents/);
  assert.match(role.sources.resources, /database: .*rds:DescribeDBInstances/);
  assert.equal(role.sources.billing, null);
  const asked = fake.requests.length, calculated = await done({ action: "test-access", credentials, region: null, bill: false });
  assert.deepEqual([calculated.region, "billing" in calculated.sources, calculated.sources.usage, fake.requests.slice(asked).filter(({ service }) => service === "ce")], ["us-east-1", false, null, []], "the bill is not asked for where it is not to be read");
  const wrong = await saveKey(session, "Old key", "AKIAGONE"), refused = await ask({ action: "test-access", credentials: { kind: "account", accountId: wrong }, region: "eu-central-1", bill: false });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /These credentials do not work: The security token included in the request is invalid/);
});

test("settings can only name what exists and what fits", async () => {
  const rule = settings.rules[0], [shop] = settings.accounts;
  assert.equal((await save({ monthlyBudgetUsd: -5 })).status, 400);
  assert.equal((await save({ accounts: [{ ...shop, credentials: { kind: "account", accountId: OTHER_ID } }] })).status >= 400, true);
  assert.match((await save({ rules: [{ ...rule, accounts: [OTHER_ID] }] })).body.error, /about an account that is not on the board/);
  assert.match((await save({ rules: [{ ...rule, channels: { ...rule.channels, ntfy: { serviceId: OTHER_ID, topic: "x" } } }] })).body.error, /Choose an ntfy server that is saved/);
  assert.match((await save({ rules: [{ ...rule, channels: { ...rule.channels, telegram: { teamId: OTHER_ID, chatId: "-100" } } }] })).body.error, /Choose a Telegram group that is connected/);
  assert.equal((await ask({ action: "status", projectId: OTHER_ID })).status, 404);
  assert.equal((await ask({ action: "board", accounts: [], period: "forever", watching: false })).status, 400);
  assert.equal((await ask({ action: "status" })).body, null, "nothing was saved");
});

test("saving starts the first check, and an analysis follows it", async () => {
  await saved({});
  const { accounts: [{ check, awsId, sources, next: own }], byAccount, services, forecast, live, runs, analyses, paid, next, ranked, anomalies, suspicions, alerts } = await until(quiet, (costs) => costs.runs.analysis, "the first analysis");
  assert.equal(check.error, null);
  assert.equal(awsId, "111122223333");
  assert.ok(["Production (111122223333)", "Sandbox (444455556666)"].every((name) => byAccount.rows.some((row: any) => row.name === name)));
  assert.deepEqual(Object.entries(sources).filter(([, source]: any) => source.error), []);
  assert.equal(forecast.source, "aws");
  assert.ok(forecast.total > forecast.spent && forecast.budgetReachedOn, `heading over the budget: ${forecast.total}`);
  assert.equal(services.days.length, 30);
  assert.equal(services.rows[0].name, ranked[0]);
  assert.ok(live.services.find((rate: any) => rate.service === EC2).running > 0 && live.services.find((rate: any) => rate.service === BEDROCK).metered > 0);
  assert.deepEqual(live.idle.map((resource: any) => resource.name).sort(), ["203.0.113.44", "migration-2025", "old-build"]);
  assert.deepEqual(anomalies.map((item: any) => item.service || item.region).sort(), [GLUE, "ap-southeast-2", EC2].sort());
  assert.match(anomalies.find((item: any) => item.service === GLUE).explanation, /explained by the stand-in/);
  assert.deepEqual(suspicions.map((item: any) => `${item.kind}: ${item.title}`).sort(), SUSPICIOUS);
  assert.ok(suspicions.every((item: any) => item.explanation === `${item.kind}: explained by the stand-in.`), "the AI explains each of them");
  assert.deepEqual(alerts.filter((alert: any) => alert.rule === "Something suspicious"), [], "nothing is told of what was done before the account was followed");
  assert.equal(runs.analysis.error, null);
  assert.match(analyses[0].answer.headline, /heading for/);
  assert.equal(paid.usd > 0 && paid.usd < 0.2, true, `what it paid AWS: ${paid.usd}`);
  // A check that begins just before its next time ends after it.
  assert.ok(own.check > check.at && next.analysis > runs.analysis.at && own.billing > Date.now());
  assert.ok(heard.some((message) => message.type === "awsCostsChanged" && message.projectId === project.id), "an open page is told to read again");
  const { projects } = (await api<any>(node, session, "GET", "/aws-costs/projects")).body;
  assert.deepEqual(projects.map((item: any) => [item.projectId, item.name, item.nodeId, item.machine, item.budget]), [[project.id, project.name, node.nodeId, node.name, 1500]]);
  const { machines } = (await api<any>(node, session, "GET", `/aws-costs/machines?projectId=${project.id}`)).body;
  assert.deepEqual(machines.map((item: any) => [item.id, item.local, item.costs.account]), [[node.nodeId, true, "111122223333"]]);
});

test("the bill opens up by service, region, account and tag, and the activity is paged", async () => {
  const by = { action: "breakdown", accounts: [], period: "last-30-days" }, usage = await done({ ...by, dimension: "usage" }), team = await done({ ...by, dimension: "tag:team" }), account = await done({ ...by, dimension: "account" });
  assert.ok(usage.rows.find((row: any) => row.name === EC2).details.some((part: any) => part.name === "EUC1-BoxUsage:m6i.large" && part.unit === "Hrs" && part.quantity > 0));
  assert.ok(["web", "data", "platform", "(no tag)"].every((name) => team.rows.some((row: any) => row.name === name)));
  assert.ok(account.rows.some((row: any) => row.name === "Production (111122223333)"));
  for (const view of [team, account]) assert.ok(Math.abs(view.total - usage.total) < 0.01, `${view.dimension} adds up to the same total`);
  assert.equal((await ask({ ...by, dimension: "secrets" })).status, 400);
  const { items, more } = await done({ action: "activity", accounts: [], only: "event", page: 0 });
  assert.deepEqual([items.length, more, items[0].event.name, items[0].event.actor], [6, false, "RunInstances", "engineer / dana"]);
});

test("something new that runs reaches the ntfy topic, the open page and the list of alerts, once", async () => {
  fake.account.instances.push({ region: "eu-central-1", id: "i-0big", type: "p5.48xlarge", name: "experiment" });
  fake.account.prices["EUC1-BoxUsage:p5.48xlarge"] = 60;
  notices.length = 0;
  heard.length = 0;
  await done({ action: "check", accounts: [] });
  const { alerts } = await until(quiet, (costs) => costs.alerts.some((alert: any) => alert.rule === "GPU machines" && alert.deliveries.length), "the alert");
  const alert = alerts.find((item: any) => item.rule === "GPU machines");
  assert.match(alert.title, /experiment started: \+\$60\.00 an hour/);
  assert.deepEqual(alert.deliveries, [{ channel: "inApp", status: "sent" }, { channel: "push", status: "failed", error: "No device is set to get this project's notifications" }, { channel: "ntfy", status: "sent" }]);
  assert.equal(notices.length, 1);
  assert.deepEqual([notices[0].topic, notices[0].title], ["aws-costs", `${project.name}: ${alert.title}`]);
  assert.ok(notices[0].message.startsWith(`Does somebody need this? If not, have it stopped before it adds up.\n\n${alert.text}`), "what to do comes first");
  assert.ok(notices[0].message.includes(`/?projectId=${encodeURIComponent(project.id)}&awsCosts=alerts`));
  assert.deepEqual(heard.filter((message) => message.type === "awsCostAlert" && message.title.includes("experiment")).map((message) => [message.projectId, message.page]), [[project.id, "alerts"]]);
  const followed = await api<any>(node, session, "GET", "/aws-costs/projects"), waiting = followed.body.projects.find(({ projectId }: any) => projectId === project.id).alerts;
  assert.deepEqual(waiting.find(({ id }: any) => id === alert.id), { id: alert.id, title: alert.title, at: alert.sentAt, going: false }, "the left bar of every machine lists it");
  await done({ action: "check", accounts: [] });
  await quiet();
  assert.equal(notices.length, 1, "the next check does not say it again");
  const deliveries = await done({ action: "test-alert", channels: { inApp: false, push: false, ntfy: { serviceId: ntfyId, topic: "try-out" }, telegram: null } });
  assert.deepEqual([deliveries, notices.at(-1)!.topic], [[{ channel: "ntfy", status: "sent" }], "try-out"]);
});

test("the AI answers questions and puts words into the form of a schedule or an alert", async () => {
  await done({ action: "ask", accounts: [], question: "What will this month cost?" });
  assert.match((await quiet()).analyses[0].text, /heading for \$/);
  await done({ action: "ask", accounts: [], question: "please fail" });
  assert.equal((await quiet()).analyses[0].error, "The model is not available");
  const { schedule } = await done({ action: "draft", what: "schedule", words: "every 10 minutes on workdays, not at night", timezone: TIMEZONE });
  assert.deepEqual([schedule.frequency, schedule.intervalMinutes, schedule.quietStart], ["minutely", 10, "22:00"]);
  assert.equal((await done({ action: "draft", what: "rule", words: "tell me when EC2 is over 50 dollars a day", timezone: TIMEZONE })).condition.usd, 50);
  const failed = await ask({ action: "draft", what: "rule", words: "please fail", timezone: TIMEZONE });
  assert.deepEqual([failed.status, failed.body.error], [502, "The model is not available"]);
});

test("words change an alert as it is now, and what it leaves out is saved with it", async () => {
  const { id, ...rule } = settings.rules.find(({ condition }: any) => condition.kind === "suspicion"), draft = (more: object) => ask({ action: "draft", what: "rule", rule, timezone: TIMEZONE, ...more });
  const { body: changed } = await draft({ words: "not for the bastion", issue: "The bastion was used at night" });
  assert.deepEqual(changed, { ...rule, condition: { ...rule.condition, except: ["bastion"] } }, "everything else stays as it was");
  assert.equal((await draft({ words: "not for this", issue: "please fail" })).status, 502, "the AI is told what “this” is");
  const saveAs = (condition: object) => save({ rules: settings.rules.map((item: any) => item.id === id ? { ...item, condition } : item) });
  assert.equal((await saveAs(changed.condition)).status, 200);
  assert.deepEqual((await board()).settings.rules.find((item: any) => item.id === id), { id, ...changed });
  assert.equal((await saveAs({ ...rule.condition, except: ["a"] })).status, 400, "one letter would leave out nearly everything");
  assert.equal((await save()).status, 200);
});

test("a report is made, opens as a page that runs nothing, downloads as a table and can be deleted", async () => {
  const content = { name: "Costs of the team", accounts: [], period: "last-7-days", sections: ["summary", "forecast", "trend", "services", "regions", "accounts", "anomalies", "changes", "resources", "idle", "alerts"] };
  await done({ action: "create-report", content });
  const { reports: [report], runs } = await until(quiet, (costs) => costs.reports.length, "the report");
  assert.deepEqual([report.name, report.by, runs.reports.asked.error], ["Costs of the team", "person", null]);
  const open = (query: string) => fetch(`${node.url}/api/aws-costs/reports/${report.id}?projectId=${project.id}&${query}`, { headers: { Cookie: session.cookie } });
  const html = await open("format=html"), text = await html.text();
  assert.match(html.headers.get("content-type")!, /^text\/html/);
  assert.match(html.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.equal(html.headers.get("content-disposition"), null);
  assert.ok(text.includes("training-gpu") && text.includes("Glue") && text.includes("engineer / noam acts from an unknown address") && !/<script|undefined|NaN/.test(text));
  const csv = await open("format=csv&download=1");
  assert.match(csv.headers.get("content-disposition")!, /attachment; filename="Costs-of-the-team-\d{4}-\d\d-\d\d-\d{4}-\d\d-\d\d\.csv"/);
  assert.match(await csv.text(), /^\uFEFF?Day,Service,Cost \(USD\),State\r\n/);
  assert.equal((await open("format=pdf")).status, 400);
  await done({ action: "delete-report", id: report.id });
  assert.equal((await open("format=html")).status, 404);
  assert.deepEqual((await board()).reports, []);
});

test("a change made elsewhere in the meantime is not undone by a save that did not see it", async () => {
  const { savedAt } = await board(), before = settings, budget = async () => (await board()).settings.monthlyBudgetUsd;
  await saved({ monthlyBudgetUsd: 900 });
  const late = await ask({ action: "save", settings: { ...before, costBasis: "amortized" }, replaces: savedAt });
  assert.deepEqual([late.status, late.body.error], [409, "These settings were changed somewhere else in the meantime. The page has them now, so make your change again."]);
  assert.equal((await ask({ action: "save", settings: before, replaces: null })).status, 409, "someone who thinks that nothing is set up");
  assert.equal(await budget(), 900);
  const now = (await board()).savedAt, both = await Promise.all([1100, 1200].map((monthlyBudgetUsd) => ask({ action: "save", settings: { ...settings, monthlyBudgetUsd }, replaces: now })));
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409], "of two at once one is told");
  await saved({ monthlyBudgetUsd: 1500 });
});

test("what the page only reads is asked with GET, and nothing can be changed that way", async () => {
  const get = (command: unknown) => api<any>(node, session, "GET", `/aws-costs?${new URLSearchParams({ command: typeof command === "string" ? command : JSON.stringify({ projectId: project.id, ...command as object }) })}`);
  assert.equal((await get({ action: "board", accounts: [], period: "last-7-days", watching: false })).body.costs.period, "last-7-days");
  assert.equal((await get({ action: "options", timezone: TIMEZONE })).body.secrets.length > 0, true);
  assert.deepEqual([(await get({ action: "check", accounts: [] })).status, (await get({ action: "remove" })).status, (await get("{")).status, (await get({ action: "board" })).status], [400, 400, 400, 400]);
  assert.ok(await board(), "it is still there");
});

test("a planned report is made and sent when its time has come", async () => {
  const plan = { id: randomUUID(), name: "Weekly costs", accounts: [], period: "last-7-days", sections: ["services"], enabled: true, schedule: { frequency: "weekly", hour: 9, minute: 0, weekday: 1, timezone: TIMEZONE }, channels: { inApp: false, push: false, ntfy: { serviceId: ntfyId, topic: "reports" }, telegram: null } };
  await saved({ reports: [plan] });
  const planned = (await quiet()).next.reports[plan.id];
  assert.ok(planned > Date.now(), "a new plan waits for its first time");
  const db = openDatabase();
  const runs = JSON.parse((db.prepare("SELECT runs FROM aws_cost_boards WHERE project_id=?").get(project.id) as { runs: string }).runs) as BoardRuns;
  runs.reports[plan.id].at -= 8 * 86_400_000;
  db.prepare("UPDATE aws_cost_boards SET runs=? WHERE project_id=?").run(JSON.stringify(runs), project.id);
  db.close();
  const { reports, runs: after } = await until(board, (costs) => costs.reports.length && notices.some((notice) => notice.topic === "reports"), "the planned report");
  assert.deepEqual([reports.length, reports[0].by, after.reports[plan.id].error], [1, "schedule", null]);
  const sent = notices.filter((notice) => notice.topic === "reports");
  assert.equal(sent.length, 1);
  assert.match(sent[0].message, /This month is heading for \$[\d,.]+, over the \$1,500\.00 budget/);
});

test("a planned report that gets another time, or is switched on again, waits for its next one", async () => {
  const plan = settings.reports[0], db = openDatabase();
  const nextAfter = async (changes: object): Promise<number> => {
    await saved({ reports: [{ ...settings.reports[0], ...changes }] });
    return (await board()).next.reports[plan.id];
  };
  const lastRun = (at: number) => {
    const runs = JSON.parse((db.prepare("SELECT runs FROM aws_cost_boards WHERE project_id=?").get(project.id) as { runs: string }).runs) as BoardRuns;
    runs.reports[plan.id].at = at;
    db.prepare("UPDATE aws_cost_boards SET runs=? WHERE project_id=?").run(JSON.stringify(runs), project.id);
  };
  await nextAfter({ enabled: false });
  lastRun(Date.now() - 20 * 86_400_000);
  assert.ok(await nextAfter({ enabled: true }) > Date.now(), "switched on again");
  await nextAfter({ enabled: false });
  lastRun(Date.now() - 20 * 86_400_000);
  assert.ok(await nextAfter({ enabled: true, schedule: { ...plan.schedule, hour: 17 } }) > Date.now(), "another time");
  const planned = await nextAfter({ name: "Costs of the week" });
  lastRun(Date.now() - 60_000);
  assert.equal(await nextAfter({ name: "Weekly costs" }), planned, "another name changes nothing about its time");
  db.close();
});

test("a tag to break the costs down by is read at once, also when the bill is just being read", async () => {
  await quiet();
  await done({ action: "check", accounts: [] });
  assert.equal((await board()).working.check, true);
  await saved({ breakdownTags: ["team", "stage"] });
  await quiet();
  const { rows } = await done({ action: "breakdown", accounts: [], period: "last-30-days", dimension: "tag:stage" });
  assert.ok(rows.some((row: any) => row.name !== "Measured, not billed yet" && row.usd > 0), "the bill by that tag");
});

test("an alert that is still open is not raised again, however many came after it", async () => {
  const db = openDatabase(), open = (await quiet()).alerts.filter((alert: any) => alert.resolvedAt === null);
  assert.ok(open.length > 0);
  const [first] = open, add = db.prepare("INSERT INTO aws_cost_board_entries (owner_id, kind, id, at, data) VALUES (?, 'alert', ?, ?, ?)"), count = () => (db.prepare("SELECT COUNT(*) AS count FROM aws_cost_board_entries WHERE owner_id=? AND kind='alert'").get(project.id) as { count: number }).count;
  for (let index = 0; index < 1_100; index += 1) {
    const other = { ...first, id: randomUUID(), subject: `other ${index}`, at: Date.now(), resolvedAt: Date.now() };
    add.run(project.id, other.id, other.at, JSON.stringify(other));
  }
  const before = count();
  await done({ action: "check", accounts: [] });
  await quiet();
  assert.equal(count(), before);
  db.prepare("DELETE FROM aws_cost_board_entries WHERE owner_id=? AND kind='alert' AND data LIKE '%\"subject\":\"other %'").run(project.id);
  db.close();
});

test("an account in Secrets that was taken away from the project is not used any more", async () => {
  const db = openDatabase(), giveTo = (owner: string | null) => db.prepare("UPDATE secret_accounts SET project_id=? WHERE id=?").run(owner, keyId);
  giveTo(node.projects[1].id);
  const asked = fake.requests.length;
  await done({ action: "check", accounts: [] });
  assert.match((await quiet()).accounts[0].check.error, /not available to this project any more/);
  assert.equal(fake.requests.length, asked, "AWS was not asked");
  giveTo(null);
  db.close();
  await done({ action: "check", accounts: [] });
  assert.equal((await quiet()).accounts[0].check.error, null);
});

test("keys that were deleted are replaced one at a time, and the rest of the settings can be changed meanwhile", async () => {
  const { accounts } = settings, [shop] = accounts, gone = await Promise.all(["Old shop", "Old build"].map((label) => saveKey(session, label, "AKIASAMPLE"))), withKey = (account: any, accountId: string) => ({ ...account, credentials: { kind: "account", accountId } });
  const build = withKey({ ...shop, id: randomUUID(), name: "Build", enabled: false }, gone[1]);
  await saved({ accounts: [withKey(shop, gone[0]), build] });
  for (const id of gone) assert.equal((await api(node, session, "DELETE", `/secrets/accounts/${id}`)).status, 200);
  await saved({ monthlyBudgetUsd: 700 });
  await saved({ accounts: [shop, build] });
  await done({ action: "check", accounts: [] });
  assert.equal((await quiet()).accounts[0].check.error, null, "the first account is read again, though the second one has no key yet");
  const taken = await save({ accounts: [shop, build, withKey({ ...build, id: randomUUID() }, randomUUID())] });
  assert.deepEqual([taken.status, taken.body.error], [409, "An AWS access key chosen from Secrets was deleted, or you may not use it. Choose other credentials for that account."], "what is chosen now has to be there");
  await saved({ accounts });
});

test("an organization of OpenAI is followed with an admin key that comes from the page, is tried, and is kept in Secrets for nothing else", async () => {
  const give = (key: string, label = "OpenAI") => ask({ action: "save-key", label, key });
  const refusals = await Promise.all([give("sk-proj-0123456789"), give("sk-admin-wrong-0123456789")]);
  assert.deepEqual(refusals.map(({ status }) => status), [400, 400]);
  assert.match(refusals[0].body.error, /This is no whole admin key of OpenAI\. One begins with sk-admin-/);
  assert.equal(refusals[1].body.error, "This key does not work: Incorrect API key provided.");
  const { body: { accountId } } = await give(OPENAI_KEY), { openAiKeys, openAiAccount, killPolicy } = await done({ action: "options", timezone: TIMEZONE }), credentials = { kind: "account", accountId };
  assert.equal((await give(OPENAI_KEY, "Once more")).body.accountId, accountId, "one that is there already is taken as it is");
  assert.deepEqual(openAiKeys, [{ id: accountId, label: "OpenAI", ofProject: false, attached: false }], "no conversation gets it");
  assert.ok(killPolicy.Statement[0].Action.includes("iam:DeleteUser"));
  const { account, sources } = await done({ action: "test-access", service: "openai", credentials, region: null, bill: true });
  assert.deepEqual([account.id, account.arn, sources], ["org-shop", "Shop", { billing: null, usage: null, security: null, activity: null }]);
  const follow = (more: object) => save({ accounts: [...settings.accounts, { ...openAiAccount, id: ORGANIZATION, name: "OpenAI", credentials, ...more }] });
  assert.match((await follow({ credentials: { kind: "instance-role" } })).body.error, /An organization of OpenAI is read with an admin key in Secrets/);
  const lost = await follow({ credentials: { kind: "account", accountId: randomUUID() } });
  assert.deepEqual([lost.status, lost.body.error], [409, "An admin key of OpenAI chosen from Secrets was deleted, or you may not use it. Choose other credentials for that account."]);
  assert.match((await follow({ credentials: { kind: "account", accountId: keyId } })).body.error, /This account in Secrets has no admin key of OpenAI/);
  await saved({ accounts: [...settings.accounts, { ...openAiAccount, id: ORGANIZATION, name: "OpenAI", credentials }] });
  const { accounts, live } = await until(board, (costs) => costs.accounts[1].check && !costs.working.check, "the first check of the organization");
  assert.deepEqual(accounts.map(({ name, service, title, check }: any) => [name, service, title, check.error]), [["Production", "aws", null, null], ["OpenAI", "openai", "Shop", null]]);
  assert.ok(live.services.some(({ service }: any) => service === "OpenAI gpt-6.3-astra") && live.services.some(({ service }: any) => service === EC2), "on the same board");
});

test("a kill switch shows who would go, wants the account's name, and says how it ended wherever the alerts go", async () => {
  const [shop, ...others] = settings.accounts, ended = (id: string) => until(async () => (await board()).accounts.find((account: any) => account.id === id).kill, (kill) => kill.last?.endedAt && !kill.going, "the end of it");
  assert.equal((await ask({ action: "kill-preview", account: SHOP })).body.error, "This account has no kill switch. Set one up in the account's settings first.");
  fake.account.users = [{ name: "joint-bob-costs", has: { keys: ["AKIASAMPLE"] } }, { name: "dana", password: true, has: { keys: ["AKIADANA"] } }, { name: "ci", has: { keys: ["AKIACI"] } }, { name: "deploy-bot", has: { keys: ["AKIADEPLOY"] } }];
  await saved({ accounts: [{ ...shop, kill: { credentials: null, keep: ["deploy-bot"] } }, ...others.map((account: any) => ({ ...account, kill: { credentials: null, keep: [] } }))] });
  const { targets, strangers, missing } = await done({ action: "kill-preview", account: SHOP });
  assert.deepEqual([targets.map(({ name, kept }: any) => [name, kept]), strangers, missing], [[["joint-bob-costs", "Joint Bob gets in with it"], ["dana", null], ["ci", null], ["deploy-bot", "On the list of those that stay"]], [], []]);
  const wrong = await ask({ action: "kill", account: SHOP, confirm: "production" });
  assert.deepEqual([wrong.status, wrong.body.error, usersIn(fake.account).length], [400, "Nothing was done. Type the name of the account to confirm: Production", 4]);
  notices.length = 0;
  heard.length = 0;
  await done({ action: "kill", account: SHOP, confirm: "Production" });
  const { last: { total, gone, left, error } } = await ended(SHOP), title = `${project.name}: the kill switch of Production was used`;
  assert.deepEqual([total, gone.map(({ name }: any) => name).sort(), left, error, usersIn(fake.account)], [2, ["ci", "dana"], [], null, ["joint-bob-costs", "deploy-bot"]]);
  const [{ topic, title: told, message }] = notices;
  assert.deepEqual([notices.length, topic, told, message.split("\n")[0]], [1, "aws-costs", title, "2 of 2 IAM users deleted."]);
  assert.deepEqual(heard.filter((item) => item.type === "awsCostAlert").map((item) => [item.title, item.page]), [[title, "overview"]]);
  await done({ action: "kill", account: ORGANIZATION, confirm: "OpenAI" });
  const { last } = await ended(ORGANIZATION), { adminKeys, projects } = openAi.organization;
  assert.deepEqual([last.total, last.gone.length, last.left, adminKeys.map(({ name }) => name), projects.flatMap(({ keys }) => keys)], [4, 4, [], ["Joint Bob"], []]);
  assert.equal(notices.at(-1)!.message.split("\n")[0], "4 of 4 API keys revoked.");
  await saved({ accounts: [shop] });
  assert.equal((await board()).accounts[0].kill, null);
});

test("a member uses their own keys only, and sees nothing of another person's project", async () => {
  const created = await api<any>(node, session, "POST", "/users", { username: "bea", email: "bea@example.test" });
  const signedIn = await fetch(`${node.url}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "bea", password: created.body.oneTimePassword }) });
  const bea: SignedIn = { cookie: signedIn.headers.get("set-cookie")!.split(";")[0], csrfToken: (await signedIn.json() as SignedIn).csrfToken };
  assert.equal((await fetch(`${node.url}/api/auth/change-password`, { method: "POST", headers: { Cookie: bea.cookie, "x-csrf-token": bea.csrfToken, "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword: created.body.oneTimePassword, newPassword: "a-longer-password-1" }) })).status, 204);
  assert.equal((await ask({ action: "status" }, bea)).status, 404);
  assert.deepEqual((await api<any>(node, bea, "GET", "/aws-costs/projects")).body, { projects: [], complete: true });
  const folder = path.join(root, "bea");
  await mkdir(folder);
  const own = (await api<any>(node, bea, "POST", "/projects", { name: "Bea's shop", path: folder, type: "bea--personal" })).body.project.id;
  const options = (await ask({ action: "options", projectId: own, timezone: TIMEZONE }, bea)).body;
  assert.deepEqual([options.secrets, options.machineCredentials, options.profiles, options.ntfy], [[], false, [], []]);
  const start = (credentials: object, id: string = randomUUID()) => ask({ action: "save", projectId: own, settings: { ...options.defaults, accounts: [{ ...options.account, id, name: "Shop", credentials, security: { ...options.account.security, instant: false } }] }, replaces: null }, bea);
  const asRole = (base: object) => ({ kind: "role", roleArn: "arn:aws:iam::777788889999:role/joint-bob", externalId: "costs-of-build", base });
  for (const credentials of [{ kind: "instance-role" }, asRole({ kind: "instance-role" }), asRole({ kind: "profile", name: "build" })]) assert.match((await start(credentials)).body.error, /Only this machine's admin can use its AWS role/);
  assert.equal((await ask({ action: "test-access", projectId: own, credentials: { kind: "profile", name: "default" }, region: "eu-central-1", bill: false }, bea)).status, 403);
  for (const credentials of [{ kind: "account", accountId: keyId }, asRole({ kind: "account", accountId: keyId })]) assert.ok((await start(credentials)).status >= 400, "another person's key");
  const gone = await start({ kind: "account", accountId: randomUUID() });
  assert.deepEqual([gone.status, gone.body.error], [409, "An AWS access key chosen from Secrets was deleted, or you may not use it. Choose other credentials for that account."]);
  const key = { kind: "account", accountId: await saveKey(bea, "Bea's key", "AKIASAMPLE") }, taken = await start(key, SHOP);
  assert.deepEqual([taken.status, taken.body.error], [400, "One of these accounts is on the board of another project. Add it here as a new one."]);
  assert.equal((await start(key)).status, 200);
  assert.deepEqual((await api<any>(node, bea, "GET", "/aws-costs/projects")).body.projects.map((item: any) => item.name), ["Bea's shop"]);
});

test("costs whose person can no longer open the project say so", async () => {
  const db = openDatabase(), owner = (db.prepare("SELECT owner_account_id AS id FROM aws_cost_boards WHERE project_id=?").get(project.id) as { id: string }).id;
  const giveTo = (account: string) => db.prepare("UPDATE aws_cost_boards SET owner_account_id=? WHERE project_id=?").run(account, project.id);
  giveTo("someone-who-left");
  await done({ action: "check", accounts: [] });
  assert.match((await quiet()).accounts[0].check.error, /can no longer open this project\. Somebody who can has to save the settings again/);
  await done({ action: "analyse" });
  assert.match((await quiet()).runs.analysis.error, /can no longer open this project/);
  giveTo(owner);
  db.close();
  await done({ action: "check", accounts: [] });
  assert.equal((await quiet()).accounts[0].check.error, null);
});

test("what a person dismisses is gone from the board and the left bar, is not brought up again by the AI, and can be put back", async () => {
  const { alerts, analyses, anomalies, suspicions, changes } = await quiet(), written = analyses.find((item: any) => item.reason !== "question"), answer = analyses.find((item: any) => item.reason === "question");
  const inAccount = (what: string, { account, id, title = what }: any) => ({ what, account: account ?? null, id, title });
  const finding = { what: "finding", account: null, id: `${written.id}/${written.answer.findings[0].title}`, title: written.answer.findings[0].title }, notice = { what: "notice", account: SHOP, id: "ce", title: "1 part could not be read" };
  const items = [inAccount("alert", alerts[0]), inAccount("anomaly", anomalies[0]), inAccount("suspicion", suspicions[0]), inAccount("change", changes[0]), inAccount("answer", answer), finding, notice];
  const counted = (costs: any) => [costs.alerts, costs.anomalies, costs.suspicions, costs.analyses, costs.analyses.find((item: any) => item.id === written.id).answer.findings].map(({ length }) => length);
  const before = counted(await board()), waiting = async () => (await api<any>(node, session, "GET", "/aws-costs/projects")).body.projects[0].alerts.map(({ id }: any) => id);
  for (const item of items) await done({ action: "dismiss", item, dismissed: true });
  const after = await board();
  assert.deepEqual(counted(after), before.map((count) => count - 1));
  assert.ok(!after.changes.some(({ id, account }: any) => id === changes[0].id && account === changes[0].account));
  assert.deepEqual(after.dismissedNotices, [{ account: SHOP, id: "ce" }]);
  assert.ok(!(await waiting()).includes(alerts[0].id));
  assert.ok((await done({ action: "activity", accounts: [], only: "change", page: 0 })).items.some(({ change }: any) => change.id === changes[0].id), "the record of what happened keeps it");

  await done({ action: "analyse" });
  assert.match((await quiet()).analyses[0].answer.summary, new RegExp(`Not again: ${finding.title}\\.`));
  // What goes on after it was dismissed is told again.
  const db = openDatabase();
  const later = { ...suspicions[0], last: Date.now() + 60_000 };
  db.prepare("UPDATE aws_cost_account_entries SET data=? WHERE owner_id=? AND kind='suspicion' AND id=?").run(JSON.stringify(later), SHOP, later.id);
  assert.ok((await board()).suspicions.some(({ id }: any) => id === later.id));
  db.prepare("UPDATE aws_cost_account_entries SET data=json_set(data, '$.last', ?) WHERE owner_id=? AND kind='suspicion' AND id=?").run(suspicions[0].last, SHOP, later.id);
  db.close();

  for (const item of items) await done({ action: "dismiss", item, dismissed: false });
  assert.deepEqual(counted(await board()).filter((_, index) => index !== 3), before.filter((_, index) => index !== 3));
  assert.equal((await ask({ action: "dismiss", item: { ...finding, what: "report" }, dismissed: true })).status, 400);
});

test("removing the costs of a project removes everything that was kept, and what the AI still writes about them", async () => {
  const changes = () => heard.filter((message) => message.type === "awsCostsChanged").length, before = changes();
  await done({ action: "ask", accounts: [], question: "What costs the most? You can take your time." });
  await done({ action: "remove" });
  assert.deepEqual(await done({ action: "board", accounts: [], period: "last-30-days", watching: false }), { canChange: true, costs: null });
  await until(async () => changes() - before, (count) => count === 3, "the question, the removal and the answer");
  const db = openDatabase();
  for (const [table, column, id] of [["aws_cost_accounts", "project_id", project.id], ["aws_cost_days", "account_id", SHOP], ["aws_cost_rates", "account_id", SHOP], ["aws_cost_account_entries", "owner_id", SHOP], ["aws_cost_board_entries", "owner_id", project.id]])
    assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column}=?`).get(id) as { count: number }).count, 0, table);
  db.close();
});
