// A conversation opens on its newest turns, so it shows at once however long it is; the earlier ones come when the
// reader asks for them, and the reader stays on the message they were reading. Before, an open waited for up to 500
// messages before drawing anything (8 to 38 s for a conversation on another machine, 2026-12-09).
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { launchChrome } from "./launch-chrome.js";
import { projectNamed, seedDevEnvironment, startDevNode, stopDevNode } from "../dev-nodes.js";
import { claudeProjectDir } from "../../src/session-paths.js";

const CONVERSATION_ID = "7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d";
const TURNS = 100;
const SEED_EPOCH_MS = Date.parse("2026-11-30T09:00:00.000Z");

test("a long conversation opens on its newest turns and shows the earlier ones when asked, keeping the reader's place", { timeout: 240_000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-recent-"));
  let server: ChildProcess | undefined;
  const browser = await launchChrome({ headless: process.env.HEADED !== "1" });
  t.after(async () => {
    await browser.close().catch(() => undefined);
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  });
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const project = projectNamed(node, "Internal Assistant");
  const directory = claudeProjectDir(project.path, path.join(environment.home, ".claude", "projects"));
  await mkdir(directory, { recursive: true });
  const records: string[] = [];
  for (let turn = 1; turn <= TURNS; turn++) {
    for (const [offset, role] of (["user", "assistant"] as const).entries()) {
      records.push(JSON.stringify({
        type: role, uuid: `${CONVERSATION_ID}-${turn}-${offset}`, sessionId: CONVERSATION_ID, cwd: project.path,
        timestamp: new Date(SEED_EPOCH_MS + (turn * 2 + offset) * 60_000).toISOString(),
        message: { role, content: [{ type: "text", text: `Long history turn ${turn} (${role}).` }] },
      }));
    }
  }
  await writeFile(path.join(directory, `${CONVERSATION_ID}.jsonl`), `${records.join("\n")}\n`);
  server = await startDevNode(environment, node);

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  const page = await context.newPage();
  const sockets: string[] = [];
  page.on("websocket", (socket) => { if (new URL(socket.url()).pathname === "/ws") sockets.push(socket.url()); });
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30_000 });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#projectList").getByText("Internal Assistant", { exact: true }).waitFor({ state: "attached", timeout: 30_000 });
  // Dispatched, not clicked: on main the project list's sticky group header covers the card where Playwright scrolls it
  // (every UI test that clicks it fails there), and this test is about the conversation, not the list.
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().dispatchEvent("click");
  await page.locator(".session-card", { hasText: "Long history turn" }).first().dispatchEvent("click");

  await page.getByText(`Long history turn ${TURNS} (assistant).`).waitFor({ timeout: 30_000 });
  assert.ok(sockets.some((url) => new URL(url).searchParams.get("history") === "recent"), "the page asks for the recent history");
  assert.equal(await page.getByText("Long history turn 1 (user).", { exact: true }).count(), 0, "the oldest turns are not sent at first");
  const earlier = page.getByTestId("transcript-earlier-button");
  assert.match(await earlier.innerText(), /^Show \d+ earlier messages$/);
  const shown = await page.locator("#messages [data-message-id]").count();
  assert.ok(shown > 0 && shown <= 120, `${shown} messages drawn`);

  // At the top, the reader asks for the rest; the message they were reading stays where it was.
  await page.evaluate(() => { document.querySelector<HTMLElement>("#messages")!.scrollTop = 0; });
  const before = await page.evaluate(() => {
    const box = document.querySelector<HTMLElement>("#messages")!.getBoundingClientRect();
    const bubble = [...document.querySelectorAll<HTMLElement>("#messages [data-message-id]")].find((item) => item.getBoundingClientRect().bottom > box.top)!;
    return { id: bubble.dataset.messageId!, offset: bubble.getBoundingClientRect().top - box.top };
  });
  await earlier.click();
  await page.getByText("Long history turn 1 (user).", { exact: true }).waitFor({ timeout: 30_000 });
  assert.equal(await earlier.count(), 0, "nothing more to ask for");
  assert.ok(sockets.length >= 2 && new URL(sockets.at(-1)!).searchParams.get("history") === null, "the conversation is opened again with all of it");
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#messages")!.scrollTop > 0);
  const after = await page.evaluate((id) => {
    const box = document.querySelector<HTMLElement>("#messages")!.getBoundingClientRect();
    const bubble = [...document.querySelectorAll<HTMLElement>("#messages [data-message-id]")].find((item) => item.dataset.messageId === id);
    return bubble ? bubble.getBoundingClientRect().top - box.top : null;
  }, before.id);
  assert.ok(after !== null && Math.abs(after - before.offset) < 40, `the message read before stays in place (${before.offset} → ${after})`);
  assert.equal(await page.locator("#messages [data-message-id]").count(), TURNS * 2);
});
