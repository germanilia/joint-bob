import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, chmod, rm, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { test } from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { createProviderProfile, profileSelectionSchema } from "../src/provider-profiles/store.js";
import { createSubscriptionPool, resolveSubscriptionChoice, setSubscriptionPoolChoice } from "../src/provider-profiles/pools.js";
import { poolMemberCompatible } from "../src/provider-profiles/pool-sharing.js";
import { getSettings, updateSettings } from "../src/settings.js";

await getClusterNode();
const input = { provider: "kiro", label: "Kiro work", kiro: { startUrl: "https://fixture.awsapps.com/start", region: "us-east-1" } };

test("Kiro IAM profiles require explicit valid SSO settings and can join local subscription pools", () => {
  const profile = createProviderProfile("kiro-owner", input);
  assert.deepEqual(profile.kiro, input.kiro);
  for (const kiro of [undefined, { ...input.kiro, startUrl: "http://fixture.invalid" }, { ...input.kiro, region: "--bad" }]) assert.throws(() => createProviderProfile("kiro-owner", { ...input, kiro }));
  assert.throws(() => createProviderProfile("kiro-owner", { ...input, provider: "pi" }));
  const pool = createSubscriptionPool("kiro-owner", { name: "Kiro pool", profileIds: [profile.id] });
  assert.deepEqual(pool.members.map(({ profileId }) => profileId), [profile.id]);
  assert.equal(profileSelectionSchema.safeParse({ provider: "kiro", scope: "default", scopeId: "", profileId: null, poolId: pool.id }).success, true);
  setSubscriptionPoolChoice("kiro-owner", { scope: "default", scopeId: "", poolId: pool.id });
  const choice = resolveSubscriptionChoice("kiro-owner", "kiro", { projectId: "project", workspaceId: "workspace" });
  assert.equal(choice?.kind, "pool");
  if (choice?.kind === "pool") assert.equal(choice.pool.id, pool.id);
  assert.equal(poolMemberCompatible("kiro", "kiro", true), true);
  assert.equal(poolMemberCompatible("kiro", "kiro", false), false);
});

test("Kiro native login uses independent homes, safe device metadata and per-profile logout", async () => {
  const one = createProviderProfile("kiro-owner", input);
  const two = createProviderProfile("kiro-owner", { ...input, label: "Kiro other" });
  const root = await mkdtemp(path.join(os.tmpdir(), "kiro-profile-cli-"));
  const executable = path.join(root, "kiro-fixture.mjs");
  const previous = getSettings().runtimes.kiro;
  await writeFile(executable, `#!${process.execPath}
import fs from 'node:fs'; import path from 'node:path';
const marker=path.join(process.env.HOME,'fixture-login');
if(process.argv[2]==='whoami') process.exit(fs.existsSync(marker)?0:1);
if(process.argv[2]==='logout'){fs.rmSync(marker,{force:true});process.exit(0)}
if(process.argv[2]==='login'){
  if(!process.argv.includes('--license')||!process.argv.includes('pro')||!process.argv.includes('--use-device-flow'))process.exit(2);
  console.log('Open https://device.sso.us-east-1.amazonaws.com/?user_code=ABCD-EFGH');
  console.log('Confirmation code: ABCD-EFGH');
  console.error('fixture-private-provider-output');
  setTimeout(()=>{fs.writeFileSync(marker,'fixture-native-token');process.exit(0)},150);
}
`);
  await chmod(executable, 0o700);
  updateSettings({ runtimes: { ...getSettings().runtimes, kiro: { ...previous, executable } } });
  try {
    const native = await import("../src/kiro-profiles/native.js");
    const { profileLoginState, logoutProfile } = await import("../src/provider-profiles/service.js");
    const a = await native.prepareKiroProfile(one);
    const b = await native.prepareKiroProfile(two);
    assert.notEqual(a.HOME, b.HOME);
    assert.notEqual(a.KIRO_HOME, b.KIRO_HOME);
    assert.equal(native.kiroProfileEnvironment({ KIRO_API_KEY: "fixture-ambient", PATH: "/bin" }, a).KIRO_API_KEY, undefined);
    assert.equal((await profileLoginState(one)).signedIn, false);
    await native.startKiroProfileLogin(one);
    let seenUrl = false, seenDeviceCode = false;
    for (let attempt=0;attempt<200;attempt++) {
      const status=native.kiroProfileLoginStatus(one);
      seenUrl ||= Boolean(status?.url);
      seenDeviceCode ||= status?.deviceCode === 'ABCD-EFGH';
      assert.doesNotMatch(JSON.stringify(status), /private-provider|native-token/);
      if(status?.state==='complete')break;
      if(status?.state==='failed')assert.fail(status.message);
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal(native.kiroProfileLoginStatus(one)?.state, 'complete');
    assert.equal(seenUrl,true);
    assert.equal(seenDeviceCode,true);
    assert.equal((await profileLoginState(one)).signedIn,true);
    assert.equal((await profileLoginState(two)).signedIn,false);
    await logoutProfile(one);
    assert.equal((await profileLoginState(one)).signedIn,false);
    const { useProviderProfile } = await import("../src/provider-profiles/execution.js");
    try {
      await assert.rejects(useProviderProfile(one, () => native.startKiroProfileLogin(one)), /busy/);
      await assert.rejects(useProviderProfile(one, () => native.logoutKiroProfile(one)), /busy/);
    } finally {
      if (native.kiroProfileLoginStatus(one)?.state === "waiting") await native.cancelKiroProfileLogin(one);
    }
  } finally {
    updateSettings({ runtimes: { ...getSettings().runtimes, kiro: previous } });
    await rm(root,{recursive:true,force:true});
  }
});

test("Kiro API-key profiles verify the key, keep it private on this node and pass it only through the environment", async () => {
  assert.throws(() => createProviderProfile("kiro-owner", { provider: "kiro", label: "Bad", kiro: { apiKey: false } }));
  const profile = createProviderProfile("kiro-owner", { provider: "kiro", label: "Kiro key", kiro: { apiKey: true } });
  assert.deepEqual(profile.kiro, { apiKey: true });
  const root = await mkdtemp(path.join(os.tmpdir(), "kiro-profile-key-"));
  const executable = path.join(root, "kiro-fixture.mjs");
  const previous = getSettings().runtimes.kiro;
  await writeFile(executable, `#!${process.execPath}
if(process.argv[2]==='chat')process.exit(process.env.KIRO_API_KEY==='good-key'?0:1);
process.exit(2);
`);
  await chmod(executable, 0o700);
  updateSettings({ runtimes: { ...getSettings().runtimes, kiro: { ...previous, executable } } });
  try {
    const native = await import("../src/kiro-profiles/native.js");
    const { profileLoginState, logoutProfile } = await import("../src/provider-profiles/service.js");
    assert.equal((await profileLoginState(profile)).signedIn, false);
    const started = await native.startKiroProfileLogin(profile);
    assert.equal(started.state, "waiting");
    assert.equal(started.prompt?.message, "Kiro API key");
    await native.answerKiroProfileLogin(profile, "wrong-key");
    assert.equal(native.kiroProfileLoginStatus(profile)?.state, "failed");
    assert.doesNotMatch(JSON.stringify(native.kiroProfileLoginStatus(profile)), /wrong-key/);
    assert.equal((await profileLoginState(profile)).signedIn, false);
    await native.startKiroProfileLogin(profile);
    await native.answerKiroProfileLogin(profile, "good-key");
    assert.equal(native.kiroProfileLoginStatus(profile)?.state, "complete");
    assert.doesNotMatch(JSON.stringify(native.kiroProfileLoginStatus(profile)), /good-key/);
    assert.equal((await profileLoginState(profile)).signedIn, true);
    const launch = await native.kiroProfileLaunch(profile, { KIRO_API_KEY: "ambient-key", PATH: "/bin" }, ["whoami"]);
    assert.equal(launch.env.KIRO_API_KEY, "good-key");
    assert.doesNotMatch(launch.args.join(" "), /good-key|ambient-key/);
    assert.equal((await stat(path.join(native.kiroProfileDirectory(profile), "api-key"))).mode & 0o777, 0o600);
    await logoutProfile(profile);
    assert.equal((await profileLoginState(profile)).signedIn, false);
    assert.equal((await native.kiroProfileLaunch(profile, { KIRO_API_KEY: "ambient-key" }, ["whoami"])).env.KIRO_API_KEY, undefined);
  } finally {
    updateSettings({ runtimes: { ...getSettings().runtimes, kiro: previous } });
    await rm(root, { recursive: true, force: true });
  }
});

test("deleting a Kiro profile removes its sign-in folder when Kiro adds a file after the removal read the folder", async () => {
  const { deleteProviderProfile } = await import("../src/provider-profiles/store.js");
  const { kiroProfileDirectory } = await import("../src/kiro-profiles/native.js");
  const { existsSync } = await import("node:fs");
  const { Worker } = await import("node:worker_threads");
  const profile = createProviderProfile("kiro-late-writer", input);
  const logs = path.join(kiroProfileDirectory(profile), "logs");
  await mkdir(logs, { recursive: true });
  // Enough files that their removal outlasts the writer's reaction time.
  await Promise.all(Array.from({ length: 4000 }, (_, index) => writeFile(path.join(logs, `entry-${index}`), "")));
  // A thread stands in for a Kiro process that is still exiting: once the removal starts deleting
  // the entries it already listed, it writes one more file that the removal never listed.
  const writer = new Worker(`
    const { existsSync, writeFileSync } = require("node:fs"); const { parentPort, workerData } = require("node:worker_threads");
    parentPort.postMessage("ready");
    while (workerData.entries.every((entry) => existsSync(entry)));
    writeFileSync(workerData.late, "");
  `, { eval: true, workerData: { entries: [0, 1999, 3999].map((index) => path.join(logs, `entry-${index}`)), late: path.join(logs, "late") } });
  await new Promise((resolve) => writer.once("message", resolve));
  try { deleteProviderProfile("kiro-late-writer", profile.id); }
  finally { await new Promise((resolve) => writer.once("exit", resolve)); }
  assert.equal(existsSync(kiroProfileDirectory(profile)), false);
});
