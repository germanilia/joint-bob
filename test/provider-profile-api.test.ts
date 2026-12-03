import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

test("node-local profile API validates scopes, protects secrets, and refuses selected deletion", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "provider-profile-api-"));
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const server = await startDevNode(environment, node, { JOINT_BOB_TEST_MULTI_USER_READY: "1" });
  try {
    const session = await signIn(environment, node);
    const seeded = await api<{ profiles: Array<{ id: string }> }>(node, session, "GET", "/provider-profiles");
    const created = await api<{ profile: { id: string; label: string } }>(node, session, "POST", "/provider-profiles", { provider: "openai-codex", label: "Personal" });
    assert.equal(created.status, 201);
    const id = created.body.profile.id;
    const piCreated = await api<{ profile: { id: string } }>(node, session, "POST", "/provider-profiles", { provider: "pi", label: "Pi providers" });
    assert.equal(piCreated.status, 201);
    const piId = piCreated.body.profile.id;
    const piProviders = await api<{ providers: Array<{ id: string; configured: boolean; methods: Array<{ id: string }> }> }>(node, session, "GET", `/provider-profiles/${piId}/providers`);
    assert.equal(piProviders.status, 200);
    assert.ok(piProviders.body.providers.some((item) => item.id === "zai" && item.methods.some((method) => method.id === "api_key")));
    assert.equal((await api(node, session, "POST", `/provider-profiles/${piId}/providers/zai/login`, { methodId: "oauth" })).status, 400);
    assert.equal((await api(node, session, "DELETE", `/provider-profiles/${piId}`)).status, 200);
    // A pool member's delete is refused before its sign-in is touched.
    const pooled = await api<{ profile: { id: string } }>(node, session, "POST", "/provider-profiles", { provider: "pi", label: "Pooled Pi" });
    const pooledAuth = path.join(node.dataDir, "provider-profile-auth", pooled.body.profile.id, "auth.json");
    await mkdir(path.dirname(pooledAuth), { recursive: true });
    await writeFile(pooledAuth, JSON.stringify({ zai: { type: "api_key", key: "synthetic-pooled-key" } }));
    const pool = await api<{ pool: { id: string } }>(node, session, "POST", "/provider-profiles/pools", { name: "Pooled", profileIds: [pooled.body.profile.id] });
    assert.equal(pool.status, 201);
    const refused = await api<{ error: string }>(node, session, "DELETE", `/provider-profiles/${pooled.body.profile.id}`);
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.body), /Remove this profile from its pools before deleting it/);
    assert.match(await readFile(pooledAuth, "utf8"), /synthetic-pooled-key/, "a refused delete keeps the profile signed in");
    assert.equal((await api(node, session, "DELETE", `/provider-profiles/pools/${pool.body.pool.id}`)).status, 200);
    assert.equal((await api(node, session, "DELETE", `/provider-profiles/${pooled.body.profile.id}`)).status, 200);
    const listed = await api<{ profiles: Array<{ id: string }> }>(node, session, "GET", "/provider-profiles");
    assert.deepEqual(listed.body.profiles.map((item) => item.id), [...seeded.body.profiles.map(item => item.id), id]);
    assert.doesNotMatch(JSON.stringify(listed.body), /refreshToken|accessToken|auth\.json/);
    const kiro = await api<{ profile: { id: string; kiro: { startUrl: string; region: string } } }>(node, session, "POST", "/provider-profiles", {
      provider: "kiro", label: "Standalone Kiro", kiro: { startUrl: "https://fixture.awsapps.com/start", region: "us-east-1" },
    });
    assert.equal(kiro.status, 201);
    const kiroId = kiro.body.profile.id;
    assert.equal(kiro.body.profile.kiro.region, "us-east-1");
    assert.equal((await api(node, session, "POST", "/provider-profiles/pools", { name: "Must reject Kiro", profileIds: [kiroId] })).status, 400);
    assert.equal((await api(node, session, "PUT", `/provider-profiles/${kiroId}/sharing`, { shared: true })).status, 400);
    assert.equal((await api(node, session, "GET", `/provider-profiles/${kiroId}/providers`)).status, 400);
    const memberCreated = await api<{ oneTimePassword: string }>(node, session, "POST", "/users", { username: "profile-member", email: "profile-member@example.test" });
    assert.equal(memberCreated.status, 201);
    const login = await fetch(`${node.url}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "profile-member", password: memberCreated.body.oneTimePassword }) });
    assert.equal(login.status, 200);
    const member = { cookie: login.headers.get("set-cookie")!.split(";")[0], csrfToken: (await login.json() as { csrfToken: string }).csrfToken };
    const changed = await fetch(`${node.url}/api/auth/change-password`, { method: "POST", headers: { Cookie: member.cookie, "x-csrf-token": member.csrfToken, "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword: memberCreated.body.oneTimePassword, newPassword: "synthetic-provider-profile-password" }) });
    assert.equal(changed.status, 204);
    const memberList = await api<{ profiles: Array<{ id: string }> }>(node, member, "GET", "/provider-profiles");
    assert.deepEqual(memberList.body.profiles, []);
    for (const [method, endpoint, body] of [
      ["GET", `/provider-profiles/${id}/status`, undefined],
      ["GET", `/provider-profiles/${kiroId}/status`, undefined],
      ["POST", `/provider-profiles/${kiroId}/login`, {}],
      ["DELETE", `/provider-profiles/${kiroId}/login`, undefined],
      ["POST", `/provider-profiles/${kiroId}/logout`, {}],
      ["DELETE", `/provider-profiles/${kiroId}`, undefined],
      ["GET", `/provider-profiles/${id}/providers`, undefined],
      ["POST", `/provider-profiles/${id}/providers/zai/login`, { methodId: "api_key" }],
      ["DELETE", `/provider-profiles/${id}/providers/zai`, undefined],
      ["POST", `/provider-profiles/${id}/login`, {}],
      ["POST", `/provider-profiles/${id}/logout`, {}],
      ["PUT", `/provider-profiles/${id}/sharing`, { shared: true }],
      ["DELETE", `/provider-profiles/${id}`, undefined],
    ] as const) assert.equal((await api(node, member, method, endpoint, body)).status, 404);
    assert.equal((await api(node, member, "PUT", "/provider-profiles/selection", { provider: "openai-codex", scope: "default", scopeId: "", profileId: id })).status, 404);
    assert.equal((await api(node, session, "PUT", `/provider-profiles/${id}/sharing`, { shared: true })).status, 200);
    const interactive = await api<{ profiles: Array<{ id: string }> }>(node, session, "GET", "/provider-profiles/available?usage=interactive");
    assert.equal(interactive.body.profiles.some((item) => item.id === id), true, "sharing a profile for automation does not take it from its owner");
    const automation = await api<{ profiles: Array<{ id: string }> }>(node, session, "GET", "/provider-profiles/available?usage=automation");
    assert.equal(automation.body.profiles.some((item) => item.id === id), true);
    const memberAutomation = await api<{ profiles: Array<{ id: string }> }>(node, member, "GET", "/provider-profiles/available?usage=automation");
    assert.equal(memberAutomation.body.profiles.some((item) => item.id === id), true);
    assert.equal((await api(node, member, "GET", `/provider-profiles/${id}/status`)).status, 404);
    assert.equal((await api(node, member, "POST", `/provider-profiles/${id}/status`)).status, 404, "sharing for automation does not allow another user to check or renew the sign-in");
    assert.equal((await api(node, member, "PUT", `/provider-profiles/${id}/sharing`, { shared: false })).status, 404);
    assert.equal((await api(node, session, "PUT", "/provider-profiles/selection", { provider: "openai-codex", scope: "default", scopeId: "", profileId: id })).status, 200, "its owner may still choose it for their own turns");
    assert.equal((await api(node, session, "PUT", `/provider-profiles/${id}/sharing`, { shared: false })).status, 200);
    const state = await api<{ signedIn: boolean }>(node, session, "GET", `/provider-profiles/${id}/status`);
    assert.equal(state.body.signedIn, false);
    const invalid = await api(node, session, "PUT", "/provider-profiles/selection", { provider: "openai-codex", scope: "project", scopeId: "nonexistent", profileId: id });
    assert.equal(invalid.status, 404);
    const foreignCluster = await api(node, session, "PUT", "/provider-profiles/selection", { provider: "openai-codex", scope: "cluster", scopeId: "00000000-0000-4000-8000-0000000000c9", profileId: id });
    assert.equal(foreignCluster.status, 404, "a cluster choice needs a cluster the account belongs to");
    const selected = await api(node, session, "PUT", "/provider-profiles/selection", { provider: "openai-codex", scope: "default", scopeId: "", profileId: id });
    assert.equal(selected.status, 200);
    assert.equal((await api(node, session, "DELETE", `/provider-profiles/${id}`)).status, 409);
    assert.equal((await api(node, session, "PUT", "/provider-profiles/selection", { provider: "openai-codex", scope: "default", scopeId: "", profileId: null })).status, 200);
    assert.equal((await api(node, session, "DELETE", `/provider-profiles/${id}`)).status, 200);
    assert.equal((await api(node, session, "GET", `/provider-profiles/${id}/status`)).status, 404);
  } finally { await stopDevNode(server); await rm(root, { recursive: true, force: true }); }
});
