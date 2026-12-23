import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { test } from "node:test";
import tls from "node:tls";
import { configureNetworkDefaults, MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS, trustSystemAuthorities } from "../src/network-defaults.js";

test("configureNetworkDefaults raises low Happy Eyeballs timeouts and preserves higher ones", () => {
  const original = getDefaultAutoSelectFamilyAttemptTimeout();
  try {
    for (const low of [250, 500]) {
      setDefaultAutoSelectFamilyAttemptTimeout(low);
      configureNetworkDefaults();
      assert.equal(getDefaultAutoSelectFamilyAttemptTimeout(), MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS);
    }

    const higher = MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS + 2_000;
    setDefaultAutoSelectFamilyAttemptTimeout(higher);
    configureNetworkDefaults();
    assert.equal(getDefaultAutoSelectFamilyAttemptTimeout(), higher);
  } finally {
    setDefaultAutoSelectFamilyAttemptTimeout(original);
  }
});

test("the server, pi-worker and Bob Master entrypoints configure network defaults at startup", async () => {
  for (const entrypoint of ["src/server.ts", "src/pi-worker.ts", "src/bob-master/cli.ts"]) {
    const source = await readFile(entrypoint, "utf8");
    assert.match(source, /\bconfigureNetworkDefaults\(\);/, `${entrypoint} must invoke configureNetworkDefaults()`);
    if (entrypoint !== "src/bob-master/cli.ts") assert.match(source, /\btrustSystemAuthorities\(\);/, `${entrypoint} must invoke trustSystemAuthorities()`);
  }
});

test("the certificate authorities the operating system trusts are trusted too, and nothing waits for their list", async (t) => {
  // The list comes from a thread of its own: asked in this one, it holds a Mac up for seconds.
  const list = t.mock.method(tls, "getCACertificates", () => ["bundled"]);
  const trusted = new Promise<string[]>(resolve => t.mock.method(tls, "setDefaultCACertificates", resolve));
  const running = setInterval(() => {}, 1_000);
  trustSystemAuthorities();
  assert.equal(list.mock.callCount(), 0);
  const [first, ...system] = await trusted;
  clearInterval(running);
  assert.equal(first, "bundled");
  assert.deepEqual(list.mock.calls.map(call => call.arguments), [["default"]]);
  for (const certificate of system) assert.match(certificate, /^-----BEGIN CERTIFICATE-----/);
});
