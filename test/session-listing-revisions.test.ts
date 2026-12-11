import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { accountListingChanged, accountListingRevision, BUILD_SLOT_MS, BUILDS_AT_ONCE, conversationIdProjects, conversationProjects, conversationsChanged, listingsChanged, onSessionListingChange, placeConversationsWith, resetSharedProjectListings, SHARED_LISTING_MAX_AGE_MS, sessionListingChanged, sharedProjectListing } from "../src/session-listing-revisions.js";

function counter() {
  const computed: string[] = [];
  const list = (projectId: string, viewer = "ilia", now?: number, state = "") => sharedProjectListing(projectId, `${projectId}:${viewer}`, async () => { computed.push(`${projectId}:${viewer}`); return computed.length; }, state, now);
  return { computed, list };
}

test("pages and lists asking for the same project together share one computation", async () => {
  resetSharedProjectListings();
  const { computed, list } = counter();
  // Two open pages, each asking for the running list and the review inbox.
  const answers = await Promise.all([list("a"), list("a"), list("a"), list("a"), list("b")]);
  assert.deepEqual(computed, ["a:ilia", "b:ilia"]);
  assert.deepEqual(answers, [1, 1, 1, 1, 2]);
  await list("a", "someone-else");
  assert.equal(computed.length, 3, "another person's list is their own");
});

test("a change in one project recomputes that project only", async () => {
  resetSharedProjectListings();
  const { computed, list } = counter();
  await Promise.all([list("a"), list("b"), list("c")]);
  sessionListingChanged("b");
  await Promise.all([list("a"), list("b"), list("c")]);
  assert.deepEqual(computed.slice(3), ["b:ilia"]);
  sessionListingChanged();
  await Promise.all([list("a"), list("b"), list("c")]);
  assert.equal(computed.length, 7, "a change that names no project reaches all of them");
});

test("a change to one person's pins or recents recomputes that person's lists only, in every project", async () => {
  resetSharedProjectListings();
  const computed: string[] = [];
  const list = (projectId: string, viewer: string) => sharedProjectListing(projectId, `${projectId}:${viewer}`, async () => { computed.push(`${projectId}:${viewer}`); return 1; }, accountListingRevision(`user-${viewer}`, viewer));
  const everyone = () => Promise.all(["a", "b"].flatMap((projectId) => ["ilia", "visitor"].map((viewer) => list(projectId, viewer))));
  await everyone();
  accountListingChanged("user-visitor", "visitor");
  await everyone();
  assert.deepEqual(computed.slice(4), ["a:visitor", "b:visitor"]);
});

test("an answer in flight when the project changes is not kept as current", async () => {
  resetSharedProjectListings();
  const release = Promise.withResolvers<string>();
  let computations = 0;
  const list = () => sharedProjectListing("a", "a", () => { computations += 1; return computations === 1 ? release.promise : Promise.resolve("after the change"); });
  const first = list();
  sessionListingChanged("a");
  const second = list();
  release.resolve("before the change");
  assert.equal(await first, "before the change", "the request already waiting gets what it asked for and is told to ask again");
  assert.equal(await second, "after the change");
  assert.equal(await list(), "after the change");
  assert.equal(computations, 2);
});

test("an unannounced change is seen within five minutes, or at once when the caller read it, and a failure is not kept", async () => {
  resetSharedProjectListings();
  const { computed, list } = counter();
  const start = Date.now(), age = SHARED_LISTING_MAX_AGE_MS;
  assert.equal(age, 5 * 60_000);
  await list("a", "ilia", start);
  await list("a", "ilia", start + age - 1_000);
  assert.equal(computed.length, 1, "an open board and Inbox reuse every project's answer until it changes");
  await list("a", "ilia", start + age);
  assert.equal(computed.length, 2);
  // What the caller read just now differs from what the kept answer was computed against.
  await list("a", "ilia", start + age + 1, "a terminal session started");
  await list("a", "ilia", start + age + 2, "a terminal session started");
  assert.equal(computed.length, 3, "state that changed without an announcement computes again at once");

  let attempts = 0;
  const failing = () => sharedProjectListing("z", "z", async () => { attempts += 1; if (attempts === 1) throw new Error("disk went away"); return "ok"; });
  await assert.rejects(failing(), /disk went away/);
  assert.equal(await failing(), "ok");
});

// With a few conversations running, something starts, stops or reports progress every few
// seconds. Marking every project for it threw every kept answer away on almost every request.
test("a change to one conversation recomputes only the project it belongs to", async (t) => {
  resetSharedProjectListings();
  placeConversationsWith((engine, sessionId) => engine === "pi" && sessionId === "in-b" ? ["b"] : engine === "claude" && sessionId === "in-a-and-c" ? ["a", "c"] : []);
  t.after(() => placeConversationsWith(undefined));
  const { computed, list } = counter();
  await Promise.all([list("a"), list("b"), list("c")]);

  conversationsChanged([{ engine: "pi", sessionId: "in-b" }]);
  await Promise.all([list("a"), list("b"), list("c")]);
  assert.deepEqual(computed.slice(3), ["b:ilia"]);
  conversationsChanged([{ engine: "claude", sessionId: "in-a-and-c" }]);
  await Promise.all([list("a"), list("b"), list("c")]);
  assert.deepEqual(computed.slice(4).sort(), ["a:ilia", "c:ilia"]);

  assert.equal(conversationProjects([{ engine: "pi", sessionId: "in-b" }, { engine: "pi", sessionId: "unknown" }]), undefined);
  conversationsChanged([{ engine: "pi", sessionId: "unknown" }]);
  await Promise.all([list("a"), list("b"), list("c")]);
  assert.equal(computed.length, 9, "a conversation that cannot be placed reaches every project, as before");
  conversationsChanged([]);
  await Promise.all([list("a"), list("b"), list("c")]);
  assert.equal(computed.length, 9, "nothing changed, nothing recomputed");
});

test("a conversation named by its logical id alone is placed in its projects", (t) => {
  placeConversationsWith(() => [], (conversationId) => conversationId === "conv-b" ? ["b"] : []);
  t.after(() => placeConversationsWith(undefined));
  assert.deepEqual([...conversationIdProjects(["conv-b"]) ?? []], ["b"]);
  assert.equal(conversationIdProjects(["conv-b", "unknown"]), undefined, "one that cannot be placed makes the answer every project");
  placeConversationsWith(() => []);
  assert.equal(conversationIdProjects(["conv-b"]), undefined, "no resolver places nothing");
});

test("a batch of changes marks each list once, and listeners hear why", async (t) => {
  resetSharedProjectListings();
  const heard: Array<[string | undefined, string]> = [];
  t.after(onSessionListingChange((projectId, cause) => heard.push([projectId, cause])));
  const { computed, list } = counter();
  await Promise.all([list("a"), list("b"), list("c")]);

  listingsChanged(["a", "b", "a", "a"], false, "replicated");
  assert.deepEqual(heard, [["a", "replicated"], ["b", "replicated"]]);
  await Promise.all([list("a"), list("b"), list("c")]);
  assert.deepEqual(computed.slice(3).sort(), ["a:ilia", "b:ilia"]);

  heard.length = 0;
  listingsChanged(["a"], true, "notice");
  assert.deepEqual(heard, [[undefined, "notice"]], "every project once, not each project as well");
  sessionListingChanged("c");
  assert.deepEqual(heard.at(-1), ["c", "local"], "a change is local unless said otherwise");
});

test("lists that span every project are built a few at a time, and the open project's list does not wait behind them", async () => {
  resetSharedProjectListings();
  let running = 0, most = 0;
  const releases = new Map<string, () => void>();
  const build = (projectId: string) => sharedProjectListing(projectId, projectId, () => {
    running += 1; most = Math.max(most, running);
    return new Promise<string>((resolve) => releases.set(projectId, () => { running -= 1; resolve(projectId); }));
  }, "", Date.now(), false, true);
  // A restart: the running list asks for every project at once, with nothing kept.
  const projects = Array.from({ length: 12 }, (_, index) => `p${index}`);
  const all = Promise.all(projects.map(build));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(running, BUILDS_AT_ONCE, "only a few are built together");
  // The person opens the last project: its own list is built now, not after the eleven before it.
  let ownComputed = false;
  const own = await sharedProjectListing("p11", "p11", async () => { ownComputed = true; return "own"; }, "", Date.now(), true);
  assert.equal(own, "own");
  assert.ok(ownComputed, "the open project's list did not join the build still waiting its turn");
  // Each finished build lets the next one start, until all are done.
  while (releases.size < projects.length || [...releases.keys()].some((id) => releases.get(id))) {
    const next = [...releases.entries()].find(([, release]) => release);
    if (!next) { await new Promise((resolve) => setImmediate(resolve)); continue; }
    releases.set(next[0], undefined as unknown as () => void);
    next[1]();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(await all, projects);
  assert.equal(most, BUILDS_AT_ONCE);
  // Once begun, a build is joined by the open project's list as before.
  sessionListingChanged("p0");
  const release = Promise.withResolvers<string>();
  const spanning = sharedProjectListing("p0", "p0", () => release.promise, "", Date.now(), false, true);
  let joinedComputed = false;
  const joined = sharedProjectListing("p0", "p0", async () => { joinedComputed = true; return "separate"; }, "", Date.now(), true);
  release.resolve("shared");
  assert.deepEqual(await Promise.all([spanning, joined]), ["shared", "shared"]);
  assert.equal(joinedComputed, false);
});

test("a list build that hangs gives its place in the queue up", async () => {
  resetSharedProjectListings();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const hung = Array.from({ length: BUILDS_AT_ONCE }, (_, index) => sharedProjectListing(`hung${index}`, `hung${index}`, () => new Promise<string>(() => {}), "", Date.now(), false, true));
    void hung;
    let started = false;
    const next = sharedProjectListing("next", "next", async () => { started = true; return "next"; }, "", Date.now(), false, true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(started, false, "every place is taken");
    mock.timers.tick(BUILD_SLOT_MS);
    assert.equal(await next, "next");
    assert.ok(started);
  } finally {
    mock.timers.reset();
  }
});
