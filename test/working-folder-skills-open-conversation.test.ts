import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeAgentResourceArgs } from "../src/agent-resources.js";
import { kiroAgentProfile } from "../src/harnesses/kiro/resources.js";
import { PiSession } from "../src/harnesses/pi/runtime.js";
import { getSettings } from "../src/settings.js";

async function writeSkill(folder: string, name: string, description = name): Promise<void> {
  await mkdir(path.join(folder, name), { recursive: true });
  await writeFile(path.join(folder, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nDo it.\n`);
}

// A conversation that is already open gets a skill added to its working folder with its next message.

test("Claude and Kiro read the working folder again for the next turn of an open conversation", async () => {
  const project = await realpath(await mkdtemp(path.join(os.homedir(), "open-conversation-")));
  try {
    const claudePlugin = () => { const args = claudeAgentResourceArgs(undefined, undefined, undefined, project); return args[args.lastIndexOf("--plugin-dir") + 1]; };
    const kiroResources = async () => {
      const name = await kiroAgentProfile({ cwd: project, sessionId: "open-conversation" } as never, "");
      return (JSON.parse(await readFile(path.join(getSettings().runtimes.kiro.configPath, "agents", `${name}.json`), "utf8")) as { resources: string[] }).resources.join("\n");
    };
    await writeSkill(path.join(project, ".agents/skills"), "first");
    assert.ok(existsSync(path.join(claudePlugin(), "skills/first/SKILL.md")));
    assert.match(await kiroResources(), /\.agents\/skills/);

    // The first skill folder of another kind appears after the conversation started.
    await writeSkill(path.join(project, ".claude/skills"), "added-later");
    assert.ok(existsSync(path.join(claudePlugin(), "skills/added-later/SKILL.md")));
    assert.match(await kiroResources(), /\.claude\/skills/);
  } finally { await rm(project, { recursive: true, force: true }); }
});

test("Pi reloads its skills before a message when the working folder's skills changed, and only then", async () => {
  const project = await realpath(await mkdtemp(path.join(os.tmpdir(), "open-conversation-pi-")));
  try {
    let reloads = 0;
    const session = {
      sessionId: "open-pi", messages: [] as unknown[], isStreaming: false, isBashRunning: false, isCompacting: false, isRetrying: false,
      subscribe: () => () => {}, async prompt() {}, async reload() { reloads += 1; },
      getActiveToolNames: () => [], getAllTools: () => [], setActiveToolsByName() {}, dispose() {},
    };
    const pi = new PiSession({ cwd: project, projectId: "project", sessionId: "open-pi" }, { session, safeguardsEnabled: true, dispose() {} } as never);
    const message = async () => { await pi.prompt({ text: "next" }); return reloads; };

    assert.equal(await message(), 0, "nothing changed since the conversation opened");
    await writeSkill(path.join(project, ".agents/skills"), "added-later");
    assert.equal(await message(), 1, "a new skill folder is loaded before the message");
    assert.equal(await message(), 1, "an unchanged folder costs no reload");
    await writeSkill(path.join(project, ".agents/skills"), "second");
    assert.equal(await message(), 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await writeSkill(path.join(project, ".agents/skills"), "second", "edited");
    assert.equal(await message(), 3, "an edited skill is read again");
    await rm(path.join(project, ".agents/skills/second"), { recursive: true });
    assert.equal(await message(), 4, "a removed skill is dropped");
    await mkdir(path.join(project, ".claude/commands"), { recursive: true });
    await writeFile(path.join(project, ".claude/commands/review.md"), "Review it.");
    assert.equal(await message(), 5, "a new command is loaded");
  } finally { await rm(project, { recursive: true, force: true }); }
});
