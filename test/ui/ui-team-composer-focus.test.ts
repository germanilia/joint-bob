import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import test from "node:test";
import { launchChrome } from "./launch-chrome.js";

test("the phone Teams composer only shows its outer focus ring", { timeout: 30_000 }, async (t) => {
  // Load the composer styles in the same order as the app shell.
  const files = ["styles.css", "control-team.css", "phone.css", "paper.css"];
  const styles = await Promise.all(files.map((file) => readFile(new URL(`../../public/${file}`, import.meta.url), "utf8")));
  const fixture = `<!doctype html>${files.map((file) => `<link rel="stylesheet" href="/${file}">`).join("")}
    <body class="focus-ui"><div class="team-work-form"><div class="team-send-row">
      <textarea aria-label="Message your team" rows="1"></textarea><button class="primary">Send</button>
    </div></div>`;
  const server = createServer((request, response) => {
    const index = files.indexOf(request.url!.slice(1));
    response.setHeader("Content-Type", index === -1 ? "text/html" : "text/css");
    response.end(index === -1 ? fixture : styles[index]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const browser = await launchChrome({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, serviceWorkers: "block" });
  await page.goto(`http://127.0.0.1:${address.port}`);

  const row = page.locator(".team-send-row");
  const idleRing = await row.evaluate((element) => getComputedStyle(element).boxShadow);
  const input = page.getByRole("textbox", { name: "Message your team" });
  await page.keyboard.press("Tab");
  const focused = await input.evaluate((element) => ({
    visible: element.matches(":focus-visible"),
    outline: getComputedStyle(element).outlineStyle,
    shadow: getComputedStyle(element).boxShadow,
  }));
  assert.equal(focused.visible, true, "keyboard focus reaches the textarea");
  assert.equal(focused.outline, "none");
  assert.equal(focused.shadow, "none", "the textarea has no square inner focus ring");
  const outerRing = await row.evaluate((element) => getComputedStyle(element).boxShadow);
  assert.notEqual(outerRing, "none");
  assert.notEqual(outerRing, idleRing, "the rounded row still indicates focus");

  await page.setViewportSize({ width: 1200, height: 800 });
  assert.notEqual(await input.evaluate((element) => getComputedStyle(element).boxShadow), "none", "desktop keeps its textarea focus ring");
});
