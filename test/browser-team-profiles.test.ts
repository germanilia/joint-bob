import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { BrowserStore } from "../src/browser-store.js";
import { resolveDataDirectory } from "../src/data-directory.js";
import { openNodeDatabase } from "../src/node-database.js";

const at = (projectId: string, conversationId: string) => ({ nodeId: randomUUID(), projectId, conversationId, workspaceId: null });

// 5 December: the Chief signed in to a health site in the morning's conversation. The evening's request
// ran in a new conversation of the same team, was refused the profile, and asked the person to share it.
test("a browser profile made in a team's conversation is the whole team's, including ones made before", () => {
  const db = openNodeDatabase(path.join(resolveDataDirectory(), "node.db"));
  const team = randomUUID(), solo = randomUUID();
  const before = new BrowserStore();
  const earlier = before.createProfile(team, "Health site");
  before.grantProfileAccess(earlier.id, { scope: "conversation", projectId: team, conversationId: "morning" });
  before.close();
  db.exec("CREATE TABLE IF NOT EXISTS assistant_team_projects (project_id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, executor_account_id TEXT NOT NULL)");
  db.prepare("INSERT INTO assistant_team_projects VALUES (?,?,?)").run(team, randomUUID(), "admin");
  db.close();

  const store = new BrowserStore();
  assert.equal(store.isTeamProject(team), true);
  assert.equal(store.isTeamProject(solo), false);
  assert.equal(store.profileUsable(earlier.id, at(team, "evening")), true, "the morning's sign-in reaches the evening's request");
  assert.equal(store.profileUsable(earlier.id, at(solo, "evening")), false, "and no other project");
  // Unsharing it afterwards stays: the one-time share does not come back on restart.
  store.revokeProfileAccess(earlier.id, { scope: "project", projectId: team });
  store.close();
  const again = new BrowserStore();
  assert.equal(again.profileUsable(earlier.id, at(team, "evening")), false);
  again.close();
});
