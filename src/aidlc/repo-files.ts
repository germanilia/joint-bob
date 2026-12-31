import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { codeHost, hasMergeGate, pickupRule, taskTracker } from "./connectors.js";
import { POC_DEMO_CHECKS } from "./launch.js";
import { aidlcConfigSchema, type AidlcConfig } from "./schema.js";

const execFileAsync = promisify(execFile);

export const AIDLC_CONFIG_RELATIVE_PATH = ".aidlc/config.json";
const CORE_WORKFLOW_PATHS = [".github/workflows/aidlc-targeted-tests.yml", ".github/workflows/aidlc-merge-gate.yml"];
const MANAGED_MARKER = "Managed by Joint Bob AI-DLC";

/** The repository is in a state where writing AI-DLC files would lose work or fail halfway. Nothing was changed. */
export class AidlcRepoError extends Error {}

export interface AidlcRepoFileEntry {
  path: string;
  content: string;
  summary: string;
}

export interface AidlcRepoPlan {
  filesToWrite: AidlcRepoFileEntry[];
  pathsToDelete: string[];
}

export interface AidlcApplyRepoResult {
  writtenPaths: string[];
  deletedPaths: string[];
  committed: boolean;
  commitSha: string | null;
}

export async function readProjectAidlcConfig(projectPath: string): Promise<AidlcConfig | null> {
  const fullPath = path.join(projectPath, AIDLC_CONFIG_RELATIVE_PATH);
  if (!existsSync(fullPath)) return null;
  const raw = await readFile(fullPath, "utf8");
  return aidlcConfigSchema.parse(JSON.parse(raw));
}

export function hasProjectAidlcConfig(projectPath: string): boolean {
  return existsSync(path.join(projectPath, AIDLC_CONFIG_RELATIVE_PATH));
}

/** The projects an orchestrator project works across; none for any other project. Read for every project listed. */
export function aidlcWorkspaceProjectIds(projectPath: string): string[] {
  if (!hasProjectAidlcConfig(projectPath)) return [];
  try {
    const { workspace } = JSON.parse(readFileSync(path.join(projectPath, AIDLC_CONFIG_RELATIVE_PATH), "utf8")) as { workspace?: { projects?: Array<{ id: string }> } };
    return workspace?.projects?.map((project) => project.id) ?? [];
  } catch {
    // A file somebody broke by hand must not take the project list down; opening AI-DLC there says what is wrong.
    return [];
  }
}

async function listMatchingEntries(dir: string, relativeBase: string, prefix: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir);
  return entries.filter((name) => name.startsWith(prefix)).map((name) => path.posix.join(relativeBase, name));
}

export async function detectLegacyAidlc(projectPath: string): Promise<string[]> {
  const found: string[] = [];
  const fixedLegacy = [
    ".aidlc-version",
    ".claude/aidlc-common",
    "aidlc-docs",
    "aidlc",
  ];
  for (const rel of fixedLegacy) {
    if (existsSync(path.join(projectPath, rel))) found.push(rel);
  }
  const prefixedDirs: Array<[string, string]> = [
    [".claude/scopes", "aidlc-"],
    [".claude/hooks", "aidlc-"],
    [".claude/tools", "aidlc"],
    [".claude/skills", "aidlc"],
  ];
  for (const [relDir, prefix] of prefixedDirs) {
    const matches = await listMatchingEntries(path.join(projectPath, relDir), relDir, prefix);
    found.push(...matches);
  }
  // A folder reached through a link that leaves the project is somebody else's: never offered for deletion.
  const root = await realpath(projectPath);
  const inside = await Promise.all(found.map(async (rel) => {
    const parent = await realpath(path.dirname(path.join(root, rel)));
    return parent === root || parent.startsWith(`${root}${path.sep}`);
  }));
  return found.filter((_rel, index) => inside[index]).sort();
}

export function renderAidlcWorkflowGuide(config: AidlcConfig, local: boolean): string {
  const autoCategories = config.mergePolicy.autoMergeCategories.join(", ");
  const roles = config.rolesPool.join(", ");
  const scopes = config.enabledScopes.join(", ");
  return `# AI-DLC Workflow Process (awslabs/aidlc-workflows)

This repository uses the harness-neutral AI-Driven Development Life Cycle (AI-DLC) configured via \`.aidlc/config.json\`.
Upstream methodology source: https://github.com/awslabs/aidlc-workflows (${config.upstream.channel}).

## Configured defaults

- Harnesses: ${config.harnesses.join(", ")}
- Project roles pool: ${roles}
- Enabled scopes: ${scopes}
- Default depth: ${config.defaultDepth}
- Skip AI-DLC per conversation allowed: ${config.allowSkipPerConversation ? "yes" : "no"}

## Part 1: Structured intake and planning

1. Start from the feature work type and available roles (if left on \`auto\`, suggest both from initial specs and confirm first).
2. Run the \`awslabs/aidlc-workflows\` stages that AWS's Stage-by-Scope Matrix marks for the work type, and no others, with human approval gates. \`hotfix\` uses AWS's \`express\` scope and \`security_patch\` its \`security-patch\` scope.
3. Collapse missing roles onto \`tech_lead\` or automated QA rather than blocking progress.
4. At the end of Planning, before Construction begins, stop and offer the per-feature implementation choice:
   - **Implement locally**: continue Construction guided in this session.
${local ? "" : `   - **Hand off to automation**: create a ${taskTracker(config.connections).item} with the label \`${config.labels.handoff}\`, then ${pickupRule(config).apply}, carrying all generated workspace AI-DLC artifacts.`}

${config.enabledScopes.includes("poc") ? `
## PoC path

A PoC lets a customer get a feeling for the application. It is a demo, not a release, and it can change as often as their feedback requires. Its code is never merged into a development or production branch and is not handed to automations.

Hold one short session with the product owner, designer and tech lead on what the customer should feel, the main screens and flow, the look and branding, what is only simulated, and realistic sample data. Set no time limit. ${POC_DEMO_CHECKS}
` : ""}
${local ? "" : `## Part 2: Automated delivery and merge classification

- ${hasMergeGate(config.connections)
    ? `**Auto-merge eligible** (after independent QA approval and passing targeted tests): ${autoCategories}.`
    : `**No auto-merge**: a person merges every ${codeHost(config.connections).change}, after independent QA approval and passing targeted tests.`}
- **Final human signoff required**: ${[
    config.mergePolicy.requireHumanSignoffForUserFacing ? "user-facing features or behavior changes" : null,
    config.mergePolicy.requireHumanSignoffForSecurity ? "security-related changes" : null,
    config.mergePolicy.requireHumanSignoffOnAmbiguous ? "large, protected-path, or ambiguous changes" : null,
  ].filter(Boolean).join("; ")}.
- Protected paths always requiring human signoff: ${config.mergePolicy.protectedPaths.join(", ")}.
`}`;
}

function renderTargetedTestsWorkflow(config: AidlcConfig): string {
  return `name: AI-DLC Targeted Tests

on:
  workflow_dispatch:
    inputs:
      pr:
        description: Pull request number
        required: true
        type: string
      sha:
        description: Exact PR head commit approved by reviewer
        required: true
        type: string
      test_command:
        description: Focused test command proving the change, including any dependency install
        required: true
        type: string

concurrency:
  group: aidlc-targeted-tests-\${{ inputs.pr }}
  cancel-in-progress: true

permissions:
  contents: read
  pull-requests: write

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ inputs.sha }}
          persist-credentials: false
      # Inputs reach the shell only as variables, so their text is never part of the script.
      - name: Run the focused tests
        env:
          TEST_COMMAND: \${{ inputs.test_command }}
        run: bash -lc "$TEST_COMMAND"
      - name: Post targeted test evidence
        env:
          GH_TOKEN: \${{ github.token }}
          PR_NUMBER: \${{ inputs.pr }}
          HEAD_SHA: \${{ inputs.sha }}
        run: |
          printf 'Targeted tests passed at %s.\\n\\n<!-- aidlc-targeted-tests:%s -->\\n' "$HEAD_SHA" "$HEAD_SHA" | gh pr comment "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --body-file -
# ${MANAGED_MARKER} (.aidlc/config.json, label: ${config.labels.handoff})
`;
}

/** Merges only what the label says, and only after checking it: the policy is read from the default branch. */
function renderMergeGateWorkflow(): string {
  return `name: AI-DLC Merge Gate

on:
  pull_request_target:
    types: [labeled]

concurrency:
  group: aidlc-merge-gate-\${{ github.event.pull_request.number }}
  cancel-in-progress: false

permissions:
  contents: write
  pull-requests: write

jobs:
  evaluate:
    if: \${{ github.event.label.name == 'aidlc-auto-merge' && !github.event.pull_request.draft && github.event.pull_request.head.repo.full_name == github.repository }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.repository.default_branch }}
          persist-credentials: false
      - name: Check approval, test evidence and merge policy
        env:
          GH_TOKEN: \${{ github.token }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
        run: |
          set -euo pipefail
          hold() { echo "$1 Waiting for a person."; exit 0; }
          policy() { jq -r "$1" .aidlc/config.json; }

          labels=$(gh pr view "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --json labels --jq '.labels[].name')
          for held in "$(policy .labels.needsDecision)" "$(policy .labels.keepOpen)"; do
            if grep -qxF -- "$held" <<<"$labels"; then hold "Label $held is set."; fi
          done

          reviews=$(gh api --paginate "repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER/reviews" --jq '.[] | select(.author_association == "OWNER" or .author_association == "MEMBER" or .author_association == "COLLABORATOR") | [.state, .commit_id] | @tsv')
          if grep -q "^CHANGES_REQUESTED.$HEAD_SHA" <<<"$reviews"; then hold "Changes were requested."; fi
          grep -q "^APPROVED.$HEAD_SHA" <<<"$reviews" || hold "Nobody with access approved $HEAD_SHA."

          evidence=$(gh api --paginate "repos/$GITHUB_REPOSITORY/issues/$PR_NUMBER/comments" --jq '.[] | select(.user.login == "github-actions[bot]") | .body')
          grep -qF -- "<!-- aidlc-targeted-tests:$HEAD_SHA -->" <<<"$evidence" || hold "No passing targeted tests for $HEAD_SHA."

          files=$(gh api --paginate "repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER/files" --jq '.[] | [.changes, .filename, .previous_filename // ""] | @tsv')
          count=$(wc -l <<<"$files")
          lines=$(awk -F'\\t' '{ total += $1 } END { print total + 0 }' <<<"$files")
          if [ "$count" -gt "$(policy .mergePolicy.maxAutoMergeChangedFiles)" ]; then hold "$count files changed."; fi
          if [ "$lines" -gt "$(policy .mergePolicy.maxAutoMergeDiffLines)" ]; then hold "$lines lines changed."; fi
          while IFS= read -r prefix; do
            hit=$(awk -F'\\t' -v p="$prefix" 'index($2, p) == 1 || index($2, "/" p) || index($3, p) == 1 || index($3, "/" p) { print $2 }' <<<"$files")
            if [ -n "$hit" ]; then hold "Protected path $prefix changed."; fi
          # The policy and the workflows that enforce it are never merged without a person.
          done < <(printf '%s\\n' .aidlc/ .github/; policy '.mergePolicy.protectedPaths[]')

          gh pr merge "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --squash --auto --match-head-commit "$HEAD_SHA"
# ${MANAGED_MARKER}
`;
}

/** Both workflows serve AI-DLC's own reviewer, so a project that reviews in another way does not get them. */
function usesMergeGate(config: AidlcConfig, ownReviewer: boolean): boolean {
  return ownReviewer && config.modules.coreDelivery.enabled && config.automations["core.pr_reviewer"]?.enabled !== false && hasMergeGate(config.connections);
}

/** `local`: only what AI-DLC conversations need, without the workflows automated delivery runs. */
export function buildAidlcRepoPlan(config: AidlcConfig, legacyPaths: string[], replaceLegacy: boolean, ownReviewer = true, local = false): AidlcRepoPlan {
  const validated = aidlcConfigSchema.parse(config);
  const filesToWrite: AidlcRepoFileEntry[] = [
    {
      path: AIDLC_CONFIG_RELATIVE_PATH,
      content: `${JSON.stringify(validated, null, 2)}\n`,
      summary: "Declarative AI-DLC project config (roles, scopes, modules, merge policy)",
    },
    {
      path: ".aidlc/workflows/README.md",
      content: renderAidlcWorkflowGuide(validated, local),
      summary: "Harness-neutral AI-DLC methodology and handoff guide",
    },
    {
      path: ".aidlc/workflows/upstream.json",
      content: `${JSON.stringify({
        source: validated.upstream.repository,
        channel: validated.upstream.channel,
        installCommand: "curl -fsSL https://github.com/awslabs/aidlc-workflows/releases/latest/download/install.sh | sh",
        harnesses: validated.harnesses,
      }, null, 2)}\n`,
      summary: "AWS Labs aidlc-workflows source descriptor for multi-harness setup",
    },
  ];

  if (!local && usesMergeGate(validated, ownReviewer)) {
    filesToWrite.push(
      {
        path: ".github/workflows/aidlc-targeted-tests.yml",
        content: renderTargetedTestsWorkflow(validated),
        summary: "Targeted CI verification workflow dispatched by independent PR reviewer",
      },
      {
        path: ".github/workflows/aidlc-merge-gate.yml",
        content: renderMergeGateWorkflow(),
        summary: "Classification-aware merge gate honoring auto-merge vs needs-decision",
      },
    );
  }

  return {
    filesToWrite,
    pathsToDelete: replaceLegacy ? [...legacyPaths] : [],
  };
}

async function isGitRepo(projectPath: string): Promise<boolean> {
  try {
    await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: projectPath });
    return true;
  } catch {
    return false;
  }
}

/** Workflows this feature wrote earlier that the current settings no longer use. */
export async function retiredAidlcWorkflows(projectPath: string, config: AidlcConfig, ownReviewer = true): Promise<string[]> {
  if (usesMergeGate(config, ownReviewer)) return [];
  const present = CORE_WORKFLOW_PATHS.filter((rel) => existsSync(path.join(projectPath, rel)));
  const ours = await Promise.all(present.map(async (rel) => (await readFile(path.join(projectPath, rel), "utf8")).includes(MANAGED_MARKER)));
  return present.filter((_rel, index) => ours[index]);
}

async function git(projectPath: string, args: string[]): Promise<string> {
  return (await execFileAsync("git", args, { cwd: projectPath })).stdout.trim();
}

/** Refuses before anything is touched, so a save never stops halfway or overwrites someone's uncommitted edit. */
async function assertCommittable(projectPath: string, files: AidlcRepoFileEntry[]): Promise<void> {
  // check-ignore exits 1 when nothing is ignored.
  const ignored = await git(projectPath, ["check-ignore", "--", ...files.map((file) => file.path)])
    .catch((error: { code?: number }) => { if (error.code === 1) return ""; throw error; });
  if (ignored) throw new AidlcRepoError(`Git ignores ${ignored.split("\n").join(", ")}. Remove that rule from .gitignore, then save again.`);
  for (const file of files) {
    // config.json is what the wizard loaded, so an edit to it is already part of what is being saved.
    if (file.path === AIDLC_CONFIG_RELATIVE_PATH || !existsSync(path.join(projectPath, file.path))) continue;
    if (!await git(projectPath, ["status", "--porcelain", "--", file.path])) continue;
    if (await readFile(path.join(projectPath, file.path), "utf8") === file.content) continue;
    throw new AidlcRepoError(`${file.path} has uncommitted changes. Commit or discard them, then save again.`);
  }
}

export async function applyAidlcRepoPlan(
  projectPath: string,
  config: AidlcConfig,
  options: { replaceLegacy?: boolean; commit?: boolean; ownReviewer?: boolean; local?: boolean } = {},
): Promise<AidlcApplyRepoResult> {
  const replaceLegacy = options.replaceLegacy === true;
  const legacyPaths = replaceLegacy ? await detectLegacyAidlc(projectPath) : [];
  const plan = buildAidlcRepoPlan(config, legacyPaths, replaceLegacy, options.ownReviewer, options.local);
  const commit = options.commit !== false && await isGitRepo(projectPath);
  if (commit) await assertCommittable(projectPath, plan.filesToWrite);
  // Without automations, the workflows an earlier full setup wrote stay as they are.
  const retired = options.local ? [] : await retiredAidlcWorkflows(projectPath, config, options.ownReviewer);
  const removals = [...plan.pathsToDelete, ...retired].filter((rel) => existsSync(path.join(projectPath, rel)));
  // Git can only record the removal of what it tracks.
  const trackedRemovals: string[] = [];
  if (commit) for (const rel of removals) if (await git(projectPath, ["ls-files", "--", rel])) trackedRemovals.push(rel);

  for (const rel of removals) await rm(path.join(projectPath, rel), { recursive: true, force: true });
  const writtenPaths: string[] = [];
  for (const file of plan.filesToWrite) {
    const abs = path.join(projectPath, file.path);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, file.content, "utf8");
    writtenPaths.push(file.path);
  }

  let commitSha: string | null = null;
  if (commit) {
    const touched = [...new Set([...writtenPaths, ...trackedRemovals])];
    await git(projectPath, ["add", "-A", "--", ...touched]);
    if (await git(projectPath, ["diff", "--cached", "--name-only", "--", ...touched])) {
      await git(projectPath, ["commit", "-m", "chore(aidlc): configure AI-DLC workflow", "--only", "--", ...touched]);
      commitSha = await git(projectPath, ["rev-parse", "HEAD"]);
    }
  }

  return { writtenPaths, deletedPaths: removals, committed: commitSha !== null, commitSha };
}
