import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { describeTasks, pickupRule, taskTracker, describeCode } from "./connectors.js";
import { AIDLC_ROLES, AIDLC_WORK_TYPES, type AidlcConfig, type AidlcMergePolicy, type AidlcRoleId, type AidlcWorkType } from "./schema.js";
import { type Catalog, scopeOf, stageLines, trackStages } from "./stages.js";

/** Opens the first message of an AI-DLC conversation. */
export const AIDLC_SESSION_HEADER = "[Joint Bob AI-DLC Session";

/** Told to every conversation of a project with a saved setup: agents do not look into hidden folders by themselves. */
export const aidlcAgentInstructions = `# AI-DLC

This project is set up for AI-DLC. Its settings are in \`.aidlc/config.json\` and \`.aidlc/workflows/README.md\`. Read both before you plan or build a feature, and follow them.

AWS's \`/aidlc\` command comes from files that Joint Bob adds to the folder for Claude, Codex and Kiro when a conversation starts with AI-DLC or a message begins with \`/aidlc\`. When the user wants that command and the folder has no such files, ask them to send \`/aidlc\` followed by what they want. Do not install or update the files yourself. Without them, follow the stages in the README.

## The progress the person sees

The person watches a progress bar of AI-DLC's stages in this conversation. Whenever you work through AI-DLC, keep it true:

- Before you start a stage: \`node "$JOINT_BOB_AIDLC_CLI" stage <stage> active\`
- While you wait for their answers or approval: \`... stage <stage> waiting\`
- When it is finished: \`... stage <stage> done\`, or \`skipped\` when you leave it out. \`--note "text"\` adds a few words, such as "handed to automation".
- The track decides the stages, by AWS's Stage-by-Scope Matrix. When the track changes, report it and run the stages the answer lists: \`... track <feature|bugfix|hotfix|refactor|infra|security_patch|poc>\`
- \`... status\` lists the stages with their names and where each one is.

If the command is not available, carry on without it.`;

const LAUNCH_HEADER = `${AIDLC_SESSION_HEADER} — awslabs/aidlc-workflows]`;

/** Opens the list of stages a person chose themselves. */
const CHOSEN_STAGES = "The user chose the stages themselves";

/** The stages a launch message lists after saying the person chose them, or null when the track's own run. */
function parseChosenStages(launch: string): string[] | null {
  const at = launch.lastIndexOf(`   ${CHOSEN_STAGES}`);
  if (at < 0) return null;
  const list = /^.*\n((?: {3}- [a-z]+: .*\n)+)/.exec(launch.slice(at))?.[1] ?? "";
  return [...list.matchAll(/`([a-z0-9-]+)`/g)].map((match) => match[1]!);
}

/** What a launch message chose, read back from the text `buildAidlcConversationPrompt` wrote. Null for any other text. */
export function parseAidlcLaunch(text: string): { workType: string; depth: string | null; roles: string[]; stages: string[] | null } | null {
  const start = text.indexOf(LAUNCH_HEADER);
  const launch = start < 0 ? "" : text.slice(start);
  const workType = /^Work type: ([a-z_]+) \(/m.exec(launch)?.[1];
  if (!workType) return null;
  const people = /^Taking part in this conversation:\n((?:- .*\n)+)/m.exec(launch)?.[1] ?? "";
  return { workType, depth: /^Planning depth: ([a-z]+),/m.exec(launch)?.[1] ?? null, roles: [...people.matchAll(/^- ([^:]+):/gm)].map((match) => match[1]!), stages: parseChosenStages(launch) };
}

export interface AidlcSuggestion {
  workType: Exclude<AidlcWorkType, "auto">;
  roles: AidlcRoleId[];
  reason: string;
}

export interface AidlcLaunchRequest {
  workType: AidlcWorkType;
  roles: "auto" | AidlcRoleId[];
  initialSpecs: string;
}

export interface AidlcDiffClassificationInput {
  workType: Exclude<AidlcWorkType, "auto"> | "small_fix";
  userFacing: boolean;
  securityRelated: boolean;
  changedFiles: string[];
  diffLines: number;
  ambiguous: boolean;
}

export interface AidlcClassificationVerdict {
  decision: "auto_merge" | "needs_human_signoff";
  reasons: string[];
}

export interface AidlcHandoffInput {
  title: string;
  summary: string;
  workType: Exclude<AidlcWorkType, "auto">;
  roles: AidlcRoleId[];
  artifactPaths: string[];
  userFacing?: boolean;
  securityRelated?: boolean;
}

export interface AidlcHandoffPayload {
  title: string;
  labels: string[];
  body: string;
  comments: string[];
  artifacts: Array<{ path: string; bytes: number }>;
}

/** What has to hold before a customer sees a demo, and what happens after. */
export const POC_DEMO_CHECKS = "Before the customer sees the demo, check that the main flow works, it looks as agreed, a security scan passes, it holds no real customer data and its link is private, then wait for a person to approve it. After the customer tries it, record their feedback and the product owner's decision: build it (which starts a new feature), change it, or stop.";

const MAX_COMMENT_CHARS = 58_000;

export function suggestAidlcSetup(initialSpecs: string, config: AidlcConfig): AidlcSuggestion {
  const text = initialSpecs.toLowerCase();
  const enabled = new Set<string>(config.enabledScopes);
  const pickType = (candidate: Exclude<AidlcWorkType, "auto">): Exclude<AidlcWorkType, "auto"> =>
    enabled.has(candidate) ? candidate : (config.enabledScopes[0] as Exclude<AidlcWorkType, "auto">) ?? "feature";

  let workType: Exclude<AidlcWorkType, "auto"> = pickType("feature");
  let reason = "Defaulted to feature workflow based on general scope.";

  if (enabled.has("poc") && /\b(poc|proof of concept|prototype)\b/.test(text)) {
    workType = "poc";
    reason = "Detected that a proof of concept is asked for.";
  } else if (/\b(security|auth|oauth|csrf|xss|sql injection|rbac|permission|token|secret|cve|vulnerability)\b/.test(text)) {
    workType = pickType("security_patch");
    reason = "Detected security or authentication keywords in initial specs.";
  } else if (/\b(hotfix|urgent|outage|prod crash|p0|sev1|emergency)\b/.test(text)) {
    workType = pickType("hotfix");
    reason = "Detected urgent production hotfix keywords in initial specs.";
  } else if (/\b(bug|fix|broken|regression|error|crash|fails|failing)\b/.test(text)) {
    workType = pickType("bugfix");
    reason = "Detected defect or regression keywords in initial specs.";
  } else if (/\b(refactor|cleanup|dedupe|extract|rename|simplify|restructure)\b/.test(text)) {
    workType = pickType("refactor");
    reason = "Detected internal refactoring keywords in initial specs.";
  } else if (/\b(terraform|docker|ci|workflow|pipeline|deploy|kubernetes|ecs|infra|github actions)\b/.test(text)) {
    workType = pickType("infra");
    reason = "Detected infrastructure or CI pipeline keywords in initial specs.";
  }

  return { workType, roles: suggestAidlcRoles(workType, initialSpecs, config), reason };
}

export function suggestAidlcRoles(workType: Exclude<AidlcWorkType, "auto">, initialSpecs: string, config: AidlcConfig): AidlcRoleId[] {
  const people = AIDLC_WORK_TYPES.find((type) => type.id === workType)!.people;
  if (people) return [...people];
  const text = initialSpecs.toLowerCase();
  const pool = new Set<AidlcRoleId>(config.rolesPool);
  const roles = new Set<AidlcRoleId>();
  if (pool.has("tech_lead")) roles.add("tech_lead");
  if (pool.has("qa_reviewer")) roles.add("qa_reviewer");
  if (workType === "feature" && pool.has("product_pm")) roles.add("product_pm");
  if (workType === "feature" && pool.has("designer")) roles.add("designer");
  if ((workType === "feature" || workType === "infra" || /\b(schema|migration|architecture|database)\b/.test(text)) && pool.has("architect")) {
    roles.add("architect");
  }
  if ((workType === "infra" || /\b(deploy|release|pipeline)\b/.test(text)) && pool.has("devops_release")) {
    roles.add("devops_release");
  }
  if (workType === "security_patch" && pool.has("security")) roles.add("security");
  if (roles.size === 0) roles.add(config.rolesPool[0]);

  return [...roles];
}

function participantsBlock(launch: AidlcLaunchRequest, suggestion: AidlcSuggestion): string {
  const describe = (ids: AidlcRoleId[]) => AIDLC_ROLES.filter((role) => ids.includes(role.id)).map((role) => `- ${role.label}: ask about ${role.asks}.`).join("\n");
  if (launch.roles === "auto") {
    return `The user has not said who is taking part. Ask that first, before any other question. Suggested for this work:
${describe(suggestion.roles)}
Other roles they may name:
${describe(AIDLC_ROLES.map((role) => role.id).filter((id) => !suggestion.roles.includes(id)))}`;
  }
  return `Taking part in this conversation:\n${describe(launch.roles)}`;
}

/** One project a conversation across a workspace works on, in a worktree of its own. */
export interface AidlcWorkspaceProject {
  projectId: string;
  name: string;
  path: string;
  worktreeId: string;
  /** Null: the project has no AI-DLC settings of its own. */
  config: AidlcConfig | null;
}

function workspaceProjectBlock({ projectId, name, path: folder, worktreeId, config }: AidlcWorkspaceProject): string {
  const rules = config
    ? [describeCode(config.connections, null), describeTasks(config.connections), `A task for automation here ${pickupRule(config).when}; to hand one over, ${pickupRule(config).apply}.`].join(" ")
    : "No AI-DLC settings of its own: ask where its tasks are before creating one, and expect no automation to pick it up.";
  return `### ${name}
Folder: ${folder}
Project ID: ${projectId} · Worktree ID: ${worktreeId}
${rules}`;
}

function workspaceBlock(projects: AidlcWorkspaceProject[]): string {
  return `
This conversation covers ${projects.length} project${projects.length === 1 ? "" : "s"} of a workspace. The folder you started in is the orchestrator project: it holds the shared specs and plans, not application code.
Each project below has its own copy (worktree) to work in, and the folder a file is in says which project and repository it belongs to. Change a project only inside its folder here, never in the project's own folder. Read each folder's own instructions before changing it.

${projects.map(workspaceProjectBlock).join("\n\n")}

Finishing: each changed project is committed to its own repository, one by one. Run its tests in its folder, then \`node "$JOINT_BOB_WORKTREE_CLI" merge --project <Project ID> --title ... --check ...\` (or \`pr --project <Project ID> --title ...\` for a GitHub pull request). Skip projects you did not change. Agree the order first when one project depends on another, and if one fails, say plainly which are committed and which are not.
`;
}

/** Which stages run: AWS's Stage-by-Scope Matrix, or the person's own choice. Without AWS's data here the agent looks the column up.
 *  The stage list comes last: the chat drops a line that follows a nested list. */
function stageRule(track: string, stages: Catalog | null, chosen: string[] | null): string {
  const rules = "Leave out a stage marked * only when its condition does not hold, and report it as skipped. Add or drop any other stage only when the user agrees. If the work type changes, report the new track: the answer lists its stages, and those replace these.";
  const run = "Run these stages and no others, in this order:";
  if (stages && chosen) {
    const matrix = trackStages(stages, track);
    const changed = [["Added to the scope", chosen.filter((slug) => !matrix.includes(slug))], ["Left out of it", matrix.filter((slug) => !chosen.includes(slug))]] as const;
    const differences = changed.filter(([, slugs]) => slugs.length).map(([label, slugs]) => `${label}: ${slugs.map((slug) => `\`${slug}\``).join(", ")}.`).join(" ");
    return `   ${CHOSEN_STAGES}, starting from AWS's \`${scopeOf(track)}\` scope. ${differences} With AWS's engine, change its plan to match before you start. ${rules} ${run}\n${stageLines(stages, chosen)}`;
  }
  const matrix = "AWS's Stage-by-Scope Matrix decides the stages.";
  return stages?.grid[scopeOf(track)]
    ? `   ${matrix} ${rules} ${run}\n${stageLines(stages, trackStages(stages, track))}`
    : `   ${matrix} Run only the stages it marks for this scope, in its order. ${rules}`;
}

export function buildAidlcConversationPrompt(launch: AidlcLaunchRequest, config: AidlcConfig, suggestion: AidlcSuggestion, projects: AidlcWorkspaceProject[] = [], local = false, stages: Catalog | null = null, chosen: string[] | null = null): string {
  const typeBlock = launch.workType === "auto"
    ? `Work type: ${suggestion.workType} (classified automatically). ${suggestion.reason}
Check this against the specs. If another enabled type fits better (${config.enabledScopes.join(", ")}), say so and let the user decide.`
    : `Work type: ${launch.workType} (chosen by the user). Do not reclassify it.`;

  // Without automations nothing would pick a handed-off task up.
  const handOff = local ? "" : projects.length
    ? "   - **Hand off to automation**: create one parent task for the whole feature where the orchestrator project keeps its tasks (ask where when that is not set), then one task per project that needs changes, in that project's own task tool, with its part of the spec, a link to the parent and the order the tasks must be done in. Start each project's task as its rules above say, and list the child tasks in the parent. The orchestrator's own settings for the parent task: " + describeTasks(config.connections)
    : `   - **Hand off to automation**: package the workspace AI-DLC artifacts onto a ${taskTracker(config.connections).item} with the label \`${config.labels.handoff}\`, then ${pickupRule(config).apply} so the Part 2 delivery automation implements, tests, reviews, and applies merge classification. ${describeTasks(config.connections)} If this conversation has no account for it, ask the user to attach one.`;

  const track = launch.workType === "auto" ? suggestion.workType : launch.workType;
  const poc = track === "poc";
  // A PoC is never handed off or merged: its code must not reach production.
  const finish = poc
    ? `This is a PoC: a demo that lets a customer get a feeling for the application, not a release. Keep the session short and settle what they should feel, the main screens and flow, the look and branding, what is only simulated, and realistic sample data. Set no time limit. STOP before building and wait for approval. Then build it here, apart from the product's code (in this conversation's worktree, or in a \`poc/\` folder when there is none): never merge or push it to a development or production branch, and do not hand it to automations. When the customer wants it built for real, that starts as a new feature. ${POC_DEMO_CHECKS}`
    : `STOP before Construction begins and ${local ? "wait for the user to approve the plan. Then build it here on this machine with their guidance." : `present the per-feature implementation choice:
   - **Implement locally**: continue Construction here on this machine with user guidance.
${handOff}`}`;

  return `${LAUNCH_HEADER}
Read \`.aidlc/config.json\` and \`.aidlc/workflows/README.md\` first.

${typeBlock}
Planning depth: ${config.defaultDepth}, the project's default (\`--depth ${config.defaultDepth}\`). Use another only if the people taking part ask for it.

${participantsBlock(launch, suggestion)}
${projects.length ? workspaceBlock(projects) : ""}
Initial specs from user:
${launch.initialSpecs.trim() || "(No initial specs provided yet — ask the user to describe the goal.)"}

Process instructions:
1. Run \`awslabs/aidlc-workflows\` with AWS's \`${scopeOf(track)}\` scope (\`--scope ${scopeOf(track)}\`). Joint Bob puts AWS's AI-DLC files for Claude, Codex and Kiro into the folder and keeps them current; do not install or update them yourself. Without them, follow the stages yourself.
${stageRule(track, stages, chosen)}
2. Fit the questions to the people taking part. Ask each one only about their own area, in their language, and say which role a question is for. For an area nobody covers, do not ask specialist questions: choose a sensible default, record it as an assumption in the spec, and have the people present confirm the assumptions before Construction.
3. Save all generated AI-DLC specs and plans inside this workspace under \`.aidlc/intents/<slug>/\`.
4. ${finish}
5. The person watches a progress bar of the stages. Report each one as you go, as your AI-DLC instructions say.`;
}

export function evaluateMergeClassification(
  diff: AidlcDiffClassificationInput,
  policy: AidlcMergePolicy,
): AidlcClassificationVerdict {
  const reasons: string[] = [];

  if (diff.ambiguous && policy.requireHumanSignoffOnAmbiguous) {
    reasons.push("Change classification is ambiguous; defaulting to human signoff.");
  }
  if (diff.userFacing && policy.requireHumanSignoffForUserFacing) {
    reasons.push("User-facing feature or behavior change requires final human signoff.");
  }
  if ((diff.securityRelated || diff.workType === "security_patch") && policy.requireHumanSignoffForSecurity) {
    reasons.push("Security-related change requires final human signoff.");
  }
  const hitProtected = diff.changedFiles.filter((file) =>
    policy.protectedPaths.some((prefix) => file.startsWith(prefix) || file.includes(`/${prefix}`)),
  );
  if (hitProtected.length > 0) {
    reasons.push(`Touches protected paths: ${hitProtected.join(", ")}.`);
  }
  if (diff.changedFiles.length > policy.maxAutoMergeChangedFiles) {
    reasons.push(`Changed files (${diff.changedFiles.length}) exceed auto-merge limit (${policy.maxAutoMergeChangedFiles}).`);
  }
  if (diff.diffLines > policy.maxAutoMergeDiffLines) {
    reasons.push(`Diff size (${diff.diffLines} lines) exceeds auto-merge limit (${policy.maxAutoMergeDiffLines}).`);
  }

  const allowed = new Set(policy.autoMergeCategories);
  const categoryEligible = (
    (diff.workType === "hotfix" && allowed.has("hotfix")) ||
    ((diff.workType === "bugfix" || diff.workType === "small_fix") && allowed.has("small_fix")) ||
    ((diff.workType === "refactor" || diff.workType === "infra") && !diff.userFacing && allowed.has("non_user_facing"))
  ) && (!diff.securityRelated && allowed.has("non_security"));

  if (!categoryEligible) {
    reasons.push(`Work type "${diff.workType}" is not eligible for auto-merge under project policy.`);
  }

  if (reasons.length > 0) {
    return { decision: "needs_human_signoff", reasons };
  }
  return {
    decision: "auto_merge",
    reasons: ["Eligible for auto-merge once independent QA approves and targeted tests pass."],
  };
}

async function resolveContainedArtifact(workspaceRoot: string, relPath: string): Promise<string> {
  if (path.isAbsolute(relPath)) {
    throw new Error(`Artifact path must be relative to workspace: ${relPath}`);
  }
  const rootReal = await realpath(workspaceRoot);
  const candidate = path.resolve(rootReal, relPath);
  const candidateReal = await realpath(candidate);
  if (candidateReal !== rootReal && !candidateReal.startsWith(`${rootReal}${path.sep}`)) {
    throw new Error(`Artifact path resolves outside workspace root: ${relPath}`);
  }
  return candidateReal;
}

export async function buildHandoffIssuePayload(
  workspaceRoot: string,
  input: AidlcHandoffInput,
  config: AidlcConfig,
): Promise<AidlcHandoffPayload> {
  const artifacts: Array<{ path: string; bytes: number; content: string }> = [];
  for (const relPath of input.artifactPaths) {
    const absPath = await resolveContainedArtifact(workspaceRoot, relPath);
    const content = await readFile(absPath, "utf8");
    artifacts.push({ path: relPath, bytes: Buffer.byteLength(content, "utf8"), content });
  }

  const labels = [
    config.labels.handoff,
    config.labels.aiTask,
    `aidlc:${input.workType}`,
  ];

  const artifactIndex = artifacts.length
    ? artifacts.map((item) => `- \`${item.path}\` (${item.bytes} bytes)`).join("\n")
    : "- (No separate workspace artifact files attached)";

  const body = `## AI-DLC Handoff

- **Work type:** \`${input.workType}\`
- **Available roles:** ${input.roles.map((role) => `\`${role}\``).join(", ")}
- **User-facing:** ${input.userFacing ? "yes" : "no / check diff"}
- **Security-related:** ${input.securityRelated ? "yes" : "no / check diff"}

### Summary
${input.summary.trim()}

### Attached AI-DLC Artifacts
${artifactIndex}

<!-- aidlc-handoff:v1 workType=${input.workType} -->`;

  const comments: string[] = [];
  for (const item of artifacts) {
    const chunkSize = MAX_COMMENT_CHARS - 256;
    const totalParts = Math.max(1, Math.ceil(item.content.length / chunkSize));
    for (let index = 0; index < totalParts; index++) {
      const slice = item.content.slice(index * chunkSize, (index + 1) * chunkSize);
      const partSuffix = totalParts > 1 ? ` (part ${index + 1}/${totalParts})` : "";
      comments.push(`### AI-DLC Artifact: \`${item.path}\`${partSuffix}\n\n\`\`\`markdown\n${slice}\n\`\`\``);
    }
  }

  return {
    title: `[AI-DLC][${input.workType}] ${input.title.trim()}`,
    labels,
    body,
    comments,
    artifacts: artifacts.map(({ path: artifactPath, bytes }) => ({ path: artifactPath, bytes })),
  };
}
