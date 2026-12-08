// A project need not be a Git repository, the machine that holds it can be away, and a conversation
// can have too many pending paths to sort. The Git tab and the Git dialog say so in place: each refusal used to be an error toast and
// an error report, and the tab asks again every time the running list refreshes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

type Read = { route: string; options?: { quietStatuses?: number[] } };
type Refusal = { status: number; message: string };

/** Fails the way public/app/api.js does: the server's own words are the cause. */
function refuse({ status, message }: Refusal): never {
  throw Object.assign(new Error(`Could not complete GET: ${message}`, { cause: new Error(message) }), { status });
}

function element(): any {
  const node: any = { textContent: "", className: "", hidden: false, dataset: {}, children: [], classList: { toggle() {} } };
  node.append = (...items: unknown[]) => node.children.push(...items);
  node.replaceChildren = () => { node.children = []; };
  node.setAttribute = node.addEventListener = () => {};
  return node;
}

async function moduleSource(file: string): Promise<string> {
  return (await readFile(file, "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
}

async function openTab(answers: Record<string, unknown>, refusals: Record<string, Refusal>) {
  const reads: Read[] = [];
  const nodes = new Map<string, any>();
  const getElementById = (id: string) => nodes.get(id) ?? nodes.set(id, element()).get(id);
  const tab = runInNewContext(`${await moduleSource("public/app/details-git.js")}\n({ refreshDetailsGit, setGitSubtab })`, {
    document: { getElementById, querySelectorAll: () => [], createElement: element, createDocumentFragment: element },
    state: { activeConversationProjectId: "p1", activeProjectId: "p1", activeSessionId: "s1", activeConversationId: "c1" },
    activeChatSession: () => ({ conversationId: "c1" }), toast: () => {}, projectGitUrl: (_context: unknown, route: string) => route,
    api: async (route: string, options?: Read["options"]) => {
      reads.push({ route, options });
      if (refusals[route]) refuse(refusals[route]);
      return answers[route] ?? {};
    },
  });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const quiet = (route: string) => Array.from(reads.find((read) => read.route === route)?.options?.quietStatuses ?? []);
  return { ...tab, reads, quiet, settled, shown: (id: string) => getElementById(id).textContent };
}

test("the Git tab says a project is not a Git repository, without an error report", async () => {
  const refusal = { status: 400, message: "Project is not a Git repository" };
  const tab = await openTab({}, { status: refusal, history: refusal });
  await tab.refreshDetailsGit();
  assert.equal(tab.shown("detailsGitStatus"), "Project is not a Git repository");
  assert.deepEqual(tab.quiet("status"), [400, 503]);
  assert.deepEqual(tab.reads.map((read: Read) => read.route), ["status"], "nothing else is asked of a project without Git");
  tab.setGitSubtab("history");
  await tab.settled();
  assert.deepEqual(tab.quiet("history"), [400, 503]);
});

test("the Git tab says the project's machine did not answer, without an error report, and shows the changes once it does", async () => {
  const refusals: Record<string, Refusal> = { status: { status: 503, message: "The machine that holds this project did not answer" } };
  const tab = await openTab({ status: { clean: true, staged: [], unstaged: [], untracked: [] } }, refusals);
  await tab.refreshDetailsGit();
  assert.equal(tab.shown("detailsGitStatus"), "The machine that holds this project did not answer");
  assert.ok(tab.quiet("status").includes(503));
  assert.deepEqual(tab.reads.map((read: Read) => read.route), ["status"], "nothing else is asked of a machine that is away");
  delete refusals.status;
  await tab.refreshDetailsGit();
  await tab.settled();
  assert.equal(tab.shown("detailsGitStatus"), "Clean");
});

test("the Git tab shows every change when there are too many paths to sort, without an error report", async () => {
  const tab = await openTab({ status: { clean: true, staged: [], unstaged: [], untracked: [] } }, { scope: { status: 413, message: "Too many pending paths to identify safely" } });
  await tab.refreshDetailsGit();
  await tab.settled();
  assert.deepEqual(tab.quiet("scope"), [413, 502, 503, 504]);
  assert.equal(tab.shown("detailsGitStatus"), "Clean");
});

test("the Git tab shows every change when the machine goes away while it sorts them, without an error report", async () => {
  const tab = await openTab({ status: { clean: true, staged: [], unstaged: [], untracked: [] } }, { scope: { status: 503, message: "The machine that holds this project did not answer" } });
  await tab.refreshDetailsGit();
  await tab.settled();
  assert.ok(tab.quiet("scope").includes(503));
  assert.equal(tab.shown("detailsGitStatus"), "Clean");
});

test("the Git tab shows every change when the model that sorts them is rate-limited, without an error report", async () => {
  const tab = await openTab({ status: { clean: true, staged: [], unstaged: [], untracked: [] } }, { scope: { status: 502, message: "429 rate_limit_error" } });
  await tab.refreshDetailsGit();
  await tab.settled();
  assert.ok(tab.quiet("scope").includes(502));
  assert.equal(tab.shown("detailsGitStatus"), "Clean");
});

test("the Git dialog says the same refusals in its status line only", async () => {
  const source = await readFile("public/app/git-review.js", "utf8");
  const loaders = ["loadChanges", "ensureStatus", "loadHistory", "loadConversationScope"].map((name) => source.match(new RegExp(`^async function ${name}\\([\\s\\S]*?^}`, "m"))![0]).join("\n");
  const reads: Read[] = [];
  const toasts: string[] = [];
  const elements = { gitReviewDialog: { open: true }, gitReviewBranch: element(), gitReviewList: element() };
  let status = "";
  let refusal: Refusal = { status: 400, message: "Project is not a Git repository" };
  const dialog = runInNewContext(`${source.match(/^const (?:SAID_IN_PLACE|SCOPE_SAID_IN_PLACE) = .*$/gm)!.join("\n")}\n${loaders}\n({ loadChanges, ensureStatus, loadHistory, loadConversationScope })`, {
    git: { viewRequest: 1, scopeRequest: 0, ready: true, status: null, scopePaths: null, conversationId: "c1" }, elements,
    gitApiUrl: (route: string) => route, setStatus: (message: string) => { status = message; }, showLoading: () => {},
    toast: { error: (message: string) => toasts.push(message) },
    api: async (route: string, options?: Read["options"]) => { reads.push({ route, options }); refuse(refusal); },
  });
  for (const expected of [refusal, { status: 503, message: "The machine that holds this project did not answer" }]) {
    refusal = expected;
    for (const load of ["loadChanges", "loadHistory"]) {
      await dialog[load]();
      assert.equal(status, expected.message, load);
      assert.deepEqual(Array.from(reads.pop()!.options!.quietStatuses!), [400, 503], load);
    }
  }
  refusal = { status: 400, message: "Project is not a Git repository" };
  await assert.rejects(dialog.ensureStatus(), /not a Git repository/);
  assert.deepEqual(Array.from(reads.pop()!.options!.quietStatuses!), [400, 503]);
  const rateLimited = `429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account's rate limit. Please try again later."}}`;
  for (const expected of [{ status: 413, message: "Too many pending paths to identify safely" }, { status: 503, message: "The machine that holds this project did not answer" }, { status: 502, message: rateLimited }, { status: 504, message: "Review timed out after five minutes without model progress" }]) {
    refusal = expected;
    await dialog.loadConversationScope();
    assert.equal(status, `Could not identify conversation files: ${expected.message}`);
    assert.deepEqual(Array.from(reads.pop()!.options!.quietStatuses!), [413, 502, 503, 504]);
  }
  assert.deepEqual(toasts, []);
  refusal = { status: 500, message: "git command failed" };
  await dialog.loadChanges();
  assert.deepEqual(toasts, ["Could not complete GET: git command failed"], "any other failure still reports");
});
