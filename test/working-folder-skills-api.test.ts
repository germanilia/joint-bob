import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

async function writeSkill(folder: string, name: string): Promise<void> {
  await mkdir(path.join(folder, name), { recursive: true });
  await writeFile(path.join(folder, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} from the folder\n---\nDo it.\n`);
}

test("the slash list and the skills list read the skills of the folder the conversation runs in, worktree included", { timeout: 120_000 }, async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "jb-folder-skills-")));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    server = await startDevNode(environment, node);
    const auth = await signIn(environment, node);
    const folder = path.join(root, "folder-project");
    await mkdir(folder);
    const created = await api<{ project: { id: string } }>(node, auth, "POST", "/projects", { name: "Folder skills", type: "personal", path: folder, synced: false });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const projectId = created.body.project.id;
    type Commands = { commands: Array<{ name: string; kind: string; invocation: string }> };
    const invocations = async (harness: string, worktreeId?: string) => {
      const reply = await api<Commands>(node, auth, "GET", `/projects/${projectId}/commands?harness=${harness}${worktreeId ? `&worktreeId=${worktreeId}` : ""}`);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      return reply.body.commands.filter((command) => command.kind === "skill").map((command) => command.invocation);
    };

    // Every harness lists a skill from any harness's folder, with no setup in the app.
    await writeSkill(path.join(folder, ".agents/skills"), "from-agents");
    await writeSkill(path.join(folder, ".claude/skills"), "from-claude");
    assert.deepEqual((await invocations("claude")).filter((item) => item.includes("from-")).sort(), ["/from-agents ", "/from-claude "]);
    assert.deepEqual((await invocations("pi")).filter((item) => item.includes("from-")).sort(), ["/skill:from-agents ", "/skill:from-claude "]);
    assert.deepEqual((await invocations("kiro")).filter((item) => item.includes("from-")).sort(), ["Use the from-agents skill. ", "Use the from-claude skill. "]);

    // A skill added while the app runs is in the next answer.
    await writeSkill(path.join(folder, ".pi/skills"), "from-later");
    assert.ok((await invocations("claude")).includes("/from-later "));

    // A conversation in a worktree has that folder's skills, not the project folder's.
    const worktree = await api<{ worktree: { id: string; path: string } }>(node, auth, "POST", `/projects/${projectId}/worktrees`, { name: "skills" });
    assert.equal(worktree.status, 201, JSON.stringify(worktree.body));
    await writeSkill(path.join(worktree.body.worktree.path, ".claude/skills"), "worktree-only");
    assert.ok((await invocations("claude", worktree.body.worktree.id)).includes("/worktree-only "));
    assert.equal((await invocations("claude")).includes("/worktree-only "), false);
    const skills = await api<{ skills: Array<{ name: string }> }>(node, auth, "GET", `/projects/${projectId}/skills?worktreeId=${worktree.body.worktree.id}`);
    assert.ok(skills.body.skills.some((skill) => skill.name === "worktree-only"));

    // A worktree that is no longer on this node leaves the project folder's list; a malformed id is refused.
    assert.ok((await invocations("claude", randomUUID())).includes("/from-claude "));
    assert.equal((await api(node, auth, "GET", `/projects/${projectId}/commands?harness=claude&worktreeId=../x`)).status, 400);
  } finally {
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});
