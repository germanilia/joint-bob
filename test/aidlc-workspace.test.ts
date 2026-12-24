import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { promisify } from "node:util";
import { buildAidlcConversationPrompt, suggestAidlcSetup } from "../src/aidlc/launch.js";
import { readProjectAidlcConfig } from "../src/aidlc/repo-files.js";
import { recommendedAidlcConfig } from "../src/aidlc/schema.js";
import { sessionDoneOverrides } from "../src/names.js";
import { AidlcWorkspaceError, openWorkspaceConversation, workspaceMembers, workspaceOrchestrator, writeWorkspaceProjects } from "../src/server/aidlc-workspace.js";
import { addProject, saveWorkspace } from "../src/store.js";
import type { ProjectRecord } from "../src/types.js";
import { worktreeAgentEnvironment } from "../src/worktree-agent.js";

const run = promisify(execFile);
const cli = new URL("../bin/joint-bob-worktree.mjs", import.meta.url).pathname;
let root: string;
let bridge: Server;
let bridgeUrl: string;
let workspaceId: string;
let orchestrator: ProjectRecord;
let api: ProjectRecord;
let web: ProjectRecord;
let outside: ProjectRecord;

const git = async (folder: string, ...args: string[]) => (await run("git", ["-C", folder, ...args])).stdout.trim();

async function repository(name: string, type: string): Promise<ProjectRecord> {
  const folder = path.join(root, name);
  await mkdir(folder, { recursive: true });
  await git(folder, "init", "-q", "-b", "main");
  await git(folder, "config", "user.name", "Test");
  await git(folder, "config", "user.email", "test@example.test");
  await writeFile(path.join(folder, "app.txt"), `${name}\n`);
  await git(folder, "add", "-A");
  await git(folder, "commit", "-q", "-m", "initial");
  return addProject(name, folder, { type, writeInstructions: false });
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "jb-aidlc-workspace-"));
  process.env.JOINT_BOB_WORKTREE_ROOT = path.join(root, "worktrees");
  workspaceId = (await saveWorkspace({ label: "Shop" })).id;
  api = await repository("shop-api", workspaceId);
  web = await repository("shop-web", workspaceId);
  outside = await repository("elsewhere", "personal");
  orchestrator = await addProject("Shop orchestrator", path.join(root, "orchestrator"), { type: workspaceId, writeInstructions: false });
  bridge = createServer((await import("../src/app.js")).createApp());
  await new Promise<void>((resolve) => bridge.listen(0, "127.0.0.1", resolve));
  const address = bridge.address(); if (!address || typeof address === "string") throw new Error("bridge address missing");
  bridgeUrl = `http://127.0.0.1:${address.port}`;
});
after(async () => {
  await new Promise<void>((resolve) => bridge.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

function agent(sessionId: string) {
  const environment = { ...process.env, ...worktreeAgentEnvironment(orchestrator.id, "claude", sessionId, sessionId), JOINT_BOB_WORKTREE_URL: `${bridgeUrl}/api/worktrees/agent` };
  return async (...args: string[]) => JSON.parse((await run(process.execPath, [cli, ...args], { env: environment })).stdout);
}

test("the orchestrator lists the workspace's projects in a repository of its own", async () => {
  await writeWorkspaceProjects(orchestrator.path, [api, web]);
  const config = (await readProjectAidlcConfig(orchestrator.path))!;
  assert.deepEqual(config.workspace!.projects, [{ id: api.id, name: "shop-api" }, { id: web.id, name: "shop-web" }]);
  assert.ok(Object.values(config.modules).every((module) => !module.enabled), "no delivery automation where no code is written");
  assert.equal(await git(orchestrator.path, "status", "--porcelain", "--", ".aidlc"), "");
  assert.equal((await workspaceOrchestrator(workspaceId))!.id, orchestrator.id);
  assert.equal(recommendedAidlcConfig().workspace, undefined, "a single project's settings are as before");

  // The list is a file in a repository: it reaches no project outside the workspace.
  await writeWorkspaceProjects(orchestrator.path, [api, web, outside]);
  assert.deepEqual((await workspaceMembers(orchestrator)).map((member) => member.name), ["shop-api", "shop-web"]);
  await writeWorkspaceProjects(orchestrator.path, [api, web]);
  assert.equal(await git(orchestrator.path, "rev-list", "--count", "HEAD"), "3");
});

test("a conversation gets a worktree in each project, and each change lands in its own repository", async () => {
  const sessionId = randomUUID();
  const conversation = { engine: "claude" as const, sessionId, title: "Add checkout" };
  await assert.rejects(openWorkspaceConversation(orchestrator, [api.id, outside.id], conversation), AidlcWorkspaceError);

  const projects = await openWorkspaceConversation(orchestrator, [api.id, web.id], conversation);
  assert.deepEqual(projects.map((project) => project.name), ["shop-api", "shop-web"]);
  assert.deepEqual((await openWorkspaceConversation(orchestrator, [api.id, web.id], conversation)).map((project) => project.worktreeId), projects.map((project) => project.worktreeId), "a retry finds them again");
  const [apiTree, webTree] = projects;
  assert.equal(await readFile(path.join(webTree.path, "app.txt"), "utf8"), "shop-web\n");

  const config = (await readProjectAidlcConfig(orchestrator.path))!;
  const prompt = buildAidlcConversationPrompt({ workType: "feature", roles: "auto", initialSpecs: "checkout" }, config, suggestAidlcSetup("checkout", config), projects);
  assert.ok(prompt.includes(apiTree.path) && prompt.includes(`Project ID: ${web.id} · Worktree ID: ${webTree.worktreeId}`));
  assert.match(prompt, /merge --project <Project ID>[\s\S]*one parent task[\s\S]*one task per project/);

  const bob = agent(sessionId);
  assert.deepEqual((await bob("list")).workspace.map((entry: { project: string; path: string }) => [entry.project, entry.path]), [["shop-api", apiTree.path], ["shop-web", webTree.path]]);
  await writeFile(path.join(webTree.path, "app.txt"), "shop-web with checkout\n");
  const apiHead = await git(api.path, "rev-parse", "HEAD");
  const merged = await bob("merge", "--project", web.id, "--title", "Add checkout page", "--check", "grep -q checkout app.txt");
  assert.equal(merged.status, "committed");
  assert.equal(await git(web.path, "log", "-1", "--format=%s"), "Add checkout page");
  assert.equal(await readFile(path.join(web.path, "app.txt"), "utf8"), "shop-web with checkout\n");
  assert.equal(await git(api.path, "rev-parse", "HEAD"), apiHead, "the other repository is untouched");
  assert.equal((await sessionDoneOverrides())[sessionId], undefined, "one project of several does not finish the conversation");

  await assert.rejects(bob("merge", "--project", outside.id, "--title", "x", "--check", "true"), /no worktree in that project/);
  await assert.rejects(agent(randomUUID())("merge", "--project", api.id, "--title", "x", "--check", "true"), /no worktree in that project/);
});
