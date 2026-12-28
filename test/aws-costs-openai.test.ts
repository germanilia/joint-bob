// An organization of OpenAI on a board: what it was billed, what its models cost right now, and what in it looks suspicious.
// OpenAI is a stand-in (fake-openai.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { defaultOpenAiAccount, type Followed } from "../src/aws-costs/config.js";
import { getBoard } from "../src/aws-costs/store.js";
import { saveSecretAccount } from "../src/secrets.js";
import { costActivity, costBreakdown } from "../src/server/aws-cost-view.js";
import { account, DAY, HOUR, machine, MINUTE, NOW, rule, startBoard } from "./aws-costs-board.js";
import { emptyOrganization, startFakeOpenAi, type FakeCost, type FakeKey, type FakeOpenAi, type FakeOrganization } from "./fake-openai.js";

const OWN = "sk-admin-joint-bob-0123456789", OFFICE = "203.0.113.7", STRANGE = "185.220.101.4", ASTRA = "OpenAI gpt-6.3-astra", SEARCH = "OpenAI web search";
const near = (actual: number, expected: number, what: string, within = 0.005): void => assert.ok(Math.abs(actual - expected) < within, `${what}: ${actual} instead of ${expected}`);
const key = (id: string, name: string, owner: string, more: Partial<FakeKey> = {}): FakeKey => ({ id: `key_${id}`, name, owner, value: `sk-proj-${id}-0123456789`, createdAt: NOW - 90 * DAY, ...more });

/** What a model costs: a token that goes in is $2 for a million, one that was kept from before $0.20, and one that comes out $10. */
const tokens = (project: string, token: string, thousands: number, usd: number, model = "gpt-6.3-astra-2026-09-01"): FakeCost => ({ project, usd, item: `${model}, ${token}_tokens`, model, token, quantity: thousands, unit: "1000_tokens" });
/** $7.20 on each whole day, and half of that today so far. */
const bill = (day: string): FakeCost[] => {
  const part = day === "2026-11-18" ? 0.5 : 1;
  return day > "2026-11-18" ? [] : [tokens("proj_web", "input", 2000 * part, 4 * part), tokens("proj_web", "input_cached", 1000 * part, 0.2 * part), tokens("proj_lab", "output", 200 * part, 2 * part), { project: "proj_lab", usd: part, item: "web search", quantity: 100 * part, unit: "num_requests" }];
};
/** 3,000 tokens in a minute, a third of them kept from before, and 200 that come out: $0.372 an hour. */
const use = (): Record<string, Record<string, number>> => ({ "gpt-6.3-astra-2026-09-01": { input_tokens: 3000, input_cached_tokens: 1000, output_tokens: 200 } });
const NOW_HOURLY = 0.372, SEARCH_HOURLY = 1 / 24;

const organization = (more: Partial<FakeOrganization> = {}): FakeOrganization => ({ ...emptyOrganization(), bill, use, adminKeys: [key("own", "Joint Bob", "Alex", { value: OWN })],
  projects: [{ id: "proj_web", name: "Web shop", keys: [key("web", "Checkout", "checkout")] }, { id: "proj_lab", name: "Lab", keys: [] }, { id: "proj_old", name: "Before", archived: true, keys: [] }], ...more });

const opened: FakeOpenAi[] = [];
after(() => Promise.all(opened.map((fake) => fake.close())));

/** A board with an organization on it, and with some accounts of AWS beside it when they are given. */
async function board(more: Partial<FakeOrganization> = {}, followed: Partial<Followed> = {}, aws = false, rules = [rule("Suspicious", { kind: "suspicion", kinds: [], severity: "medium" })]) {
  const openAi = await startFakeOpenAi(organization(more));
  opened.push(openAi);
  process.env.JOINT_BOB_OPENAI_API = openAi.url;
  const made = await startBoard(NOW, [account({ instances: [machine("web", "m6i.large")], prices: { "EUC1-BoxUsage:m6i.large": 1 } })]), id = randomUUID();
  const credentials = { kind: "account" as const, accountId: (await saveSecretAccount({ label: "OpenAI", provider: "openai", replicate: false, projectId: made.projectId, variables: [{ name: "OPENAI_ADMIN_KEY", kind: "value", value: OWN }] })).id };
  const shop: Followed = { ...defaultOpenAiAccount("UTC"), id, name: "OpenAI", credentials, scanSeconds: 86_400, security: { enabled: false, instant: false, expected: [] }, ...followed };
  await made.save({ accounts: [...(aws ? made.settings().accounts : []), shop], rules });
  return { ...made, id, openAi, shop, read: (later: number) => made.read(later, { id }), here: () => made.view().accounts.find((item) => item.id === id)! };
}

test("its bill is broken down by model, by what the tokens were, and by project, and the rest of the month is like the last week", async () => {
  const made = await board(), { services, byAccount, regions, forecast, accounts: [shop] } = made.view([], "this-month");
  assert.deepEqual([shop.service, shop.awsId, shop.title, shop.check!.error, Object.values(shop.sources).map((source) => source!.error)], ["openai", "org-shop", "Shop", null, [null, null, null]]);
  assert.deepEqual(services.rows.map(({ name, usd }) => [name, usd.toFixed(2)]), [[ASTRA, (6.2 * 17.5).toFixed(2)], [SEARCH, "17.50"]]);
  assert.deepEqual(byAccount.rows.map(({ name, usd }) => [name, usd.toFixed(2)]), [["Web shop (proj_web)", (4.2 * 17.5).toFixed(2)], ["Lab (proj_lab)", (3 * 17.5).toFixed(2)]]);
  assert.equal(regions.rows.length, 1, "it has no regions");
  const [{ details }] = made.services("this-month");
  assert.deepEqual(details.map(({ name, unit, quantity }) => [name, unit, quantity]), [["input tokens", "tokens", 35e6], ["output tokens", "tokens", 3.5e6], ["cached input tokens", "tokens", 17.5e6]]);
  assert.equal(forecast.source, "week");
  near(forecast.spent, 7.2 * 17.5, "what was spent");
  near(forecast.total, 7.2 * 30, "with the rest of today and twelve days to come");
  assert.ok(made.view([], "last-90-days").services.total > 7.2 * 85, "months before are known too");
  assert.deepEqual(made.openAi.requests.filter(({ method }) => method !== "GET"), [], "it is only read");
});

test("what it costs right now is worked out from the tokens of the last hour, at the prices on its own bill", async () => {
  const made = await board(), { live } = made.view();
  assert.deepEqual(live!.services.map(({ service }) => service), [ASTRA, SEARCH]);
  near(live!.services[0].hourly, NOW_HOURLY, "the model", 0.001);
  near(live!.services[1].hourly, SEARCH_HOURLY, "what is not told by the minute, at its usual day", 0.0005);
  assert.deepEqual(live!.usage.filter(({ hourly }) => hourly > 0).map(({ what, hourly }) => [what, hourly.toFixed(3)]).sort(), [[`${ASTRA}: cached input tokens`, "0.012"], [`${ASTRA}: input tokens`, "0.240"], [`${ASTRA}: output tokens`, "0.120"]]);
  made.openAi.organization.use = () => ({});
  await made.read(HOUR);
  near(made.view().live!.hourly, SEARCH_HOURLY, "when nobody asks a model", 0.0005);
});

test("beside AWS both are added up, and each can be seen alone", async () => {
  const made = await board({}, {}, true), { live, accounts } = made.view();
  assert.deepEqual(accounts.map(({ name, service, title }) => [name, service, title]), [["Shop", "aws", null], ["OpenAI", "openai", "Shop"]]);
  near(live!.hourly, 1 + NOW_HOURLY + SEARCH_HOURLY, "both", 0.001);
  near(made.view([made.id]).live!.hourly, NOW_HOURLY + SEARCH_HOURLY, "OpenAI alone", 0.001);
  assert.equal(made.view([], "this-month").forecast.source, "mixed");
  assert.deepEqual(costBreakdown(made.db, getBoard(made.db, made.projectId)!, { accounts: [], period: "this-month" }, "account").rows.map(({ name }) => name).sort(), ["Lab (proj_lab)", "Shop (111122223333)", "Web shop (proj_web)"]);
});

test("costs that run away are told, as they are for AWS", async () => {
  const made = await board({}, {}, false, [rule("Jump", { kind: "spike", usdPerHour: 0.5, percent: 20, minutes: 15 }), rule("Unusual", { kind: "anomaly", minUsd: 1 })]), days = 3;
  for (let hours = 0; hours < days * 24; hours += 12) await made.read(12 * HOUR);
  assert.deepEqual([made.alerts("Jump"), made.alerts("Unusual")], [[], []]);
  // A hundred times the tokens go in from now on: $24.24 an hour.
  made.openAi.organization.use = (at) => ({ "gpt-6.3-astra-2026-09-01": { input_tokens: at > NOW + days * DAY ? 200_000 + 1000 : 3000, input_cached_tokens: 1000, output_tokens: 200 } });
  await made.read(10 * MINUTE);
  const [jump] = made.alerts("Jump");
  assert.match(jump.title, /^Costs jumped to \$\d\.\d\d an hour$/, "after ten minutes, of which an hour has six");
  assert.match(jump.text, new RegExp(`What grew: ${ASTRA} \\+\\$\\d\\.\\d\\d\\.`));
  await made.read(HOUR);
  assert.deepEqual(made.alerts("Unusual"), [], "it has not cost $5 more than usual yet");
  await made.read(10 * MINUTE);
  const [unusual, ...others] = made.alerts("Unusual");
  assert.match(unusual.title, new RegExp(`^${ASTRA} costs \\$24\\.\\d\\d an hour instead of about \\$0\\.37, \\$\\d\\.\\d\\d more so far$`));
  assert.deepEqual(others, []);
});

test("a new key is told soon, with who made it where the organization keeps an audit log, and the one that is used here is not", async () => {
  const made = await board({}, { security: { enabled: true, instant: false, expected: [] } }), { organization: shop } = made.openAi, told = () => made.alerts("Suspicious").map(({ title, text }) => `${title}\n${text}`);
  assert.deepEqual([told(), made.here().sources.security!.error, made.here().sources.activity!.error], [[], null, null], "those that were there before are not new");
  shop.projects[0].keys.push(key("new", "Trial", "dana@example.test", { createdAt: NOW + 5 * MINUTE }), key("quiet", "Backup", "backup", { createdAt: NOW + 6 * MINUTE }));
  shop.adminKeys.push(key("boss", "Boss", "Eve", { value: "sk-admin-eve-9876543210", createdAt: NOW + 7 * MINUTE }));
  shop.audit.push({ id: "audit-1", type: "api_key.created", at: NOW + 5 * MINUTE, by: "dana@example.test", from: STRANGE, about: { id: "key_new", data: { scopes: ["api.model.request"] } } });
  await made.read(HOUR);
  assert.deepEqual(told().sort(), [
    "New API key in Web shop: Backup\nIt is sk-proj-...6789, of backup. Whoever has it can use the models at the organization's cost.",
    `New API key in Web shop: Trial\nIt is sk-proj-...6789, of dana@example.test. Whoever has it can use the models at the organization's cost. dana@example.test made it.\nFrom ${STRANGE}`,
    "New admin key of the organization: Boss\nIt is sk-admin...3210, of Eve. Whoever has it can read everything about the organization and make more keys.",
  ]);
  assert.deepEqual(made.view().suspicions.map(({ title, severity, service }) => [title.slice(0, 13), severity, service]).sort(), [["New API key i", "medium", "OpenAI"], ["New API key i", "medium", "OpenAI"], ["New admin key", "high", "OpenAI"]]);
  await made.read(HOUR);
  assert.equal(told().length, 3, "and only once");
});

test("people and rights that are added, protection that goes, and many failed sign-ins are told, but not of whom one expects it", async () => {
  const made = await board({}, { security: { enabled: true, instant: false, expected: ["ops@example.test"] } }), { audit } = made.openAi.organization, at = NOW + 10 * MINUTE;
  audit.push({ id: "a1", type: "user.added", at, by: "eve@example.test", from: OFFICE, about: { id: "user-9", data: { role: "owner", email: "mallory@example.test" } } }, { id: "a2", type: "ip_allowlist.deleted", at, by: "eve@example.test", from: STRANGE, about: { id: "ip-1", name: "Office" } },
    { id: "a3", type: "invite.sent", at, by: "ops@example.test", about: { id: "invite-1", data: { email: "new@example.test" } } }, { id: "a4", type: "project.updated", at, by: "eve@example.test", about: { id: "proj_web" } });
  for (let index = 0; index < 5; index += 1) audit.push({ id: `failed-${index}`, type: "login.failed", at: at + index * 1000, from: STRANGE });
  await made.read(30 * MINUTE);
  assert.deepEqual(made.alerts("Suspicious").map(({ title }) => title).sort(), [`5 failed sign-ins to OpenAI from ${STRANGE} within an hour`, "eve@example.test added somebody to the organization: mallory@example.test", "eve@example.test deleted an IP allowlist: Office"]);
  const { items } = costActivity(made.db, getBoard(made.db, made.projectId)!, [], "event", 0);
  assert.deepEqual(items.flatMap((item) => item.type === "event" ? [`${item.event.actor} ${item.event.name}`] : []).sort(), ["eve@example.test ip_allowlist.deleted", "eve@example.test project.updated", "eve@example.test user.added", "ops@example.test invite.sent"], "everything but the failed sign-ins is in the list of what was done");
});

test("a model that nobody used before is told, and that the bill has no price for it yet", async () => {
  const made = await board({ use: (at) => ({ ...use(), ...(at > NOW ? { "gpt-6.3-mini-2026-10-10": { input_tokens: 500, output_tokens: 20 } } : {}) }) });
  assert.deepEqual([made.alerts("Suspicious"), made.here().sources.prices!.error], [[], null]);
  await made.read(5 * MINUTE);
  assert.deepEqual(made.alerts("Suspicious").map(({ title }) => title), ["First use of OpenAI gpt-6.3-mini"]);
  assert.equal(made.here().sources.prices!.error, "The bill has no price yet of OpenAI gpt-6.3-mini (input tokens), OpenAI gpt-6.3-mini (output tokens), so what they cost right now is not counted.");
  await made.read(5 * MINUTE);
  assert.equal(made.alerts("Suspicious").length, 1);
});

test("where only some projects are followed, everything is asked about those", async () => {
  const made = await board({}, { members: ["proj_lab"], security: { enabled: true, instant: false, expected: [] } });
  assert.deepEqual(made.view([], "this-month").byAccount.rows.map(({ name }) => name), ["Lab (proj_lab)"]);
  for (const path of ["/costs", "/usage/completions"]) assert.ok(made.openAi.requests.filter((request) => request.path === path).every(({ asked }) => asked.getAll("project_ids").join() === "proj_lab"), path);
  assert.ok(made.openAi.requests.filter(({ path }) => path === "/audit_logs").every(({ asked }) => asked.getAll("project_ids[]").join() === "proj_lab"));
  assert.ok(!made.openAi.requests.some(({ path }) => path === "/admin_api_keys" || path.startsWith("/projects/proj_web")));
});

test("what the key may not read is said, and everything else is read", async () => {
  const made = await board({}, { security: { enabled: true, instant: false, expected: [] } }), refusal = /insufficient permissions for this operation/;
  made.openAi.refused.add("GET /audit_logs").add("GET /costs");
  await made.read(HOUR);
  const { sources, check, hourly } = made.here();
  assert.match(sources.activity!.error!, refusal);
  assert.match(sources.billing!.error!, refusal);
  assert.deepEqual([sources.security!.error, sources.usage!.error, check!.error], [null, null, null]);
  near(hourly!, NOW_HOURLY + SEARCH_HOURLY, "what is known from before still counts", 0.001);
  made.openAi.organization.adminKeys.length = 0;
  await made.read(HOUR);
  assert.equal(made.here().check!.error, "Incorrect API key provided.");
});

test("one organization is on a board once", async () => {
  const made = await board();
  await made.save({ accounts: [made.shop, { ...made.shop, id: randomUUID(), name: "Again" }] });
  assert.equal(made.view().accounts[1].check!.error, "These credentials belong to the organization Shop, which is on this board already as \"OpenAI\". So that nothing counts twice, it is not read here.");
});
