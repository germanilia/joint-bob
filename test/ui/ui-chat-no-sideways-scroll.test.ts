// A chat scrolls up and down only. A transcript full of things that cannot be broken at a space (long
// words, paths, links, code lines, a tool's output) is opened on a phone, and nothing in it may be wider
// than the screen or pan sideways.
//
// Run with `npm run test:ui`.
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { type Browser, type Page } from "playwright-core";
import { claudeProjectDir } from "../../src/session-paths.js";
import { seedDevEnvironment, startDevNode, stopDevNode, type DevEnvironment, type SeededNode } from "../dev-nodes.js";
import { launchChrome } from "./launch-chrome.js";

const PROJECT_NAME = "Internal Assistant";
const TITLE = "Nothing here breaks at a space";
const WORD = "unbroken_identifier_".repeat(20);
const LINK = `https://example.com/${"a-long-path-segment/".repeat(15)}`;
const REPLY = [
  `## ${WORD}`, WORD, `\`${WORD}\``, LINK,
  "```bash", `npm run test:file -- ${"--flag ".repeat(40)}`, "```",
  `| Name | Value |\n|---|---|\n| alpha | ${WORD} |`,
].join("\n\n");

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: ChildProcess;
let browser: Browser;
let page: Page;

async function seedTranscript(): Promise<void> {
  const project = node.projects.find((entry) => entry.name === PROJECT_NAME)!;
  const id = "cccccccc-0000-4000-8000-000000000000";
  const record = (type: string, minute: number, content: unknown) => ({
    type, uuid: `${id}-${minute}`, cwd: project.path, timestamp: new Date(Date.now() - (60 - minute) * 60_000).toISOString(),
    message: { role: type, content, ...(type === "assistant" ? { model: "claude-opus-5" } : {}) },
  });
  const records = [
    { type: "ai-title", aiTitle: TITLE, cwd: project.path, timestamp: new Date(Date.now() - 3_600_000).toISOString() },
    record("user", 1, [{ type: "text", text: `${WORD} ${LINK}` }]),
    record("assistant", 2, [{ type: "tool_use", id: "t1", name: `mcp__server__${WORD}`, input: { command: WORD, description: WORD } }]),
    record("user", 3, [{ type: "tool_result", tool_use_id: "t1", content: WORD, is_error: true }]),
    record("assistant", 4, [{ type: "text", text: REPLY }]),
  ];
  const directory = claudeProjectDir(project.path, path.join(environment.home, ".claude", "projects"));
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${id}.jsonl`), records.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-sideways-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  await seedTranscript();
  server = await startDevNode(environment, node);
  browser = await launchChrome({ headless: process.env.HEADED !== "1" });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce", serviceWorkers: "block" });
  page = await context.newPage();
}, { timeout: 120_000 });

after(async () => {
  if (browser) await browser.close();
  if (server) await stopDevNode(server);
  if (root) await rm(root, { recursive: true, force: true });
});

test("a chat with unbreakable content never scrolls sideways", { timeout: 60_000 }, async () => {
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.getByTestId("phone-tab-projects").click();
  await page.locator(".project-card:visible", { hasText: PROJECT_NAME }).first().click();
  await page.locator("#sessionList .session-card", { hasText: TITLE }).first().click();
  await page.locator("#messages .md table").waitFor();
  await page.locator("#messages").getByText("Show the work").first().click();

  // A string, so the test's compiler adds no helpers the page does not have.
  const wide = await page.evaluate(`(() => {
    const messages = document.querySelector("#messages");
    return [messages, ...messages.querySelectorAll("*")]
      .filter((element) => element.checkVisibility() && element.scrollWidth > element.clientWidth + 1
        && (element === messages || ["auto", "scroll"].includes(getComputedStyle(element).overflowX)))
      .map((element) => element.tagName.toLowerCase() + "." + element.className + " " + element.scrollWidth + " > " + element.clientWidth);
  })()`);
  assert.deepEqual(wide, []);
});
