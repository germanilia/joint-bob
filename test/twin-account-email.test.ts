import assert from "node:assert/strict";
import { randomUUID, scryptSync } from "node:crypto";
import test from "node:test";
import { authenticate, createAdministrator, listReplicatedUsers, listVisitorAccounts, mergeVisitorIntoUser, setOwnEmail, upsertReplicatedUser, type AuthSession } from "../src/auth.js";
import { ensureClusterSharingPolicySchema, setTrustedTwin } from "../src/cluster-sharing-policy.js";
import { settingsDatabase } from "../src/settings-store.js";
import { applyAccountSnapshot } from "../src/user-replication.js";

const account = (username: string, email: string) => ({
  accountId: randomUUID().replaceAll("-", ""), username, email, passwordHash: "ab".repeat(64), passwordSalt: "cd".repeat(16),
  mfaRequired: false, updatedAt: new Date().toISOString(), clusterIds: [],
});

test("a twin's administrator is kept when both machines' administrators use one email", async () => {
  const db = await settingsDatabase(), local = randomUUID(), twin = randomUUID();
  createAdministrator("iliagerman", "a-long-enough-password-1", false, "owner@example.test");
  ensureClusterSharingPolicySchema(db);
  setTrustedTwin(db, local, twin, true);
  const result = applyAccountSnapshot(db, local, twin, { version: 2, accounts: [account("ilia", "owner@example.test")] });
  assert.deepEqual(result, { applied: ["ilia"], rejected: [] });
  const kept = listReplicatedUsers().find((user) => user.username === "ilia");
  assert.equal(kept?.homeNodeId, twin);
  assert.equal(kept?.email ?? null, null, "the address stays with this machine's own account");
});

test("a twin's account with a local user's email signs in with that user's privileges", async () => {
  const db = await settingsDatabase(), local = randomUUID(), twin = randomUUID(), stranger = randomUUID();
  ensureClusterSharingPolicySchema(db);
  setTrustedTwin(db, local, twin, true);
  const salt = Buffer.from("cd".repeat(16), "hex"), password = "twin-password-long-enough-1";
  const stated = { ...account("ilia-twin", "owner@example.test"), passwordHash: scryptSync(password, salt, 64).toString("hex"), passwordSalt: salt.toString("hex") };
  applyAccountSnapshot(db, local, twin, { version: 2, accounts: [stated] });
  const session = authenticate("ilia-twin", password);
  assert.ok("id" in session);
  assert.equal(session.username, "iliagerman");
  assert.equal(session.role, "admin");
  assert.equal(session.isRemoteLogin, false);
  assert.equal(session.homeNodeId, null);

  // A node that is not a twin cannot claim someone's email to become them.
  const result = applyAccountSnapshot(db, local, stranger, { version: 2, accounts: [account("impostor", "owner@example.test")] });
  assert.deepEqual(result, { applied: [], rejected: [] }, "not kept at all without a shared cluster");
  assert.equal(listReplicatedUsers().some((user) => user.username === "impostor"), false);
});

test("an administrator may take the address a twin's account holds, and that account becomes them", async () => {
  const db = await settingsDatabase(), local = randomUUID(), twin = randomUUID(), stranger = randomUUID();
  ensureClusterSharingPolicySchema(db);
  setTrustedTwin(db, local, twin, true);
  const salt = Buffer.from("cd".repeat(16), "hex"), password = "twin-password-long-enough-1";
  // The twin's account arrives first, while the address is free here, and holds it.
  const arrived = { ...account("ilia-held", "held@example.test"), passwordHash: scryptSync(password, salt, 64).toString("hex"), passwordSalt: salt.toString("hex") };
  applyAccountSnapshot(db, local, twin, { version: 2, accounts: [arrived] });
  const admin = authenticate("iliagerman", "a-long-enough-password-1") as AuthSession;
  assert.throws(() => setOwnEmail(admin, "held@example.test", (node) => node === stranger), /already used/);
  assert.equal(setOwnEmail(admin, "held@example.test", (node) => node === twin), "held@example.test");
  const session = authenticate("ilia-held", password) as AuthSession;
  assert.equal(session.username, "iliagerman");
  assert.equal(session.isRemoteLogin, false);
});

test("an administrator can merge any machine's account into a local user, and take it back", () => {
  const salt = Buffer.from("cd".repeat(16), "hex"), password = "visitor-password-long-enough-1";
  const input = { username: "guest-merge", email: null, passwordHash: scryptSync(password, salt, 64), passwordSalt: salt, homeNodeId: randomUUID(), accountId: randomUUID().replaceAll("-", ""), mfaRequired: false };
  upsertReplicatedUser(input);
  const admin = authenticate("iliagerman", "a-long-enough-password-1") as AuthSession;
  const visitor = listVisitorAccounts().find((item) => item.username === "guest-merge")!;
  assert.equal((authenticate("guest-merge", password) as AuthSession).isRemoteLogin, true, "a visitor until merged");

  assert.throws(() => mergeVisitorIntoUser(visitor.id, admin.userId, randomUUID()), /Not found/, "only an administrator merges");
  assert.equal(mergeVisitorIntoUser(visitor.id, admin.userId, admin.userId).linkedUserId, admin.userId);
  const merged = authenticate("guest-merge", password) as AuthSession;
  assert.equal(merged.username, "iliagerman");
  assert.equal(merged.isRemoteLogin, false);

  upsertReplicatedUser(input); // the next account sync keeps the merge
  assert.equal(listVisitorAccounts().find((item) => item.id === visitor.id)?.linkedUserId, admin.userId);

  mergeVisitorIntoUser(visitor.id, null, admin.userId);
  assert.equal((authenticate("guest-merge", password) as AuthSession).isRemoteLogin, true);
});
