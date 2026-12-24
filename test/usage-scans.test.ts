// The Costs page asks for seven parts at once, and each holds the server's one thread. Back to back
// they froze a Mac's app for minutes, much of it for answers the page no longer waited for.
import assert from "node:assert/strict";
import test from "node:test";
import { UsageAskerGone, usageScan } from "../src/server/usage-scans.js";

const asker = (destroyed = false) => ({ destroyed });
/** Holds the thread, as a query does. */
function hold(ms: number): void { const end = performance.now() + ms; while (performance.now() < end) { /* busy */ } }

test("other work runs between two scans asked for together", async () => {
  const order: string[] = [];
  const scans = ["one", "two", "three"].map((name) => usageScan(asker(), () => { order.push(name); hold(60); return name; }));
  const other = setInterval(() => order.push("other"), 5);
  assert.deepEqual(await Promise.all(scans), ["one", "two", "three"], "each caller gets its own result");
  clearInterval(other);
  assert.deepEqual(order.filter((name) => name !== "other"), ["one", "two", "three"]);
  assert.equal(order[order.indexOf("two") - 1], "other");
  assert.equal(order[order.indexOf("three") - 1], "other");
});

test("a scan whose asker has gone is skipped, also when it left while waiting", async () => {
  const ran: string[] = [];
  const leaver = asker();
  const first = usageScan(asker(), () => { ran.push("first"); leaver.destroyed = true; });
  const left = usageScan(leaver, () => { ran.push("left"); });
  const last = usageScan(asker(), () => { ran.push("last"); });
  await assert.rejects(left, UsageAskerGone);
  await Promise.all([first, last]);
  assert.deepEqual(ran, ["first", "last"]);
});

test("a scan that fails tells its own caller and lets the next one run", async () => {
  const failing = usageScan(asker(), () => { throw new Error("no such table"); });
  const next = usageScan(asker(), () => "next");
  await assert.rejects(failing, /no such table/);
  assert.equal(await next, "next");
});
