// The alert about costs that jump, through the readings of a board: what an hour costs now beside what it cost some minutes ago.
import assert from "node:assert/strict";
import test from "node:test";
import { readSamples } from "../src/aws-costs/store.js";
import { EC2 } from "./aws-costs-sample.js";
import { account, HOME, HOUR, machine, MINUTE, NOW, rule, SECOND, startBoard } from "./aws-costs-board.js";

const JUMP = "Costs jump", jumps = () => rule(JUMP, { kind: "spike", usdPerHour: 0.5, percent: 20, minutes: 15 });
const prices = { "EUC1-BoxUsage:m6i.large": 1, "EUC1-BoxUsage:g6.2xlarge": 3, "EUC1-BoxUsage:p5.48xlarge": 60 }, web = machine("web", "m6i.large");

test("a jump is told seconds after the first reading, with its cause, again only when it is as much worse again, and is over after its minutes", async () => {
  const { fake, read, alerts } = await startBoard(NOW, [account({ instances: [web], prices })], { rules: [jumps()] });
  assert.deepEqual(alerts(JUMP), [], "what runs at the first reading is no jump");
  fake.account.instances.push(machine("experiment", "p5.48xlarge"));
  await read(10 * SECOND);
  const [{ title, text, deliveries }, ...more] = alerts(JUMP);
  assert.deepEqual([title, more, deliveries], ["AWS costs jumped to $61.00 an hour", [], [{ channel: "inApp", status: "sent" }]]);
  assert.deepEqual(text.split("\n"), ["+$60.00 an hour within a minute, which is $1,440.00 more a day. Before, it was $1.00 an hour.", `What grew: ${EC2} +$60.00.`, "• experiment (p5.48xlarge, Linux/UNIX) in eu-central-1 started: +$60.00 an hour"]);
  fake.account.instances.push(machine("trial", "g6.2xlarge"));
  await read(MINUTE);
  assert.deepEqual(alerts(JUMP).map(({ sentAt }) => (sentAt - NOW) / SECOND), [10], "a little more is not told again");
  fake.account.instances.push(machine("experiment-2", "p5.48xlarge"));
  await read(MINUTE);
  const worse = alerts(JUMP);
  assert.deepEqual(worse.map((alert) => [alert.title, (alert.sentAt - NOW) / SECOND, alert.resolvedAt]), [["AWS costs jumped to $124.00 an hour", 130, null]]);
  assert.match(worse[0].text, /^\+\$123\.00 an hour within 2 minutes, .* Before, it was \$1\.00 an hour\./);
  await read(16 * MINUTE);
  assert.deepEqual(alerts(JUMP).map((alert) => alert.resolvedAt !== null), [true]);
});

test("what started before the bill was read with it is a jump, and new prices from a bill or an account that was just added are none", async () => {
  const billed = (price: number) => (day: string) => day < "2026-11-18" ? [{ service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: HOME, usd: 24 * price, quantity: 24 }] : [];
  const { fake, read, save, settings, follow, view, alerts } = await startBoard(NOW, [account({ instances: [web], prices, bill: billed(1) })], { of: { bill: { enabled: true, hours: 8 } }, rules: [jumps()] });
  fake.account.instances.push(machine("experiment", "p5.48xlarge"));
  await read(10 * SECOND, { bill: true });
  assert.match(alerts(JUMP)[0].text, /^\+\$60\.00 an hour within a minute, .* Before, it was \$1\.00 an hour\./);
  fake.account.bill = billed(41);
  await read(9 * HOUR, { bill: true });
  assert.equal(view().live!.hourly, 101, "the machine has another price");
  fake.others.push(account({ id: "222233334444", instances: [machine("lab", "p5.48xlarge")], prices }));
  await save({ accounts: [...settings().accounts, follow("Lab", fake.others[0])] });
  assert.equal(view().live!.hourly, 161);
  await read(10 * SECOND);
  assert.deepEqual(alerts(JUMP).map((alert) => alert.resolvedAt !== null), [true], "nothing else was told");
});

test("what ended just before hides no jump: it counts from the least that everything cost in those minutes, with the bill and without it, and in several accounts together", async () => {
  const runner = machine("runner", "p5.48xlarge"), experiment = machine("experiment", "p5.48xlarge");
  for (const bill of [false, true]) {
    const { fake, read, alerts } = await startBoard(NOW, [account({ instances: [web, runner], prices })], { of: { bill: { enabled: bill, hours: 8 } }, rules: [jumps()] });
    fake.account.instances = [web];
    await read(MINUTE);
    assert.deepEqual(alerts(JUMP), [], "less is no jump");
    fake.account.instances.push(experiment);
    await read(MINUTE, { bill });
    assert.deepEqual(alerts(JUMP).map(({ title, text }) => [title, text.split("\n")[0]]), [["AWS costs jumped to $61.00 an hour", "+$60.00 an hour within a minute, which is $1,440.00 more a day. Before, it was $1.00 an hour."]], `with${bill ? "" : "out"} the bill`);
  }
  const { fake, read, alerts, ids: [, build] } = await startBoard(NOW, [account({ instances: [web, runner], prices }), account({ id: "222233334444", instances: [web], prices })], { rules: [jumps()] });
  fake.account.instances = [web];
  await read(MINUTE);
  fake.others[0].instances.push(experiment);
  await read(MINUTE, { id: build });
  assert.deepEqual(alerts(JUMP).map(({ title, text }) => [title, text.split("\n").at(-1)]), [["AWS costs jumped to $62.00 an hour", "• experiment (p5.48xlarge, Linux/UNIX) in eu-central-1 started: +$60.00 an hour, in Build"]]);
});

test("each reading of the last hour is kept, and of those before it the last one of each minute", async () => {
  const { db, read, ids: [id] } = await startBoard(NOW, [account({ instances: [web], prices })]), kept = () => readSamples(db, id, 0).map(({ at }) => (at - NOW) / SECOND);
  for (const seconds of [10, 10, 60]) await read(seconds * SECOND);
  assert.deepEqual(kept(), [0, 10, 20, 80]);
  await read(HOUR - 60 * SECOND);
  assert.deepEqual(kept(), [20, 80, 3620], "an hour after the second one");
});
