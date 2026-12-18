import { getConversationOwnership } from "./conversation-ownership.js";
import { projectAdditionalPaths } from "./server/session-scope.js";
import { listHarnessSessions } from "./harnesses.js";
import { listProjects } from "./store.js";
import type { HarnessId } from "./types.js";

/**
 * One search across every project and every conversation in them, for the command bar.
 * A conversation is only ever named here, never opened: the bar hands the identity back
 * to the normal open path.
 */
export interface SearchResult {
  kind: "project" | "conversation";
  projectId: string;
  projectName: string;
  title: string;
  subtitle: string;
  sessionId?: string;
  sessionPath?: string;
  conversationId?: string;
  executionNodeId?: string;
  harnessId?: HarnessId;
  updatedAt?: string;
}

const RESULT_LIMIT = 40;
/** With nothing typed the bar is a shortlist, not a directory listing. */
const IDLE_PROJECTS = 8;
const IDLE_CONVERSATIONS = 16;

/**
 * Characters in order, not necessarily adjacent, so "pyser" finds "Payments service".
 * Adjacent hits and hits at a word boundary score higher, and a shorter haystack breaks
 * ties, so the tightest match rises. Null means the query is simply not in there.
 */
export function fuzzySearchScore(text: string, query: string): number | null {
  if (!query) return 0;
  const haystack = text.toLowerCase();
  let score = 0;
  let index = -1;
  let prior = -2;
  for (const character of query.toLowerCase()) {
    index = haystack.indexOf(character, index + 1);
    if (index < 0) return null;
    score += index === prior + 1 ? 10 : 1;
    if (index === 0 || /[\s·\-_/]/.test(haystack[index - 1])) score += 5;
    prior = index;
  }
  return score - haystack.length / 100;
}

const byNewest = (left: SearchResult, right: SearchResult) => (right.updatedAt || "").localeCompare(left.updatedAt || "");

async function conversationsIn(project: { id: string; name: string; path: string }, named: boolean): Promise<SearchResult[]> {
  const sessions = await listHarnessSessions({
    ...project,
    additionalPaths: await projectAdditionalPaths(project.id),
  } as Parameters<typeof listHarnessSessions>[0], [], [], Infinity, { usage: false });
  return sessions.map((session) => ({
    kind: "conversation" as const,
    projectId: project.id,
    projectName: project.name,
    title: named && session.title.startsWith("[" + session.agentLabel + "] ")
      ? session.title.slice(session.agentLabel.length + 3) : session.title,
    subtitle: `${project.name} · ${session.agentLabel}`,
    sessionId: session.id,
    sessionPath: session.path,
    conversationId: session.conversationId ?? session.id,
    harnessId: session.harnessId,
    updatedAt: session.updatedAt,
  }));
}

/**
 * A conversation is found by its title, or by its project's name and then its title, so "jb login" finds the login
 * conversation in Joint Bob. Matching the title alone ranks a little higher.
 */
function resultScore(result: SearchResult, query: string): number | null {
  const own = fuzzySearchScore(result.title, query);
  if (result.kind !== "conversation") return own;
  const withProject = fuzzySearchScore(`${result.projectName} ${result.title}`, query);
  if (withProject === null) return own;
  return own === null ? withProject - 1 : Math.max(own, withProject - 1);
}

export async function searchWorkspace(query: string, scope?: SearchResult["kind"] | { from: number; until: number }): Promise<SearchResult[]> {
  const projects = await listProjects();
  const projectResults: SearchResult[] = projects.map((project) => ({
    kind: "project" as const,
    projectId: project.id,
    projectName: project.name,
    title: project.name,
    subtitle: project.path,
    updatedAt: project.updatedAt,
  }));
  if (scope === "project") {
    const exact = projectResults.filter(item => item.title.trim().toLowerCase() === query.trim().toLowerCase());
    if (exact.length) return exact;
    return query.trim() ? ranked(projectResults, query.trim()) : projectResults.sort(byNewest);
  }
  // Reading every project's conversations is the point of one bar; a project whose
  // transcripts cannot be read is skipped rather than failing the whole search.
  const conversationResults = (await Promise.all(projects.map(async (project) => {
    try {
      return await conversationsIn(project, scope === "conversation");
    } catch (error) {
      console.warn(`Could not search conversations in ${project.name}`, error);
      return [];
    }
  }))).flat();

  const trimmed = query.trim();
  if (typeof scope === "object") return activeProjects(projectResults, conversationResults, scope, trimmed);
  const candidates = scope === "conversation" ? conversationResults : [...projectResults, ...conversationResults];
  if (scope && trimmed) {
    // Resolve every exact name before applying the Spotlight result cap. Otherwise a duplicate could be hidden.
    const matches = candidates.filter(item => item.title.trim().toLowerCase() === trimmed.toLowerCase());
    if (matches.length) return withExecutionNodes(matches.sort(byNewest));
  }
  if (!trimmed) {
    return withExecutionNodes([
      ...conversationResults.sort(byNewest).slice(0, IDLE_CONVERSATIONS),
      ...(scope ? [] : projectResults.sort(byNewest).slice(0, IDLE_PROJECTS)),
    ]);
  }
  return withExecutionNodes(ranked(candidates, trimmed));
}

function ranked(candidates: SearchResult[], trimmed: string): SearchResult[] {
  return candidates
    .map((result) => ({ result, score: resultScore(result, trimmed) }))
    .filter((entry): entry is { result: SearchResult; score: number } => entry.score !== null)
    // A project outranks a conversation of the same strength: it is the smaller list,
    // and it is what "go to X" usually means.
    .sort((left, right) => right.score - left.score
      || Number(right.result.kind === "project") - Number(left.result.kind === "project")
      || byNewest(left.result, right.result))
    .slice(0, RESULT_LIMIT)
    .map((entry) => entry.result);
}

// Use conversation activity rather than the time a project's metadata was edited.
function activeProjects(projectResults: SearchResult[], conversationResults: SearchResult[], activity: { from: number; until: number }, trimmed: string) {
  const latest = new Map<string, string>();
  for (const item of conversationResults) {
    if (!item.updatedAt) continue;
    const at = Date.parse(item.updatedAt);
    const previous = latest.get(item.projectId);
    if (at >= activity.from && at < activity.until && (!previous || at > Date.parse(previous))) latest.set(item.projectId, item.updatedAt);
  }
  return projectResults.filter(project => latest.has(project.projectId) && resultScore(project, trimmed) !== null)
    .map(project => ({ ...project, updatedAt: latest.get(project.projectId) })).sort(byNewest);
}

/** Only look up owners for displayed hits, so opening one does not have to wait for the project list. */
function withExecutionNodes(results: SearchResult[]): Promise<SearchResult[]> {
  return Promise.all(results.map(async (result) => {
    if (!result.harnessId || !result.sessionId) return result;
    const ownership = await getConversationOwnership(result.harnessId, result.sessionId);
    return { ...result, executionNodeId: ownership?.ownerNodeId };
  }));
}
