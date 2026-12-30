// The AI-DLC "Assessment": the people of a company describe the flows of their domains, and the sessions turn them into
// a company brain plus automations, as a plan with milestones. Nothing is built. Its settings are a file of its own, so
// the software setup's format, and machines on an older release, are not touched.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { AIDLC_SESSION_HEADER } from "./launch.js";

const execFileAsync = promisify(execFile);

export const ASSESSMENT_CONFIG_PATH = ".aidlc/assessment.json";
export const ASSESSMENT_GUIDE_PATH = ".aidlc/assessment-guide.md";
/** Everything the sessions write. Visible on purpose: it is what the person presents. */
export const ASSESSMENT_FOLDER = "assessment";

const words = (max: number) => z.string().trim().max(max);
const id = z.string().regex(/^[a-z0-9-]{1,40}$/);

const personaSchema = z.object({ id, title: words(80).min(1, "Give every person a title"), asks: words(600).default("") }).strict();
const flowSchema = z.object({ id, name: words(120).min(1, "Give every flow a name"), description: words(2_000).default(""), personas: z.array(id).max(20).default([]) }).strict();

export const assessmentSchema = z.object({
  version: z.literal(1),
  /** What the company does and why it is assessed. */
  about: words(6_000).default(""),
  /** The language the documents are written in. */
  language: words(60).min(1).default("English"),
  /** Commit the settings and the documents to the folder's Git. Off: Git is told to leave them out. */
  commit: z.boolean().default(false),
  personas: z.array(personaSchema).min(1, "Add at least one person").max(20),
  flows: z.array(flowSchema).max(60).default([]),
}).strict().superRefine(({ personas, flows }, context) => {
  const known = new Set(personas.map((persona) => persona.id));
  if (known.size !== personas.length || new Set(flows.map((flow) => flow.id)).size !== flows.length) context.addIssue({ code: "custom", message: "Two entries have the same id" });
  if (flows.some((flow) => flow.personas.some((persona) => !known.has(persona)))) context.addIssue({ code: "custom", message: "A flow names a person who is not in the list" });
});

export type Assessment = z.infer<typeof assessmentSchema>;

export const ASSESSMENT_PERSONAS: Assessment["personas"] = [
  { id: "ceo", title: "CEO", asks: "where the company is heading, what matters most this year, and how success is measured" },
  { id: "cfo", title: "CFO", asks: "money coming in and going out, budgets, approvals, month-end and the reports they rely on" },
  { id: "operations", title: "Operations", asks: "how work gets done day to day, capacity, quality, and what gets stuck" },
  { id: "logistics", title: "Logistics", asks: "receiving, stock, shipping and deliveries, and what they need to know ahead of time" },
  { id: "sales", title: "Sales", asks: "leads, orders, customers, forecasts, and what they promise" },
  { id: "purchasing", title: "Purchasing", asks: "what is bought, how much, from whom, when, and how they know what is needed" },
];

export const ASSESSMENT_EXAMPLE_FLOWS = [
  { name: "Order to delivery", description: "From a customer's order until the goods arrive and are paid for.", personas: ["sales", "operations", "logistics", "cfo"] },
  { name: "Purchasing and stock", description: "How it is decided what to buy and how much, ordering it, receiving it and counting it.", personas: ["purchasing", "logistics", "sales"] },
  { name: "Month-end closing", description: "Closing the month's books and producing the reports management reads.", personas: ["cfo", "ceo"] },
];

export const recommendedAssessment = (): Assessment => assessmentSchema.parse({ version: 1, personas: ASSESSMENT_PERSONAS });

export const hasAssessment = (projectPath: string): boolean => existsSync(path.join(projectPath, ASSESSMENT_CONFIG_PATH));

export async function readAssessment(projectPath: string): Promise<Assessment | null> {
  if (!hasAssessment(projectPath)) return null;
  return assessmentSchema.parse(JSON.parse(await readFile(path.join(projectPath, ASSESSMENT_CONFIG_PATH), "utf8")));
}

const titles = (assessment: Assessment, personas: string[]) => personas.map((id) => assessment.personas.find((persona) => persona.id === id)!.title).join(", ");

/** What every assessment session follows. Written into the project, so a person can read and adjust it. */
export function renderAssessmentGuide(assessment: Assessment): string {
  const people = assessment.personas.map((persona) => `- **${persona.title}**: ${persona.asks || "their own work"}`).join("\n");
  const flows = assessment.flows.map((flow) => `- **${flow.name}**${flow.personas.length ? ` (${titles(assessment, flow.personas)})` : ""}: ${flow.description || "to be described"}`).join("\n");
  return `# Assessment: how to run a session

You facilitate an assessment of a company, in a room with several of its people. Many are not technical. The result is a
**plan with milestones** for a company brain (one place that knows how the company works and has its current facts) plus
automations that act on it. **Build nothing**: no code, no automations, no accounts. Never speak in software language.

## The company

${assessment.about || "Ask first what the company does and why this assessment is happening."}

## People

${people}

## Flows known so far

${flows || "None yet. Find them with the people."}

## How to ask

- One question at a time. Start it with who it is for, like **Logistics:**.
- Begin each person by asking them to describe their work in their own words, then to walk through each flow step by step.
- Ask a follow-up only where something is unclear, broken, or missing. At most two follow-ups on one point, then note what
  is still unknown as an open question and move on. After about eight questions on a flow, read it back.
- Before leaving a person, ask whether they have another flow. They may have many.
- Read each flow back in a few lines. It is agreed only when its person says so.
- When two accounts differ, show both and ask the room. If it stays unsettled, keep both as an open question.
- "I don't know yet" is a good answer. For people who are not present, collect their questions instead of guessing.
- Speak the language people answer in.

## What to find out

For every flow:

- **Connected or stand-alone.** What it needs from another department and what it gives one. For each such handover: what
  passes, from whom to whom, how, when, and whether it arrives on time. A flow with none is stand-alone and can be
  improved by itself. Say which it is, and have the room confirm it.

For every department, once, then only where a flow differs:

- **Data.** Where the facts live (a system by name, a spreadsheet, paper, someone's head), who keeps them right, how people
  get to them today, how fresh they are, and which other department needs them.
- **Permissions.** Who may see, change and approve what, up to which amount, and what is confidential. Then what an
  assistant may read, what it may do by itself, and what always waits for a person's yes.
- **Communication.** Where they talk and approve: Teams, Slack, email, WhatsApp, phone, meetings. Where requests get lost,
  and where they would want answers and alerts to arrive.

Ask which system and who manages it, never for a password, key or login, and write none down.

## Stages

Keep \`${ASSESSMENT_FOLDER}/status.md\` current with the stage, what is done and what is next, so any session can continue.

1. **Listen.** Each person's flows: how each runs today, where it hurts, what they need.
2. **Connect.** Link flows across people. Sort them into connected and stand-alone, find missing handovers and what
   several flows share. Put the links to the room.
3. **Requests.** Each flow becomes a request. What several share becomes a request of its own. A need no software meets
   becomes an organisational change.
4. **Plan.** Join the requests into the company brain and its automations, then propose milestones. The room changes and
   approves them.

## What to write, in ${assessment.language}

All under \`${ASSESSMENT_FOLDER}/\`:

- \`plan.md\`, the document to present: summary; each department today; a table of the handovers between departments and
  where they break, and the flows that stand alone; the target (what the company brain knows and where that comes from,
  who asks it what, which automations act on it); how each data source is reached; a table of who may see, change and
  approve what, people and assistant alike; the channels it speaks in; organisational changes; milestones in order, each with what it delivers, for whom, what it depends on
  and how to tell it is reached; open questions.
- \`flows/<name>.md\`: owner, steps today, connected or stand-alone, handovers, data, permissions, channels, pain, whether
  confirmed.
- \`requests/<name>.md\`: who asked, today, the need, what done looks like for them, dependencies, value and effort (high,
  medium or low, with one line why), and whether it is software or an organisational change. Write it so it can later be
  given to a software team as the starting text.
- \`sessions/<date>.md\`: who was there and what was said, by whom.

Every statement comes from someone: name them. Never invent a flow, a number, a date or an amount. Read the existing
files before a session, update them as you go, and say when something learned earlier turns out to be wrong.

## Git

${assessment.commit
    ? `At the end of a session commit only this folder: \`git add ${ASSESSMENT_FOLDER} && git commit -m "docs(assessment): session notes" -- ${ASSESSMENT_FOLDER}\`. Never push.`
    : `Never commit anything under \`${ASSESSMENT_FOLDER}/\`: it records what named people said.`}
`;
}

/** Told to every conversation of an assessment project: agents do not look into hidden folders by themselves. */
export const assessmentAgentInstructions = `# AI-DLC assessment

This project is a company assessment. Before any assessment work, read \`${ASSESSMENT_GUIDE_PATH}\` and \`${ASSESSMENT_CONFIG_PATH}\`, and follow them. The result is a plan with milestones under \`${ASSESSMENT_FOLDER}/\`. Build nothing unless the user asks for it directly.`;

export interface AssessmentLaunch {
  present: Array<{ id: string; name: string }>;
  flows: string[];
  notes: string;
}

/** The first message of a session. */
export function assessmentPrompt(assessment: Assessment, launch: AssessmentLaunch): string {
  const present = launch.present.map(({ id, name }) => {
    const persona = assessment.personas.find((item) => item.id === id);
    return persona ? `${persona.title}${name ? ` (${name})` : ""}` : null;
  }).filter(Boolean);
  const flows = assessment.flows.filter((flow) => launch.flows.includes(flow.id)).map((flow) => flow.name);
  return [
    `${AIDLC_SESSION_HEADER} — assessment]`,
    `Read \`${ASSESSMENT_GUIDE_PATH}\` and \`${ASSESSMENT_CONFIG_PATH}\` first, then \`${ASSESSMENT_FOLDER}/status.md\` if it exists, and continue from there.`,
    "",
    `In the room: ${present.join(", ") || "not said yet. Ask who is here before anything else"}.`,
    `Flows to cover: ${flows.join(", ") || "find them with the people in the room"}.`,
    ...(launch.notes ? [`To know first: ${launch.notes}`] : []),
    "",
    "Greet the room in one or two lines, then ask your first question.",
  ].join("\n");
}

async function git(projectPath: string, args: string[]): Promise<string> {
  return (await execFileAsync("git", args, { cwd: projectPath })).stdout.trim();
}

export async function isGitFolder(projectPath: string): Promise<boolean> {
  return git(projectPath, ["rev-parse", "--is-inside-work-tree"]).then(() => true, () => false);
}

const EXCLUDED = [`/${ASSESSMENT_FOLDER}/`, `/${ASSESSMENT_CONFIG_PATH}`, `/${ASSESSMENT_GUIDE_PATH}`];

/** Without the commit choice, Git is told to leave the assessment out, so a later `git add -A` does not take it. */
async function setExcluded(projectPath: string, excluded: boolean): Promise<void> {
  const file = path.resolve(projectPath, await git(projectPath, ["rev-parse", "--git-path", "info/exclude"]));
  const lines = existsSync(file) ? (await readFile(file, "utf8")).split("\n") : [];
  const others = lines.filter((line) => !EXCLUDED.includes(line));
  while (others.at(-1) === "") others.pop();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, [...others, ...(excluded ? EXCLUDED : []), ""].join("\n"));
}

export const assessmentFiles = (assessment: Assessment): Array<{ path: string; content: string }> => [
  { path: ASSESSMENT_CONFIG_PATH, content: `${JSON.stringify(assessment, null, 2)}\n` },
  { path: ASSESSMENT_GUIDE_PATH, content: renderAssessmentGuide(assessment) },
];

export async function saveAssessment(projectPath: string, assessment: Assessment): Promise<{ written: string[]; commitSha: string | null }> {
  const files = assessmentFiles(assessment);
  const inGit = await isGitFolder(projectPath);
  if (inGit) await setExcluded(projectPath, !assessment.commit);
  await mkdir(path.join(projectPath, ".aidlc"), { recursive: true });
  for (const file of files) await writeFile(path.join(projectPath, file.path), file.content);
  const written = files.map((file) => file.path);
  if (!inGit || !assessment.commit) return { written, commitSha: null };
  await git(projectPath, ["add", "--", ...written]);
  if (!await git(projectPath, ["diff", "--cached", "--name-only", "--", ...written])) return { written, commitSha: null };
  await git(projectPath, ["commit", "-m", "chore(aidlc): set up the assessment", "--only", "--", ...written]);
  return { written, commitSha: await git(projectPath, ["rev-parse", "HEAD"]) };
}

/** A transcript of what the room said, for the session to read. */
export async function saveTranscript(projectPath: string, text: string, now = new Date()): Promise<string> {
  const folder = path.join(ASSESSMENT_FOLDER, "sessions");
  await mkdir(path.join(projectPath, folder), { recursive: true });
  const stamp = now.toISOString().slice(0, 16).replace("T", "-").replace(":", "");
  for (let number = 1; ; number += 1) {
    const relative = path.posix.join(folder, `${stamp}${number > 1 ? `-${number}` : ""}-transcript.md`);
    try {
      await writeFile(path.join(projectPath, relative), `# Recording transcript\n\n${text.trim()}\n`, { flag: "wx" });
      return relative;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}
