import type { AuthSession } from "../../auth.js";
import { z } from "zod";
import {
  KnowledgeError, addRule, deleteProposal, forgetRule, listProposals, normalizedRuleText, projectGuideHasIndex, projectShelf, rebuildIndex, readNotes, readProposal, readSubject, readSubjects, readSubjectsIn, removeRule, setRulePinned, writeNote,
} from "../../project-knowledge.js";
import { topicLinks } from "../../control-center/memory-store.js";
import { generalShelf, installedGeneralSubjects } from "../../general-knowledge.js";
import { jointBobSourceProject } from "../conversation-closeout.js";
import { getProject, projectVisible } from "../../store.js";
import type { ProjectRecord } from "../../types.js";
import { sendError } from "../http-auth.js";
import { assertProjectEditable, ProjectLockedError } from "../projects.js";
import { app } from "../state.js";
import { instructionsChanged } from "../realtime.js";
import { GitReviewRunError } from "../git-review-run.js";
import { DEFAULT_RULE_INACTIVITY_DAYS, MAX_RULE_INACTIVITY_DAYS, scanProjectRules, type ScannedRule } from "../knowledge-cleanup.js";

const acceptSchema = z.object({
  subject: z.string().trim().min(1).max(60).optional(),
  text: z.string().trim().min(1).max(600).optional(),
}).strict();

async function visibleProject(projectId: string): Promise<ProjectRecord> {
  const project = await getProject(projectId);
  if (!project || !await projectVisible(project.id)) throw new KnowledgeError(404, "Project not found");
  return project;
}

const removeSchema = z.object({
  scope: z.enum(["project", "general"]),
  subject: z.string().trim().min(1).max(60),
  ruleId: z.string().trim().min(1).max(60),
}).strict();

/**
 * The project's rules, its pending proposals, and Joint Bob's general rules: the editable copy in this machine's
 * Joint Bob source when it has one, otherwise the copy that shipped (which cannot be changed here).
 */
async function knowledgeView(root: string) {
  const source = await jointBobSourceProject();
  return {
    subjects: readSubjects(root), proposals: listProposals(root),
    general: source ? readSubjectsIn(generalShelf(source.path).directory) : installedGeneralSubjects(),
    generalRemovable: source !== null,
  };
}

function sendKnowledgeError(response: Parameters<typeof sendError>[0], error: unknown): boolean {
  if (error instanceof KnowledgeError || error instanceof GitReviewRunError) { sendError(response, error.status, error.message); return true; }
  if (error instanceof ProjectLockedError) { sendError(response, 409, error.message); return true; }
  if (error instanceof z.ZodError) { sendError(response, 400, error.message); return true; }
  return false;
}

/** The project's rules by subject and the rule proposals waiting for a person. */
app.get("/api/projects/:projectId/knowledge", async (request, response, next) => {
  try {
    response.json(await knowledgeView((await visibleProject(request.params.projectId)).path));
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

function knowledgeIndex(root: string) {
  return {
    topics: readSubjects(root).filter(subject => subject.rules.length).map(({ slug, description, rules }) => ({ slug, description, count: rules.length })),
    guideLinked: projectGuideHasIndex(root),
  };
}

app.get("/api/projects/:projectId/knowledge/index", async (request, response, next) => {
  try {
    const project = await visibleProject(request.params.projectId);
    response.json(knowledgeIndex(project.path));
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

app.post("/api/projects/:projectId/knowledge/index", async (request, response, next) => {
  try {
    const project = await visibleProject(request.params.projectId);
    await assertProjectEditable(project);
    rebuildIndex(project.path, project.name);
    instructionsChanged();
    response.json(knowledgeIndex(project.path));
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

app.get("/api/projects/:projectId/knowledge/topics/:slug", async (request, response, next) => {
  try {
    const project = await visibleProject(request.params.projectId);
    const topic = readSubject(project.path, request.params.slug);
    if (!topic) throw new KnowledgeError(404, "Topic not found");
    response.json({ ...topic, links: topicLinks(topic.rules.map(rule => rule.text).join("\n")).filter(slug => slug !== topic.slug) });
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

/** Anyone who can edit the project may accept: an add writes the rule, a remove or merge deletes the rule it names. */
app.post("/api/projects/:projectId/knowledge/proposals/:id/accept", async (request, response, next) => {
  try {
    const edits = acceptSchema.parse(request.body ?? {});
    const project = await visibleProject(request.params.projectId);
    await assertProjectEditable(project);
    const proposal = readProposal(project.path, request.params.id);
    if (!proposal) throw new KnowledgeError(404, "Proposal not found");
    if (proposal.action === "add") {
      addRule(project.path, { subject: edits.subject ?? proposal.subject, text: edits.text ?? proposal.text, evidence: proposal.evidence });
    } else {
      const current = proposal.ruleId ? readSubject(project.path, proposal.subject)?.rules.find((rule) => rule.id === proposal.ruleId) : undefined;
      if (!current) throw new KnowledgeError(409, "The rule this proposal names no longer exists");
      if (normalizedRuleText(current.text) !== normalizedRuleText(proposal.text)) throw new KnowledgeError(409, "The rule changed since this was suggested");
      if (proposal.action === "merge" && !(proposal.mergeWith && readSubjects(project.path).some((subject) => subject.rules.some((rule) => rule.id === proposal.mergeWith)))) {
        throw new KnowledgeError(409, "The rule this one merges into no longer exists");
      }
      removeRule(project.path, proposal.subject, proposal.ruleId!);
    }
    deleteProposal(project.path, proposal.id);
    response.json(await knowledgeView(project.path));
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

/** Drops the proposal and remembers it in the source conversation's note, so the same rule is not proposed again. */
app.post("/api/projects/:projectId/knowledge/proposals/:id/dismiss", async (request, response, next) => {
  try {
    const project = await visibleProject(request.params.projectId);
    await assertProjectEditable(project);
    const proposal = readProposal(project.path, request.params.id);
    if (!proposal) throw new KnowledgeError(404, "Proposal not found");
    const note = readNotes(project.path).find((candidate) => candidate.conversationId === proposal.source);
    if (note && proposal.action === "add") writeNote(project.path, { ...note, dismissed: [...new Set([...note.dismissed, normalizedRuleText(proposal.text)])] });
    deleteProposal(project.path, proposal.id);
    response.json(await knowledgeView(project.path));
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

/** Removes a learned rule, so a person can undo what learning installed. A removed rule is not learned again. */
app.post("/api/projects/:projectId/knowledge/rules/remove", async (request, response, next) => {
  try {
    const target = removeSchema.parse(request.body ?? {});
    const project = await visibleProject(request.params.projectId);
    await assertProjectEditable(project);
    let removed: boolean;
    if (target.scope === "project") removed = forgetRule(projectShelf(project.path), target.subject, target.ruleId);
    else {
      const source = await jointBobSourceProject();
      if (!source) throw new KnowledgeError(409, "This machine has no Joint Bob source; remove general rules on a machine that has it");
      await assertProjectEditable(source);
      removed = forgetRule(generalShelf(source.path), target.subject, target.ruleId);
    }
    if (!removed) throw new KnowledgeError(404, "Rule not found");
    response.json(await knowledgeView(project.path));
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

const pinSchema = removeSchema.omit({ scope: true }).extend({ pinned: z.boolean() });
const scanSchema = z.object({ days: z.number().int().min(1).max(MAX_RULE_INACTIVITY_DAYS).default(DEFAULT_RULE_INACTIVITY_DAYS) }).strict();
const approvalSchema = z.object({ changeId: z.string().uuid() }).strict();
const REPORT_LIFETIME_MS = 30 * 60_000;
type RuleReport = Awaited<ReturnType<typeof scanProjectRules>>;
const activeScans = new Set<string>();
const reports = new Map<string, RuleReport>();

function scanKey(auth: AuthSession, project: ProjectRecord): string {
  return JSON.stringify([auth.accountId, project.id, project.path]);
}

app.post("/api/projects/:projectId/knowledge/rules/pin", async (request, response, next) => {
  try {
    const target = pinSchema.parse(request.body);
    const project = await visibleProject(request.params.projectId);
    await assertProjectEditable(project);
    setRulePinned(project.path, target.subject, target.ruleId, target.pinned);
    response.json({ pinned: target.pinned });
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

app.post("/api/projects/:projectId/knowledge/scan", async (request, response, next) => {
  try {
    const { days } = scanSchema.parse(request.body ?? {});
    const project = await visibleProject(request.params.projectId);
    await assertProjectEditable(project);
    const key = scanKey(response.locals.authSession, project);
    if (activeScans.has(key)) throw new KnowledgeError(409, "A rule scan is already running");
    activeScans.add(key);
    const controller = new AbortController();
    const disconnected = () => controller.abort();
    response.once("close", disconnected);
    try {
      const report = await scanProjectRules(project, days, controller.signal);
      reports.set(key, report);
      setTimeout(() => { if (reports.get(key) === report) reports.delete(key); }, REPORT_LIFETIME_MS).unref();
      response.json(report);
    } finally {
      response.off("close", disconnected);
      activeScans.delete(key);
    }
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});

function assertUnchangedRule(root: string, scanned: ScannedRule): void {
  const current = readSubject(root, scanned.subject)?.rules.find(rule => rule.id === scanned.id);
  if (!current || current.text !== scanned.text) throw new KnowledgeError(409, "A rule changed since the scan. Run the scan again.");
}

app.post("/api/projects/:projectId/knowledge/scan/:id/approve", async (request, response, next) => {
  try {
    const { changeId } = approvalSchema.parse(request.body);
    const project = await visibleProject(request.params.projectId);
    await assertProjectEditable(project);
    const report = reports.get(scanKey(response.locals.authSession, project));
    if (report?.id !== request.params.id) throw new KnowledgeError(409, "This report has expired. Run the scan again.");
    const change = report.changes.find(item => item.id === changeId);
    if (!change) throw new KnowledgeError(404, "Suggestion not found");
    assertUnchangedRule(project.path, change.rule);
    if (change.target) {
      assertUnchangedRule(project.path, change.target);
      removeRule(project.path, change.rule.subject, change.rule.id);
    } else {
      forgetRule(projectShelf(project.path), change.rule.subject, change.rule.id);
    }
    report.changes = report.changes.filter(item => item.id !== changeId);
    response.json({ applied: true });
  } catch (error) { if (!sendKnowledgeError(response, error)) next(error); }
});
