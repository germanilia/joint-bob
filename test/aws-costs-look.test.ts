// When an account is read, and how much of it: the lists of what was changed a moment after that, everything a minute later,
// and by itself as often as its settings say.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { getMonitor } from "../src/aws-costs/store.js";
import { instantStatus, readHistoryNow, setUpInstant } from "../src/server/aws-cost-watch.js";
import { checkAwsCosts, checkRunning, lookAt, nextCheck, removeAwsCosts, startAwsCosts } from "../src/server/aws-costs.js";
import { account, HOME, machine, MINUTE, NOW, rule, SECOND, startBoard, US } from "./aws-costs-board.js";
import type { FakeAws, FakeRequest } from "./fake-aws.js";

const LISTS = ["DescribeAddresses", "DescribeInstances", "DescribeNatGateways", "DescribeNetworkInterfaces", "DescribeVolumes", "DescribeVpcEndpoints"].map((action) => `ec2:${action} in ${HOME}`), place = { region: HOME, source: "ec2" };
const regions = { mode: "chosen" as const, chosen: [HOME, US] }, prices = { "EUC1-BoxUsage:m6i.large": 1, "EUC1-BoxUsage:c7i.8xlarge": 2 };
/** What AWS was asked since then, beside what was done. */
const asked = ({ requests }: FakeAws, since: number): string[] => requests.slice(since).filter(({ service }) => service !== "cloudtrail").map(({ service, action, region }) => `${service}:${action} in ${region}`).sort();
const ofLists = ({ action }: FakeRequest): boolean => action === "DescribeInstances";
/** Runs what is due every five seconds, once. */
const pass = async (): Promise<void> => { mock.timers.tick(5 * SECOND); await wait(20); };
async function until(ready: () => boolean): Promise<void> { while (!ready()) await wait(10); }

test("what somebody starts is on the board after one look at the lists it can be on, and everything is read a minute later", { timeout: 60_000 }, async () => {
  const { fake, ids: [id], view } = await startBoard(NOW, [account({ instances: [machine("web", "m6i.large")], prices })], { of: { regions, security: { enabled: true, instant: false, expected: [] } } });
  const lastCheck = () => view().accounts[0].check!.at, first = lastCheck(), before = fake.requests.length;
  mock.timers.tick(10 * MINUTE);
  const at = Date.now();
  fake.account.instances.push(machine("batch", "c7i.8xlarge", { launched: new Date(at).toISOString() }));
  fake.happen({ id: "run-1", at, name: "RunInstances", source: "ec2", region: HOME, user: "dana", role: "engineer", resources: ["i-0batch"] });
  await readHistoryNow(id, false);
  await until(() => view().live!.at === at);
  assert.deepEqual(asked(fake, before), [...LISTS, `pricing:GetProducts in ${US}`]);
  const { live, changes: [{ what, resource, after, actor, event }] } = view();
  assert.deepEqual([live!.hourly, what, resource.name, after, actor, event, lastCheck()], [3, "started", "batch", 2, "engineer / dana", "RunInstances", first]);
  startAwsCosts();
  for (let seconds = 5; seconds < 60; seconds += 5) await pass();
  assert.deepEqual([asked(fake, before).length, lastCheck()], [LISTS.length + 1, first], "nothing more within the minute");
  await pass();
  await until(() => lastCheck() === at + MINUTE);
  assert.ok(asked(fake, before).includes(`rds:DescribeDBInstances in ${US}`), "all lists");
});

test("looks begin five seconds apart, what is asked for until then is read together, and a whole check takes the place of a look", async () => {
  const { fake, ids: [id] } = await startBoard(NOW, [account({ instances: [machine("web", "m6i.large")], prices })], { of: { regions } });
  await lookAt(id, [place]);
  mock.timers.tick(4.8 * SECOND);
  const second = fake.requests.length, from = performance.now();
  await Promise.all([lookAt(id, [place]), lookAt(id, [{ region: US, source: "rds" }]), lookAt(id, [place])]);
  assert.ok(performance.now() - from > 150, "it waits for the rest of the five seconds");
  assert.deepEqual(asked(fake, second), [...LISTS, `rds:DescribeDBInstances in ${US}`]);
  mock.timers.tick(4.8 * SECOND);
  const third = fake.requests.length, look = lookAt(id, [place]), check = checkAwsCosts(id);
  assert.equal(checkRunning(id), true);
  await Promise.all([look, check, lookAt(id, [place])]);
  assert.deepEqual(fake.requests.slice(third).filter(ofLists).map(({ region }) => region).sort(), [HOME, US], "each list once");
});

test("an account is read by its interval or its schedule, four at a time, and whoever was read the longest ago comes first", async () => {
  const numbers = Array.from({ length: 6 }, (_, index) => `${index + 1}`.repeat(12)), { fake, db, ids, read, change } = await startBoard(NOW, numbers.map((id) => account({ id })), { of: { scanSeconds: 90, regions } });
  /** Whose lists were read since then, by their place on the board. */
  const readSince = (since: number): number[] => [...new Set(fake.requests.slice(since).filter(ofLists).map(({ key }) => numbers.indexOf(key.slice(4))))].sort();
  assert.equal(nextCheck(getMonitor(db, ids[0])!, NOW), NOW + 90 * SECOND);
  for (const place of [3, 1, 5, 0, 4, 2]) await read(SECOND / 10, { id: ids[place] });
  mock.timers.tick(81 * SECOND);
  startAwsCosts();
  const start = fake.requests.length;
  await pass();
  await until(() => !ids.some(checkRunning));
  assert.deepEqual(readSince(start), [], "nobody is due yet");
  await pass();
  await until(() => !ids.some(checkRunning));
  assert.deepEqual(readSince(start), [0, 1, 3, 5]);
  const later = fake.requests.length;
  await pass();
  await until(() => !ids.some(checkRunning));
  assert.deepEqual(readSince(later), [2, 4]);
  await change(ids[0], { scanSeconds: null, schedule: { frequency: "minutely", intervalMinutes: 30, hour: 0, minute: 0, weekday: 0, timezone: "UTC" } });
  assert.equal(new Date(nextCheck(getMonitor(db, ids[0])!, NOW)).toISOString(), "2026-11-18T15:30:00.000Z");
});

test("what is done while an account is read anew, after a change of its settings, is told as soon as that is done", { timeout: 60_000 }, async () => {
  const { fake, db, projectId, ids: [id], change, alerts, view } = await startBoard(NOW, [account()], { of: { regions, security: { enabled: true, instant: true, expected: [] } }, rules: [rule("Users", { kind: "event", names: ["iam:CreateUser"], actor: "" })] });
  const failures = () => [view().accounts[0].sources.security?.error, instantStatus(getMonitor(db, id)!)!.failures];
  await setUpInstant(getMonitor(db, id)!);
  fake.refused.add("sts:GetCallerIdentity");
  // Nothing that was read is left, and the first check after that fails.
  await Promise.all([readHistoryNow(id, false), change(id, { bill: { enabled: true, hours: 8 } })]);
  fake.happen({ id: "user-1", at: Date.now(), name: "CreateUser", source: "iam", region: US, user: "dana", role: "engineer", request: { userName: "eve" } });
  await wait(200);
  assert.deepEqual([view().live, alerts("Users"), failures()], [null, [], [null, []]]);
  fake.refused.clear();
  await checkAwsCosts(id);
  await until(() => alerts("Users").length === 1);
  await removeAwsCosts(projectId);
});
