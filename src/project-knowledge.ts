import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { customAlphabet } from "nanoid";
import { parseTopic, readTopicText, topicText, TOPIC_NAME, writeTopicText } from "./control-center/memory-store.js";
import { readOptionalText, writeTextAtomically } from "./global-instructions.js";

/**
 * A project's knowledge base: rules agents learned, grouped by subject, in `.agents/knowledge/`
 * of the project so they are committed with it. The folder also holds each conversation's
 * problem notes, rule proposals waiting for a person, and the log of what cleanup did.
 * Joint Bob's general knowledge (src/general-knowledge.ts) uses the same subject files in another folder.
 */
export interface KnowledgeRule { id: string; text: string; evidence: string; /** YYYY-MM-DD */ added: string; pinned?: boolean }
export interface KnowledgeSubject { slug: string; description: string; rules: KnowledgeRule[] }
export interface KnowledgeProblem { subject: string; text: string }
export interface ConversationNote { conversationId: string; updatedAt: string; problems: KnowledgeProblem[]; /** Normalized rule texts a person dismissed. */ dismissed: string[] }
export type ProposalAction = "add" | "remove" | "merge";
export interface KnowledgeProposal {
  id: string; action: ProposalAction; subject: string; text: string; evidence: string;
  ruleId?: string; mergeWith?: string; created: string;
  /** A conversation id, or "cleanup". */
  source: string;
}

export class KnowledgeError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const SLUG = TOPIC_NAME;
const FILE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const INDEX = "INDEX.md";
const LOG = "CLEANUP-LOG.md";
export const MAX_PENDING_PROPOSALS = 5;

type ProposalHistory = Pick<KnowledgeProposal, "action" | "text" | "ruleId">;

export function proposalHistory(root: string): ProposalHistory[] {
  const file = path.join(knowledgeDirectory(root), "proposal-history.json");
  const archived = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as ProposalHistory[] : [];
  return [...archived, ...readNotes(root).flatMap((note) => note.dismissed.map((text) => ({ action: "add" as const, text })))];
}

function proposalKey(proposal: ProposalHistory): string {
  return `${proposal.action === "add" ? "add" : "cleanup"}:${proposal.ruleId ?? ""}:${normalizedRuleText(proposal.text)}`;
}

function rememberProposals(root: string, proposals: ProposalHistory[]): void {
  const history = new Map(proposalHistory(root).map((proposal) => [proposalKey(proposal), proposal]));
  for (const proposal of proposals) history.set(proposalKey(proposal), { action: proposal.action, text: proposal.text, ...(proposal.ruleId ? { ruleId: proposal.ruleId } : {}) });
  writeTextAtomically(path.join(knowledgeDirectory(root), "proposal-history.json"), `${JSON.stringify([...history.values()], null, 2)}\n`);
}
const DAY_MS = 24 * 3_600_000;
const newRuleId = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", 8);

export function knowledgeDirectory(root: string): string {
  return path.join(root, ".agents", "knowledge");
}

/** A folder of subject files and the index derived from them. */
export interface KnowledgeShelf { directory: string; title: string; intro: string; projectRoot?: string }

export function projectShelf(root: string): KnowledgeShelf {
  return { directory: knowledgeDirectory(root), projectRoot: root, title: "Project knowledge", intro: "Rules agents learned in this project. Read a subject's file when the task touches it." };
}

export function isKnowledgeSlug(value: string): boolean {
  return SLUG.test(value);
}

function slugged(value: string): string {
  if (!SLUG.test(value)) throw new KnowledgeError(400, `Invalid subject name: ${value.slice(0, 60)}`);
  return value;
}

function fileId(value: string): string {
  if (!FILE_ID.test(value)) throw new KnowledgeError(400, `Invalid id: ${value.slice(0, 60)}`);
  return value;
}

export function normalizedRuleText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!?;:,\s]+$/, "");
}

function parseSubject(slug: string, content: string): KnowledgeSubject {
  const topic = parseTopic(slug, content);
  const lines = topic.body.split("\n");
  const firstRule = lines.findIndex((line) => /^## \S/.test(line));
  const header = (firstRule < 0 ? lines : lines.slice(0, firstRule)).filter((line) => line.trim() && !line.startsWith("#"));
  const rules: KnowledgeRule[] = [];
  if (firstRule >= 0) {
    let current: { id: string; body: string[] } | undefined;
    const finish = () => {
      if (!current) return;
      const text: string[] = [];
      let evidence = "";
      let added = "";
      const pinned = current.body[0] === "<!-- pinned -->";
      for (const line of current.body.slice(pinned ? 1 : 0)) {
        const found = /^Evidence:\s*(.*?)(?:\s*·\s+Added (\d{4}-\d{2}-\d{2}))?\s*$/.exec(line);
        if (found) { evidence = evidence || found[1]; added = added || found[2] || ""; } else text.push(line);
      }
      rules.push({ id: current.id, text: text.join("\n").trim(), evidence, added, ...(pinned ? { pinned } : {}) });
    };
    for (const line of lines.slice(firstRule)) {
      // A hand-written heading with several words keeps its first word as the id and the rest as the start of the rule.
      const heading = /^## (\S+)(?:[ \t]+(.+?))?\s*$/.exec(line);
      if (heading) { finish(); current = { id: heading[1], body: heading[2] ? [heading[2]] : [] }; } else current?.body.push(line);
    }
    finish();
  }
  return { slug, description: topic.description || header.join(" ").trim(), rules: rules.filter((rule) => rule.text) };
}

function renderSubject(subject: KnowledgeSubject): string {
  const rules = subject.rules.map((rule) => [
    `## ${rule.id}`, ...(rule.pinned ? ["<!-- pinned -->"] : []), "", rule.text, "",
    `Evidence: ${rule.evidence}${rule.added ? ` · Added ${rule.added}` : ""}`.trimEnd(), "",
  ].join("\n"));
  return topicText({
    name: subject.slug, description: subject.description.replace(/\s+/g, " ").trim(),
    body: [`# ${subject.slug}`, "", ...rules].join("\n").trimEnd(), project: null,
  });
}

function jsonFiles(directory: string): string[] {
  try { return readdirSync(directory).filter((name) => name.endsWith(".json")).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}

function readJson<T>(file: string): T | null {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; }
  catch (error) {
    console.warn(`Skipped unreadable knowledge file ${file}`, error instanceof Error ? error.message.slice(0, 120) : "");
    return null;
  }
}

export function readSubject(root: string, slug: string): KnowledgeSubject | null {
  return readSubjectIn(knowledgeDirectory(root), slug);
}

function readSubjectIn(directory: string, slug: string): KnowledgeSubject | null {
  const content = readTopicText(directory, slugged(slug));
  return content === null ? null : parseSubject(slug, content);
}

export function readSubjects(root: string): KnowledgeSubject[] {
  return readSubjectsIn(knowledgeDirectory(root));
}

export function readSubjectsIn(directory: string): KnowledgeSubject[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".md") && SLUG.test(name.slice(0, -3)) && statSync(path.join(directory, name)).isFile())
    .map((name) => name.slice(0, -3))
    .sort()
    .map((slug) => readSubjectIn(directory, slug))
    .filter((subject) => subject !== null);
}

const GUIDE_INDEX = ".agents/knowledge/INDEX.md";

export function linkProjectKnowledgeIndex(content: string): string {
  if (content.includes(GUIDE_INDEX)) return content;
  const separator = !content || content.endsWith("\n\n") ? "" : content.endsWith("\n") ? "\n" : "\n\n";
  return `${content}${separator}## Project knowledge\n\nRead the [knowledge index](${GUIDE_INDEX}) and open the topics that apply to the task.\n`;
}

function projectGuidePath(root: string): string | null {
  const guide = path.join(root, "AGENTS.md");
  if (!lstatSync(guide, { throwIfNoEntry: false })?.isSymbolicLink()) return guide;
  if (!existsSync(guide)) return null;
  const target = realpathSync(guide);
  return target.startsWith(realpathSync(root) + path.sep) ? target : null;
}

export function projectGuideHasIndex(root: string): boolean {
  const guide = projectGuidePath(root);
  return guide !== null && Boolean(readOptionalText(guide)?.includes(GUIDE_INDEX));
}

/** Add the index pointer once, preserving the project's existing guide and prose. */
function maintainProjectGuide(root: string, projectName = path.basename(root)): void {
  const guide = projectGuidePath(root);
  if (guide === null) return;
  const existing = readOptionalText(guide);
  if (existing?.includes(GUIDE_INDEX)) return;
  const overview = existing?.trim() ? existing : [
    "# Project overview", "", `Project: ${projectName.replace(/\s+/g, " ")}.`,
    ...(existsSync(path.join(root, "README.md")) ? ["", "See [README.md](README.md) for the project overview and setup."] : []),
  ].join("\n");
  writeTextAtomically(guide, linkProjectKnowledgeIndex(overview));
}

/** The index is derived from the subject files, so a hand-edited or broken one heals on the next write. */
export function rebuildIndex(root: string, projectName?: string): void {
  rebuildIndexIn(projectShelf(root));
  maintainProjectGuide(root, projectName);
}

/** Put legacy Markdown subjects in the shared topic format without rewriting their rule bodies. */
export function migrateProjectKnowledge(root: string, projectName: string): void {
  const realRoot = realpathSync(root);
  const directory = knowledgeDirectory(realRoot);
  for (const folder of [path.dirname(directory), directory]) {
    if (lstatSync(folder, { throwIfNoEntry: false }) && !realpathSync(folder).startsWith(realRoot + path.sep)) {
      throw new Error("Project knowledge folder points outside the project");
    }
  }
  if (projectGuidePath(realRoot) === null) throw new Error("AGENTS.md does not point to a file inside the project");
  if (lstatSync(path.join(directory, INDEX), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("Project knowledge index is a symbolic link");
  }
  if (existsSync(directory)) {
    const topics = readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.name.endsWith(".md") && isKnowledgeSlug(entry.name.slice(0, -3)));
    for (const entry of topics) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink() && !realpathSync(file).startsWith(realRoot + path.sep)) {
        throw new Error(`Project knowledge topic ${entry.name} points outside the project`);
      }
      if (!entry.isFile()) continue;
      const body = readFileSync(file, "utf8");
      if (/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(body)) continue;
      const slug = entry.name.slice(0, -3);
      const description = parseSubject(slug, body).description;
      // The writer adds a final newline. Keep the original body including its original line ending.
      const topic = topicText({ name: slug, description, body, project: null }).slice(0, -1);
      writeTopicText(directory, slug, topic, { directory: 0o777, file: statSync(file).mode & 0o777 });
    }
  }
  rebuildIndex(realRoot, projectName);
}

function rebuildIndexIn(shelf: KnowledgeShelf): void {
  const subjects = readSubjectsIn(shelf.directory).filter((subject) => subject.rules.length);
  const lines = subjects.map((subject) => `- [${subject.slug}](${subject.slug}.md) — ${subject.description || subject.slug} (${subject.rules.length} ${subject.rules.length === 1 ? "rule" : "rules"})`);
  const index = path.join(shelf.directory, INDEX);
  const content = [`# ${shelf.title}`, "", shelf.intro, "", ...lines].join("\n") + "\n";
  if (lstatSync(index, { throwIfNoEntry: false })?.isSymbolicLink() || readOptionalText(index) !== content) {
    writeTextAtomically(index, content);
  }
}

function saveSubject(shelf: KnowledgeShelf, subject: KnowledgeSubject): void {
  // Project files keep the permissions of normal project content. Teams files use the private default.
  writeTopicText(shelf.directory, subject.slug, subject.rules.length ? renderSubject(subject) : null, { directory: 0o777, file: 0o666 });
  rebuildIndexIn(shelf);
  if (!shelf.projectRoot) return;
  try { maintainProjectGuide(shelf.projectRoot); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EACCES" && code !== "EPERM" && code !== "EROFS") throw error;
    console.warn(`Could not update the project knowledge link in AGENTS.md for ${shelf.projectRoot}`, error);
  }
}

export function addRule(root: string, input: { subject: string; description?: string; text: string; evidence: string }, today = new Date().toISOString().slice(0, 10)): KnowledgeRule {
  return addRuleIn(projectShelf(root), input, today);
}

export function addRuleIn(shelf: KnowledgeShelf, input: { subject: string; description?: string; text: string; evidence: string }, today = new Date().toISOString().slice(0, 10)): KnowledgeRule {
  const slug = slugged(input.subject);
  const existing = readSubjectIn(shelf.directory, slug);
  const rule: KnowledgeRule = { id: `r-${newRuleId()}`, text: input.text.trim(), evidence: input.evidence.trim(), added: today };
  const subject: KnowledgeSubject = existing ?? { slug, description: input.description?.trim() ?? "", rules: [] };
  if (existing && !existing.description && input.description?.trim()) subject.description = input.description.trim();
  subject.rules.push(rule);
  saveSubject(shelf, subject);
  return rule;
}

export function editRule(root: string, slug: string, ruleId: string, text: string): KnowledgeRule | null {
  const shelf = projectShelf(root);
  const subject = readSubject(root, slug);
  const rule = subject?.rules.find((entry) => entry.id === ruleId);
  if (!subject || !rule) return null;
  rule.text = text;
  saveSubject(shelf, subject);
  return rule;
}

export function setRulePinned(root: string, slug: string, ruleId: string, pinned: boolean): void {
  const subject = readSubject(root, slug);
  const rule = subject?.rules.find((entry) => entry.id === ruleId);
  if (!subject || !rule) throw new KnowledgeError(404, "Rule not found");
  if (Boolean(rule.pinned) === pinned) return;
  rule.pinned = pinned;
  saveSubject(projectShelf(root), subject);
}

export function removeRule(root: string, slug: string, ruleId: string): boolean {
  return removeRuleIn(projectShelf(root), slug, ruleId) !== null;
}

/** Removes one rule and returns it; null when the subject has no such rule. */
function removeRuleIn(shelf: KnowledgeShelf, slug: string, ruleId: string): KnowledgeRule | null {
  const subject = readSubjectIn(shelf.directory, slug);
  const removed = subject?.rules.find((rule) => rule.id === ruleId);
  if (!subject || !removed) return null;
  if (removed.pinned) throw new KnowledgeError(409, "Unpin this rule before removing it");
  subject.rules = subject.rules.filter((rule) => rule.id !== ruleId);
  saveSubject(shelf, subject);
  return removed;
}

const REMOVED = "removed-rules.json";

/** Normalized texts of rules a person removed after they were learned: learning never writes them again. */
export function removedRules(directory: string): string[] {
  const file = path.join(directory, REMOVED);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as string[] : [];
}

/** A person's removal of a learned rule, remembered so the same lesson is not learned again. */
export function forgetRule(shelf: KnowledgeShelf, slug: string, ruleId: string): boolean {
  const removed = removeRuleIn(shelf, slug, ruleId);
  if (!removed) return false;
  const texts = new Set([...removedRules(shelf.directory), normalizedRuleText(removed.text)]);
  writeTextAtomically(path.join(shelf.directory, REMOVED), `${JSON.stringify([...texts], null, 2)}\n`);
  return true;
}

function notePath(root: string, conversationId: string): string {
  return path.join(knowledgeDirectory(root), "notes", `${fileId(conversationId)}.json`);
}

function proposalPath(root: string, id: string): string {
  return path.join(knowledgeDirectory(root), "proposals", `${fileId(id)}.json`);
}

export function writeNote(root: string, note: ConversationNote): void {
  writeTextAtomically(notePath(root, note.conversationId), `${JSON.stringify(note, null, 2)}\n`);
}

export function readNotes(root: string): ConversationNote[] {
  const directory = path.join(knowledgeDirectory(root), "notes");
  return jsonFiles(directory)
    .map((name) => readJson<Partial<ConversationNote>>(path.join(directory, name)))
    .filter((note) => typeof note?.conversationId === "string" && typeof note.updatedAt === "string")
    .map((note) => ({ conversationId: note!.conversationId!, updatedAt: note!.updatedAt!, problems: Array.isArray(note!.problems) ? note!.problems : [], dismissed: Array.isArray(note!.dismissed) ? note!.dismissed : [] }));
}

export function writeProposal(root: string, proposal: KnowledgeProposal): void {
  const pending = readAllProposals(root);
  if (pending.length >= MAX_PENDING_PROPOSALS) return;
  const key = proposalKey(proposal);
  if ([...pending, ...proposalHistory(root)].some((previous) => proposalKey(previous) === key)) return;
  if (proposal.action === "add" && readSubjects(root).some((subject) => subject.rules.some((rule) => normalizedRuleText(rule.text) === normalizedRuleText(proposal.text)))) return;
  writeTextAtomically(proposalPath(root, proposal.id), `${JSON.stringify(proposal, null, 2)}\n`);
}

/** A proposal file as the app reads it; one missing the fields the app needs is treated as absent. */
function validProposal(value: Partial<KnowledgeProposal> | null): KnowledgeProposal | null {
  if (!value || [value.id, value.action, value.subject, value.text, value.created].some((field) => typeof field !== "string")) return null;
  return { ...(value as KnowledgeProposal), evidence: typeof value.evidence === "string" ? value.evidence : "", source: typeof value.source === "string" ? value.source : "" };
}

export function readProposal(root: string, id: string): KnowledgeProposal | null {
  const base = path.resolve(knowledgeDirectory(root), "proposals");
  const file = path.resolve(proposalPath(root, id));
  if (!file.startsWith(`${base}${path.sep}`)) throw new KnowledgeError(400, "Invalid proposal id");
  return existsSync(file) ? validProposal(readJson<Partial<KnowledgeProposal>>(file)) : null;
}

export function listProposals(root: string): KnowledgeProposal[] {
  const seen = new Set(proposalHistory(root).map(proposalKey));
  return readAllProposals(root).filter((proposal) => {
    const key = proposalKey(proposal);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, MAX_PENDING_PROPOSALS);
}

function readAllProposals(root: string): KnowledgeProposal[] {
  const directory = path.join(knowledgeDirectory(root), "proposals");
  return jsonFiles(directory)
    .map((name) => validProposal(readJson<Partial<KnowledgeProposal>>(path.join(directory, name))))
    .filter((proposal): proposal is KnowledgeProposal => proposal !== null)
    .sort((left, right) => right.created.localeCompare(left.created));
}

export function deleteProposal(root: string, id: string): boolean {
  const file = proposalPath(root, id);
  if (!existsSync(file)) return false;
  const proposal = readProposal(root, id);
  if (proposal) rememberProposals(root, [proposal]);
  rmSync(file, { force: true });
  return true;
}

export function appendCleanupLog(root: string, lines: string[], at = new Date()): void {
  if (!lines.length) return;
  const file = path.join(knowledgeDirectory(root), LOG);
  const previous = existsSync(file) ? readFileSync(file, "utf8").trimEnd() : "# Cleanup log";
  writeTextAtomically(file, `${previous}\n\n## ${at.toISOString()}\n\n${lines.map((line) => `- ${line}`).join("\n")}\n`);
}

/** Deletes notes and proposals nobody touched for `maxAgeDays`. */
export function pruneOld(root: string, now: Date, maxAgeDays = 30): { notes: number; proposals: number } {
  const cutoff = now.getTime() - maxAgeDays * DAY_MS;
  const old = (stamp: string) => Date.parse(stamp) < cutoff;
  let notes = 0;
  let proposals = 0;
  for (const note of readNotes(root)) if (old(note.updatedAt)) { if (note.dismissed.length) rememberProposals(root, []); rmSync(notePath(root, note.conversationId), { force: true }); notes += 1; }
  for (const proposal of readAllProposals(root)) if (old(proposal.created)) { deleteProposal(root, proposal.id); proposals += 1; }
  return { notes, proposals };
}
