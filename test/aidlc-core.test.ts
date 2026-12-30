import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { aidlcCatalog, aidlcConfigSchema, recommendedAidlcConfig } from "../src/aidlc/schema.js";
import { applyAidlcRepoPlan, buildAidlcRepoPlan, detectLegacyAidlc, readProjectAidlcConfig, renderAidlcWorkflowGuide } from "../src/aidlc/repo-files.js";
import { DatabaseSync } from "node:sqlite";
import { createAutomation, deleteWebhook, getWebhook, listWebhooks, updateAutomation, webhookInputSchema } from "../src/webhooks.js";
import { aidlcProjectBindingsSchema, describeAidlcAutomations, desiredAidlcAutomations, getProjectAidlcBindings, listManagedAidlcAutomations, setManagedHooks, reconcileProjectAidlcAutomations, setProjectAidlcBindings, type AidlcAutomationCommands } from "../src/aidlc/automations.js";
import { classifyAidlcWork } from "../src/aidlc/classify.js";
import { matchJobs } from "../src/aidlc/existing.js";
import { buildAidlcConversationPrompt, buildHandoffIssuePayload, evaluateMergeClassification, suggestAidlcSetup } from "../src/aidlc/launch.js";

const execFileAsync = promisify(execFile);

/** Saves straight to the database, standing in for the server's automation commands. */
const disconnected: number[] = [];
function commands(db: DatabaseSync): AidlcAutomationCommands {
  const engine = (input: { trigger: string; target: unknown }) => input.trigger === "schedule" ? (input.target as { engine?: string }).engine ?? "pi" : undefined;
  return {
    async create(input) { const saved = createAutomation(db, input, { ownerNodeId: "node-1", engine: engine(input) }); return { id: saved.webhook.id, secret: saved.secret }; },
    async update(id, input) { return { secret: updateAutomation(db, id, input, { ownerNodeId: "node-1", engine: engine(input) }).secret }; },
    async remove(id) { deleteWebhook(db, id); },
    async disconnect(hooks) { disconnected.push(...hooks.map((hook) => hook.id)); },
  };
}

async function initGitRepo(dir: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main"], { cwd: dir });
  await execFileAsync("git", ["config", "user.email", "test@example.test"], { cwd: dir });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: dir });
  await writeFile(path.join(dir, "README.md"), "# Demo\n", "utf8");
  await execFileAsync("git", ["add", "README.md"], { cwd: dir });
  await execFileAsync("git", ["commit", "-m", "chore: init"], { cwd: dir });
}

test("recommendedAidlcConfig validates cleanly and schema rejects secret fields", () => {
  const recommended = recommendedAidlcConfig();
  const parsed = aidlcConfigSchema.parse(recommended);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.modules.coreDelivery.enabled, true);
  assert.equal(parsed.modules.selfHealing.enabled, true);
  assert.equal(parsed.modules.opsReliability.enabled, true);
  assert.equal(parsed.modules.incidentIntake.enabled, false);
  assert.equal(parsed.modules.releases.enabled, false);
  assert.deepEqual(parsed.mergePolicy.autoMergeCategories, ["hotfix", "small_fix", "non_user_facing", "non_security"]);
  assert.equal(parsed.mergePolicy.requireHumanSignoffForUserFacing, true);
  assert.equal(parsed.mergePolicy.requireHumanSignoffForSecurity, true);
  assert.equal(parsed.mergePolicy.requireHumanSignoffOnAmbiguous, true);

  const withSecret = { ...recommended, secretToken: "ghp_1234567890" };
  assert.throws(() => aidlcConfigSchema.parse(withSecret));

  const catalog = aidlcCatalog();
  assert.ok(catalog.roles.length >= 6);
  assert.ok(catalog.workTypes.some((entry) => entry.id === "auto"));
  assert.ok(catalog.modules.length === 5);
});

test("detectLegacyAidlc finds legacy installation files and applyAidlcRepoPlan wipes them while preserving unrelated dirty edits", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jb-aidlc-repo-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await initGitRepo(dir);

  // Seed legacy v2.5.64 AI-DLC artifacts
  await writeFile(path.join(dir, ".aidlc-version"), "2.5.64\n", "utf8");
  await mkdir(path.join(dir, ".claude", "aidlc-common"), { recursive: true });
  await writeFile(path.join(dir, ".claude", "aidlc-common", "conductor.md"), "legacy", "utf8");
  await mkdir(path.join(dir, ".claude", "scopes"), { recursive: true });
  await writeFile(path.join(dir, ".claude", "scopes", "aidlc-feature.md"), "legacy", "utf8");
  await mkdir(path.join(dir, "aidlc-docs"), { recursive: true });
  await writeFile(path.join(dir, "aidlc-docs", "aidlc-state.md"), "legacy", "utf8");
  await execFileAsync("git", ["add", "."], { cwd: dir });
  await execFileAsync("git", ["commit", "-m", "chore: legacy aidlc"], { cwd: dir });

  // Unrelated dirty user edit that MUST NOT be staged or reverted
  await writeFile(path.join(dir, "README.md"), "# Demo with uncommitted user work\n", "utf8");
  await writeFile(path.join(dir, "notes.txt"), "untracked user note\n", "utf8");

  const legacy = await detectLegacyAidlc(dir);
  assert.ok(legacy.includes(".aidlc-version"));
  assert.ok(legacy.includes(".claude/aidlc-common"));
  assert.ok(legacy.includes(".claude/scopes/aidlc-feature.md"));
  assert.ok(legacy.includes("aidlc-docs"));

  const config = recommendedAidlcConfig();
  const plan = buildAidlcRepoPlan(config, legacy, true);
  assert.ok(plan.filesToWrite.some((file) => file.path === ".aidlc/config.json"));
  assert.ok(plan.filesToWrite.some((file) => file.path === ".github/workflows/aidlc-targeted-tests.yml"));
  assert.ok(plan.filesToWrite.some((file) => file.path === ".github/workflows/aidlc-merge-gate.yml"));
  assert.ok(plan.pathsToDelete.includes(".aidlc-version"));

  const applied = await applyAidlcRepoPlan(dir, config, { replaceLegacy: true, commit: true });
  assert.equal(applied.committed, true);
  assert.ok(applied.commitSha);
  assert.deepEqual(await detectLegacyAidlc(dir), []);

  const savedConfig = await readProjectAidlcConfig(dir);
  assert.deepEqual(savedConfig, config);

  // Verify unrelated dirty file and untracked note stayed untouched and uncommitted
  assert.equal(await readFile(path.join(dir, "README.md"), "utf8"), "# Demo with uncommitted user work\n");
  assert.equal(await readFile(path.join(dir, "notes.txt"), "utf8"), "untracked user note\n");
  const { stdout: statusOut } = await execFileAsync("git", ["status", "--porcelain"], { cwd: dir });
  assert.match(statusOut, /M README\.md/);
  assert.match(statusOut, /\?\? notes\.txt/);
  assert.doesNotMatch(statusOut, /\.aidlc\//);
});

test("reconcileProjectAidlcAutomations creates, updates idempotently preserving secrets, removes disabled modules, and leaves custom automations untouched", async () => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "proj-1", name: "Example App" };

  // Seed a custom user automation that AI-DLC must NEVER delete or mutate
  const custom = createAutomation(db, webhookInputSchema.parse({
    name: "Billing alerts",
    target: { kind: "project", projectId: project.id, engine: "claude" },
    context: "Custom billing script",
    trigger: "webhook",
  }));

  setProjectAidlcBindings(db, project.id, {
    repoSlug: "example-org/app",
    implementerAccountId: "11111111-1111-4111-8111-111111111111",
    reviewerAccountId: "22222222-2222-4222-8222-222222222222",
    notificationsAccountId: null,
    engine: "claude",
  });
  const bindings = getProjectAidlcBindings(db, project.id);
  assert.equal(bindings.repoSlug, "example-org/app");

  const config = recommendedAidlcConfig();
  const first = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  assert.equal(first.created.length, 5);
  assert.equal(first.updated.length, 0);
  assert.equal(first.deleted.length, 0);
  assert.ok(first.secrets.size >= 3);

  const secretHashBefore = (db.prepare("SELECT secret_hash FROM webhooks WHERE name = ?").get("AI-DLC Issue Implementer") as { secret_hash: string }).secret_hash;

  // Second reconcile with updated config preserves secret hash and removes disabled module automations
  const updatedConfig = {
    ...config,
    modules: {
      ...config.modules,
      selfHealing: { enabled: false },
      incidentIntake: { enabled: true },
    },
  };
  const second = await reconcileProjectAidlcAutomations(db, project, updatedConfig, commands(db));
  assert.equal(second.created.length, 1);
  assert.equal(second.deleted.length, 2);
  assert.equal(second.updated.length, 3);

  const secretHashAfter = (db.prepare("SELECT secret_hash FROM webhooks WHERE name = ?").get("AI-DLC Issue Implementer") as { secret_hash: string }).secret_hash;
  assert.equal(secretHashAfter, secretHashBefore);

  // Custom automation untouched
  const all = listWebhooks(db);
  assert.ok(all.some((hook) => hook.id === custom.webhook.id && hook.name === "Billing alerts"));
  // Reviewer uses separate reviewer identity
  const reviewer = all.find((hook) => hook.name === "AI-DLC PR Reviewer");
  assert.deepEqual(reviewer?.secretAccountIds, ["22222222-2222-4222-8222-222222222222"]);
  const implementer = all.find((hook) => hook.name === "AI-DLC Issue Implementer");
  assert.deepEqual(implementer?.secretAccountIds, ["11111111-1111-4111-8111-111111111111"]);
  db.close();
});

test("suggestAidlcSetup, buildAidlcConversationPrompt, evaluateMergeClassification, and buildHandoffIssuePayload enforce spec rules", async (t) => {
  const config = recommendedAidlcConfig();

  const secSuggestion = suggestAidlcSetup("Fix OAuth token validation bypass in auth middleware", config);
  assert.equal(secSuggestion.workType, "security_patch");
  assert.ok(secSuggestion.roles.includes("tech_lead"));

  const hotfixSuggestion = suggestAidlcSetup("Urgent hotfix for crash on empty cart", config);
  assert.equal(hotfixSuggestion.workType, "hotfix");

  const specs = "Add CSV export button on reports page";
  const prompt = buildAidlcConversationPrompt({ workType: "auto", roles: "auto", initialSpecs: specs }, config, suggestAidlcSetup(specs, config));
  assert.match(prompt, /awslabs\/aidlc-workflows/);
  assert.match(prompt, /Implement locally/i);
  assert.match(prompt, /Hand off/i);
  assert.match(prompt, /Add CSV export button on reports page/);

  // Merge classification rules
  assert.equal(
    evaluateMergeClassification({
      workType: "hotfix",
      userFacing: false,
      securityRelated: false,
      changedFiles: ["src/cart.ts"],
      diffLines: 14,
      ambiguous: false,
    }, config.mergePolicy).decision,
    "auto_merge",
  );
  assert.equal(
    evaluateMergeClassification({
      workType: "feature",
      userFacing: true,
      securityRelated: false,
      changedFiles: ["public/app/report.js"],
      diffLines: 45,
      ambiguous: false,
    }, config.mergePolicy).decision,
    "needs_human_signoff",
  );
  assert.equal(
    evaluateMergeClassification({
      workType: "bugfix",
      userFacing: false,
      securityRelated: true,
      changedFiles: ["src/auth/token.ts"],
      diffLines: 8,
      ambiguous: false,
    }, config.mergePolicy).decision,
    "needs_human_signoff",
  );
  assert.equal(
    evaluateMergeClassification({
      workType: "small_fix" as never,
      userFacing: false,
      securityRelated: false,
      changedFiles: ["src/util.ts"],
      diffLines: 10,
      ambiguous: true,
    }, config.mergePolicy).decision,
    "needs_human_signoff",
  );

  // Handoff payload chunking + path traversal guard
  const workspace = await mkdtemp(path.join(os.tmpdir(), "jb-aidlc-handoff-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(path.join(workspace, ".aidlc", "specs"), { recursive: true });
  await writeFile(path.join(workspace, ".aidlc", "specs", "plan.md"), `# Plan\n${"a".repeat(70_000)}`, "utf8");

  const payload = await buildHandoffIssuePayload(workspace, {
    title: "Add CSV export",
    summary: "User wants CSV export on reports page",
    workType: "feature",
    roles: ["tech_lead", "qa_reviewer"],
    artifactPaths: [".aidlc/specs/plan.md"],
  }, config);
  assert.ok(payload.labels.includes("aidlc-handoff"));
  assert.ok(payload.labels.includes("ai-task"));
  assert.ok(payload.body.includes(".aidlc/specs/plan.md"));
  assert.ok(payload.comments.length >= 2, "large artifact must chunk across comments under GitHub 65k limit");
  assert.ok(payload.comments.every((comment) => comment.length < 62_000));

  await assert.rejects(
    () => buildHandoffIssuePayload(workspace, {
      title: "Bad path",
      summary: "Traversal",
      workType: "bugfix",
      roles: ["tech_lead"],
      artifactPaths: ["../outside.md"],
    }, config),
    /outside/i,
  );
});

test("the launch prompt fits its questions to the people taking part and keeps an overridden type", () => {
  const config = recommendedAidlcConfig();
  const suggestion = suggestAidlcSetup("Fix the export crash", config);
  const chosen = buildAidlcConversationPrompt({ workType: "hotfix", roles: ["product_pm"], initialSpecs: "Fix the export crash" }, config, suggestion);
  assert.match(chosen, /Work type: hotfix \(chosen by the user\)/);
  assert.match(chosen, /Taking part in this conversation:\n- Product \/ PM: ask about the problem, the users/);
  assert.doesNotMatch(chosen, /Architect: ask about/, "a role that is absent gets no questions");

  const automatic = buildAidlcConversationPrompt({ workType: "auto", roles: "auto", initialSpecs: "Fix the export crash" }, config, suggestion);
  assert.match(automatic, /Work type: bugfix \(classified automatically\)/);
  assert.match(automatic, /has not said who is taking part\. Ask that first/);
});

test("a PoC brings in the designer and stays a demo: no hand-off, no merge into a delivery branch", () => {
  const config = recommendedAidlcConfig();
  assert.ok(aidlcCatalog().roles.some((role) => role.id === "designer"));
  assert.ok(config.enabledScopes.includes("poc"));
  const specs = "Build a PoC of the claims portal for a customer";
  const suggestion = suggestAidlcSetup(specs, config);
  assert.equal(suggestion.workType, "poc");
  assert.deepEqual(suggestion.roles, ["product_pm", "designer", "tech_lead"], "the PoC's people take part even when the roles pool does not list them");

  const prompt = buildAidlcConversationPrompt({ workType: "poc", roles: ["designer"], initialSpecs: specs }, config, suggestion);
  assert.match(prompt, /Designer: ask about/);
  assert.match(prompt, /AWS's `poc` scope/);
  assert.match(prompt, /never merge or push it to a development or production branch/);
  assert.match(prompt, /holds no real customer data/);
  assert.doesNotMatch(prompt, /Hand off to automation/);
  assert.match(renderAidlcWorkflowGuide(config, false), /## PoC path/);

  const without = { ...config, enabledScopes: ["feature" as const] };
  assert.equal(suggestAidlcSetup(specs, without).workType, "feature", "a project without PoC ticked does not get one");
  assert.doesNotMatch(renderAidlcWorkflowGuide(without, false), /## PoC path/);
});

test("classification uses the decision model's answer and says when only keywords decided", async () => {
  const config = { ...recommendedAidlcConfig(), enabledScopes: ["feature" as const, "bugfix" as const] };
  let offered: string[] = [];
  const byModel = await classifyAidlcWork("Let people reset a forgotten token page", config, async (_specs, criteria) => {
    offered = Object.keys(criteria);
    return { choice: "feature", confidence: 0.91 };
  });
  assert.deepEqual(offered, ["feature", "bugfix"], "only the project's enabled types are offered");
  assert.equal(byModel.workType, "feature");
  assert.match(byModel.reason, /91% sure/);

  const byKeywords = await classifyAidlcWork("Fix the broken export", config, async () => { throw new Error("offline"); });
  assert.equal(byKeywords.workType, "bugfix");
  assert.match(byKeywords.reason, /keywords only/);
});

test("per-automation settings survive every reconcile", async () => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-settings", name: "Settings" };
  const config = aidlcConfigSchema.parse({
    ...recommendedAidlcConfig(),
    automations: {
      "core.pr_reviewer": { prompt: "Review it. Always check the changelog." },
      "self_healing.pipeline_fixer": { enabled: false },
      "ops.reliability_digest": { schedule: { frequency: "hourly", intervalHours: 6, hour: 0, minute: 15, weekday: 1, timezone: "UTC" } },
    },
  });
  for (let round = 0; round < 2; round += 1) {
    const { automations } = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
    const bySlot = new Map(automations.map((item) => [item.slotKey, item.webhook]));
    assert.equal(bySlot.has("self_healing.pipeline_fixer"), false);
    assert.match(bySlot.get("core.pr_reviewer")!.context, /^Review it\. Always check the changelog\.$/);
    assert.equal(bySlot.get("ops.reliability_digest")!.schedule!.intervalHours, 6);
  }
  db.close();
});

test("a save keeps what was set in the Automations screen", async () => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-keep", name: "Keep" };
  const config = recommendedAidlcConfig();
  const first = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  const hook = first.automations.find((item) => item.slotKey === "core.pr_reviewer")!.webhook;
  const senders = { fields: ["sender.login"], allowed: [{ value: "me", label: "" }] };
  assert.equal(hook.routingScope, "all", "with no agent picked, a job is routed by Full Auto");
  // Picking an agent in the Automations screen takes the job off Full Auto.
  db.prepare("UPDATE webhooks SET enabled=0, routing_scope=NULL, reasoning='high', engine='claude', senders=?, creator_account_id='person', execution_target='local', attachments=1 WHERE id=?").run(JSON.stringify(senders), hook.id);
  const second = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  const kept = second.automations.find((item) => item.slotKey === "core.pr_reviewer")!.webhook;
  assert.equal(kept.enabled, false);
  assert.equal(kept.reasoning, "high");
  assert.deepEqual(kept.senders, senders, "a restricted webhook stays restricted");
  assert.equal(kept.creatorAccountId, "person");
  assert.equal(kept.attachments, true);
  assert.equal(kept.target.kind === "project" && kept.target.engine, "claude");
  db.close();
});

test("changing or clearing a bound account takes back the earlier one and keeps accounts added in Automations", async () => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-accounts", name: "Accounts" };
  const config = recommendedAidlcConfig();
  const [first, second, added] = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`);
  const bind = (implementerAccountId: string | null) => setProjectAidlcBindings(db, project.id, {
    repoSlug: null, implementerAccountId, reviewerAccountId: null, tasksAccountId: null, notificationsAccountId: null, notifications: { channel: "none", serviceId: null, destination: "" }, existing: {}, engine: null,
  });
  const implementer = async () => (await reconcileProjectAidlcAutomations(db, project, config, commands(db)))
    .automations.find((item) => item.slotKey === "core.issue_implementer")!.webhook;

  bind(first);
  const hook = await implementer();
  db.prepare("UPDATE webhooks SET secret_account_ids=? WHERE id=?").run(JSON.stringify([first, added]), hook.id);
  bind(second);
  assert.deepEqual((await implementer()).secretAccountIds, [second, added]);
  bind(null);
  assert.deepEqual((await implementer()).secretAccountIds, [added]);
  db.close();
});

test("a save refuses before changing anything, never follows links out of the project, and removes workflows it no longer needs", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jb-aidlc-safe-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "jb-aidlc-outside-"));
  t.after(() => Promise.all([rm(dir, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })]));
  await initGitRepo(dir);
  await mkdir(path.join(outside, "aidlc-shared"), { recursive: true });
  await mkdir(path.join(dir, ".claude"), { recursive: true });
  await symlink(outside, path.join(dir, ".claude", "skills"));
  assert.deepEqual(await detectLegacyAidlc(dir), [], "a skill behind a link out of the project is not ours to delete");

  const config = recommendedAidlcConfig();
  await writeFile(path.join(dir, ".gitignore"), ".aidlc/\n", "utf8");
  await mkdir(path.join(dir, "aidlc-docs"), { recursive: true });
  await writeFile(path.join(dir, "aidlc-docs", "spec.md"), "untracked work\n", "utf8");
  await assert.rejects(applyAidlcRepoPlan(dir, config, { replaceLegacy: true }), /Git ignores \.aidlc/);
  assert.equal(await readFile(path.join(dir, "aidlc-docs", "spec.md"), "utf8"), "untracked work\n", "nothing was deleted");

  await rm(path.join(dir, ".gitignore"));
  // Deleting a folder Git never tracked must not break the commit.
  assert.equal((await applyAidlcRepoPlan(dir, config, { replaceLegacy: true })).committed, true);

  const gate = path.join(dir, ".github", "workflows", "aidlc-merge-gate.yml");
  await writeFile(gate, "my own edit\n", "utf8");
  await assert.rejects(applyAidlcRepoPlan(dir, config), /uncommitted changes/);
  assert.equal(await readFile(gate, "utf8"), "my own edit\n");
  await execFileAsync("git", ["checkout", "--", ".github"], { cwd: dir });

  await applyAidlcRepoPlan(dir, { ...config, modules: { ...config.modules, coreDelivery: { enabled: false } } });
  await assert.rejects(readFile(gate, "utf8"), /ENOENT/);
  assert.equal((await execFileAsync("git", ["status", "--porcelain", "--", ".github"], { cwd: dir })).stdout, "");

  assert.throws(() => aidlcConfigSchema.parse({ ...config, labels: { ...config.labels, needsDecision: 'x"\n  run: evil' } }));
});

test("the generated merge gate merges only an approved, tested, small change outside protected paths", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jb-aidlc-gate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = recommendedAidlcConfig();
  const files = buildAidlcRepoPlan(config, [], false).filesToWrite;
  const workflow = files.find((file) => file.path.endsWith("aidlc-merge-gate.yml"))!.content;
  const script = workflow.slice(workflow.indexOf("        run: |\n") + 15, workflow.indexOf("# Managed by")).replace(/^ {10}/gm, "");
  await mkdir(path.join(dir, ".aidlc"), { recursive: true });
  await writeFile(path.join(dir, ".aidlc", "config.json"), JSON.stringify(config), "utf8");
  await writeFile(path.join(dir, "gate.sh"), script, "utf8");
  await writeFile(path.join(dir, "gh"), `#!/bin/bash
case "$*" in
  "pr merge"*) echo "$*" > merged; exit 0 ;;
  "pr view"*) data=labels ;;
  */reviews*) data=reviews ;;
  */comments*) data=comments ;;
  */files*) data=files ;;
esac
jq -r "\${@: -1}" "$data.json"
`, { mode: 0o755 });

  const good = {
    labels: { labels: [{ name: "aidlc-auto-merge" }] },
    reviews: [{ state: "APPROVED", commit_id: "abc", author_association: "COLLABORATOR" }],
    comments: [{ user: { login: "github-actions[bot]" }, body: "Targeted tests passed.\n<!-- aidlc-targeted-tests:abc -->" }],
    files: [{ filename: "src/app.ts", changes: 12 }],
  };
  const run = async (change: Partial<Record<keyof typeof good, unknown>> = {}) => {
    for (const [name, value] of Object.entries({ ...good, ...change })) await writeFile(path.join(dir, `${name}.json`), JSON.stringify(value), "utf8");
    await rm(path.join(dir, "merged"), { force: true });
    const { stdout } = await execFileAsync("bash", ["gate.sh"], { cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PR_NUMBER: "7", HEAD_SHA: "abc", GITHUB_REPOSITORY: "o/r" } });
    return { merged: existsSync(path.join(dir, "merged")), stdout };
  };

  assert.equal((await run()).merged, true);
  assert.match(await readFile(path.join(dir, "merged"), "utf8"), /--match-head-commit abc/);
  const refused: Array<[RegExp, Parameters<typeof run>[0]]> = [
    [/Label needs-decision/, { labels: { labels: [{ name: "needs-decision" }] } }],
    [/Nobody with access approved/, { reviews: [] }],
    [/Nobody with access approved/, { reviews: [{ ...good.reviews[0], commit_id: "old" }] }],
    [/Nobody with access approved/, { reviews: [{ ...good.reviews[0], author_association: "NONE" }] }],
    [/Changes were requested/, { reviews: [...good.reviews, { ...good.reviews[0], state: "CHANGES_REQUESTED" }] }],
    [/No passing targeted tests/, { comments: [{ ...good.comments[0], user: { login: "stranger" } }] }],
    [/Protected path auth\//, { files: [{ filename: "src/auth/session.ts", changes: 1 }] }],
    [/Protected path \.aidlc\//, { files: [{ filename: ".aidlc/config.json", changes: 1 }] }],
    [/Protected path \.github\//, { files: [{ filename: ".github/workflows/ci.yml", changes: 1 }] }],
    [/Protected path migrations\//, { files: [{ filename: "src/x.ts", previous_filename: "migrations/1.sql", changes: 1 }] }],
    [/900 lines changed/, { files: [{ filename: "src/app.ts", changes: 900 }] }],
    [/13 files changed/, { files: Array.from({ length: 13 }, (_, index) => ({ filename: `src/${index}.ts`, changes: 1 })) }],
  ];
  for (const [reason, change] of refused) {
    const result = await run(change);
    assert.equal(result.merged, false, String(reason));
    assert.match(result.stdout, reason);
  }
});

test("code and tasks can live in different tools, and only GitHub gets the merge gate", async (t) => {
  const connections = { code: { provider: "gitlab", notes: "" }, tasks: { provider: "jira", location: "APP", notes: "Use the Story type." } };
  const config = aidlcConfigSchema.parse({ ...recommendedAidlcConfig(), connections });
  const [code, tasks] = ["1", "2"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`);
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-mixed", name: "Mixed" };
  setProjectAidlcBindings(db, project.id, { repoSlug: "team/app", implementerAccountId: code, reviewerAccountId: null, tasksAccountId: tasks, notificationsAccountId: null, notifications: { channel: "none", serviceId: null, destination: "" }, existing: {}, engine: null });
  const { automations } = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  for (const { webhook } of automations) {
    assert.match(webhook.context, /GitLab, repository team\/app/);
    assert.match(webhook.context, /Jira, APP.*Use the Story type\./);
    assert.deepEqual(webhook.secretAccountIds, [code, tasks]);
  }
  const reviewer = automations.find((item) => item.slotKey === "core.pr_reviewer")!.webhook;
  assert.match(reviewer.context, /Never merge and never turn on automatic merging: a person merges every merge request/);
  assert.doesNotMatch(reviewer.context, /aidlc-auto-merge/);
  const described = describeAidlcAutomations(project, config, getProjectAidlcBindings(db, project.id));
  assert.deepEqual(described.find((item) => item.slotKey === "core.issue_implementer")!.connect.map((place) => place.split(" ")[0]), ["Jira", "GitLab"]);
  assert.match(buildAidlcConversationPrompt({ workType: "feature", roles: "auto", initialSpecs: "x" }, config, suggestAidlcSetup("x", config)), /onto a Jira issue with the label `aidlc-handoff`/);
  db.close();

  // Moving a project off GitHub takes the GitHub-only workflows out of the repository.
  const dir = await mkdtemp(path.join(os.tmpdir(), "jb-aidlc-gitlab-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await initGitRepo(dir);
  const workflow = path.join(dir, ".github", "workflows", "aidlc-merge-gate.yml");
  await applyAidlcRepoPlan(dir, recommendedAidlcConfig());
  assert.equal(existsSync(workflow), true);
  await applyAidlcRepoPlan(dir, config);
  assert.equal(existsSync(workflow), false);
});

test("pipelines, errors and deployments can each be in a tool of their own, with their own account", async () => {
  const [code, builds, alerts] = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`);
  const recommended = recommendedAidlcConfig();
  const modules = Object.fromEntries(Object.keys(recommended.modules).map((id) => [id, { enabled: true }]));
  const config = aidlcConfigSchema.parse({ ...recommended, modules, connections: {
    code: { provider: "github" }, tasks: { provider: "github" },
    pipelines: { provider: "jenkins", location: "shop/build" }, errors: { provider: "sentry", location: "acme/shop", notes: "Only production." }, deployments: { provider: "github", location: "acme/infra" },
  } });
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-sources", name: "Sources" };
  const bindings = { repoSlug: "acme/shop", implementerAccountId: code, reviewerAccountId: null, tasksAccountId: null, pipelinesAccountId: builds, errorsAccountId: alerts, deploymentsAccountId: null, notificationsAccountId: null, notifications: { channel: "none" as const, serviceId: null, destination: "" }, existing: {}, engine: null, automate: false };
  setProjectAidlcBindings(db, project.id, bindings);
  assert.deepEqual(getProjectAidlcBindings(db, project.id), bindings);
  const { automations } = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  const job = (slotKey: string) => automations.find((item) => item.slotKey === slotKey)!.webhook;
  assert.match(job("self_healing.pipeline_fixer").context, /CI pipelines: Jenkins, shop\/build/);
  assert.deepEqual(job("self_healing.pipeline_fixer").secretAccountIds, [code, builds]);
  assert.match(job("incident.error_intake").context, /Sentry, acme\/shop.*Only production\./);
  assert.deepEqual(job("incident.error_intake").secretAccountIds, [code, alerts]);
  assert.match(job("releases.notes").context, /Deployments: GitHub Actions, acme\/infra/);
  assert.deepEqual(job("releases.notes").secretAccountIds, [code], "in the code's own tool the code's account is used");
  assert.doesNotMatch(job("core.issue_implementer").context, /Jenkins|Sentry/, "a job is told only about what it works with");
  assert.match(job("core.pr_reviewer").context, /Never merge and never turn on automatic merging/, "the merge gate needs its pipelines on GitHub");
  assert.ok(!buildAidlcRepoPlan(config, [], false).filesToWrite.some((file) => file.path.startsWith(".github/")));
  db.close();
});

test("unfinished connections are refused, and settings saved before they existed still mean GitHub", () => {
  const { connections, ...earlier } = recommendedAidlcConfig();
  assert.deepEqual(aidlcConfigSchema.parse(earlier).connections, connections);
  assert.equal(connections.code.provider, "github");
  const refused = (next: unknown, reason: RegExp) => assert.throws(() => aidlcConfigSchema.parse({ ...earlier, connections: next }), reason);
  refused({ tasks: { provider: "trello" } }, /fill in where the Trello tasks are/);
  refused({ code: { provider: "gitlab" } }, /fill in where the GitHub Issues tasks are/);
  refused({ tasks: { provider: "other" } }, /describe how to reach your task tool/);
  refused({ errors: { provider: "sentry" } }, /fill in “Sentry organization and project” for Errors from your app/);
  refused({ pipelines: { provider: "gitlab" } }, /fill in “Project with the pipelines” for CI pipelines/);
  refused({ deployments: { provider: "other" } }, /describe how to reach your tool for Deployments/);
  assert.ok(aidlcConfigSchema.parse({ ...earlier, connections: { code: { provider: "gitlab" }, tasks: { provider: "gitlab" } } }));

  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE aidlc_project_bindings(project_id TEXT PRIMARY KEY, repo_slug TEXT, implementer_account_id TEXT, reviewer_account_id TEXT, notifications_account_id TEXT, engine TEXT, updated_at TEXT NOT NULL)");
  db.exec("INSERT INTO aidlc_project_bindings(project_id, repo_slug, updated_at) VALUES('p', 'o/r', 'now')");
  assert.equal(getProjectAidlcBindings(db, "p").repoSlug, "o/r");
  assert.equal(getProjectAidlcBindings(db, "p").tasksAccountId, null);
  db.close();
});

test("a job done by one of the project's own automations is left to it", async (t) => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-own", name: "Own" };
  const config = recommendedAidlcConfig();
  const mine = createAutomation(db, webhookInputSchema.parse({ name: "PR review bot", target: { kind: "project", projectId: project.id }, context: "My own rules" })).webhook;
  const bindings = (existing: object) => aidlcProjectBindingsSchema.parse({ existing });

  setProjectAidlcBindings(db, project.id, bindings({}));
  const first = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  const created = first.automations.find((item) => item.slotKey === "core.pr_reviewer")!.webhookId;

  setProjectAidlcBindings(db, project.id, bindings({ "core.pr_reviewer": [{ id: mine.id, nodeId: "node-1", name: mine.name }] }));
  const second = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  assert.deepEqual(second.deleted, [created], "only the one AI-DLC made goes");
  assert.equal(second.automations.some((item) => item.slotKey === "core.pr_reviewer"), false);
  assert.deepEqual(getWebhook(db, mine.id), mine, "the project's own automation is untouched");

  // Turning everything off removes AI-DLC's automations and nothing else.
  for (const module of Object.values(config.modules)) module.enabled = false;
  await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  assert.deepEqual(listWebhooks(db).map((hook) => hook.id), [mine.id]);
  assert.deepEqual(getWebhook(db, mine.id), mine);
  db.close();

  // A project that reviews in its own way does not get the workflows of AI-DLC's reviewer.
  const paths = (ownReviewer: boolean) => buildAidlcRepoPlan(recommendedAidlcConfig(), [], false, ownReviewer).filesToWrite.map((file) => file.path);
  assert.ok(paths(true).some((file) => file.startsWith(".github/")));
  assert.equal(paths(false).some((file) => file.startsWith(".github/")), false);
});

test("existing automations are matched to jobs by what they do, and by name only without a decision model", async (t) => {
  const automation = (name: string, context: string) => ({ id: name, name, description: "", trigger: "webhook" as const, context });
  const asked: string[] = [];
  const model = async (state: string, criteria: Record<string, string>) => {
    asked.push(state);
    assert.ok(criteria["core.pr_reviewer"] && criteria.none);
    return /Approve the diff/.test(state) ? { choice: "core.pr_reviewer", confidence: 0.9 } : { choice: "none", confidence: 0.8 };
  };
  const mine = [automation("Gatekeeper", "Approve the diff or ask for changes"), automation("PR review of the sales pipeline", "Summarise deals")];
  const first = await matchJobs(mine, model);
  assert.deepEqual([...first.matches.values()], [{ slotKey: "core.pr_reviewer", confidence: 0.9 }, { slotKey: null, confidence: 0.8 }]);
  await matchJobs(mine, model);
  assert.equal(asked.length, 2, "an unchanged automation is asked about once");

  t.mock.method(console, "warn", () => {});
  let calls = 0;
  const away = async () => { calls += 1; throw new Error("no model"); };
  const names = ["PR reviewer", "Stale PR cleanup", "Fix failed pipelines", "Implement GitHub issues", "Prod release notes", "Daily customer conversations", "Billing alerts"];
  const byName = await matchJobs(names.map((name) => automation(name, "x")), away);
  assert.equal(byName.byName, true);
  assert.ok(calls < names.length, "a model that is away is not waited for again and again");
  assert.deepEqual(names.map((name) => byName.matches.get(name)!.slotKey), ["core.pr_reviewer", "self_healing.stale_pr_cleanup", "self_healing.pipeline_fixer", "core.issue_implementer", "releases.notes", null, null]);
});

test("several automations can do one job, and a link saved before that still works", () => {
  const db = new DatabaseSync(":memory:");
  const link = (id: string) => ({ id, nodeId: "n", name: id });
  setProjectAidlcBindings(db, "p", aidlcProjectBindingsSchema.parse({ existing: { "releases.notes": [link("dev"), link("prod")] } }));
  assert.deepEqual(getProjectAidlcBindings(db, "p").existing, { "releases.notes": [link("dev"), link("prod")] });
  db.prepare("UPDATE aidlc_project_bindings SET existing=?").run(JSON.stringify({ "core.pr_reviewer": link("old") }));
  assert.deepEqual(getProjectAidlcBindings(db, "p").existing, { "core.pr_reviewer": [link("old")] });
  db.close();
});

test("what starts an automation can be changed both ways, and its instructions follow", async () => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-trigger", name: "Trigger" };
  const config = recommendedAidlcConfig();
  const fixer = async () => {
    const result = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
    const { webhook } = result.automations.find((item) => item.slotKey === "self_healing.pipeline_fixer")!;
    return { webhook, secret: result.secrets.get(webhook.id) };
  };
  const before = await fixer();
  assert.match(before.webhook.context, /payload is attached/);
  assert.ok(before.secret);
  db.prepare("UPDATE webhooks SET attachments=1 WHERE id=?").run(before.webhook.id);

  config.automations["self_healing.pipeline_fixer"] = { enabled: true, trigger: "schedule" };
  const scheduled = await fixer();
  assert.equal(scheduled.webhook.id, before.webhook.id);
  assert.deepEqual([scheduled.webhook.trigger, scheduled.webhook.schedule?.intervalMinutes], ["schedule", 30]);
  assert.match(scheduled.webhook.context, /Find the work yourself: list the CI runs that failed/);
  assert.doesNotMatch(scheduled.webhook.context, /payload is attached/);
  assert.equal(scheduled.secret, undefined);

  config.automations["self_healing.pipeline_fixer"] = { enabled: true };
  const back = await fixer();
  assert.equal(back.webhook.trigger, "webhook");
  assert.ok(back.secret && back.secret !== before.secret, "it gets a new address");
  db.close();
});

test("the pickup rule and the notification channel reach the instructions", () => {
  const project = { id: "p", name: "P" };
  const config = recommendedAidlcConfig();
  const text = (bindings: object, slot: string) => describeAidlcAutomations(project, aidlcConfigSchema.parse(config), aidlcProjectBindingsSchema.parse(bindings)).find((item) => item.slotKey === slot)!.instructions;
  config.labels.aiTask = "claude-please";
  assert.match(text({}, "core.issue_implementer"), /Act on an open GitHub issue that has the label "claude-please"/);
  config.connections.tasks.pickup = { by: "status", value: "Ready for AI" };
  assert.match(text({}, "core.issue_implementer"), /is in the status, column or list "Ready for AI"/);
  assert.match(buildAidlcConversationPrompt({ workType: "feature", roles: "auto", initialSpecs: "x" }, config, suggestAidlcSetup("x", config)), /move it to "Ready for AI"/);
  config.connections.tasks.pickup.value = "";
  assert.throws(() => aidlcConfigSchema.parse(config), /what makes the AI pick a task up/);
  config.connections.tasks.pickup = { by: "label", value: "" };

  // The channel is private: it is added to what runs, never to the text the wizard shows and saves in the repository.
  const runs = (bindings: object) => desiredAidlcAutomations(project, aidlcConfigSchema.parse(config), aidlcProjectBindingsSchema.parse(bindings)).find((item) => item.slotKey === "ops.reliability_digest")!.input.context;
  const ntfy = { notifications: { channel: "ntfy", serviceId: "s1", destination: "team-topic" } };
  assert.match(runs({}), /send nothing/);
  assert.match(runs(ntfy), /send --service s1 --topic team-topic/);
  assert.doesNotMatch(text(ntfy, "ops.reliability_digest"), /team-topic/);
  config.automations["ops.reliability_digest"] = { enabled: true, prompt: "Report in Hebrew." };
  assert.match(runs(ntfy), /^Report in Hebrew\.\nSend it with: .*team-topic/);
  assert.equal(runs({}), "Report in Hebrew.");
  assert.throws(() => aidlcProjectBindingsSchema.parse({ notifications: { channel: "ntfy", serviceId: "s1", destination: "a; rm -rf" } }), /topic/);
});

test("a project set up with an earlier release keeps its automations, addresses and accounts", async () => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-old", name: "Old" };
  const config = recommendedAidlcConfig();
  const first = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  const secrets = () => db.prepare("SELECT id, secret_hash FROM webhooks ORDER BY id").all();
  const before = secrets();
  // The tables as the earlier release made them.
  db.exec("ALTER TABLE aidlc_managed_automations DROP COLUMN hooks; ALTER TABLE aidlc_managed_automations DROP COLUMN connected; DROP TABLE aidlc_project_bindings");
  db.exec("CREATE TABLE aidlc_project_bindings(project_id TEXT PRIMARY KEY, repo_slug TEXT, implementer_account_id TEXT, reviewer_account_id TEXT, notifications_account_id TEXT, engine TEXT, updated_at TEXT NOT NULL)");
  const account = "33333333-3333-4333-8333-333333333333";
  db.prepare("INSERT INTO aidlc_project_bindings VALUES (?, 'acme/app', NULL, NULL, ?, NULL, '2026-12-22')").run(project.id, account);

  const bindings = getProjectAidlcBindings(db, project.id);
  assert.deepEqual([bindings.repoSlug, bindings.notificationsAccountId, bindings.notifications.channel, bindings.existing], ["acme/app", account, "other", {}]);
  const oldConfig = JSON.parse(JSON.stringify(config));
  delete oldConfig.connections.tasks.pickup;
  const again = await reconcileProjectAidlcAutomations(db, project, aidlcConfigSchema.parse(oldConfig), commands(db));
  assert.deepEqual([again.created, again.deleted, again.secrets.size], [[], [], 0]);
  assert.deepEqual(again.automations.map((item) => item.webhookId).sort(), first.automations.map((item) => item.webhookId).sort());
  assert.deepEqual(secrets(), before, "no address changes");
  assert.ok(again.automations.every((item) => item.webhook.trigger === "schedule" || item.connected === null), "an address the person connected by hand is told apart");
  db.close();
});

test("one job that cannot change does not stop the others, and its webhooks stay known until they are removed", async () => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-busy", name: "Busy" };
  const config = recommendedAidlcConfig();
  const first = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  const idOf = (slot: string) => first.automations.find((item) => item.slotKey === slot)!.webhookId;
  const [fixer, cleanup] = [idOf("self_healing.pipeline_fixer"), idOf("self_healing.stale_pr_cleanup")];
  const hook = (id: number) => ({ provider: "github" as const, repository: "acme/app", id, accountId: "a" });
  setManagedHooks(db, fixer, [hook(7)], "x");
  setManagedHooks(db, cleanup, [hook(8)], "x");
  disconnected.length = 0;

  config.modules.selfHealing.enabled = false;
  config.modules.incidentIntake.enabled = true;
  const busy = commands(db);
  const remove = busy.remove;
  busy.remove = async (id) => { if (id === cleanup) throw new Error("Wait for the scheduled run to finish"); await remove(id); };
  const second = await reconcileProjectAidlcAutomations(db, project, config, busy);
  assert.deepEqual(second.failed, [{ slotKey: "self_healing.stale_pr_cleanup", error: "Wait for the scheduled run to finish" }]);
  assert.deepEqual(second.deleted, [fixer]);
  assert.deepEqual(disconnected, [7]);
  assert.equal(second.secrets.size, 1, "the new error intake still gets its address");

  const third = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  assert.deepEqual([third.deleted, third.failed, disconnected], [[cleanup], [], [7, 8]]);
  db.close();
});

test("an automation somebody changed outside the wizard leaves no dead webhook behind", async () => {
  const db = new DatabaseSync(":memory:");
  const project = { id: "p-outside", name: "Outside" };
  const config = recommendedAidlcConfig();
  const first = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  const idOf = (slot: string) => first.automations.find((item) => item.slotKey === slot)!.webhookId;
  const [fixer, reviewer, implementer] = [idOf("self_healing.pipeline_fixer"), idOf("core.pr_reviewer"), idOf("core.issue_implementer")];
  [fixer, reviewer, implementer].forEach((id, index) => setManagedHooks(db, id, [{ provider: "github", repository: "acme/app", id: index + 1, accountId: "a" }], "x"));
  disconnected.length = 0;

  // The fixer was moved to a schedule in the Automations screen, and the reviewer to another machine.
  const { webhook } = { webhook: getWebhook(db, fixer)! };
  updateAutomation(db, fixer, webhookInputSchema.parse({ name: webhook.name, target: webhook.target, context: webhook.context, trigger: "schedule", schedule: { frequency: "hourly", intervalHours: 1, hour: 0, minute: 0, weekday: 1, timezone: "UTC" } }), { ownerNodeId: "node-1", engine: "pi" });
  db.prepare("UPDATE webhooks SET transferred=1 WHERE id=?").run(reviewer);
  assert.equal(listManagedAidlcAutomations(db, project.id).some((item) => item.webhookId === reviewer), false, "the moved one counts as one of the project's others");

  setProjectAidlcBindings(db, project.id, aidlcProjectBindingsSchema.parse({ existing: { "core.pr_reviewer": [{ id: reviewer, nodeId: "node-2", name: "AI-DLC PR Reviewer" }] } }));
  const second = await reconcileProjectAidlcAutomations(db, project, config, commands(db));
  assert.ok(second.secrets.has(fixer));
  assert.deepEqual(disconnected.sort(), [1, 2], "only the two whose address died");
  assert.ok(getWebhook(db, reviewer), "the moved automation is not deleted");
  assert.equal(second.created.length, 0);
  db.close();
});

test("a conversation is told the project's planning depth", () => {
  const config = recommendedAidlcConfig();
  config.defaultDepth = "minimal";
  const prompt = buildAidlcConversationPrompt({ workType: "feature", roles: "auto", initialSpecs: "x" }, config, suggestAidlcSetup("x", config));
  assert.match(prompt, /Planning depth: minimal, the project's default \(`--depth minimal`\)/);
});
