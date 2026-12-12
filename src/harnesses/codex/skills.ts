import path from "node:path";
import { clusterPolicySkillPaths, prepareClusterPolicySkills } from "../../cluster-agent-resources.js";
import { activeSkillRoot } from "../../resource-activation.js";
import { defaultSkillRoots, readConfiguredSkillPath, type SkillRoots } from "../../skills.js";
import { builtinCommands, type HarnessCommand } from "../../commands.js";
import { projectFolderResources } from "../../project-folder-resources.js";
import type { HarnessResources } from "../resource-contract.js";

async function listCodexSkills(projectPath: string, roots: SkillRoots) {
  const project = projectFolderResources(projectPath).skills;
  const groups = await Promise.all([
    ...[roots.shared, ...(roots.global ?? [])].map((root) => readConfiguredSkillPath(root, "codex", "user")),
    ...[...project, ...(roots.project ?? [])].map((root) => readConfiguredSkillPath(root, "codex", "project")),
  ]);
  return groups.flat().map((skill) => ({ ...skill, invocation: `Use the ${skill.name} skill. ` }));
}

export const codexResources: HarnessResources = {
  skills: listCodexSkills,
  async commands(projectPath, options) {
    const roots = { ...defaultSkillRoots(), ...options, global: options.resourcePaths?.global.skills, project: options.resourcePaths?.project.skills };
    const skills = await listCodexSkills(projectPath, roots);
    return [...builtinCommands("codex"), ...skills.map((skill): HarnessCommand => ({
      harness: "codex", name: skill.name, description: skill.description, invocation: skill.invocation, kind: "skill", scope: skill.scope,
    }))];
  },
};

export async function codexSkillInstructions(roots: string[], context: { projectId: string; conversationId: string }) {
  await prepareClusterPolicySkills(context.projectId, "codex");
  const required = clusterPolicySkillPaths(context.projectId, "codex");
  const skills = new Map<string, string>();
  for (const root of [...new Set([...roots, ...required])]) {
    const active = activeSkillRoot("codex", root, context);
    const folder = path.basename(active) === "SKILL.md" ? path.dirname(active) : active;
    const entries = await readConfiguredSkillPath(folder, "codex", "project");
    if (required.includes(root) && !entries.length) throw new Error(`Required cluster skill ${path.basename(root)} is blocked or unavailable`);
    for (const skill of entries) if (skill.path) skills.set(skill.name, `- ${skill.name}: ${skill.description} (${path.join(skill.path, "SKILL.md")})`);
  }
  return skills.size ? `# Available skills\n\nRead the matching SKILL.md before using a skill.\n\n${[...skills.values()].join("\n")}` : "";
}
