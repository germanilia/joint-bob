import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

interface Folders { projects: { homePath: string; worktreesPath: string; tempPath: string } }

test("a machine's worktrees and temporary files folders default to none, validate, and persist across restart", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "jb-machine-folders-")));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    server = await startDevNode(environment, node);
    let auth = await signIn(environment, node);
    const initial = await api<Folders & Record<string, unknown>>(node, auth, "GET", "/settings");
    assert.equal(initial.body.projects.worktreesPath, "");
    assert.equal(initial.body.projects.tempPath, "");
    const save = (projects: Partial<Folders["projects"]>) => api<Folders & { error?: string }>(node, auth, "PUT", "/settings", { ...initial.body, projects: { homePath: initial.body.projects.homePath, ...projects } });

    for (const projects of [{ worktreesPath: "relative/worktrees" }, { tempPath: "relative/tmp" }]) assert.equal((await save(projects)).status, 400, JSON.stringify(projects));
    // A folder that cannot be created is refused rather than saved.
    await writeFile(path.join(root, "a-file"), "");
    assert.equal((await save({ tempPath: path.join(root, "a-file", "tmp") })).status, 400);

    const temp = path.join(root, "second-disk", "tmp"), worktrees = path.join(root, "second-disk", "worktrees");
    const saved = await save({ tempPath: temp, worktreesPath: worktrees });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.body.projects.tempPath, saved.body.projects.worktreesPath], [temp, worktrees]);

    // A project that still has worktrees only in the current folder keeps the setting where it is.
    await mkdir(path.join(worktrees, "project-1", "worktree-1"), { recursive: true });
    const elsewhere = path.join(root, "third-disk", "worktrees");
    const refused = await save({ tempPath: temp, worktreesPath: elsewhere });
    assert.equal(refused.status, 400);
    assert.match(String(refused.body.error), /1 project has worktrees in .*Move them/);
    await mkdir(path.join(elsewhere, "project-1"), { recursive: true });
    assert.equal((await save({ tempPath: temp, worktreesPath: elsewhere })).status, 200, "once the project's folder is in the new place the change is taken");

    const { projects: _projects, ...oldClient } = initial.body;
    const kept = await api<Folders>(node, auth, "PUT", "/settings", { ...oldClient, projects: { homePath: initial.body.projects.homePath } });
    assert.deepEqual([kept.body.projects.tempPath, kept.body.projects.worktreesPath], [temp, elsewhere], "a client that predates the folders leaves them alone");

    await stopDevNode(server);
    server = await startDevNode(environment, node);
    auth = await signIn(environment, node);
    const reloaded = await api<Folders>(node, auth, "GET", "/settings");
    assert.deepEqual([reloaded.body.projects.tempPath, reloaded.body.projects.worktreesPath], [temp, elsewhere]);
    assert.equal((await save({ tempPath: "", worktreesPath: elsewhere })).body.projects.tempPath, "", "an empty folder goes back to the system's");
  } finally {
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});
