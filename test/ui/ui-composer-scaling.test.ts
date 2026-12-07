import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("phone composer puts controls below multiline text without shrinking icons", { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
  await page.locator(".session-card", { hasText: "Thread-Based Agent Builder" }).first().click();
  const input = page.getByTestId("chat-message-input");
  await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>("#messageInput")!.disabled);
  const geometry = () => page.evaluate(() => {
    const input = document.querySelector("#messageInput")!.getBoundingClientRect();
    const attach = document.querySelector("#attachButton")!.getBoundingClientRect();
    const commands = document.querySelector("#savedCommandsButton")!.getBoundingClientRect();
    const send = document.querySelector("#sendButton")!.getBoundingClientRect();
    return {
      input: { x: input.x, y: input.y, width: input.width, height: input.height },
      attach: { x: attach.x, y: attach.y, width: attach.width, height: attach.height },
      commands: { x: commands.x, y: commands.y, width: commands.width, height: commands.height },
      send: { x: send.x, y: send.y, width: send.width, height: send.height },
    };
  });
  await input.fill("Short draft");
  const short = await geometry();
  assert.ok(short.attach.y < short.input.y + short.input.height, "short input shares the controls row");
  await input.fill("A long draft that wraps on a phone screen and must leave enough room to read and edit the whole message. ".repeat(3));
  await page.waitForFunction(() => document.querySelector(".composer-row")!.classList.contains("multiline"));
  const long = await geometry();
  assert.ok(long.input.y + long.input.height <= long.attach.y, "text occupies its own row");
  assert.ok(long.input.width > short.input.width, "text gains the width previously used by controls");
  assert.ok(long.attach.width >= 40 && long.commands.width >= 40 && long.send.width >= 40, "controls retain touch width");
  assert.ok(long.commands.x + long.commands.width <= long.send.x, "controls do not overlap");
  await input.fill("Short draft");
  await page.waitForFunction(() => !document.querySelector(".composer-row")!.classList.contains("multiline"));
  const back = await geometry();
  assert.ok(back.attach.y < back.input.y + back.input.height, "short text returns to one row");
});

test("the composer fits empty and wrapped text when appearance size changes", { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
  await page.locator(".session-card", { hasText: "Thread-Based Agent Builder" }).first().click();
  const input = page.getByTestId("chat-message-input");
  await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>("#messageInput")!.disabled);
  // In Inbox the conversation has one column beside it at every text size. (Beside the two columns of Projects larger
  // text puts the details away, which widens the message box and unwraps the draft this test wraps.)
  // The Inbox column beside the open conversation: Home switches the column to it, and Esc closes Home back to the conversation.
  await page.getByTestId("workspace-home-button").click();
  await page.keyboard.press("Escape");
  await page.locator("body.ws-column-inbox.view-chat").waitFor();

  const overflows: string[] = [];
  async function checkFits(label: string) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const size = await input.evaluate(el => ({
      height: el.clientHeight, contentHeight: el.scrollHeight,
      width: el.clientWidth, contentWidth: el.scrollWidth,
      inlineHeight: el.style.height, zoom: getComputedStyle(document.querySelector("#chatPanel")!).zoom,
    }));
    if (size.contentHeight > size.height + 1 || size.contentWidth > size.width + 1) {
      overflows.push(`${label}: ${JSON.stringify(size)}`);
    }
    return size;
  }

  async function preset(name: string) {
    await page.getByTestId("workspace-person-button").click();
    await page.getByTestId(`appearance-preset-${name}`).click();
    await page.getByTestId("appearance-close-button").click();
  }

  for (const name of ["large", "larger", "huge", "default"]) {
    await preset(name);
    await checkFits(`empty at ${name}`);
  }
  const draft = "A draft that must stay readable while increasing the conversation font size. ".repeat(3);
  await input.fill(draft);
  const normal = await checkFits("draft at default");
  await preset("huge");
  const enlarged = await checkFits("existing draft at huge");
  assert.ok(enlarged.height > normal.height, "the input grows when the existing draft wraps onto more lines");
  assert.equal(await input.inputValue(), draft);
  await page.getByTestId("workspace-person-button").click();
  await page.getByTestId("appearance-chat-slider").fill("1.2");
  await page.getByTestId("appearance-close-button").click();
  await checkFits("existing draft with custom conversation size");
  await preset("default");
  const reduced = await checkFits("draft back at default");
  assert.ok(reduced.height < enlarged.height, "the input shrinks when the size is reduced");

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await input.fill("Long draft line\n".repeat(40));
    const long = await input.evaluate(el => ({
      height: el.clientHeight, contentHeight: el.scrollHeight,
      overflowX: getComputedStyle(el).overflowX, overflowY: getComputedStyle(el).overflowY,
    }));
    assert.ok(long.contentHeight > long.height, "a long draft must still scroll vertically");
    assert.ok(long.height <= (viewport.width < 1024 ? 160 : 360), "the input keeps its height cap");
    assert.equal(long.overflowY, "auto");
    assert.equal(long.overflowX, "hidden");
    await input.fill("A short draft");
    await checkFits(`short draft at width ${viewport.width}`);
    await input.fill("");
    await checkFits(`cleared at width ${viewport.width}`);
  }
  assert.deepEqual(overflows, [], "text should fit without scrollbars after a font-size change");
  // On the phone the pill's round buttons, the microphone's focus ring included, stay apart and inside the pill.
  await page.getByTestId("chat-voice-record").focus();
  const pill = await page.evaluate(`(() => {
    const row = document.querySelector("#chatPanel .composer-row").getBoundingClientRect();
    const boxes = [...document.querySelectorAll("#chatPanel .composer-row > button")].filter(b => b.offsetParent).map(b => {
      const r = b.getBoundingClientRect(), s = getComputedStyle(b), out = b.matches(":focus-visible") && s.outlineStyle !== "none" ? Math.max(0, parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset)) : 0;
      return { id: b.id, left: r.left - out, right: r.right + out, top: r.top - out, bottom: r.bottom + out };
    }).sort((x, y) => x.left - y.left);
    return { row: { left: row.left, right: row.right, top: row.top, bottom: row.bottom }, boxes, focused: document.activeElement.id };
  })()`) as { row: Record<string, number>; boxes: Array<Record<string, number> & { id: string }>; focused: string };
  assert.equal(pill.focused, "composerMic");
  assert.ok(pill.boxes.some(box => box.id === "composerMic") && pill.boxes.some(box => box.id === "sendButton"), JSON.stringify(pill));
  for (const [index, box] of pill.boxes.entries()) {
    assert.ok(box.left >= pill.row.left && box.right <= pill.row.right && box.top >= pill.row.top && box.bottom <= pill.row.bottom, `${box.id} inside the pill: ${JSON.stringify(pill)}`);
    if (index) assert.ok(pill.boxes[index - 1].right <= box.left, `${box.id} clear of ${pill.boxes[index - 1].id}: ${JSON.stringify(pill)}`);
  }
  assert.deepEqual(errors, [], "resizing does not cause browser errors or observer loops");
});
