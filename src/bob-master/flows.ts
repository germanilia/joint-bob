import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyTopicText, cleanTopic, listTopics, readTopic, searchTopics, topicText, type MemoryTopic } from "../control-center/memory-store.js";
import { resolveDataDirectory } from "../data-directory.js";
import { decrypt, encrypt } from "../settings-store.js";
import { masterStepsSchema, type MasterSettings } from "./core.js";

type Workflow = MasterSettings["workflows"][number];
type Steps = Workflow["steps"];
export const learnedRoot = join(resolveDataDirectory(), "bob-master", "flows");
export const sharedRoot = fileURLToPath(new URL("../../scripts/bob-master/flows/", import.meta.url));

const spreadsheets = new Map([["com.microsoft.Excel", "Excel"], ["com.apple.iWork.Numbers", "Numbers"]]);

// Build from a closed vocabulary. No text, query, browser profile, count or control label is copied.
function searchTemplate(steps: Steps, local: boolean): Workflow | undefined {
  const [page, output] = steps;
  if (steps.length !== 2 || page.kind !== "browser" || page.target === "default" || output.kind !== "exportLinks") return;
  const app = spreadsheets.get(output.target);
  const url = new URL(page.target);
  const video = url.origin === "https://www.youtube.com" && url.pathname === "/results";
  if (!app || (!video && !(url.origin === "https://www.google.com" && url.pathname === "/search"))) return;
  const key = video ? "search_query" : "q";
  if (!url.searchParams.get(key)) return;
  const site = video ? "YouTube" : "Google";
  const ranked = video && output.rankByViews === true;
  const dated = video && output.rankByDate === true;
  if (dated && ranked) return;
  const views = video && (ranked || output.includeViews === true);
  const limit = local ? output.limit : undefined;
  const order = dated ? "newest" : ranked ? "popular" : undefined;
  const name = [site, limit, order, views && !ranked ? "views" : order ? undefined : "links", app].filter(Boolean).join(" ");
  const target = new URL(video ? "https://www.youtube.com/results" : "https://www.google.com/search");
  target.searchParams.set(key, "{{input}}");
  if (ranked) target.searchParams.set("sp", "CAM%3D");
  return { name, aliases: [], steps: [
    { kind: "browser", target: target.href },
    { kind: "exportLinks", target: output.target, goal: "Search " + site + " for {{input}} and export matching links to " + app,
      ...(limit ? { limit } : {}), ...(views ? { includeViews: true } : {}), ...(ranked ? { rankByViews: true } : {}),
      ...(dated ? { rankByDate: true } : {}), ...(video && limit && output.pageOrder ? { pageOrder: true } : {}) },
  ] };
}

// An app-independent field template has no executable target until the user names an app.
function portableTemplate(steps: Steps): Workflow | undefined {
  const [task] = steps;
  if (task.kind !== "operate") return searchTemplate(steps, false);
  if (steps.length !== 1 || task.route?.length !== 1 || !task.value) return;
  const action = task.route[0];
  if (action.kind !== "set" || action.role !== "AXTextField" || action.state !== undefined) return;
  const field = ["Search", "Find", "Filter"].find(name => name === action.label);
  if (!field) return;
  return { name: field + " field", aliases: [], steps: [{
    kind: "operate", target: "app.placeholder", goal: field + " for {{input}}", value: "{{input}}",
    route: [{ kind: "set", role: "AXTextField", label: field }],
  }] };
}

export function publicFlow(steps: Steps): MemoryTopic | undefined {
  const template = portableTemplate(steps);
  if (!template) return;
  return cleanTopic(template.name.toLowerCase().replaceAll(" ", "-"), {
    description: (template.steps[0].kind === "operate" ? "#app #set " : "#search #spreadsheet ") + template.name,
    body: JSON.stringify(template.steps, null, 2),
  });
}

function appTemplate(steps: Steps): Workflow | undefined {
  const [task] = steps;
  if (steps.length !== 1 || task.kind !== "operate" || !task.route?.length) return;
  if (task.route.some(a => a.role === "VisibleText" || a.kind.endsWith("Key") || a.kind === "confirm")) return;
  const fields = task.route.filter(a => a.kind === "set");
  if (!fields.length && !task.value) return { name: "App controls", aliases: [], steps };
  if (fields.length !== 1 || !task.value || task.goal.split(task.value).length !== 2) return;
  const goal = task.goal.replace(task.value, "{{input}}");
  if (task.route.some(a => a.label.includes(task.value!))) return;
  return { name: "App input", aliases: [], steps: [{ ...task, value: "{{input}}", goal }] };
}

// The same topic store as Teams, isolated from conversations, team sync and the release directory.
export function learnFlow(status: "completed" | "failed" | "interrupted" | "ignored", steps: Steps) {
  if (status !== "completed") return;
  const workflow = appTemplate(steps) ?? searchTemplate(steps, true);
  if (!workflow) return;
  const first = workflow.steps[0];
  const key = first.kind === "operate" ? [first.target, first.goal.toLowerCase()] : [workflow.name];
  const id = "flow-" + createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 32);
  const body = JSON.stringify(workflow.steps);
  const previous = readTopic(learnedRoot, id);
  if (previous && decrypt(previous.body) === body) return;
  const tags = first.kind === "operate" ? ["app", ...new Set(first.route!.map(a => a.kind))] : ["search", "spreadsheet"];
  const description = tags.map(tag => "#" + tag).join(" ") + " " + workflow.name;
  const topic = cleanTopic(id, { description, body: encrypt(body) });
  applyTopicText(learnedRoot, id, topicText(topic));
}

function sharedWorkflow(topic: MemoryTopic): Workflow {
  const steps = masterStepsSchema.parse(JSON.parse(topic.body));
  const expected = publicFlow(steps);
  if (!expected || topicText(expected) !== topicText(topic)) throw new Error("Invalid shared flow " + topic.name);
  return portableTemplate(steps)!;
}

export function flowCatalog(settings: MasterSettings, query = "") {
  const entries = flowLibrary(settings).map(flow => {
    const step = flow.steps[0];
    const app = step.kind === "operate";
    const portable = app && step.target === "app.placeholder";
    const shared = portable || (!app && flow.steps[1]?.kind === "exportLinks" && !flow.steps[1].limit);
    const tags = app ? ["app", ...new Set(step.route!.map(a => a.kind))] : ["search", "spreadsheet"];
    const title = portable ? "Run " + flow.name + " in <app> with <value>"
      : app ? step.target + " · " + flow.name : "Run " + flow.name + " with <topic>";
    return { title, tags, source: shared ? "Shared" : "This Mac" };
  });
  const topics = entries.map((entry, i) => ({ ...cleanTopic("flow-" + i, {
    description: entry.title, body: [entry.source, ...entry.tags].join(" "),
  }), entry }));
  return (query.trim() ? searchTopics(topics, query) : topics).map(topic => topic.entry);
}

export function flowLibrary(settings: MasterSettings): Workflow[] {
  const shared = listTopics(sharedRoot);
  const local = settings.learnFlows ? listTopics(learnedRoot) : [];
  const workflows = shared.map(sharedWorkflow);
  for (const topic of local) {
    const steps = masterStepsSchema.parse(JSON.parse(decrypt(topic.body)));
    const workflow = appTemplate(steps) ?? searchTemplate(steps, true);
    if (workflow && (steps[0].kind === "operate" || !workflows.some(w => w.name === workflow.name))) workflows.push(workflow);
  }
  return workflows;
}
