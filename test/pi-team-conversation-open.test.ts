import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAdministrator, localAccountIdForUsername } from "../src/auth.js";
import { teamConversation } from "../src/assistant-teams/runtime.js";
import { getClusterNode } from "../src/cluster.js";
import { personalAssistantDatabase } from "../src/personal-assistants.js";
import { createSubscriptionPool, setSubscriptionPoolChoice } from "../src/provider-profiles/pools.js";
import { createProviderProfile } from "../src/provider-profiles/store.js";
import { addProject } from "../src/store.js";

// A page on another machine opens a team conversation over a relayed socket, which carries no account.
test("a team conversation opens on its assistant owner's pool when no account opens it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "pi-team-open-"));
  try {
    await getClusterNode();
    createAdministrator("team-owner", "Synthetic-password-123!", false);
    const owner = localAccountIdForUsername("team-owner")!;
    const project = await addProject("Team open", root, { writeInstructions: false });
    const profile = createProviderProfile(owner, { label: "Team Claude", provider: "claude" });
    const pool = createSubscriptionPool(owner, { name: "Team pool", profileIds: [profile.id], fallbackModels: {} });
    setSubscriptionPoolChoice(owner, { scope: "default", scopeId: "", poolId: pool.id });

    const conversationId = "00000000-0000-4000-8000-000000000001";
    const db = await personalAssistantDatabase();
    db.prepare("INSERT INTO personal_assistants (id,account_id,project_id,engine,session_id,name,created_at) VALUES ('chief',?,?,'pi','chief-home','Chief',?)")
      .run(owner, project.id, new Date().toISOString());
    assert.equal(await teamConversation(project.id, conversationId), null);
    db.prepare("INSERT INTO assistant_team_conversations (team_id,subject_id,assistant_id,project_id,engine,conversation_id) VALUES ('team','subject','chief',?,'pi',?)")
      .run(project.id, conversationId);

    const timestamp = new Date().toISOString();
    const sessionPath = path.join(root, "team.jsonl");
    await writeFile(sessionPath, [
      { type: "session", version: 3, id: conversationId, cwd: root, timestamp },
      { type: "model_change", id: "model", parentId: null, timestamp, provider: "anthropic", modelId: "claude-opus-4-5" },
      { type: "message", id: "message", parentId: "model", timestamp, message: { role: "user", content: [{ type: "text", text: "Hello" }], timestamp: Date.now() } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");

    const { createPiSession } = await import("../src/pi-service.js");
    // An ordinary conversation never borrows another person's pool. Its history still opens, as it must on a
    // machine it was moved to that is not signed in to its model's provider; a new one fails clearly.
    const ordinary = await createPiSession({ cwd: root, projectId: project.id, sessionPath, sessionId: conversationId, conversationId: "ordinary" });
    try { assert.equal(await ordinary.modelFromPool!(), false, "an ordinary conversation never borrows another person's pool"); }
    finally { ordinary.dispose(); }
    const handle = await createPiSession({ cwd: root, projectId: project.id, sessionPath, sessionId: conversationId, conversationId });
    try { assert.equal(await handle.modelFromPool!(), true); }
    finally { handle.dispose(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});
