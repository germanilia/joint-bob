// Activity panel browser suite: tool calls leave the main thread for a collapsible
// sidebar, the thread keeps one marker per turn, and the sidebar shows a running
// summary the conversation's node keeps after each message, statistics of the steps and
// skills, and the skills the summary writer suggests. The summary writer and Claude are
// stand-ins, so the test drives the real server, socket and rendering.
//
// Run with `npm run test:file -- test/ui/ui-activity-panel.test.ts`.
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { type Browser, type BrowserContext, type Page } from "playwright-core";
import { launchChrome } from "./launch-chrome.js";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode } from "../dev-nodes.js";
import { claudeProjectDir } from "../../src/session-paths.js";

const PROJECT_NAME = "Infra Scripts";
const CONVERSATION_TITLE = "Certificate rotation";
const CONVERSATION_ID = "7b1d2e3f-4051-4b6c-9d7e-8f9a0b1c2d3e";
const LIVE_TITLE = "Database migration";
const LIVE_ID = "8c2e3f40-5162-4c7d-8e9f-0a1b2c3d4e5f";

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: ChildProcess;
let browser: Browser;
let context: BrowserContext;
let page: Page;
const consoleErrors: string[] = [];
const failedResponses: string[] = [];
let calls: string;

/** Every summary the stand-in writer was asked for, oldest first. */
async function summaryCalls(): Promise<Array<{ material: string; instructions: string; run: { harnessId: string; source: string } }>> {
  return (await readFile(calls, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** A stand-in Claude Code: streams one answer and appends the turn to the transcript, as the real one does. */
async function installFakeClaude(transcripts: string): Promise<string> {
  const fake = path.join(root, "fake-claude.mjs");
  await writeFile(fake, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
if (process.argv[2] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
let input = "";
await new Promise((resolve) => process.stdin.on("data", (chunk) => { input += chunk; }).on("end", resolve));
const args = process.argv.slice(2);
const supplied = args.indexOf("--session-id");
const sessionId = supplied >= 0 ? args[supplied + 1] : args[args.indexOf("--resume") + 1];
let prompt = input.trim() || "a request";
for (const line of input.split("\\n")) {
  try {
    const content = JSON.parse(line).message?.content;
    const text = typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");
    if (text.trim()) prompt = text.trim();
  } catch {}
}
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: sessionId }));
const answer = prompt.includes("Create a reusable skill draft")
  ? JSON.stringify({ name: "cert-renewal", description: "Use when rotating staging certificates.", instructions: "Check expiration. Renew staging first. Verify the new certificate before deploying." })
  : "Row counts match on every table.";
for (const chunk of answer.match(/.{1,8}/g)) {
  console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: chunk } } }));
  await new Promise((resolve) => setTimeout(resolve, 150));
}
const stamp = new Date().toISOString();
appendFileSync(${JSON.stringify(transcripts)} + "/" + sessionId + ".jsonl", [
  { type: "user", uuid: sessionId + "-p-" + Date.now(), timestamp: stamp, message: { role: "user", content: [{ type: "text", text: prompt }] } },
  { type: "assistant", uuid: sessionId + "-a-" + Date.now(), timestamp: stamp, message: { role: "assistant", content: [{ type: "text", text: answer }] } },
].map((record) => JSON.stringify(record)).join("\\n") + "\\n");
console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: answer }] } }));
console.log(JSON.stringify({ type: "result", is_error: false }));
`);
  await chmod(fake, 0o755);
  return fake;
}

async function writeTranscript(): Promise<void> {
  const project = projectNamed(node, PROJECT_NAME);
  const directory = claudeProjectDir(project.path, path.join(environment.home, ".claude", "projects"));
  const now = Date.now();
  const liveAt = (seconds: number) => new Date(now - 86_400_000 + seconds * 1_000).toISOString();
  await writeFile(path.join(directory, `${LIVE_ID}.jsonl`), `${[
    { type: "ai-title", aiTitle: LIVE_TITLE, cwd: project.path, timestamp: liveAt(0) },
    { type: "user", uuid: `${LIVE_ID}-0`, cwd: project.path, timestamp: liveAt(0), message: { role: "user", content: [{ type: "text", text: "Run the database migration" }] } },
    { type: "assistant", uuid: `${LIVE_ID}-1`, cwd: project.path, timestamp: liveAt(0), message: { role: "assistant", content: [{ type: "text", text: "Migration 42 is running." }] } },
  ].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  const transcript = path.join(directory, `${CONVERSATION_ID}.jsonl`);
  const at = (index: number) => new Date(now - 2 * 86_400_000 + index * 2_000).toISOString();
  const record = (role: "user" | "assistant", index: number, content: unknown[]) => ({ type: role, uuid: `${CONVERSATION_ID}-${index}`, cwd: project.path, timestamp: at(index), message: { role, content } });
  const records = [
    { type: "ai-title", aiTitle: CONVERSATION_TITLE, cwd: project.path, timestamp: at(0) },
    record("user", 0, [{ type: "text", text: "Rotate the staging certificates" }]),
    record("assistant", 1, [{ type: "text", text: "Checking the certificates first." }, { type: "tool_use", id: "t0", name: "Skill", input: { skill: "cert-tools" } }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls certs" } }]),
    record("user", 2, [{ type: "tool_result", tool_use_id: "t0", content: "Launching skill: cert-tools" }, { type: "tool_result", tool_use_id: "t1", content: "staging.pem\nproduction.pem" }]),
    record("assistant", 3, [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "certs/staging.pem" } }]),
    record("user", 4, [{ type: "tool_result", tool_use_id: "t2", content: "-----BEGIN CERTIFICATE-----" }]),
    record("assistant", 5, [{ type: "text", text: "Rotated staging.pem." }]),
  ];
  await writeFile(transcript, `${records.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-activity-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  await writeTranscript();
  calls = path.join(root, "digest-calls.jsonl");
  const generator = path.join(root, "digest-generator.mjs");
  // A writer that ignores the format rules (a heading, a long code block) proves the panel still never scrolls sideways.
  // It also proposes a rule from a repeated problem.
  await writeFile(generator, `import { appendFile } from "node:fs/promises";
export default async (input) => {
  await appendFile(${JSON.stringify(calls)}, JSON.stringify(input) + "\\n");
  const asked = /User: (.*)/.exec(input.material)?.[1] ?? "the work";
  return "**Goal** — " + asked + "\\n\\n## Done so far\\n- Rotated staging.pem\\n\\n\\\`\\\`\\\`json\\n{\\"apartment\\":\\"" + "x".repeat(400) + "\\"}\\n\\\`\\\`\\\`\\n@@knowledge\\nproblem certs — renewal was done by hand again\\nrule certs — Renew staging certificates with the renew script, not by hand — two conversations repeated the steps";
};
`);
  server = await startDevNode(environment, node, { JOINT_BOB_DIGEST_GENERATOR: generator });
  const project = projectNamed(node, PROJECT_NAME);
  const fake = await installFakeClaude(claudeProjectDir(project.path, path.join(environment.home, ".claude", "projects")));
  const admin = await signIn(environment, node);
  const current = (await api<{ pi: { executable: string; configPath: string; sessionPath: string }; claude: { configPath: string; sessionPath: string } }>(node, admin, "GET", "/settings")).body;
  const configured = await api(node, admin, "PUT", "/settings", {
    pi: { executable: current.pi.executable, configPath: current.pi.configPath, sessionPath: current.pi.sessionPath },
    claude: { executable: fake, configPath: current.claude.configPath, sessionPath: current.claude.sessionPath },
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.body));
  const learning = await api(node, admin, "PUT", "/learning/settings", { contributes: true });
  assert.equal(learning.status, 200, JSON.stringify(learning.body));
  const listing = await api<{ sessions: Array<{ id: string; title: string }> }>(node, admin, "GET", `/projects/${project.id}/sessions`);
  assert.equal(listing.status, 200, JSON.stringify(listing.body));
  assert.ok(listing.body.sessions.some(session => session.id === CONVERSATION_ID),
    `Activity fixture missing from the conversation list: ${JSON.stringify(listing.body.sessions.map(({ id, title }) => ({ id, title })))}`);


  browser = await launchChrome({ headless: process.env.HEADED !== "1", env: { ...process.env, HOME: environment.home } });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  // This suite exercises the workspace, not Bob's default landing page.
  await context.addInitScript(() => localStorage.setItem("joint-bob-start-view", "last"));
  page = await context.newPage();
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("pageerror", (error) => consoleErrors.push(error.stack || error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
}, { timeout: 120_000 });

after(async () => {
  if (browser) await browser.close();
  if (server) await stopDevNode(server);
  if (root) await rm(root, { recursive: true, force: true });
});

async function waitFrames(): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function loginActivityFixture(target: Page): Promise<void> {
  await target.goto(node.url, { waitUntil: "domcontentloaded" });
  await target.locator("#loginDialog[open]").waitFor({ timeout: 20_000 });
  await target.getByTestId("login-username-input").fill(environment.username);
  await target.getByTestId("login-password-input").fill(environment.password);
  const signedIn = target.waitForResponse(response => response.url().endsWith("/api/auth/login") && response.request().method() === "POST");
  await target.getByTestId("login-submit-button").click();
  assert.equal((await signedIn).status(), 200);
  await target.locator("#loginDialog").waitFor({ state: "hidden" });
}
async function openActivityFixture(target: Page): Promise<void> {
  await target.locator(".project-card", { hasText: PROJECT_NAME }).first().waitFor({ state: "attached" });
  await target.waitForFunction(() => !document.body.classList.contains("booting"));
  await target.evaluate(async (projectId) => {
    const { selectProject } = await import("/app/project-selection.js" as string);
    await selectProject(projectId);
  }, projectNamed(node, PROJECT_NAME).id);
  await target.locator(".session-card", { hasText: CONVERSATION_TITLE }).first().click();
}

async function suppressSummaryRefresh(target: Page): Promise<() => void> {
  let suppress = true;
  const socketPath = /\/ws\?/;
  await target.routeWebSocket(socketPath, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (!suppress || typeof message !== "string" || JSON.parse(message).type !== "refreshDigest") server.send(message);
    });
  });
  return () => { suppress = false; };
}

test("activity panel width is draggable and survives browser reopen", async () => {
  const undoRouting = await suppressSummaryRefresh(page);
  await loginActivityFixture(page);
  await openActivityFixture(page);
  const panel = page.getByTestId("activity-panel");
  // The panel starts collapsed below 1920 px.
  await page.getByTestId("chat-activity-toggle").click();
  await panel.waitFor({ state: "visible" });
  const handle = page.getByTestId("activity-panel-resize");
  await handle.waitFor({ state: "visible", timeout: 3000 });
  const original = (await panel.boundingBox())!;
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 100);
  const hover = await handle.evaluate((element) => {
    const mark = getComputedStyle(element, "::after");
    return { track: getComputedStyle(element).backgroundColor, height: parseFloat(mark.height), mark: mark.backgroundColor };
  });
  assert.equal(hover.track, "rgba(0, 0, 0, 0)", "hover does not fill the resize track");
  assert.ok(hover.height > 0 && hover.height < grip.height, "the hovered grip stays compact");
  assert.notEqual(hover.mark, hover.track, "the grip remains visible on hover");
  await page.mouse.down();
  await page.mouse.move(grip.x - 100, grip.y + 100, { steps: 8 });
  await page.mouse.up();
  const wider = (await panel.boundingBox())!.width;
  assert.ok(wider > original.width + 90);
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  const savedWidth = (await panel.boundingBox())!.width;
  assert.ok(savedWidth < wider, "right arrow narrows the right-hand panel");
  const storage = await context.storageState();
  const reopened = await browser.newContext({ storageState: storage, viewport: page.viewportSize()! });
  await reopened.addInitScript(() => localStorage.setItem("joint-bob-start-view", "last"));
  try {
    const fresh = await reopened.newPage();
    await suppressSummaryRefresh(fresh);
    await fresh.goto(node.url, { waitUntil: "domcontentloaded" });
    await openActivityFixture(fresh);
    // A reopened page starts with the details collapsed below 1920 px; their button in the header shows them.
    await fresh.locator("body.view-chat").waitFor();
    await fresh.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await fresh.getByTestId("chat-activity-toggle").click();
    await fresh.getByTestId("activity-panel").waitFor({ state: "visible" });
    assert.ok(Math.abs((await fresh.getByTestId("activity-panel").boundingBox())!.width - savedWidth) < 2);
    await fresh.setViewportSize({ width: 390, height: 844 });
    assert.equal(await fresh.getByTestId("activity-panel-resize").isVisible(), false);
  } finally {
    await reopened.close();
    await page.evaluate(() => localStorage.removeItem("joint-bob-activity-width"));
    await context.clearCookies();
    undoRouting();
  }
});

test("tool calls live in the activity panel, the thread keeps a marker, and the summary shows", async () => {
  await loginActivityFixture(page);
  await openActivityFixture(page);
  await page.locator("#messages").getByText("Rotated staging.pem.").waitFor({ timeout: 20_000 });
  await waitFrames();

  // The thread: the prompt, one line counting the turn's steps, then what the agent said. No tool bubbles.
  assert.equal(await page.locator("#messages .tool-output").count(), 0, "no tool bubble stays in the thread");
  const marker = page.locator("#messages").getByTestId("activity-marker");
  assert.equal(await marker.count(), 1, "one marker per turn, not one per run of steps");
  assert.match(await marker.innerText(), /Show the work · 3 steps/);
  const order = await page.locator("#messages").evaluate((box) => [...box.querySelectorAll(".message.user, .message.assistant, [data-testid='activity-marker']")]
    .map((node) => node.matches(".message.user") ? "prompt" : node.textContent?.includes("Checking") ? "intro" : node.textContent?.includes("Rotated") ? "answer" : "marker"));
  assert.deepEqual(order, ["prompt", "marker", "intro", "answer"], "the marker sits under the prompt that started the turn");
  // Only the turn's newest answer carries the model line; the earlier one keeps copy in its own row.
  assert.equal(await page.locator("#messages").getByTestId("assistant-attribution").count(), 1);
  const intro = page.locator("#messages .message.assistant", { hasText: "Checking" });
  assert.equal(await intro.evaluate((element) => element.classList.contains("quiet-answer")), true);
  assert.equal(await intro.locator(".message-meta").getByTestId("message-copy-button").count(), 1);
  // The skills the turn loaded sit beside its model line.
  const skillsChip = page.locator("#messages").getByTestId("message-skills");
  assert.equal(await skillsChip.count(), 1);
  assert.match(await skillsChip.innerText(), /skill\s*cert-tools/);
  assert.equal(await skillsChip.evaluate((chip) => chip.previousElementSibling?.getAttribute("data-testid")), "assistant-attribution");

  // The panel starts collapsed below 1920 px; opened on a wide window it sits beside the thread, not over it.
  // Landing on an idle conversation that has no summary spends no model call; the next answer writes one.
  await page.getByTestId("activity-summary-text").getByText("The summary is written after the agent's next answer.").waitFor({ state: "attached", timeout: 15_000 });
  assert.equal((await summaryCalls()).length, 0, "no summary is written just because the conversation opened");
  assert.equal(await page.getByTestId("activity-summary-model").textContent(), "Writer: automatic");
  await page.getByTestId("activity-summary-refresh").filter({ hasText: "Write summary" }).waitFor({ state: "attached" });
  const panel = page.getByTestId("activity-panel");
  await page.getByTestId("chat-activity-toggle").click();
  await panel.waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("chat-activity-toggle").getAttribute("aria-expanded"), "true");
  assert.equal(await panel.locator(".tool-output").count(), 3);
  assert.equal(await panel.locator(".activity-group-prompt").textContent(), "Rotate the staging certificates", "a group is headed by its turn's prompt");
  // Steps are visible first; the summary, statistics and rule suggestions also start open.
  assert.equal(await page.getByTestId("activity-list").isVisible(), true, "steps are expanded by default");
  assert.equal(await page.getByTestId("activity-steps-toggle").getAttribute("aria-expanded"), "true");
  assert.equal(await page.getByTestId("activity-steps-count").innerText(), "3");
  for (const section of ["activity-summary", "activity-stats", "activity-rules"]) assert.equal(await page.getByTestId(section).evaluate((details: HTMLDetailsElement) => details.open), true, `${section} is open`);
  // Statistics count the steps, their tools and the skills loaded.
  const stats = page.getByTestId("activity-stats-body");
  assert.equal(await page.getByTestId("activity-stats-status").innerText(), "3 steps · 1 skill");
  assert.deepEqual(await stats.locator(".activity-stat").evaluateAll((boxes) => boxes.map((box) => box.textContent)), ["1turn", "3steps", "0failed", "10sagent time"]);
  assert.deepEqual(await page.getByTestId("activity-stats-tools").getByTestId("activity-usage-row").evaluateAll((rows) => rows.map((row) => row.querySelector(".activity-usage-name")?.textContent + " " + row.querySelector(".activity-usage-count")?.textContent)), ["Bash 1", "Read 1", "Skill 1"]);
  assert.deepEqual(await page.getByTestId("activity-stats-skills").getByTestId("activity-usage-row").evaluateAll((rows) => rows.map((row) => row.querySelector(".activity-usage-name")?.textContent)), ["cert-tools"]);
  assert.equal(await page.getByTestId("activity-rules-body").innerText(), "Project knowledge");
  // Steps can still collapse and reopen.
  await page.getByTestId("activity-steps-toggle").click();
  assert.equal(await page.getByTestId("activity-list").isVisible(), false);
  await page.getByTestId("activity-steps-toggle").click();
  await page.getByTestId("activity-list").waitFor();
  assert.equal(await page.getByTestId("activity-steps-toggle").getAttribute("aria-expanded"), "true");
  const [messagesBox, panelBox] = await Promise.all([page.locator("#messages").boundingBox(), panel.boundingBox()]);
  assert.ok(messagesBox && panelBox && messagesBox.x + messagesBox.width <= panelBox.x + 1, `thread (${JSON.stringify(messagesBox)}) ends where the panel (${JSON.stringify(panelBox)}) begins`);
  assert.ok(panelBox.width >= 280, `panel is readable (${panelBox.width}px)`);

  await page.getByTestId("activity-summary-text").locator("strong", { hasText: "Goal" }).waitFor({ timeout: 15_000 });
  const [firstCall] = await summaryCalls();
  assert.equal(firstCall.material, "User: Rotate the staging certificates\n\nAssistant: Checking the certificates first.\n\nAssistant: Rotated staging.pem.", "the writer reads what was said, not the tool output");
  assert.deepEqual([firstCall.run.harnessId, firstCall.run.source], ["claude", "conversation"], "automatic without a routing classifier uses the conversation's agent");
  assert.equal(await page.getByTestId("activity-summary-refresh").innerText(), "Update summary");
  assert.match(await page.getByTestId("activity-summary-text").innerText(), /Rotate the staging certificates/);
  assert.match(await page.getByTestId("activity-summary-status").innerText(), /1 turn/);
  // Headings and long code wrap inside the panel: nothing scrolls sideways.
  // The writer installs the rule in its topic and Activity links to the index.
  const browse = page.getByTestId("activity-project-knowledge");
  await browse.waitFor();
  assert.equal(await page.getByTestId("activity-learned-rule").count(), 0);
  assert.equal(await page.getByTestId("activity-rules-status").innerText(), "", "nothing waits for a person");
  const projectPath = projectNamed(node, PROJECT_NAME).path;
  const knowledgeFile = path.join(projectPath, ".agents/knowledge/certs.md");
  assert.match(await readFile(knowledgeFile, "utf8"), /Renew staging certificates with the renew script, not by hand/);
  assert.match(await readFile(path.join(projectPath, ".agents/knowledge/INDEX.md"), "utf8"), /\[certs\]\(certs\.md\)/);
  assert.match(await readFile(path.join(projectPath, "AGENTS.md"), "utf8"), /\.agents\/knowledge\/INDEX\.md/);

  await browse.click();
  const knowledge = page.getByTestId("organize-rules-dialog");
  await knowledge.getByRole("button", { name: "certs", exact: true }).click();
  const rule = knowledge.locator("article");
  assert.match(await rule.innerText(), /Renew staging certificates with the renew script, not by hand[\s\S]*two conversations repeated the steps/i);
  await rule.getByRole("button", { name: "Remove rule" }).click();
  await knowledge.getByText("Rule removed.", { exact: true }).waitFor();
  await knowledge.getByRole("button", { name: "Close", exact: true }).click();
  await assert.rejects(readFile(knowledgeFile), { code: "ENOENT" });
  assert.match(await readFile(path.join(projectPath, ".agents/knowledge/removed-rules.json"), "utf8"), /renew staging certificates with the renew script, not by hand/);
  // Statistics and rule suggestions collapse to their headers like the summary.
  await page.getByTestId("activity-stats-toggle").click();
  assert.equal(await stats.isVisible(), false);
  await page.getByTestId("activity-stats-toggle").click();
  await stats.waitFor();
  await page.getByTestId("activity-rules-toggle").click();
  assert.equal(await page.getByTestId("activity-rules-body").isVisible(), false);
  await page.getByTestId("activity-rules-toggle").click();
  await page.getByTestId("activity-rules-body").waitFor();
  // The panel scrolls as one column: no section sits in a scroll box of its own, so scrolling down
  // to the statistics shows all of them, none cut by a box's edge or hidden under a header.
  const body = page.getByTestId("activity-body");
  const overviewScroll = await page.getByTestId("activity-overview").evaluate((box) => [box.scrollHeight, box.clientHeight]);
  assert.ok(overviewScroll[0] <= overviewScroll[1] + 1, `the overview is not a scroll box of its own (${overviewScroll})`);
  await body.evaluate((box) => { box.scrollTop = box.scrollHeight; });
  await waitFrames();
  await stats.scrollIntoViewIfNeeded();
  // The tools and skills fold under one line with their count, closed until the person opens it.
  const usage = page.getByTestId("activity-usage-fold");
  assert.equal(await usage.evaluate((fold: HTMLDetailsElement) => fold.open), false);
  assert.equal(await usage.locator("summary").innerText(), "Tools and skills (4)");
  await usage.locator("summary").click();
  await stats.scrollIntoViewIfNeeded();
  await waitFrames();
  const covered = await stats.evaluate((box) => [...box.querySelectorAll(".activity-stat, .activity-usage-row")].filter((item) => {
    // The panel starts with the figures, so the copy among the statistics is left out there.
    if (!item.checkVisibility()) return false;
    const rect = item.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return !hit || !item.contains(hit);
  }).map((item) => item.textContent));
  assert.deepEqual(covered, [], "every shown figure and row of the statistics is uncovered");
  await body.evaluate((box) => { box.scrollTop = 0; });
  const widths = await page.getByTestId("activity-summary").evaluate((box) => ({ box: [box.scrollWidth, box.clientWidth], text: [box.querySelector(".activity-summary-text").scrollWidth, box.querySelector(".activity-summary-text").clientWidth] }));
  assert.ok(widths.box[0] <= widths.box[1] && widths.text[0] <= widths.text[1] + 1, `the summary does not scroll sideways (${JSON.stringify(widths)})`);

  // A long turn's steps fill the top of the panel without squeezing the overview below.
  await page.evaluate(async () => {
    const transcript = await import("/app/chat-transcript.js");
    for (let index = 0; index < 300; index += 1) {
      const bubble = transcript.appendToolMessage("Bash", `long-${index}`, 0, Date.now(), { target: `step ${index}` });
      transcript.updateToolMessage(bubble, "ok", "Done", false, 10);
    }
  });
  await waitFrames();
  const summaryBox = await page.getByTestId("activity-summary").boundingBox();
  assert.ok(summaryBox && summaryBox.height >= 120, `the summary is not squeezed by a long steps list (${summaryBox?.height}px)`);
  assert.equal(await page.getByTestId("activity-summary-text").locator("strong", { hasText: "Goal" }).isVisible(), true);
  const stepsBox = await page.getByTestId("activity-list").boundingBox();
  assert.ok(stepsBox && summaryBox && stepsBox.y + stepsBox.height <= summaryBox.y, "the steps list scrolls above the summary");
  // Scrolling within the steps does not shift the overview.
  await page.getByTestId("activity-list").evaluate((list) => { list.scrollTop = list.scrollHeight; });
  await waitFrames();
  assert.deepEqual(await page.getByTestId("activity-summary").boundingBox(), summaryBox, "scrolling the steps leaves the summary where it is");
  assert.equal(await page.getByTestId("activity-summary-text").locator("strong", { hasText: "Goal" }).isVisible(), true);
  // It collapses to its header line and opens again.
  await page.getByTestId("activity-summary-toggle").click();
  assert.equal(await page.getByTestId("activity-summary-text").isVisible(), false);
  assert.equal(await page.getByTestId("activity-summary-toggle").isVisible(), true, "the collapsed summary keeps its header");
  assert.match(await page.getByTestId("activity-summary-status").innerText(), /1 turn/);
  const collapsed = await page.getByTestId("activity-summary").boundingBox();
  assert.ok(collapsed && collapsed.height < 50, `collapsed to one line (${collapsed?.height}px)`);
  await page.getByTestId("activity-summary-toggle").click();
  await page.getByTestId("activity-summary-text").locator("strong", { hasText: "Goal" }).waitFor();

  // Who writes summaries, and when, is configured in Settings → System AI.
  const modelButton = page.getByTestId("activity-summary-model");
  await modelButton.click();
  await page.getByTestId('settings-tab-system-ai').click();
  const writerPicker = page.getByTestId("settings-summary-writer");
  const harnessPicker = page.getByTestId("settings-summary-harness");
  await harnessPicker.locator("option[value='pi']").waitFor({ state: "attached", timeout: 15_000 });
  assert.equal(await page.getByTestId("settings-summary-updates").inputValue(), "each-message", "after each message is the default");
  assert.equal(await writerPicker.inputValue(), "automatic", "automatic is the default writer");
  for (const picker of ["settings-summary-harness", "settings-summary-model", "settings-summary-thinking"]) assert.equal(await page.getByTestId(picker).isVisible(), false, `${picker} belongs to a chosen writer`);
  // Choosing the writer here shows its agent, model and effort.
  const chosen = page.waitForResponse((response) => response.url().endsWith("/api/conversation-summary/settings") && response.request().method() === "PUT");
  await writerPicker.selectOption("fixed");
  assert.equal((await chosen).status(), 200);
  for (const picker of ["settings-summary-harness", "settings-summary-model", "settings-summary-thinking"]) await page.getByTestId(picker).waitFor();
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/conversation-summary/settings") && response.request().method() === "PUT");
  await harnessPicker.selectOption("pi");
  assert.equal((await saved).status(), 200);
  await page.getByTestId("settings-summary-model").waitFor();
  const chosenModel = await page.getByTestId("settings-summary-model").evaluate((select: HTMLSelectElement) => select.selectedOptions[0]?.dataset.modelId || select.value);
  await page.waitForFunction((expected) => document.querySelector("[data-testid='activity-summary-model']")?.textContent === expected, `Writer: ${chosenModel}`);
  const stored = await page.evaluate(() => fetch("/api/conversation-summary/settings").then((response) => response.json()));
  assert.deepEqual([stored.node.writer.source, stored.node.writer.harnessId], ["fixed", "pi"]);
  const restored = page.waitForResponse((response) => response.url().endsWith("/api/conversation-summary/settings") && response.request().method() === "PUT");
  await writerPicker.selectOption("automatic");
  assert.equal((await restored).status(), 200);
  assert.equal(await harnessPicker.isVisible(), false);

  // The summary instructions start as the built-in text; the admin's own text is saved on leaving the box.
  const instructionsBox = page.getByTestId("settings-summary-instructions");
  const instructionsStatus = page.getByTestId("settings-summary-instructions-status");
  assert.match(await instructionsBox.inputValue(), /^You keep a running summary of a conversation/);
  assert.equal(await page.getByTestId("settings-skill-instructions").count(), 0, "skill suggestion instructions are gone");
  assert.equal(await instructionsStatus.innerText(), "built-in instructions");
  assert.equal(await page.getByTestId("settings-summary-instructions-reset").isDisabled(), true);
  const instructionsSaved = page.waitForResponse((response) => response.url().endsWith("/api/conversation-summary/instructions") && response.request().method() === "PUT");
  await instructionsBox.fill("Summarize for a manager in three bullets.");
  await instructionsBox.press("Tab");
  assert.equal((await instructionsSaved).status(), 200);
  await page.waitForFunction(() => document.querySelector("[data-testid='settings-summary-instructions-status']")?.textContent === "Saved · instructions shared with trusted twins");
  const withInstructions = await page.evaluate(() => fetch("/api/conversation-summary/settings").then((response) => response.json()));
  assert.equal(withInstructions.instructions.custom, "Summarize for a manager in three bullets.");
  const instructionsReset = page.waitForResponse((response) => response.url().endsWith("/api/conversation-summary/instructions") && response.request().method() === "PUT");
  await page.getByTestId("settings-summary-instructions-reset").click();
  assert.equal((await instructionsReset).status(), 200);
  await page.waitForFunction(() => document.querySelector("[data-testid='settings-summary-instructions-status']")?.textContent === "Saved · built-in instructions");
  assert.match(await instructionsBox.inputValue(), /^You keep a running summary of a conversation/);
  await page.keyboard.press("Escape");
  await page.locator("#settingsDialog[open]").waitFor({ state: "detached" });

  // Steps stay inspectable in the panel.
  await panel.locator(".tool-output .tool-name", { hasText: "Bash" }).first().click();
  await panel.getByText("production.pem").waitFor();

  // Collapsing hands the width back and is remembered.
  await page.getByTestId("activity-steps-toggle").click();
  await page.getByTestId("activity-list").waitFor({ state: "hidden" });
  await page.getByTestId("chat-activity-toggle").click();
  await panel.waitFor({ state: "hidden" });
  assert.equal(await page.getByTestId("chat-activity-toggle").getAttribute("aria-expanded"), "false");
  const widened = await page.locator("#messages").boundingBox();
  assert.ok(widened && messagesBox && widened.width > messagesBox.width + 200, "the thread takes the freed width");

  // The marker unfolds the turn's steps in the thread, and a step opens the panel on its output.
  const work = page.locator("#messages").getByTestId("turn-work-row");
  assert.equal(await work.count(), 0, "a finished turn keeps its steps folded");
  await marker.click();
  assert.deepEqual((await work.locator(".turn-work-name").allInnerTexts()).slice(0, 3), ["Skill", "Bash", "Read"]);
  assert.equal(await marker.getAttribute("aria-expanded"), "true");
  await marker.click();
  assert.equal(await work.count(), 0, "and folds them again");
  await marker.click();
  await work.last().click();
  await panel.waitFor({ state: "visible" });
  await page.getByTestId("activity-list").waitFor();
  await waitFrames();
  assert.equal(await panel.locator(".activity-group.highlighted").count(), 1);

  // Control+Option+Shift+S shows and collapses the panel, and the button says so.
  assert.equal(await page.getByTestId("chat-activity-toggle").locator(".shortcut-hint").innerText(), "⇧S");
  await page.keyboard.press("Control+Alt+Shift+KeyS");
  await panel.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+Alt+Shift+KeyS");
  await panel.waitFor({ state: "visible" });

  // While a turn runs, the thread itself ends with a row naming what is happening.
  const working = page.locator("#messages").getByTestId("live-activity");
  const lastInThread = () => page.locator("#messages").evaluate((box) => box.lastElementChild?.getAttribute("data-testid"));
  await page.evaluate(async () => (await import("/app/socket.js")).handleSocketPayload({ type: "agent_start" }));
  await working.waitFor();
  assert.match(await working.innerText(), /Working…/);
  await page.evaluate(async () => {
    const { handleSocketPayload } = await import("/app/socket.js");
    handleSocketPayload({ type: "toolStart", toolName: "Skill", toolCallId: "live-0", toolTarget: { skill: "db-tools" } });
    handleSocketPayload({ type: "toolEnd", toolName: "Skill", toolCallId: "live-0", text: "Launching skill: db-tools" });
    handleSocketPayload({ type: "toolStart", toolName: "Bash", toolCallId: "live-1", toolTarget: { target: "npm run migrate" } });
  });
  assert.match(await working.innerText(), /Running Bash · npm run migrate/);
  // The turn's marker keeps its line while a step runs: hiding it took the line out and put it back on every tool
  // call, and the whole thread under it moved up and down each time.
  const runningMarkers = page.locator("#messages [data-testid='activity-marker'][data-status='running']");
  assert.ok(await runningMarkers.count() >= 1, "the turn's marker is running");
  assert.equal(await runningMarkers.evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).display === "none").length), 0, "a running marker stays in the thread");
  // The steps show under the marker while the agent works, the newest four of them.
  const liveSteps = page.locator("#messages").getByTestId("turn-work-row");
  assert.deepEqual((await liveSteps.locator(".turn-work-name").allInnerTexts()).slice(-2), ["Skill", "Bash"]);
  assert.equal(await liveSteps.last().getAttribute("data-status"), "running");
  // A burst of steps and answers, the way a conversation opened on a running turn replays it: every painted frame
  // is at the bottom, and nothing in the thread moves back down.
  const painted = await page.evaluate(async () => {
    const { handleSocketPayload } = await import("/app/socket.js");
    const box = document.querySelector<HTMLElement>("#messages")!;
    box.scrollTop = box.scrollHeight;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const users = box.querySelectorAll<HTMLElement>(".message.user");
    const anchor = users[users.length - 1];
    const frames: Array<{ gap: number; anchor: number }> = [];
    // A resize observer runs after the frame's callbacks and layout, just before paint, so it reads what is painted.
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;left:-99px;top:0;width:1px;height:1px;visibility:hidden";
    document.body.append(probe);
    const observer = new ResizeObserver(() => frames.push({ gap: Math.round(box.scrollHeight - box.scrollTop - box.clientHeight), anchor: Math.round(anchor.getBoundingClientRect().top) }));
    observer.observe(probe);
    await new Promise((resolve) => setTimeout(resolve, 0));
    handleSocketPayload({ type: "toolEnd", toolName: "Bash", toolCallId: "live-1", text: "ok" });
    // A step starts in one frame and ends in the next, so the frames between steps are painted too.
    for (let frame = 0; frame < 48; frame += 1) {
      probe.style.width = `${(frame % 2) + 2}px`;
      const step = Math.floor(frame / 2);
      if (frame % 12 === 0) handleSocketPayload({ type: "assistantFinal", text: `Replayed note ${step}: checking the next part of the work.\n\n- one\n- two` });
      if (frame % 2 === 0) handleSocketPayload({ type: "toolStart", toolName: "Bash", toolCallId: `burst-${step}`, toolTarget: { target: `npm run step ${step}` } });
      else handleSocketPayload({ type: "toolEnd", toolName: "Bash", toolCallId: `burst-${step}`, text: "ok" });
      // The next events arrive as their own task after the frame, as socket messages do, not inside its callbacks.
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    }
    handleSocketPayload({ type: "toolStart", toolName: "Bash", toolCallId: "live-1", toolTarget: { target: "npm run migrate" } });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    observer.disconnect();
    probe.remove();
    return frames;
  });
  assert.ok(painted.length >= 40, `the burst was observed frame by frame (${painted.length} frames)`);
  assert.deepEqual(painted.filter((frame) => frame.gap > 1), [], "every painted frame of the burst is pinned to the bottom");
  assert.deepEqual(painted.filter((frame, index) => index > 0 && frame.anchor > painted[index - 1].anchor), [], "nothing in the thread moves back down during the burst");
  await page.evaluate(async () => {
    const { handleSocketPayload } = await import("/app/socket.js");
    handleSocketPayload({ type: "toolEnd", toolName: "Bash", toolCallId: "live-1", text: "migrated" });
    handleSocketPayload({ type: "assistantFinal", text: "Migration 42 finished; checking row counts." });
  });
  assert.match(await working.innerText(), /Working…/);
  assert.equal(await lastInThread(), "live-activity", "new answers land above the working row");
  // The turn's skills move to its newest answer, and the statistics count the new ones.
  assert.equal(await skillsChip.count(), 1);
  assert.match(await skillsChip.innerText(), /skills\s*cert-tools, db-tools/);
  await page.locator("#messages .message.assistant", { hasText: "Migration 42 finished" }).waitFor();
  assert.equal(await skillsChip.evaluate((chip) => {
    const actions = chip.closest(".message-actions");
    const answer = actions.closest(".message") || actions.previousElementSibling;
    return answer.textContent.includes("Migration 42 finished");
  }), true);
  await page.waitForFunction(() => document.querySelector("[data-testid='activity-stats-status']")?.textContent === "330 steps · 2 skills");
  await working.click();
  await page.waitForFunction(() => document.querySelector("#activityList .activity-group.highlighted"));
  await page.evaluate(async () => (await import("/app/socket.js")).handleSocketPayload({ type: "agent_end" }));
  await working.waitFor({ state: "detached" });
  // Once the turn ends the markers come back with their final labels.
  assert.equal(await page.locator("#messages [data-testid='activity-marker']").evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).display === "none").length), 0, "no marker stays hidden after the turn");
  assert.match(await page.locator("#messages [data-testid='activity-marker']").last().innerText(), /Show the work · \d+ steps/);
  assert.equal(await liveSteps.count(), 0, "the steps fold when the turn ends");

  // While auto respond decides what to answer, the thread says so and names what it checks,
  // and Stop can end it: the agent itself is idle, so nothing else would show the work.
  const abort = page.getByTestId("chat-abort-button");
  const autoRespond = (decision: { startedAt: string; step: string | null } | null) => page.evaluate(async (decision) => (await import("/app/socket.js")).handleSocketPayload({
    type: "autoRespond", state: { status: "active", responses: 1, maxResponses: 10, stopReason: null }, decision, message: "Auto respond is on",
  }), decision);
  await autoRespond({ startedAt: new Date(Date.now() - 65_000).toISOString(), step: null });
  await working.waitFor();
  assert.match(await working.innerText(), /Auto respond is checking the work\s+1m 0[5-9]s/);
  assert.equal(await abort.isEnabled(), true, "Stop ends the decision");
  await autoRespond({ startedAt: new Date(Date.now() - 65_000).toISOString(), step: "Bash" });
  assert.match(await working.innerText(), /Auto respond is checking the work · Bash/);
  assert.equal(await lastInThread(), "live-activity");
  await autoRespond(null);
  await working.waitFor({ state: "detached" });
  assert.equal(await abort.isEnabled(), false);

  // A real answer: the conversation's node writes the summary after it, with the panel closed.
  await page.locator(".session-card", { hasText: LIVE_TITLE }).first().click();
  await page.locator("#messages").getByText("Migration 42 is running.").waitFor({ timeout: 20_000 });
  await page.getByTestId("chat-activity-toggle").click();
  await panel.waitFor({ state: "hidden" });
  const before = (await summaryCalls()).length;
  await page.getByTestId("chat-message-input").fill("Check the row counts");
  await page.getByTestId("chat-send-button").click();
  await page.locator("#messages").getByText("Row counts match on every table.").first().waitFor({ timeout: 30_000 });
  for (const until = Date.now() + 20_000; (await summaryCalls()).length === before && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 250));
  const liveCalls = (await summaryCalls()).slice(before);
  assert.equal(liveCalls.length, 1, "one summary after the answer, though nobody had the panel open");
  assert.match(liveCalls[0].material, /User: Run the database migration[\s\S]*User: Check the row counts\n\nAssistant: Row counts match on every table\.$/);
  // The node pushed it to the page while the panel was closed; opening the panel shows it as is.
  await page.getByTestId("activity-summary-text").getByText("Run the database migration").waitFor({ state: "attached", timeout: 15_000 });
  await page.getByTestId("chat-activity-toggle").click();
  await page.getByTestId("activity-summary-text").getByText("Run the database migration").waitFor();
  await page.waitForTimeout(1_500);
  assert.equal((await summaryCalls()).length, before + 1, "opening the panel on an up-to-date summary writes nothing more");

  // On a phone the panel floats over the thread instead of squeezing it.
  await page.setViewportSize({ width: 390, height: 844 });
  await waitFrames();
  assert.equal(await panel.evaluate((element) => getComputedStyle(element).position), "absolute");
  // It covers the whole width, leaving no strip of thread beside it, and scrolls as one page:
  // two small scrolling boxes on a phone clipped the statistics under the steps header.
  if (await page.getByTestId("activity-steps-toggle").getAttribute("aria-expanded") !== "true") await page.getByTestId("activity-steps-toggle").click();
  await page.evaluate(async () => {
    const transcript = await import("/app/chat-transcript.js");
    for (let index = 0; index < 40; index += 1) {
      const bubble = transcript.appendToolMessage("Bash", `phone-${index}`, 0, Date.now(), { target: `step ${index}` });
      transcript.updateToolMessage(bubble, "ok", "Done", false, 10);
    }
  });
  await waitFrames();
  const [phonePanel, phoneThread] = await Promise.all([panel.boundingBox(), page.locator(".messages-wrap").boundingBox()]);
  assert.ok(phonePanel && phoneThread && Math.abs(phonePanel.x - phoneThread.x) <= 0.5 && Math.abs(phonePanel.width - phoneThread.width) <= 1, `the panel covers the thread's width (${JSON.stringify({ phonePanel, phoneThread })})`);
  const phoneLayout = await panel.evaluate((element) => {
    const [overview, list] = [element.querySelector("#activityOverview")!, element.querySelector("#activityList")!];
    const heading = element.querySelector("[data-testid='activity-steps-toggle']")!.getBoundingClientRect();
    return {
      panelScrolls: element.scrollHeight > element.clientHeight + 1,
      overviewClipped: overview.scrollHeight > overview.clientHeight + 1,
      listClipped: list.scrollHeight > list.clientHeight + 1,
      headingAboveOverview: heading.bottom <= overview.getBoundingClientRect().top + 0.5,
    };
  });
  assert.deepEqual(phoneLayout, { panelScrolls: true, overviewClipped: false, listClipped: false, headingAboveOverview: true });
  // The header and its close button stay in reach at the end of a long list.
  await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await waitFrames();
  const close = await page.getByTestId("activity-panel-close").boundingBox();
  assert.ok(close && phonePanel && close.y >= phonePanel.y && close.y + close.height <= phonePanel.y + 60, `close stays at the top (${JSON.stringify(close)})`);

  assert.deepEqual(failedResponses, []);
  assert.deepEqual(consoleErrors, []);
});

test("the instructions section shows and edits both AGENTS.md files", async () => {
  const admin = await signIn(environment, node);
  const projectId = projectNamed(node, PROJECT_NAME).id;
  assert.equal((await api(node, admin, "POST", `/projects/${projectId}/knowledge/index`, {})).status, 200);
  // A page of its own: the first test leaves its page mid-conversation on a phone-sized window.
  const own = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  await own.addInitScript(() => localStorage.setItem("joint-bob-start-view", "last"));
  const page = await own.newPage();
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("pageerror", (error) => consoleErrors.push(error.stack || error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
  await loginActivityFixture(page);
  await openActivityFixture(page);
  // The section fills in once the conversation's node says it is ready.
  if (await page.getByTestId("chat-activity-toggle").getAttribute("aria-expanded") !== "true") await page.getByTestId("chat-activity-toggle").click();
  await page.getByTestId("activity-instructions-project").waitFor({ timeout: 20_000 });
  const section = page.getByTestId("activity-instructions");
  await section.waitFor({ state: "visible" });
  assert.equal(await section.evaluate((details: HTMLDetailsElement) => details.open), true);
  const global = page.getByTestId("activity-instructions-global");
  const project = page.getByTestId("activity-instructions-project");
  await project.waitFor();
  assert.match(await global.innerText(), /All projects\s+None yet\./);
  assert.match(await project.innerText(), /This project · AGENTS\.md[\s\S]*Project overview/);

  // The project file was created with its knowledge index. The editor can save project instructions.
  const save = async (text: string) => {
    await page.getByTestId("file-action-dialog").waitFor({ state: "visible" });
    await page.locator("#fileEditorView .CodeMirror").first().waitFor();
    await page.evaluate((value) => (document.querySelector("#fileEditorView .CodeMirror") as HTMLElement & { CodeMirror: { setValue(value: string): void } }).CodeMirror.setValue(value), text);
    await page.getByTestId("file-editor-save-button").click();
    await page.getByTestId("file-action-dialog").waitFor({ state: "hidden" });
  };
  await page.getByTestId("activity-instructions-project-edit").click();
  await save("# Infra rules\n\nNever rotate production on a Friday.\n");
  const projectFile = path.join(projectNamed(node, PROJECT_NAME).path, "AGENTS.md");
  assert.match(await readFile(projectFile, "utf8"), /^# Infra rules\n\nNever rotate production on a Friday\.[\s\S]*\.agents\/knowledge\/INDEX\.md/);
  await page.waitForFunction(() => document.querySelector("[data-testid='activity-instructions-project'] .activity-instructions-preview")?.textContent?.includes("Never rotate"));
  assert.equal(await page.getByTestId("activity-instructions-project-edit").innerText(), "Edit");

  // The file every project shares, through its own endpoint.
  await page.getByTestId("activity-instructions-global-edit").click();
  await save("Answer in short sentences.\n");
  await page.waitForFunction(() => document.querySelector("[data-testid='activity-instructions-global'] .activity-instructions-preview")?.textContent === "Answer in short sentences.");
  assert.equal((await api<{ content: string }>(node, admin, "GET", "/instructions/global/content")).body.content, "Answer in short sentences.\n");

  // Viewing opens the same editor read-only.
  await page.getByTestId("activity-instructions-project-view").click();
  await page.getByTestId("file-action-dialog").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("file-editor-save-button").isVisible(), false);
  await page.keyboard.press("Escape");
  await rm(projectFile);
  await own.close();

  assert.deepEqual(failedResponses, []);
  assert.deepEqual(consoleErrors, []);
});
