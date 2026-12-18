import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { serverSource } from "./source.js";

const oldBrand = /Master Bob|Pi Mobile Web|pi-mobile-console/i;

test("public product surfaces use Joint Bob", async () => {
  for (const path of ["public/index.html", "public/app.js", "public/styles.css", "public/manifest.webmanifest", "public/icon.svg", "README.md"]) {
    const contents = await readFile(path, "utf8");
    // The Inbox section for Bob Master calls is named "Master Bob" at the person's request; the README points to it.
    assert.doesNotMatch(contents.replaceAll("Inbox → Master Bob", ""), oldBrand, path);
  }
  const icon = await readFile("public/icon.svg", "utf8");
  assert.match(icon, /aria-label="Joint Bob icon"/);
  assert.match(icon, /id="smoke"/);
  assert.match(icon, /id="hat"/);
});

test("every PWA icon has its declared dimensions", async () => {
  for (const [path, expected] of [["public/icon-192.png", 192], ["public/icon-512.png", 512]] as const) {
    const png = await readFile(path);
    assert.equal(png.readUInt32BE(16), expected, `${path} width`);
    assert.equal(png.readUInt32BE(20), expected, `${path} height`);
  }
});

test("runtime-facing text and new paths use Joint Bob", async () => {
  const [server, store, push] = await Promise.all([
    serverSource(),
    readFile("src/store.ts", "utf8"),
    readFile("src/push.ts", "utf8"),
  ]);
  for (const contents of [server, store, push]) assert.doesNotMatch(contents, oldBrand);
  assert.match(server, /\.joint-bob-attachments/);
  assert.match(store, /joint-bob-\$\{slug/);
  // Apple's push service rejects VAPID JWTs whose contact is a fake domain
  // ("BadJwtToken"), so the subject must be a real, reachable URL.
  assert.doesNotMatch(push, /mailto:joint-bob@localhost/);
  assert.match(push, /https:\/\/github\.com\/germanilia\/joint-bob"/);
});
