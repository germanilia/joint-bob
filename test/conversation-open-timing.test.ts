import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = (await readFile("public/app/open-timing.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

/** The real open timing over a clock the test moves; `sent` holds each body the page would post to its node. */
function timing() {
  const sent: Record<string, unknown>[] = [];
  const clock = { now: 0 };
  const api = async (_path: string, options: { body: string }) => { sent.push(JSON.parse(options.body)); };
  const module = runInNewContext(`${source}\n({ startOpenTiming, noteOpenTiming, markOpenStep, finishOpenTiming })`, {
    api, Math, performance: { now: () => clock.now },
  });
  const open = (afterMs: number) => {
    module.startOpenTiming("card");
    module.noteOpenTiming({ ids: ["s1", "c1"] });
    clock.now += afterMs;
    module.finishOpenTiming({ sessionId: "s1" });
  };
  return { open, sent };
}

test("an open is reported with its durations", () => {
  const page = timing();
  page.open(1_500);
  assert.equal(page.sent.length, 1);
  assert.equal(page.sent[0].readyMs, 1_500);
});

test("an open that became ready only after more than 10 minutes is dropped, not refused by the node", () => {
  const page = timing();
  page.open(600_000);
  page.open(600_001);
  page.open(45 * 60_000);
  assert.deepEqual(page.sent.map((body) => body.readyMs), [600_000]);
});
