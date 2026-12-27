// The kill switch of an account: who and what it takes away, whom it leaves alone, and how it says that. AWS and OpenAI are
// stand-ins (fake-aws.ts with fake-iam.ts, fake-openai.ts), so nobody is deleted anywhere.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import test, { after } from "node:test";
import { defaultOpenAiAccount, type Followed } from "../src/aws-costs/config.js";
import { getMonitor, readEntries, type KillRun } from "../src/aws-costs/store.js";
import type { Suspicion } from "../src/aws-costs/suspicions.js";
import { deleteSecretAccount, saveSecretAccount } from "../src/secrets.js";
import { isKilling, previewKill, useKill } from "../src/server/aws-cost-kill.js";
import { account, HOUR, NOW, startBoard, type TestBoard } from "./aws-costs-board.js";
import type { FakeAccount } from "./fake-aws.js";
import { usersIn } from "./fake-iam.js";
import { emptyOrganization, startFakeOpenAi, type FakeKey, type FakeOpenAi } from "./fake-openai.js";

const SHOP = "111122223333", US = "us-east-1", MADE = NOW - 90 * 24 * HOUR;
const COSTS = "AKIACOSTS", SWITCH = "AKIASWITCH";
const user = (name: string) => `arn:aws:iam::${SHOP}:user/${name}`;
/** Puts a key in the Secrets of a project. */
const saveKey = async ({ projectId }: TestBoard, key: string) => ({ kind: "account" as const, accountId: (await saveSecretAccount(key.startsWith("sk-") ? { label: "OpenAI", provider: "openai", replicate: false, projectId, variables: [{ name: "OPENAI_ADMIN_KEY", kind: "value", value: key }] }
  : { label: key, provider: "aws", replicate: false, projectId, variables: [{ name: "AWS_ACCESS_KEY_ID", kind: "value", value: key }, { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: "secret" }] })).id });

let organization: FakeOpenAi | undefined;
after(() => organization?.close());

/** A company with people, a program and what Joint Bob itself gets in with: one user reads the costs, and another one has the rights of the switch. */
const company = (more: Partial<FakeAccount> = {}): FakeAccount => account({
  keys: { [COSTS]: { arn: user("joint-bob-costs") }, [SWITCH]: { arn: user("team/joint-bob-switch") }, [`ASIA${SHOP}`]: { token: `token-${SHOP}` } },
  users: [
    { name: "joint-bob-costs", has: { keys: [COSTS] } }, { name: "joint-bob-switch", has: { keys: [SWITCH] } },
    { name: "dana", password: true, signedIn: "2026-11-16", has: { keys: ["AKIADANA1", "AKIADANA2"], apiKeys: ["ACCADANA"], certificates: ["CERTDANA"], sshKeys: ["APKADANA"], policies: ["arn:aws:iam::aws:policy/ReadOnlyAccess", "arn:aws:iam::aws:policy/PowerUserAccess", `arn:aws:iam::${SHOP}:policy/team`],
      ownPolicies: ["buckets"], groups: ["engineers", "on-call"], devices: [`arn:aws:iam::${SHOP}:mfa/dana-phone`, "GAHT12345678"] } },
    { name: "deploy-bot", has: { keys: ["AKIADEPLOY"], groups: ["programs"] } },
    { name: "eve", has: { keys: ["AKIAEVE"] } },
  ],
  ...more,
});

/** A board with that company on it, and a switch that gets in with credentials of its own. */
async function board(shop: FakeAccount, kill: Partial<NonNullable<Followed["kill"]>> = {}, others: FakeAccount[] = []) {
  const made = await startBoard(NOW, [shop, ...others]), id = made.ids[0];
  await made.change(id, { credentials: await saveKey(made, COSTS), kill: { credentials: await saveKey(made, SWITCH), keep: ["Deploy-Bot"], ...kill } });
  assert.equal(made.view().accounts[0].check!.error, null);
  return { ...made, id };
}
const preview = ({ db, saved }: TestBoard, id: string) => previewKill(db, saved()!, id);
/** Uses the switch and waits until it is done. */
async function use({ db, saved, settings }: TestBoard, id: string): Promise<KillRun> {
  useKill(db, saved()!, id, settings().accounts.find((item) => item.id === id)!.name, "a test");
  while (isKilling(id)) await pause(20);
  return getMonitor(db, id)!.runs.kill!;
}
/** What was asked of IAM, but for the tries that find out what is allowed. */
const askedOfIam = ({ fake }: TestBoard): Array<{ action: string; user: string }> => fake.requests.filter(({ service, body }) => service === "iam" && !JSON.stringify(body).includes("joint-bob-kill-switch-test")).map(({ action, body }) => ({ action, user: body.UserName ?? "" }));

test("the switch shows who would go and who stays, and changes nothing", async () => {
  const shop = company(), before = structuredClone(shop.users), made = await board(shop, { keep: ["Deploy-Bot", "sergey"] });
  assert.deepEqual(await preview(made, made.id), {
    targets: [
      { id: "joint-bob-costs", name: "joint-bob-costs", detail: "created 2025-03-04", kept: "Joint Bob gets in with it" },
      { id: "joint-bob-switch", name: "joint-bob-switch", detail: "created 2025-03-04", kept: "Joint Bob gets in with it" },
      { id: "dana", name: "dana", detail: "created 2025-03-04, last signed in 2026-11-16", kept: null },
      { id: "deploy-bot", name: "deploy-bot", detail: "created 2025-03-04", kept: "On the list of those that stay" },
      { id: "eve", name: "eve", detail: "created 2025-03-04", kept: null },
    ],
    strangers: ["sergey"], missing: [],
  });
  assert.deepEqual(shop.users, before);
  assert.deepEqual([...new Set(askedOfIam(made).map(({ action }) => action))], ["ListUsers"]);
});

test("everybody is locked out before anybody is deleted, with everything they have, and nobody else is touched", async () => {
  const shop = company(), kept = structuredClone(shop.users.filter(({ name }) => !["dana", "eve"].includes(name))), made = await board(shop);
  const { at, endedAt, ...last } = await use(made, made.id);
  assert.deepEqual(last, { total: 2, gone: [{ name: "eve", detail: "created 2025-03-04" }, { name: "dana", detail: "created 2025-03-04, last signed in 2026-11-16" }], left: [], error: null });
  assert.ok(endedAt! >= at);
  assert.deepEqual([shop.users.filter(({ listings }) => listings === undefined), shop.looseDevices], [kept, []], "her phone is no second factor of anybody any more");
  const asked = askedOfIam(made), waysIn = ["DeleteAccessKey", "DeleteServiceSpecificCredential", "DeleteSigningCertificate", "DeleteSSHPublicKey", "DeleteLoginProfile"], lockedOut = Math.max(...asked.map(({ action }, index) => waysIn.includes(action) ? index : -1));
  assert.ok(lockedOut < asked.findIndex(({ action }) => action === "DetachUserPolicy" || action === "DeleteUser"), "a key that still works is worse than a user that is still there");
  assert.deepEqual([...new Set(asked.filter(({ action, user: name }) => name && !action.startsWith("List")).map(({ user: name }) => name))].sort(), ["dana", "eve"]);
  assert.equal(made.fake.requests.filter(({ action, body }) => action === "DeleteVirtualMFADevice" && body.SerialNumber === "GAHT12345678").length, 0, "a device one can hold belongs to whoever holds it");
});

test("whoever is made meanwhile goes too, and AWS may still list somebody for a moment", async () => {
  const shop = company({ lateLists: 1 });
  shop.users.at(-1)!.successor = { name: "mallory", password: true, has: { keys: ["AKIAMALLORY"] } };
  const made = await board(shop), { total, gone, left, error } = await use(made, made.id);
  assert.deepEqual([total, gone.map(({ name }) => name).sort(), left, error, usersIn(shop)], [3, ["dana", "eve", "mallory"], [], null, ["joint-bob-costs", "joint-bob-switch", "deploy-bot"]]);
});

test("rights that are missing are named before, and what is left is named after, with the reason", async () => {
  const shop = company(), made = await board(shop);
  made.fake.refused.add("iam:DeleteUser").add("iam:ListSSHPublicKeys");
  assert.deepEqual((await preview(made, made.id)).missing, ["iam:DeleteUser", "iam:ListSSHPublicKeys"]);
  const { total, gone, left, error } = await use(made, made.id);
  assert.deepEqual([total, gone, error, left.map(({ name }) => name)], [2, [], null, ["dana", "eve"]]);
  for (const { name, error: reason } of left) assert.equal(reason, `User: ${user("team/joint-bob-switch")} is not authorized to perform: iam:ListSSHPublicKeys on resource: user ${name}`, "the first thing that went wrong");
  assert.deepEqual([shop.users.find(({ name }) => name === "dana")!.has!.keys, shop.users.find(({ name }) => name === "dana")!.password], [[], false], "and what could be taken is taken all the same");
});

test("without credentials of its own the switch gets in as the account is read, and those of the whole board stay", async () => {
  const lab = account({ id: "777788889999" }), shop = company(), made = await board(shop, { credentials: null, keep: [] }, [lab]);
  // The second account is read with a role that a user of the first one takes.
  await made.change(made.ids[1], { credentials: { kind: "role", roleArn: lab.roles[0].arn, externalId: "", base: await saveKey(made, SWITCH) } });
  const { targets } = await preview(made, made.id);
  assert.deepEqual(targets.filter(({ kept }) => kept).map(({ name }) => name), ["joint-bob-costs", "joint-bob-switch"]);
});

test("nobody is deleted while AWS has no time to say who Joint Bob itself gets in as", async () => {
  const shop = company(), made = await board(shop);
  shop.keys[COSTS].busy = true;
  assert.deepEqual([(await use(made, made.id)).error, usersIn(shop).length], ["Rate exceeded", 5]);
});

test("a switch is only used in the account it was set up for, after its name, and once at a time", async () => {
  const lab = account({ id: "777788889999", keys: { AKIALAB: {} } }), shop = company(), made = await board(shop, {}, [lab]), { id, db, saved } = made, [, other] = made.ids;
  assert.throws(() => useKill(db, saved()!, id, "shop", "a test"), { message: "Nothing was done. Type the name of the account to confirm: Shop", status: 400 });
  assert.throws(() => useKill(db, saved()!, other, "Build", "a test"), { message: "This account has no kill switch. Set one up in the account's settings first.", status: 409 });
  const going = use(made, id);
  assert.throws(() => useKill(db, saved()!, id, "Shop", "a test"), { message: "The kill switch of this account is being used right now", status: 409 });
  await going;
  await made.change(id, { kill: { credentials: await saveKey(made, "AKIALAB"), keep: [] } });
  const wrong = "The credentials of the kill switch get into 777788889999, and not into 111122223333, which is followed here";
  await assert.rejects(preview(made, id), { message: `The kill switch cannot be used: ${wrong}`, status: 400 });
  const { total, error } = await use(made, id);
  assert.deepEqual([total, error, usersIn(lab)], [0, wrong, []]);
});

test("a key that the project does not have any more is not used for the switch either", async () => {
  const shop = company(), made = await board(shop);
  await deleteSecretAccount((made.settings().accounts[0].kill!.credentials as { accountId: string }).accountId);
  await assert.rejects(preview(made, made.id), { message: "The kill switch cannot be used: The AWS account in Secrets is not available to this project any more", status: 400 });
  assert.equal((await use(made, made.id)).error, "The AWS account in Secrets is not available to this project any more");
  assert.equal(usersIn(shop).length, 5);
});

test("trying out what the switch may do is not told as an attack", async () => {
  const shop = company(), made = await board(shop);
  await made.change(made.id, { security: { enabled: true, instant: false, expected: [] } });
  await preview(made, made.id);
  assert.ok(shop.events.filter(({ error }) => error).length > 10);
  await made.read(HOUR, { id: made.id });
  assert.deepEqual(readEntries<Suspicion>(made.db, made.id, "suspicion").filter(({ actor }) => actor.includes("joint-bob")).map(({ title }) => title), []);
});

// ---- OpenAI ----

const key = (id: string, name: string | null, owner: string, more: Partial<FakeKey> = {}): FakeKey => ({ id: `key_${id}`, name, owner, value: `sk-proj-${id}-0123456789`, createdAt: MADE, ...more });
const OWN = "sk-admin-joint-bob-0123456789";
/** An organization with two projects on a board of its own. */
async function shop(kill: Partial<NonNullable<Followed["kill"]>> = {}, members: string[] = []) {
  await organization?.close();
  organization = await startFakeOpenAi({ ...emptyOrganization(), adminKeys: [key("own", "Joint Bob", "Alex", { value: OWN }), key("maya", "Maya's", "Maya", { value: "sk-admin-maya-9876543210" })], projects: [
    { id: "proj_web", name: "Web shop", keys: [key("web", "Checkout", "checkout"), key("dana", null, "dana@example.test"), key("old", "Old", "dana@example.test", { inactive: true }), key("noam", "Noam's", "noam@example.test", { ownerLeft: true })] },
    { id: "proj_lab", name: "Lab", keys: [key("lab", "Experiments", "dana@example.test")] },
  ] });
  process.env.JOINT_BOB_OPENAI_API = organization.url;
  const made = await startBoard(NOW, [account()]), id = randomUUID();
  await made.save({ accounts: [{ ...defaultOpenAiAccount("UTC"), id, name: "OpenAI", credentials: await saveKey(made, OWN), scanSeconds: 86_400, members, security: { enabled: false, instant: false, expected: [] }, kill: { credentials: null, keep: [], ...kill } }] });
  return { ...made, id };
}
const keysLeft = () => [...organization!.organization.adminKeys, ...organization!.organization.projects.flatMap(({ keys }) => keys)].map(({ id }) => id);

test("the keys of OpenAI are shown with what they belong to, and the one that is used here stays", async () => {
  const made = await shop({ keep: ["LAB", "somebody"] });
  assert.deepEqual(await preview(made, made.id), {
    targets: [
      { id: "/projects/proj_web/api_keys/key_web", name: "Checkout", detail: "project Web shop, checkout, sk-proj-...6789, created 2026-08-20", kept: null },
      { id: "/projects/proj_web/api_keys/key_dana", name: "sk-proj-...6789", detail: "project Web shop, dana@example.test, sk-proj-...6789, created 2026-08-20", kept: null },
      { id: "/projects/proj_web/api_keys/key_noam", name: "Noam's", detail: "project Web shop, noam@example.test, sk-proj-...6789, created 2026-08-20", kept: null },
      { id: "/projects/proj_lab/api_keys/key_lab", name: "Experiments", detail: "project Lab, dana@example.test, sk-proj-...6789, created 2026-08-20", kept: "On the list of those that stay" },
      { id: "/admin_api_keys/key_own", name: "Joint Bob", detail: "admin key of the organization, Alex, sk-admin...6789, created 2026-08-20", kept: "Joint Bob gets in with it" },
      { id: "/admin_api_keys/key_maya", name: "Maya's", detail: "admin key of the organization, Maya, sk-admin...3210, created 2026-08-20", kept: null },
    ],
    strangers: ["somebody"], missing: [],
  });
  assert.equal(keysLeft().length, 7);
});

test("the keys that can make new ones are revoked first, and then those of the projects", async () => {
  const made = await shop({ keep: ["dana@example.test"] }), { total, gone, left, error } = await use(made, made.id);
  assert.deepEqual([total, gone.map(({ name }) => name), left, error], [3, ["Maya's", "Checkout", "Noam's"], [], null]);
  assert.deepEqual(keysLeft(), ["key_own", "key_dana", "key_old", "key_lab"]);
});

test("where only some projects are followed, only their keys are revoked", async () => {
  const made = await shop({}, ["proj_lab"]);
  assert.deepEqual((await preview(made, made.id)).targets.map(({ name }) => name), ["Experiments"]);
  await use(made, made.id);
  assert.deepEqual(keysLeft(), ["key_own", "key_maya", "key_web", "key_dana", "key_old", "key_noam"]);
});

test("an admin key that can only read says so before, and revokes nothing", async () => {
  const made = await shop(), refusal = "You have insufficient permissions for this operation. Missing scopes: api.management.write.";
  organization!.refused.add("DELETE");
  assert.deepEqual((await preview(made, made.id)).missing, [refusal]);
  const { total, gone, left } = await use(made, made.id);
  assert.deepEqual([total, gone, left.length, new Set(left.map(({ error }) => error)), keysLeft().length], [5, [], 5, new Set([refusal]), 7]);
});
