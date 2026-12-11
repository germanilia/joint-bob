/**
 * The running list and the review inbox span every project, so every open page asks for every
 * project's conversations whenever a conversation changes anywhere. Each request used to
 * rebuild all of them, once per page and once per list, while only one project had changed.
 *
 * A project's answer is kept here until something is announced for that project, or for all
 * of them, and requests that arrive together share one computation. Callers pass what they
 * read of the state that changes unannounced (see unannouncedRunState), so the age limit is
 * only a backstop for a change nobody thought to announce. At ten seconds, pages asking every
 * fifteen recomputed every project each time; at a minute, an open board and Inbox still rebuilt
 * every project's two lists each minute (50 of 78 rebuilds on the Mac, 2026-11-23, with almost
 * nothing announced), so it is five minutes.
 *
 * This module imports nothing, so anything that announces a change can mark it here.
 */
export const SHARED_LISTING_MAX_AGE_MS = 5 * 60_000;
const MAX_ENTRIES = 2_000;

/**
 * Why a list was marked. `local`: something on this machine changed. `replicated`: another
 * machine sent an event, and every machine it concerns gets that event itself. `notice`: a
 * notice to the pages that names no conversation. Only a local change can mean this machine's
 * transcripts changed, which is what its peers are told (shared-transcripts.ts). On 2026-12-08
 * replicated events marked every project several times a minute on the homeserver, and each
 * mark also told every peer to pull every shared project's transcripts from it.
 */
export type ListingChangeCause = "local" | "replicated" | "notice";

const changeListeners = new Set<(projectId: string | undefined, cause: ListingChangeCause) => void>();
/** Observe existing local changes without adding a remote synchronization mechanism. */
export function onSessionListingChange(listener: (projectId: string | undefined, cause: ListingChangeCause) => void): () => void {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

const projects = new Map<string, number>();
let everywhere = 0;
interface Held { revision: string; startedAt: number; value: Promise<unknown>; settled: boolean; started: boolean }
const held = new Map<string, Held>();

/** Marks one project's conversation list as changed, or every project's when none is named. */
export function sessionListingChanged(projectId?: string, cause: ListingChangeCause = "local"): void {
  if (projectId) projects.set(projectId, (projects.get(projectId) ?? 0) + 1);
  else everywhere += 1;
  for (const listener of changeListeners) listener(projectId, cause);
}

/** Marks each of these projects once, or every project once when `everywhere`: a batch of changes is one change per list. */
export function listingsChanged(projectIds: Iterable<string>, everywhere: boolean, cause: ListingChangeCause = "local"): void {
  if (everywhere) { sessionListingChanged(undefined, cause); return; }
  for (const projectId of new Set(projectIds)) sessionListingChanged(projectId, cause);
}

/**
 * Which projects a conversation belongs to. Most of what changes is one conversation (it
 * started, stopped, or its agents reported progress); marking every project for that threw
 * every kept answer away on almost every request once a few conversations were running.
 */
type ConversationProjects = (engine: string, sessionId: string) => string[];
/** Some changes name a conversation by its logical id alone, with no engine (a title, done, a classification). */
type ConversationIdProjects = (conversationId: string) => string[];
let projectsOfConversation: ConversationProjects | undefined;
let projectsOfConversationId: ConversationIdProjects | undefined;
export function placeConversationsWith(resolver: ConversationProjects | undefined, byConversationId?: ConversationIdProjects): void {
  projectsOfConversation = resolver;
  projectsOfConversationId = byConversationId;
}

function placed<T>(items: Iterable<T>, find: (item: T) => string[] | undefined): Set<string> | undefined {
  const found = new Set<string>();
  for (const item of items) {
    let ids: string[] = [];
    try { ids = find(item) ?? []; } catch { /* treated as not placed */ }
    if (!ids.length) return undefined;
    for (const id of ids) found.add(id);
  }
  return found;
}

/** The projects these conversations belong to, or undefined when one of them cannot be placed. */
export function conversationProjects(conversations: Iterable<{ engine: string; sessionId: string }>): Set<string> | undefined {
  return placed(conversations, ({ engine, sessionId }) => projectsOfConversation?.(engine, sessionId));
}

/** The projects of these logical conversation ids, or undefined when one of them cannot be placed. */
export function conversationIdProjects(conversationIds: Iterable<string>): Set<string> | undefined {
  return placed(conversationIds, (conversationId) => projectsOfConversationId?.(conversationId));
}

/** Marks the conversation lists of the projects these conversations belong to; every project's when one cannot be placed. */
export function conversationsChanged(conversations: Iterable<{ engine: string; sessionId: string }>): void {
  const found = conversationProjects(conversations);
  listingsChanged(found ?? [], !found);
}

function revision(projectId: string): string { return `${everywhere}:${projects.get(projectId) ?? 0}`; }

/**
 * One person's lists: their pins, recents and preferences decide which conversations their lists
 * include, and nobody else's. A visitor's profile from their home node marked every project
 * everywhere instead, and on 2026-12-11 the homeserver received several a minute: each threw
 * away every person's list of every project, about 290 rebuilds a minute with its event loop at 95%.
 * Keys are the user id and the account id the lists are kept under (sharedProjectSessions).
 */
const people = new Map<string, number>();
export function accountListingChanged(...ids: string[]): void {
  for (const id of ids) people.set(id, (people.get(id) ?? 0) + 1);
}
export function accountListingRevision(...ids: string[]): string { return ids.map((id) => people.get(id) ?? 0).join(":"); }
/** A value that changes whenever a project's conversations are marked changed, for answers kept elsewhere. */
export function projectListingRevision(projectId: string): string { return revision(projectId); }

/**
 * The lists that span every project (running, the review inbox, the board) ask for every project's list at once. With
 * nothing kept, right after a restart, the Mac's 44 were built together: each took about 14 s because each waited on
 * all the others (2026-12-09), and the open project's own list (17 s) and conversation opens (6 s) waited behind them.
 * Built a few at a time, the first are ready in about a second and the rest follow, and what a person is looking at
 * now (`onlyInFlight`) never waits in this queue. A build that takes longer than BUILD_SLOT_MS gives its place up, so
 * one that hangs cannot hold every list back.
 */
export const BUILDS_AT_ONCE = 4;
export const BUILD_SLOT_MS = 30_000;
let building = 0;
const waiting: Array<() => void> = [];
function inTurn<T>(compute: () => Promise<T>, started: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = (): void => {
      building += 1;
      started();
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        clearTimeout(slot);
        building -= 1;
        waiting.shift()?.();
      };
      const slot = setTimeout(release, BUILD_SLOT_MS);
      (slot as { unref?: () => void }).unref?.();
      let value: Promise<T>;
      try { value = compute(); } catch (error) { value = Promise.reject(error); }
      value.then(resolve, reject).finally(release);
    };
    if (building < BUILDS_AT_ONCE) run(); else waiting.push(run);
  });
}

/**
 * `compute`'s answer for `key`, shared with every caller until the project is marked changed.
 * A change marked while it is being computed makes the next caller compute again: the answer
 * in flight may have read the old state. `state` is whatever the caller read that the answer
 * depends on and that changes unannounced; a different value also computes again.
 */
export function sharedProjectListing<T>(projectId: string, key: string, compute: () => Promise<T>, state = "", now = Date.now(), onlyInFlight = false, queued = false): Promise<T> {
  const current = `${revision(projectId)}:${state}`;
  const fresh = (entry: Held | undefined): entry is Held => Boolean(entry) && entry!.revision === current && now - entry!.startedAt < SHARED_LISTING_MAX_AGE_MS;
  const existing = held.get(key);
  // `onlyInFlight` is for the open project's own list: a person looks at it right after acting,
  // and much of what it shows changes unannounced. It joins a listing being built now, never
  // takes a finished one, and what it builds is neither kept nor allowed to replace a kept one.
  const place = onlyInFlight ? `${key}\nin flight` : key;
  // The open project's list joins a build that has begun, not one still waiting its turn.
  const inFlight = [existing, held.get(`${key}\nin flight`)].find((entry) => fresh(entry) && !entry.settled && (!onlyInFlight || entry.started));
  const joined = onlyInFlight ? inFlight : fresh(existing) ? existing : inFlight;
  if (joined) {
    // A list that keeps its answer and joins one being built for the open project keeps that one.
    if (!onlyInFlight && joined !== existing) held.set(key, joined);
    use.reused++;
    return joined.value as Promise<T>;
  }
  use.computed++;
  if (held.size >= MAX_ENTRIES) held.clear();
  const entry: Held = { revision: current, startedAt: now, value: Promise.resolve(), settled: false, started: !queued };
  const value = queued ? inTurn(compute, () => { entry.started = true; }) : compute();
  entry.value = value;
  held.set(place, entry);
  // A failed listing is not kept: the next request tries again.
  const drop = (): void => { if (held.get(place) === entry) held.delete(place); };
  value.then(() => { entry.settled = true; if (onlyInFlight) drop(); }, drop);
  return value;
}

export function resetSharedProjectListings(): void { held.clear(); }

const use = { computed: 0, reused: 0 };
/** How many listings were built and how many were answered from a kept one, since this process started. */
export function sharedProjectListingUse(): { computed: number; reused: number } { return { ...use }; }
