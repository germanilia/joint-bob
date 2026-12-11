import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LISTING_FACTS_KEPT_MS, forgetListingFacts, listingStat } from "../src/listing-facts.js";

test("listing facts are shared for a few seconds, dropped when reported changed, and a failed read is not kept", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-listing-facts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "a.jsonl");
  const original = fs.promises.stat;
  let reads = 0;
  fs.promises.stat = (async (...args: Parameters<typeof original>) => { reads += 1; return original(...args); }) as typeof original;
  syncBuiltinESMExports();
  t.after(() => { fs.promises.stat = original; syncBuiltinESMExports(); });
  forgetListingFacts();

  await assert.rejects(listingStat(file), { code: "ENOENT" });
  await writeFile(file, "x");
  assert.equal((await listingStat(file)).size, 1, "a missing file is not remembered as missing");
  assert.equal(reads, 2);
  await Promise.all([listingStat(file), listingStat(path.join(root, ".", "a.jsonl"))]);
  assert.equal(reads, 2, "listings in the same few seconds share one read");

  await writeFile(file, "xy");
  forgetListingFacts([path.join(root, "a.jsonl")]);
  assert.equal((await listingStat(file)).size, 2, "a reported change is read again");
  assert.equal(reads, 3);

  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(LISTING_FACTS_KEPT_MS - 1_000);
  await listingStat(file);
  assert.equal(reads, 3);
  t.mock.timers.tick(1_000);
  await writeFile(file, "xyz");
  assert.equal((await listingStat(file)).size, 3, "a change nobody reported is seen once the facts expire");
  assert.equal(reads, 4);
});
