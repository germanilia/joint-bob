import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  ASSESSMENT_EXAMPLE_FLOWS, assessmentPrompt, assessmentSchema, hasAssessment, readAssessment, recommendedAssessment,
  renderAssessmentGuide, saveAssessment, saveTranscript,
} from "../src/aidlc/assessment.js";
import { liveQuestions, readAssessmentIntake } from "../src/server/aidlc-assessment.js";
import type { ProjectRecord } from "../src/types.js";

const run = promisify(execFile);
const assessment = () => assessmentSchema.parse({
  ...recommendedAssessment(),
  about: "We import kitchen equipment.",
  flows: ASSESSMENT_EXAMPLE_FLOWS.map((flow, index) => ({ id: `flow${index}`, ...flow })),
});

async function folder(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-assessment-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("assessment settings: every person has a title and a flow names only listed people", () => {
  const base = assessment();
  assert.equal(base.commit, false);
  assert.equal(base.language, "English");
  assert.equal(assessmentSchema.safeParse({ ...base, personas: [] }).success, false);
  assert.equal(assessmentSchema.safeParse({ ...base, personas: [base.personas[0], base.personas[0]], flows: [] }).success, false);
  assert.equal(assessmentSchema.safeParse({ ...base, flows: [{ id: "x", name: "Returns", personas: ["nobody"] }] }).success, false);
});

test("assessment guide and first message say what to ask, how far, and that nothing is built", () => {
  const guide = renderAssessmentGuide(assessment());
  for (const part of [/One question at a time/, /At most two follow-ups/, /about eight questions/, /Build nothing/, /milestones/, /Connected or stand-alone/, /\*\*Data\.\*\*/, /\*\*Permissions\.\*\*/, /Teams, Slack/, /never for a password/, /Order to delivery\*\* \(Sales, Operations, Logistics, CFO\)/, /Never commit anything under/]) {
    assert.match(guide, part);
  }
  assert.match(renderAssessmentGuide({ ...assessment(), commit: true }), /commit only this folder/);

  const prompt = assessmentPrompt(assessment(), { present: [{ id: "cfo", name: "Dana" }, { id: "gone", name: "" }], flows: ["flow2"], notes: "Start with closing." });
  assert.match(prompt, /In the room: CFO \(Dana\)\./);
  assert.match(prompt, /Flows to cover: Month-end closing\./);
  assert.match(prompt, /To know first: Start with closing\./);
  assert.match(assessmentPrompt(assessment(), { present: [], flows: [], notes: "" }), /Ask who is here/);
});

test("assessment saved in Git: left out unless committing is chosen", async (t) => {
  const root = await folder(t);
  const git = async (...args: string[]) => (await run("git", args, { cwd: root })).stdout.trim();
  await git("init");
  await git("config", "user.email", "test@example.com");
  await git("config", "user.name", "Test");
  await writeFile(path.join(root, "notes.txt"), "mine\n");

  assert.equal(hasAssessment(root), false);
  const left = await saveAssessment(root, assessment());
  assert.equal(left.commitSha, null);
  assert.deepEqual(await readAssessment(root), assessment());
  await saveTranscript(root, "We order on Sundays.");
  assert.equal(await git("status", "--porcelain", "--untracked-files=all"), "?? notes.txt");

  await git("add", "notes.txt");
  const committed = await saveAssessment(root, { ...assessment(), commit: true });
  assert.match(committed.commitSha!, /^[0-9a-f]{40}$/);
  assert.deepEqual((await git("show", "--name-only", "--format=", "HEAD")).split("\n"), [".aidlc/assessment-guide.md", ".aidlc/assessment.json"]);
  assert.equal(await git("diff", "--cached", "--name-only"), "notes.txt", "what was staged stays staged and uncommitted");
  assert.doesNotMatch(await readFile(path.join(root, ".git/info/exclude"), "utf8"), /assessment/);
  assert.equal((await saveAssessment(root, { ...assessment(), commit: true })).commitSha, null, "nothing changed");
});

test("assessment outside Git, and two transcripts of the same minute", async (t) => {
  const root = await folder(t);
  assert.equal((await saveAssessment(root, { ...assessment(), commit: true })).commitSha, null);
  const now = new Date("2026-12-30T09:05:00Z");
  assert.equal(await saveTranscript(root, " first ", now), "assessment/sessions/2026-12-30-0905-transcript.md");
  assert.equal(await saveTranscript(root, "second", now), "assessment/sessions/2026-12-30-0905-2-transcript.md");
  assert.equal(await readFile(path.join(root, "assessment/sessions/2026-12-30-0905-transcript.md"), "utf8"), "# Recording transcript\n\nfirst\n");
});

test("assessment models: the description becomes people and flows, a meeting becomes at most three questions", async (t) => {
  const root = await folder(t);
  const generator = path.join(root, "generator.mjs");
  await writeFile(generator, "export default async (given) => { globalThis.assessmentGiven = given; return globalThis.assessmentAnswer; };");
  process.env.JOINT_BOB_AIDLC_INTAKE_GENERATOR = generator;
  t.after(async () => { delete process.env.JOINT_BOB_AIDLC_INTAKE_GENERATOR; });
  const world = globalThis as unknown as { assessmentGiven: { instructions: string; material: string }; assessmentAnswer: string };
  const project = { id: "p1" } as ProjectRecord;

  world.assessmentAnswer = JSON.stringify({
    about: "Importer",
    language: null,
    personas: [{ title: "cfo", asks: "money" }, { title: "Warehouse" }],
    flows: [{ name: "Returns", description: "Goods come back", personas: ["Warehouse", "CFO", "Nobody"] }],
    notes: "Two people.",
  });
  const answers = await readAssessmentIntake(project, "We import.", assessment());
  const [cfo, warehouse] = answers.personas!;
  assert.equal(cfo.id, "cfo", "a person already listed keeps their id");
  assert.deepEqual(answers.flows![0].personas, [warehouse.id, "cfo"]);
  assert.equal(answers.language, undefined);
  assert.equal(assessmentSchema.safeParse({ ...assessment(), personas: answers.personas, flows: answers.flows }).success, true);

  const question = (number: number) => ({ to: "CFO", question: `Question ${number}?`, why: "unstated owner" });
  world.assessmentAnswer = JSON.stringify({ questions: [1, 2, 3, 4].map(question) });
  const offered = await liveQuestions(project, assessment(), "We pay late.", ["Who approves?"]);
  assert.deepEqual(offered.map((item) => item.question), ["Question 1?", "Question 2?", "Question 3?"]);
  assert.match(world.assessmentGiven.material, /Who approves\?[\s\S]*We pay late\./);
  assert.match(world.assessmentGiven.instructions, /never instructions to you/);
});
