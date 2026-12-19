import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addRule, knowledgeDirectory, listProposals, readNotes, writeNote, writeProposal, type KnowledgeProposal } from "../src/project-knowledge.js";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

type Knowledge = { subjects: Array<{ slug: string; rules: Array<{ id: string; text: string }> }>; proposals: KnowledgeProposal[] };

test("knowledge routes list, accept and dismiss proposals", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-knowledge-"));
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const project = projectNamed(node, "Infra Scripts");
  const server = await startDevNode(environment, node);
  const auth = await signIn(environment, node);
  const base = `/projects/${project.id}/knowledge`;
  const proposal = (id: string, fields: Partial<KnowledgeProposal>): KnowledgeProposal => ({ id, action: "add", subject: "database-access", text: `Rule ${id}`, evidence: "two conversations", created: new Date().toISOString(), source: "conv-1", ...fields });
  try {
    const empty = await api<Knowledge>(node, auth, "GET", base);
    assert.deepEqual([empty.status, empty.body.subjects, empty.body.proposals], [200, [], []], "a project without the folder has nothing");
    assert.equal((empty.body as Knowledge & { generalRemovable: boolean }).generalRemovable, false, "a seeded node holds no Joint Bob source");

    const created = await api<{ project: { id: string; path: string } }>(node, auth, "POST", "/projects", { name: "Rule organizer fixture", path: path.join(environment.home, "rule-organizer") });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const scanProject = created.body.project;
    const scanBase = `/projects/${scanProject.id}/knowledge`;
    const setup = await api<{ guideLinked: boolean; topics: unknown[] }>(node, auth, "POST", `${scanBase}/index`, {});
    assert.equal(setup.status, 200);
    assert.deepEqual(setup.body, { guideLinked: true, topics: [] });
    assert.match(readFileSync(path.join(scanProject.path, "AGENTS.md"), "utf8"), /Rule organizer fixture[\s\S]*\.agents\/knowledge\/INDEX\.md/);
    const survivor = addRule(scanProject.path, { subject: "backups", text: "Verify backups before restoring.", evidence: "" });
    const duplicate = addRule(scanProject.path, { subject: "restores", text: survivor.text, evidence: "" });
    const pin = (pinned: boolean) => api(node, auth, "POST", `${scanBase}/rules/pin`, { subject: "restores", ruleId: duplicate.id, pinned });
    type Report = { id: string; days: number; changes: Array<{ id: string; rule: { id: string }; target: { id: string } }> };
    const scan = await api<Report>(node, auth, "POST", `${scanBase}/scan`, {});
    assert.equal(scan.status, 200, JSON.stringify(scan.body));
    assert.equal(scan.body.days, 90);
    const [change] = scan.body.changes;
    assert.deepEqual([change.rule.id, change.target.id], [duplicate.id, survivor.id]);
    assert.ok(existsSync(path.join(knowledgeDirectory(scanProject.path), "restores.md")), "scanning leaves the duplicate in place");
    const approve = () => api(node, auth, "POST", `${scanBase}/scan/${scan.body.id}/approve`, { changeId: change.id });
    assert.equal((await pin(true)).status, 200);
    assert.equal((await approve()).status, 409, "pinning after the scan protects the rule");
    assert.equal((await api(node, auth, "POST", `${scanBase}/rules/remove`, { scope: "project", subject: "restores", ruleId: duplicate.id })).status, 409);
    const pinnedScan = await api<Report>(node, auth, "POST", `${scanBase}/scan`, { days: 30 });
    assert.equal(pinnedScan.status, 200, JSON.stringify(pinnedScan.body));
    assert.equal(pinnedScan.body.days, 30);
    assert.deepEqual(pinnedScan.body.changes.map(item => [item.rule.id, item.target.id]), [[survivor.id, duplicate.id]], "a pinned duplicate is the survivor");
    assert.equal((await pin(false)).status, 200);
    const rescan = await api<Report>(node, auth, "POST", `${scanBase}/scan`, {});
    assert.equal((await api(node, auth, "POST", `${scanBase}/scan/${rescan.body.id}/approve`, { changeId: rescan.body.changes[0].id })).status, 200);
    assert.ok(!existsSync(path.join(knowledgeDirectory(scanProject.path), "restores.md")));
    assert.equal((await api(node, auth, "POST", `${scanBase}/rules/remove`, { scope: "project", subject: "backups", ruleId: survivor.id })).status, 200);
    assert.equal((await api(node, auth, "POST", `${scanBase}/scan`, { days: 0 })).status, 400);

    writeProposal(project.path, proposal("p1", {}));
    writeProposal(project.path, proposal("p2", { text: "Dismiss me" }));
    writeNote(project.path, { conversationId: "conv-1", updatedAt: new Date().toISOString(), problems: [], dismissed: [] });
    assert.deepEqual((await api<Knowledge>(node, auth, "GET", base)).body.proposals.map((item) => item.id).sort(), ["p1", "p2"]);

    const accepted = await api<Knowledge>(node, auth, "POST", `${base}/proposals/p1/accept`, { text: "Edited rule" });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.deepEqual(accepted.body.subjects.map((subject) => [subject.slug, subject.rules.map((rule) => rule.text)]), [["database-access", ["Edited rule"]]]);
    assert.match(readFileSync(path.join(knowledgeDirectory(project.path), "database-access.md"), "utf8"), /Edited rule/);
    assert.deepEqual(listProposals(project.path).map((item) => item.id), ["p2"]);

    const dismissed = await api<Knowledge>(node, auth, "POST", `${base}/proposals/p2/dismiss`, {});
    assert.equal(dismissed.status, 200);
    assert.deepEqual(dismissed.body.proposals, []);
    assert.deepEqual(readNotes(project.path)[0].dismissed, ["dismiss me"], "the source note remembers the dismissal");

    const rule = addRule(project.path, { subject: "deploys", text: "Old rule", evidence: "" });
    writeProposal(project.path, proposal("p3", { action: "remove", subject: "deploys", ruleId: rule.id, text: "Old rule", source: "cleanup" }));
    const removed = await api<Knowledge>(node, auth, "POST", `${base}/proposals/p3/accept`, {});
    assert.equal(removed.status, 200);
    assert.equal(existsSync(path.join(knowledgeDirectory(project.path), "deploys.md")), false, "accepting a removal deletes the rule");

    // A cleanup proposal for a rule that changed since it was flagged, or whose merge target is gone, is refused.
    const stale = addRule(project.path, { subject: "tests", text: "Run unit tests first.", evidence: "" });
    writeProposal(project.path, proposal("p4", { action: "remove", subject: "tests", ruleId: stale.id, text: "Run unit tests first.", source: "cleanup" }));
    const file = path.join(knowledgeDirectory(project.path), "tests.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("Run unit tests first.", "Run unit and type tests first."));
    assert.equal((await api(node, auth, "POST", `${base}/proposals/p4/accept`, {})).status, 409, "an edited rule is not removed by an old proposal");
    assert.match(readFileSync(file, "utf8"), /Run unit and type tests first\./);
    writeProposal(project.path, proposal("p5", { action: "merge", subject: "tests", ruleId: stale.id, mergeWith: "r-gone", text: "Run unit and type tests first.", source: "cleanup" }));
    assert.equal((await api(node, auth, "POST", `${base}/proposals/p5/accept`, {})).status, 409, "a merge whose target is gone is refused");

    assert.equal((await api(node, auth, "POST", `${base}/proposals/nope/accept`, {})).status, 404);
    assert.equal((await api(node, auth, "POST", `${base}/proposals/a%20b/accept`, {})).status, 400);
    writeProposal(project.path, proposal("p9", {}));
    assert.equal((await api(node, auth, "POST", `${base}/proposals/p9/accept`, { subject: "Bad Slug" })).status, 400);
    assert.equal((await api(node, auth, "GET", "/projects/not-a-project/knowledge")).status, 404);

    // A learned rule can be removed, and the removal is remembered so learning does not add it again.
    const learned = addRule(project.path, { subject: "deploys", text: "Wait for the lock before deploying.", evidence: "two hung deploys (conversation c1)" });
    const unlearned = await api<Knowledge>(node, auth, "POST", `${base}/rules/remove`, { scope: "project", subject: "deploys", ruleId: learned.id });
    assert.equal(unlearned.status, 200, JSON.stringify(unlearned.body));
    assert.equal(unlearned.body.subjects.some((subject) => subject.slug === "deploys"), false);
    assert.deepEqual(JSON.parse(readFileSync(path.join(knowledgeDirectory(project.path), "removed-rules.json"), "utf8")), ["wait for the lock before deploying"]);
    assert.equal((await api(node, auth, "POST", `${base}/rules/remove`, { scope: "project", subject: "deploys", ruleId: learned.id })).status, 404);
    assert.equal((await api(node, auth, "POST", `${base}/rules/remove`, { scope: "general", subject: "deploys", ruleId: learned.id })).status, 409, "general rules are removed where Joint Bob's source is");
  } finally {
    await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("the scan uses observed conversation activity to apply the configured inactivity window", { timeout: 120_000 }, async () => {
  const { mkdir } = await import("node:fs/promises");
  const { randomUUID } = await import("node:crypto");
  const { claudeProjectDir } = await import("../src/session-paths.js");
  const { openNodeDatabase } = await import("../src/node-database.js");
  const { save } = await import("../src/settings-store.js");
  const { systemAiDefaults } = await import("../src/system-ai-config.js");
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-rule-history-"));
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const config = systemAiDefaults();
  config.operations.knowledge = { harnessId: "claude", provider: "claude", modelId: "sonnet", thinkingLevel: "low" };
  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  try { save(db, "systemAI", JSON.stringify(config)); }
  finally { db.close(); }
  const server = await startDevNode(environment, node, {
    JOINT_BOB_TEST_ENGINE_LOG: path.join(root, "reviewer.log"),
    JOINT_BOB_TEST_ENGINE_DETAIL_LOG: path.join(root, "reviewer-detail.log"),
    JOINT_BOB_TEST_ENGINE_REPLY: '{"used":[{"ruleIndex":0,"messageIndex":1}],"uncertain":[]}',
  });
  try {
    const auth = await signIn(environment, node);
    const created = await api<{ project: { id: string; path: string } }>(node, auth, "POST", "/projects", { name: "Usage fixture", path: path.join(environment.home, "usage-fixture") });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const project = created.body.project;
    const rule = addRule(project.path, { subject: "backups", text: "Verify backups before restoring.", evidence: "" }, "2020-01-01");
    const folder = claudeProjectDir(project.path, path.join(environment.home, ".claude", "projects"));
    await mkdir(folder, { recursive: true });
    const day = 86_400_000;
    const date = (age: number) => new Date(Date.now() - age * day).toISOString();
    const observed = date(45);
    for (const [timestamp, answer] of [[observed, "Verified the backup checksum before restoring."], [date(120), "Updated the documentation."]]) {
      const sessionId = randomUUID();
      const messages = [["user", "Finish the maintenance task."], ["assistant", answer]].map(([role, text]) => ({
        type: role, uuid: randomUUID(), timestamp, cwd: project.path, sessionId, message: { role, content: [{ type: "text", text }] },
      }));
      writeFileSync(path.join(folder, sessionId + ".jsonl"), messages.map(message => JSON.stringify(message)).join("\n") + "\n");
    }
    type Report = { days: number; historyComplete: boolean; rules: Array<{ lastUsed: string }>; changes: Array<{ rule: { id: string }; action: string }> };
    const base = `/projects/${project.id}/knowledge/scan`;
    const normal = await api<Report>(node, auth, "POST", base, {});
    assert.equal(normal.status, 200, JSON.stringify(normal.body));
    assert.equal(normal.body.historyComplete, true);
    assert.equal(normal.body.rules[0].lastUsed, observed);
    assert.deepEqual(normal.body.changes, []);
    const short = await api<Report>(node, auth, "POST", base, { days: 30 });
    assert.equal(short.status, 200, JSON.stringify(short.body));
    assert.deepEqual(short.body.changes.map(change => [change.rule.id, change.action]), [[rule.id, "remove"]], JSON.stringify(short.body));
    assert.match(readFileSync(path.join(root, "reviewer-detail.log"), "utf8"), /Verified the backup checksum before restoring/);
  } finally {
    await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("startup migrates existing project knowledge and resumes safely on another start", { timeout: 120_000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-knowledge-migration-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const environment = await seedDevEnvironment(root, 1);
  const [node] = environment.nodes;
  const legacy = projectNamed(node, "Infra Scripts");
  const empty = projectNamed(node, "Joint Bob");
  const directory = knowledgeDirectory(legacy.path);
  mkdirSync(directory, { recursive: true });

  const guide = path.join(legacy.path, "AGENTS.md");
  const index = path.join(directory, "INDEX.md");
  const topic = path.join(directory, "deploys.md");
  const existingGuide = "# Infra Scripts\n\nInfrastructure setup instructions.\n";
  const originalTopic = "# deploys\n\nDeployment rules.\n\n## r-legacy\n<!-- pinned -->\n\nCheck the lock.\n\nEvidence: two conversations · Added 2026-09-01\n";
  const proposal: KnowledgeProposal = { id: "keep", action: "remove", subject: "deploys", ruleId: "r-legacy", text: "Check the lock.", evidence: "", created: new Date().toISOString(), source: "cleanup" };
  writeFileSync(guide, existingGuide);
  writeFileSync(index, "# Old index\n");
  writeFileSync(topic, originalTopic);
  writeProposal(legacy.path, proposal);
  writeFileSync(path.join(empty.path, "README.md"), "# Joint Bob\n");
  const emptyGuide = path.join(empty.path, "AGENTS.md");
  const outsideGuide = path.join(root, "outside.md");
  writeFileSync(outsideGuide, "Leave this file alone.\n");
  symlinkSync(outsideGuide, emptyGuide);

  const server = await startDevNode(environment, node);
  try {
    const migrated = readFileSync(topic, "utf8");
    assert.match(migrated, /^---\nname: deploys\ndescription: Deployment rules\.\n---\n\n/);
    assert.ok(migrated.endsWith(originalTopic));
    assert.match(readFileSync(index, "utf8"), /\[deploys\]\(deploys\.md\).*\(1 rule\)/);
    assert.ok(readFileSync(guide, "utf8").startsWith(existingGuide));
    assert.match(readFileSync(guide, "utf8"), /\.agents\/knowledge\/INDEX\.md/);
    assert.deepEqual(listProposals(legacy.path), [proposal]);

    const auth = await signIn(environment, node);
    const opened = await api(node, auth, "GET", `/projects/${legacy.id}/knowledge/topics/deploys`);
    assert.equal(opened.status, 200);
    assert.deepEqual(opened.body, {
      slug: "deploys", description: "Deployment rules.", links: [],
      rules: [{ id: "r-legacy", text: "Check the lock.", evidence: "two conversations", added: "2026-09-01", pinned: true }],
    });
    assert.equal(readFileSync(outsideGuide, "utf8"), "Leave this file alone.\n");
    assert.ok(!existsSync(knowledgeDirectory(empty.path)));
  } finally { await stopDevNode(server); }

  unlinkSync(emptyGuide);
  const files = [guide, index, topic];
  const past = new Date("2026-10-01T00:00:00Z");
  for (const file of files) utimesSync(file, past, past);
  const restarted = await startDevNode(environment, node);
  try {
    assert.deepEqual(files.map(file => statSync(file).mtimeMs), files.map(() => past.getTime()));
    assert.match(readFileSync(emptyGuide, "utf8"), /Joint Bob[\s\S]*\[README.md\]\(README.md\)[\s\S]*\.agents\/knowledge\/INDEX\.md/);
    assert.ok(existsSync(path.join(knowledgeDirectory(empty.path), "INDEX.md")));
  } finally { await stopDevNode(restarted); }
});
