// What to do about everything the Control panel tells of, and what an alert can leave out with one press. Both come from
// modules of the page, and are checked here against the rules that raise the alerts.
import assert from "node:assert/strict";
import test from "node:test";
import { adviceOn, kindOf, SUSPICIONS } from "../public/app/aws-costs-advice.js";
import { quietings } from "../public/app/aws-costs-quiet.js";
import type { Anomaly } from "../src/aws-costs/anomalies.js";
import { conditionSchema, SUSPICION_KINDS, type AlertRule, type Condition } from "../src/aws-costs/config.js";
import type { ResourceChange } from "../src/aws-costs/live.js";
import { describeAnomaly, tellsOf, type Things } from "../src/aws-costs/rules.js";
import type { Suspicion } from "../src/aws-costs/suspicions.js";
import type { Of } from "../src/aws-costs/together.js";
import type { TrailEvent } from "../src/aws-costs/trail.js";

const SHOP = "shop", NOW = Date.parse("2026-12-23T12:00:00Z"), OFFICE = "203.0.113.7", STRANGE = "185.220.101.4";
const CHANGES_SOMETHING = /^(Lock|Change the|Undo|Put|Close|Stop|Delete|Do|Fix|Give) /, WAITS = "Do it once I agree.";
const KINDS = conditionSchema.options.map((option) => option.shape.kind.value);

test("everything that is told of comes with what to do and at least one step, and no step changes something without a yes", () => {
  assert.deepEqual(Object.keys(SUSPICIONS).sort(), [...SUSPICION_KINDS].sort());
  const general = adviceOn("something new", "").advice;
  for (const kind of [...SUSPICION_KINDS, ...KINDS.filter((kind) => kind !== "suspicion" && kind !== "question"), "over"]) {
    const { advice, steps } = adviceOn(kind, "");
    assert.ok(advice && advice !== general, `${kind} has advice of its own`);
    assert.ok(steps.length, kind);
    for (const { label, order } of steps) {
      assert.ok(order.startsWith(`${label}.\n`) && order.length > label.length + 20, `${label}: Bob is told what to find out`);
      assert.equal(order.endsWith(WAITS), CHANGES_SOMETHING.test(label), label);
    }
  }
  assert.deepEqual(adviceOn("question", "Is anything idle?").steps.map(({ label }) => label), ["Look into it"], "nobody knows beforehand what a question is about");
});

test("the advice goes by what is said, and by whether it is over", () => {
  const first = (kind: string, words: string) => adviceOn(kind, words).steps[0].label;
  const cases: Array<[kind: string, words: string, step: string]> = [
    ["address", `joint_bob acts from an unknown address, ${STRANGE}`, "Find out who it was"], ["address", `web acts from an unknown address, ${STRANGE}\nThese are the credentials of an instance.`, "Lock them out"],
    ["gpu", "dana started a GPU machine", "Stop it"], ["gpu", "dana tried to start a GPU machine", "Find out who it was"], ["database", "The database orders is used far more than ever: 900 connections", "Find the cause"], ["database", "omri deleted the database orders", "Find out why"],
    ["signin", "The root user was used", "See what they did"], ["signin", `5 failed sign-ins from ${STRANGE}`, "Find out who it was"], ["signin", "shai signs in without a second factor", "Show me how"],
  ];
  for (const [kind, words, step] of cases) assert.equal(first(kind, words), step, words);
  const [left, gone] = ["The budget runs out on Dec 26.", "The budget ran out on Dec 18."].map((words) => adviceOn("forecast", `Costs this month are heading for $434.00\nThat is over 100% of the $300.00 budget. ${words}`).advice);
  assert.ok(left.startsWith("There is still time") && gone.startsWith("Nothing is left of the budget"));

  const alert = (subject: string, resolvedAt: number | null = NOW) => ({ account: SHOP, subject: `${SHOP}/${subject}`, resolvedAt });
  assert.equal(kindOf(alert("secrets|noam|1|medium"), "suspicion"), "secrets");
  assert.deepEqual([kindOf(alert("jump|EC2|1", null), "anomaly"), kindOf(alert("jump|EC2|1"), "anomaly"), kindOf(alert("rate"), "rate")], ["anomaly", "over", "over"]);
  assert.deepEqual([kindOf(alert("spike"), "spike"), kindOf(alert("event-1"), "event"), kindOf(alert("started|web"), "resource")], ["spike", "event", "resource"], "what a jump came to stays, and what happened has no end");
  assert.equal(adviceOn(kindOf(alert("x"), undefined), "").steps[0].label, "Look into it", "the alert behind it was deleted");
});

// ---- what an alert can leave out ----

const rule = (condition: Condition): AlertRule => ({ id: "r", name: "Rule", enabled: true, accounts: [], condition, channels: { inApp: true, push: false, ntfy: null, telegram: null }, repeatHours: null });
const everything = rule({ kind: "suspicion", kinds: [], severity: "low" });
const suspicion = (kind: Suspicion["kind"], title: string, actor = "", from = "", text = ""): Of<Suspicion> => ({ account: SHOP, id: `${kind}|${title}`, kind, subject: "", severity: "medium", title, text, at: NOW, last: NOW, actor, from, region: "eu-central-1", service: "ec2", events: [] });
const strange = (actor: string, from: string) => suspicion("address", `${actor.split(" / ")[0]} acts from an unknown address, ${from}`, actor, from);
const NOTHING: Things = { names: {}, anomalies: [], suspicions: [], changes: [], events: [] };
const tells = ({ enabled, condition }: AlertRule, things: Partial<Things>, id: string): boolean => enabled && tellsOf({ condition }, { subject: `${SHOP}/${id}` }, { ...NOTHING, ...things }) === true;
const about = (by: AlertRule, item: Of<Suspicion>): boolean => tells(by, { suspicions: [item] }, `${item.id}|medium`);
type Choice = [words: string, change: (rule: AlertRule) => AlertRule, done?: string];
const wordsOf = (choices: Choice[]): string[] => choices.map(([words]) => words);

const OFF = "anything: switch this alert off";

test("each choice about something suspicious leaves out that very thing, and only what it says, from the narrowest to the whole alert", () => {
  const mine = strange("joint_bob", OFFICE), choices: Choice[] = quietings(everything, mine);
  assert.deepEqual(wordsOf(choices), [`the unknown address ${OFFICE}`, "unknown addresses of joint_bob", `anything from ${OFFICE}`, "anything joint_bob does", "anything under “Unknown IP addresses”", OFF]);
  const others = { "joint_bob elsewhere": strange("joint_bob", STRANGE), "dana at the same address": strange("dana", OFFICE), "dana elsewhere": strange("dana", STRANGE), "a user joint_bob made there": suspicion("identity", "joint_bob created the user eve", "joint_bob", OFFICE), "a user dana made": suspicion("identity", "dana created the user eve", "dana", OFFICE) };
  const still = choices.map(([words, change]) => {
    const changed = change(everything);
    assert.ok(about(everything, mine) && !about(changed, mine), words);
    return Object.entries(others).filter(([, item]) => about(changed, item)).map(([name]) => name);
  });
  assert.deepEqual(still, [
    ["joint_bob elsewhere", "dana elsewhere", "a user joint_bob made there", "a user dana made"], ["dana at the same address", "dana elsewhere", "a user joint_bob made there", "a user dana made"], ["joint_bob elsewhere", "dana elsewhere"],
    ["dana at the same address", "dana elsewhere", "a user dana made"], ["a user joint_bob made there", "a user dana made"], [],
  ]);
  const [[, byAddress], , , , [, byKind]] = choices;
  assert.deepEqual(byKind(everything).condition, { kind: "suspicion", kinds: [], severity: "low", except: ["Unknown IP addresses"] }, "it can be taken out of the alert again like anything else");
  assert.deepEqual(wordsOf(quietings(byAddress(everything), mine)), wordsOf(choices).slice(1), "what is left out already is no choice");
});

test("an address that is left out stands for itself, and not for a longer one", () => {
  const [[, change]]: Choice[] = quietings(everything, strange("joint_bob", "10.0.0.1"));
  assert.deepEqual(["10.0.0.1", "10.0.0.12", "110.0.0.1", "10.0.0.2"].map((from) => about(change(everything), strange("joint_bob", from))), [false, true, true, true]);
});

test("every kind of suspicion can be left out by what it is about, by its kind, and otherwise only with the whole alert", () => {
  const cases: Array<[Of<Suspicion>, string]> = [
    [strange("web / i-0abc123456789", STRANGE), `the unknown address ${STRANGE}`], [strange("unknown", OFFICE), `the unknown address ${OFFICE}`], [suspicion("secrets", "noam read a secret for the first time: prod/orders", "noam", OFFICE), "secrets that noam reads"],
    [suspicion("gpu", "dana started a GPU machine: p5.48xlarge", "dana"), "GPU machines that dana starts"], [suspicion("gpu", "A GPU machine runs: training, 8 × H100: $60.00 an hour"), "the GPU machine training"], [suspicion("identity", "admin created the user new", "admin"), "users, keys and rights that admin adds"],
    [suspicion("protection", "engineer / tal stopped the CloudTrail trail main", "engineer / tal"), "protection that engineer / tal switches off"], [suspicion("public", "noam opened SSH (22) to the whole internet in sg-1", "noam"), "what noam opens to the internet"], [suspicion("database", "omri deleted the database orders", "omri"), "what omri does with databases"],
    [suspicion("database", "The database orders is used far more than ever: 900 connections"), "how much orders is used"], [suspicion("signin", `5 failed sign-ins from ${STRANGE}`, "gil", STRANGE), `sign-ins from ${STRANGE}`], [suspicion("signin", "shai signs in without a second factor", "shai", OFFICE), "sign-ins of shai"],
    [suspicion("refused", "AWS refused 10 requests of uri within an hour", "uri"), "what AWS refuses uri"], [suspicion("new", "First use of polly: PutLexicon by rina", "rina"), "services and regions that rina starts to use"], [suspicion("new", "New on the bill: Amazon Polly"), "anything under “New services and regions”"],
    [suspicion("usage", "Amazon S3: 12 times the use of DataTransfer-Out-Bytes"), "how much Amazon S3 is used"], [suspicion("guardduty", "An unprotected port is being probed.", "", "", "EC2 instance has a port that is probed. (Recon:EC2/PortProbeUnprotectedPort)"), "findings such as Recon:EC2/PortProbeUnprotectedPort"],
  ];
  assert.deepEqual([...new Set(cases.map(([{ kind }]) => kind))].sort(), [...SUSPICION_KINDS].sort());
  for (const [item, first] of cases) {
    const choices: Choice[] = quietings(everything, item), other = suspicion(item.kind, "somebody-else did something else", "somebody-else", "198.51.100.1");
    assert.equal(wordsOf(choices)[0], first, item.title);
    assert.deepEqual(wordsOf(choices).slice(-2), [`anything under “${SUSPICIONS[item.kind]}”`, OFF]);
    for (const [index, [words, change]] of choices.entries()) {
      assert.equal(about(change(everything), item), false, words);
      assert.equal(about(change(everything), other), index < choices.length - 2, `${words}: ${other.title}`);
    }
  }
  assert.equal(wordsOf(quietings(everything, strange("web / i-0abc123456789", STRANGE)))[1], "unknown addresses of web", "a machine works under another name each time, and its role stays");
  assert.deepEqual(wordsOf(quietings(everything, undefined, { account: SHOP, subject: `${SHOP}/secrets|noam|1|medium`, title: "noam read a secret", text: "" })), ["anything under “Secrets”", OFF], "what it told about is gone from the page");
});

const anomaly = (impact: number): Of<Anomaly> => ({ account: SHOP, id: "jump|1", source: "live", service: "Amazon EC2", region: "", from: NOW, to: NOW, actual: 2.62, expected: 0.78, per: "hour", impact, first: false, causes: [] });
const started = (after: number | null): Of<ResourceChange> => ({ account: SHOP, id: "started|1", at: NOW, what: "started", resource: { id: "i-1", name: "ci-runner", kind: "instance", service: "Amazon EC2", region: "us-west-2", detail: "c7i.8xlarge" }, before: 0, after, actor: "dana" } as Of<ResourceChange>);
const created: Of<TrailEvent> = { account: SHOP, id: "event-1", at: NOW, name: "CreateRole", source: "iam", region: "us-east-1", actor: "engineer / dana", from: OFFICE, resources: ["partner"] };

test("an alert about costs, resources or events leaves out what it told of, up to a round amount above that, or is switched off", () => {
  const unusual = rule({ kind: "anomaly", minUsd: 5 }), runs = rule({ kind: "resource", text: "", minUsdPerHour: 0 }), done = rule({ kind: "event", names: ["Create"], actor: "" });
  const cases: Array<[AlertRule, Partial<Things>, string, Choice[], string[]]> = [
    [unusual, { anomalies: [anomaly(5.2)] }, "jump|1", quietings(unusual, anomaly(5.2)), ["Amazon EC2", "anything under $10.00", OFF]], [unusual, { anomalies: [anomaly(30)] }, "jump|1", quietings(unusual, anomaly(30)), ["Amazon EC2", "anything under $50.00", OFF]],
    [runs, { changes: [started(1.4)] }, "started|1", quietings(runs, started(1.4)), ["ci-runner", "anything dana starts", "anything under $2.00 an hour", OFF]], [runs, { changes: [started(null)] }, "started|1", quietings(runs, started(null)), ["ci-runner", "anything dana starts", OFF]],
    [done, { events: [created] }, "event-1", quietings(done, undefined, { title: "engineer / dana: CreateRole", text: "" }), ["CreateRole by engineer / dana", "CreateRole by anybody", "anything engineer / dana does", OFF]],
  ];
  for (const [by, things, id, choices, words] of cases) {
    assert.deepEqual(wordsOf(choices), words);
    assert.ok(tells(by, things, id));
    for (const [choice, change] of choices) assert.equal(tells(change(by), things, id), false, choice);
  }
  assert.match(describeAnomaly(anomaly(5.2)), /^Amazon EC2 /);
  assert.equal((quietings(unusual, anomaly(5.2)) as Choice[]).at(-1)![2], "The alert “Rule” is switched off.");

  const [[, byDana]]: Choice[] = quietings(done, undefined, { title: "engineer / dana: CreateRole", text: "" });
  for (const other of [{ actor: "noam" }, { name: "CreateUser" }]) assert.ok(tells(byDana(done), { events: [{ ...created, ...other }] }, "event-1"), "neither what somebody else does, nor what they do besides");
});

test("an alert about what everything costs takes the amount from what it said", () => {
  const said = (condition: object, title: string, text = ""): string[] => wordsOf(quietings(rule(condition as Condition), undefined, { title, text })).slice(0, -1);
  assert.deepEqual(said({ kind: "spend", period: "month", usd: 1000, service: "" }, "Cost this month: $1,172.50"), ["anything under $2,000.00"]);
  assert.deepEqual(said({ kind: "rate", usdPerHour: 4, service: "" }, "Cost is $5.50 an hour now", "Over your limit of $4.00 an hour. That is $132.00 a day."), ["anything under $10.00 an hour"]);
  assert.deepEqual(said({ kind: "spike", usdPerHour: 0.5, percent: 20, minutes: 15 }, "Costs jumped to $5.50 an hour", "+$1.50 an hour within 15 minutes, which is $36.00 more a day. Before, it was $4.00 an hour."), ["jumps of less than $2.00 an hour"]);
  assert.deepEqual(said({ kind: "increase", percent: 100, minUsd: 5, service: "" }, "Cost went up 150% yesterday", "$25.00 on Dec 22; the seven days before averaged $10.00."), ["days that cost less than $20.00 more"]);
  assert.deepEqual([said({ kind: "forecast", usd: 400, percentOfBudget: null }, "Costs this month are heading for $434.00"), said({ kind: "question", text: "Is anything idle?" }, "Is anything idle?")], [[], []]);
  // Pressed twice, it is left out once.
  const unusual = rule({ kind: "anomaly", minUsd: 5 }), [[, byService]]: Choice[] = quietings(unusual, anomaly(6));
  assert.deepEqual(byService(byService(unusual)).condition, { kind: "anomaly", minUsd: 5, except: ["Amazon EC2"] });
});
