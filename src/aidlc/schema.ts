import { z } from "zod";
import { scheduleSchema } from "../schedule.js";
import { CODE_HOST_IDS, CODE_HOSTS, DEPLOYMENT_TOOL_IDS, ERROR_TOOL_IDS, OTHER_SOURCES, PIPELINE_TOOL_IDS, TASK_TRACKER_IDS, TASK_TRACKERS, otherSourceTool, sharesCode, taskTracker } from "./connectors.js";

export const AIDLC_ROLE_IDS = [
  "tech_lead",
  "qa_reviewer",
  "product_pm",
  "architect",
  "devops_release",
  "security",
  "designer",
] as const;
export type AidlcRoleId = (typeof AIDLC_ROLE_IDS)[number];

export const AIDLC_WORK_TYPE_IDS = [
  "auto",
  "feature",
  "bugfix",
  "hotfix",
  "refactor",
  "infra",
  "security_patch",
  "poc",
] as const;
export type AidlcWorkType = (typeof AIDLC_WORK_TYPE_IDS)[number];

export const AIDLC_SCOPE_IDS = [
  "feature",
  "bugfix",
  "hotfix",
  "refactor",
  "infra",
  "security_patch",
  "mvp",
  "enterprise",
  "poc",
] as const;
export type AidlcScopeId = (typeof AIDLC_SCOPE_IDS)[number];

export const AIDLC_HARNESS_IDS = [
  "claude",
  "kiro",
  "codex",
  "cursor",
  "opencode",
  "copilot",
  "pi",
] as const;
export type AidlcHarnessTarget = (typeof AIDLC_HARNESS_IDS)[number];

export const AIDLC_AUTO_MERGE_CATEGORIES = [
  "hotfix",
  "small_fix",
  "non_user_facing",
  "non_security",
] as const;
export type AidlcAutoMergeCategory = (typeof AIDLC_AUTO_MERGE_CATEGORIES)[number];

export const AIDLC_MODULE_IDS = [
  "coreDelivery",
  "selfHealing",
  "opsReliability",
  "incidentIntake",
  "releases",
] as const;
export type AidlcModuleId = (typeof AIDLC_MODULE_IDS)[number];

export const AIDLC_AUTOMATION_SLOTS = [
  "core.issue_implementer",
  "core.pr_reviewer",
  "self_healing.pipeline_fixer",
  "self_healing.stale_pr_cleanup",
  "ops.reliability_digest",
  "incident.error_intake",
  "releases.scheduled_promotion",
  "releases.notes",
] as const;
export type AidlcAutomationSlot = (typeof AIDLC_AUTOMATION_SLOTS)[number];

/** What a project changes about one automation. Anything left out keeps the built-in behaviour. */
const automationSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  /** Replaces the built-in instructions. */
  prompt: z.string().trim().min(1).max(20_000).optional(),
  /** What starts it, when that differs from the built-in choice. */
  trigger: z.enum(["webhook", "schedule"]).optional(),
  schedule: scheduleSchema.optional(),
}).strict();

const moduleOverrideSchema = z.object({
  enabled: z.boolean(),
  instructionsOverride: z.string().trim().max(20_000).optional(),
  scheduleCron: z.string().trim().max(120).optional(),
  maxConcurrent: z.number().int().min(0).max(20).optional(),
}).strict();

/** A label name. Labels are written into generated files, so quotes and line breaks are refused. */
const label = z.string().trim().min(1).max(60).regex(/^[A-Za-z0-9][A-Za-z0-9 ._:/-]*$/, "Use letters, digits, spaces and . _ : / -");

export const aidlcMergePolicySchema = z.object({
  autoMergeCategories: z.array(z.enum(AIDLC_AUTO_MERGE_CATEGORIES)).default([
    "hotfix",
    "small_fix",
    "non_user_facing",
    "non_security",
  ]),
  requireHumanSignoffForUserFacing: z.boolean().default(true),
  requireHumanSignoffForSecurity: z.boolean().default(true),
  requireHumanSignoffOnAmbiguous: z.boolean().default(true),
  protectedPaths: z.array(z.string().trim().min(1).max(200)).max(100).default([
    "migrations/",
    "auth/",
    "security/",
    ".github/workflows/",
  ]),
  maxAutoMergeChangedFiles: z.number().int().min(1).max(200).default(12),
  maxAutoMergeDiffLines: z.number().int().min(10).max(5000).default(400),
}).strict();

export type AidlcMergePolicy = z.infer<typeof aidlcMergePolicySchema>;

const sourceFields = {
  location: z.string().trim().max(300).default(""),
  notes: z.string().trim().max(4000).default(""),
};

/** Where the project's code, tasks, pipelines, errors and deployments are. Notes reach the automations' instructions and the repository, so never a secret. */
const connectionsSchema = z.object({
  code: z.object({
    provider: z.enum(CODE_HOST_IDS).default("github"),
    notes: z.string().trim().max(4000).default(""),
  }).strict().prefault({}),
  tasks: z.object({
    provider: z.enum(TASK_TRACKER_IDS).default("github"),
    location: z.string().trim().max(300).default(""),
    /** What makes the AI pick a task up. For a label, the label is `labels.aiTask`. */
    pickup: z.object({
      by: z.enum(["label", "status", "assignee"]).default("label"),
      value: z.string().trim().max(120).regex(/^[^"`\r\n]*$/, "Use one line without quotes").default(""),
    }).strict().prefault({}),
    notes: z.string().trim().max(4000).default(""),
  }).strict().prefault({}),
  pipelines: z.object({ provider: z.enum(PIPELINE_TOOL_IDS).default("code"), ...sourceFields }).strict().prefault({}),
  errors: z.object({ provider: z.enum(ERROR_TOOL_IDS).default("any"), ...sourceFields }).strict().prefault({}),
  deployments: z.object({ provider: z.enum(DEPLOYMENT_TOOL_IDS).default("any"), ...sourceFields }).strict().prefault({}),
}).strict().superRefine((connections, context) => {
  const { code, tasks } = connections;
  if (tasks.pickup.by !== "label" && !tasks.pickup.value) context.addIssue({ code: "custom", path: ["tasks", "pickup"], message: "Tools & accounts: fill in what makes the AI pick a task up" });
  if (code.provider === "other" && !code.notes) context.addIssue({ code: "custom", path: ["code", "notes"], message: "Tools & accounts: describe how to reach your code host" });
  if (tasks.provider === "other" && !tasks.notes) context.addIssue({ code: "custom", path: ["tasks", "notes"], message: "Tools & accounts: describe how to reach your task tool" });
  if (tasks.provider !== "other" && !tasks.location && !sharesCode(connections, "tasks")) {
    const { label, locationLabel } = taskTracker(connections);
    context.addIssue({ code: "custom", path: ["tasks", "location"], message: `Tools & accounts: fill in where the ${label} tasks are (“${locationLabel.replace(/ \(empty: .*\)$/, "")}”)` });
  }
  for (const { id, title } of OTHER_SOURCES) {
    const { provider, location, notes } = connections[id];
    if (provider === "other" && !notes) context.addIssue({ code: "custom", path: [id, "notes"], message: `Tools & accounts: describe how to reach your tool for ${title}` });
    const place = otherSourceTool(connections, id).locationLabel?.replace(/ \(empty: .*\)$/, "");
    if (provider !== "other" && place && !location && !sharesCode(connections, id)) {
      context.addIssue({ code: "custom", path: [id, "location"], message: `Tools & accounts: fill in “${place}” for ${title}` });
    }
  }
});

export const aidlcConfigSchema = z.object({
  version: z.literal(1),
  /**
   * Set only in a workspace's orchestrator project: the projects its conversations work across. Left out elsewhere,
   * so configs of single projects stay readable by machines on an older release.
   */
  workspace: z.object({ projects: z.array(z.object({ id: z.string().min(1).max(64), name: z.string().max(80) }).strict()).min(1).max(20) }).strict().optional(),
  connections: connectionsSchema.prefault({}),
  upstream: z.object({
    repository: z.literal("awslabs/aidlc-workflows"),
    channel: z.enum(["latest", "pinned"]).default("latest"),
    /** Install each new AWS release on the machines that have this project, without asking. */
    autoUpdate: z.boolean().default(false),
  }).strict(),
  harnesses: z.array(z.enum(AIDLC_HARNESS_IDS)).min(1),
  rolesPool: z.array(z.enum(AIDLC_ROLE_IDS)).min(1),
  enabledScopes: z.array(z.enum(AIDLC_SCOPE_IDS)).min(1),
  defaultDepth: z.enum(["minimal", "standard", "comprehensive"]).default("standard"),
  allowSkipPerConversation: z.boolean().default(true),
  modules: z.object({
    coreDelivery: moduleOverrideSchema,
    selfHealing: moduleOverrideSchema,
    opsReliability: moduleOverrideSchema,
    incidentIntake: moduleOverrideSchema,
    releases: moduleOverrideSchema,
  }).strict(),
  automations: z.partialRecord(z.enum(AIDLC_AUTOMATION_SLOTS), automationSettingsSchema).default({}),
  mergePolicy: aidlcMergePolicySchema,
  identities: z.object({
    implementerRole: z.string().trim().min(1).max(80).default("implementer_github"),
    reviewerRole: z.string().trim().min(1).max(80).default("reviewer_github"),
    notificationsRole: z.string().trim().min(1).max(80).default("notifications"),
  }).strict(),
  labels: z.object({
    handoff: label.default("aidlc-handoff"),
    aiTask: label.default("ai-task"),
    needsDecision: label.default("needs-decision"),
    keepOpen: label.default("keep-open"),
    releaseHold: label.default("release-hold"),
    prodError: label.default("prod-error"),
  }).strict(),
}).strict();

export type AidlcConfig = z.infer<typeof aidlcConfigSchema>;

export interface AidlcCatalogRole {
  id: AidlcRoleId;
  label: string;
  /** What the interview asks this person about. */
  asks: string;
  recommended: boolean;
  summary: string;
  example: string;
}

export interface AidlcCatalogWorkType {
  id: AidlcWorkType;
  label: string;
  recommended: boolean;
  summary: string;
  example: string;
  /** Who takes part in this kind of work, whatever the project's roles pool is. */
  people?: AidlcRoleId[];
}

export interface AidlcCatalogModule {
  id: AidlcModuleId;
  label: string;
  recommended: boolean;
  summary: string;
  example: string;
  jobs: Array<{ slotKey: AidlcAutomationSlot; name: string }>;
}

export const AIDLC_ROLES: AidlcCatalogRole[] = [
  {
    id: "tech_lead",
    label: "Tech Lead / Dev",
    asks: "technical constraints, trade-offs, existing code to reuse, and approval of the plan",
    recommended: true,
    summary: "Owns technical trade-offs, plan approvals, and final signoff when specialized roles are absent.",
    example: "Solo dev or small team: missing PM/Architect gates collapse cleanly onto Tech Lead.",
  },
  {
    id: "qa_reviewer",
    label: "QA / Reviewer",
    asks: "acceptance tests, edge cases, regression risk, and what evidence proves the change works",
    recommended: true,
    summary: "Verifies test evidence, selects targeted CI tests, and reviews PRs independently.",
    example: "PR review bot checks diffs and runs targeted tests under a separate account.",
  },
  {
    id: "product_pm",
    label: "Product / PM",
    asks: "the problem, the users, scope, priorities, and acceptance criteria, in product language without code detail",
    recommended: false,
    summary: "Refines user stories, acceptance criteria, and user-facing product signoff.",
    example: "New customer-facing workflow: PM answers product scope questions during Ideation.",
  },
  {
    id: "architect",
    label: "Architect",
    asks: "domain boundaries, data model and migrations, integration contracts, and scaling",
    recommended: false,
    summary: "Reviews domain boundaries, data migrations, and cross-service contracts.",
    example: "Database schema redesign: Architect reviews domain design and migration safety.",
  },
  {
    id: "devops_release",
    label: "DevOps / Release",
    asks: "environments, deployment order, rollback, monitoring, and release timing",
    recommended: false,
    summary: "Owns CI/CD pipelines, deployment gates, and scheduled production releases.",
    example: "Enabling scheduled prod promotions with release-hold safety guards.",
  },
  {
    id: "security",
    label: "Security",
    asks: "access rules, sensitive data, threats, secrets, and compliance requirements",
    recommended: false,
    summary: "Reviews authentication, permissions, secrets handling, and compliance risk.",
    example: "OAuth or RBAC change: forces security review and blocks auto-merge.",
  },
  {
    id: "designer",
    label: "Designer",
    asks: "what using it should feel like, the main screens and flow, and the look, colors and branding",
    recommended: false,
    summary: "Decides how the product looks and flows, and checks that the result matches.",
    example: "Customer demo: the designer agrees the screens and branding before anything is built.",
  },
];

export const AIDLC_WORK_TYPES: AidlcCatalogWorkType[] = [
  {
    id: "auto",
    label: "Auto (Suggest from specs)",
    recommended: true,
    summary: "Analyzes initial specs and proposes the matching AI-DLC scope before starting.",
    example: "Paste a brief note and let AI-DLC recommend Feature vs Bugfix vs Hotfix.",
  },
  {
    id: "feature",
    label: "Feature",
    recommended: true,
    summary: "Full ideation, inception, design, and planning for new user-facing capability.",
    example: "Add organization-level billing export with CSV download.",
  },
  {
    id: "bugfix",
    label: "Bugfix",
    recommended: true,
    summary: "Focused reproduction, root-cause plan, and regression tests.",
    example: "Webhook retry skips payload headers on timeout.",
  },
  {
    id: "hotfix",
    label: "Hotfix",
    recommended: true,
    summary: "Minimal fast-path fix eligible for auto-merge once verified.",
    example: "Guard null pointer crashing checkout callback in prod.",
  },
  {
    id: "refactor",
    label: "Refactor",
    recommended: true,
    summary: "Internal restructuring with behavior preserved and verified by tests.",
    example: "Split monolithic sync module into typed state and transport files.",
  },
  {
    id: "infra",
    label: "Infra / CI",
    recommended: false,
    summary: "Deployment, container, Terraform, or CI workflow changes.",
    example: "Add targeted Playwright shard to PR quality gates.",
  },
  {
    id: "security_patch",
    label: "Security patch",
    recommended: false,
    summary: "Vulnerability remediation with mandatory human signoff before merge.",
    example: "Tighten webhook HMAC timing check and rotate verification path.",
  },
  {
    id: "poc",
    label: "PoC",
    recommended: true,
    summary: "A demo that lets a customer get a feeling for the application. Not a release: its code never reaches production.",
    example: "Show a customer the main screens of a claims portal with sample data.",
    people: ["product_pm", "designer", "tech_lead"],
  },
];

export const AIDLC_MODULES: AidlcCatalogModule[] = [
  {
    id: "coreDelivery",
    label: "Build and review",
    recommended: true,
    summary: "Implements tasks in worktrees, reviews every change independently, runs targeted tests and applies your merge rules.",
    example: "Hand off a planned feature -> task -> change -> independent QA review -> merged or waiting for you.",
    jobs: [{ slotKey: "core.issue_implementer", name: "AI-DLC Issue Implementer" }, { slotKey: "core.pr_reviewer", name: "AI-DLC PR Reviewer" }],
  },
  {
    id: "selfHealing",
    label: "Fix and clean up",
    recommended: true,
    summary: "Repairs failed CI runs and closes or nudges forgotten changes.",
    example: "Targeted test fails on PR -> fixer diagnoses logs and pushes a tested fix without weakening tests.",
    jobs: [{ slotKey: "self_healing.pipeline_fixer", name: "AI-DLC Failed Pipeline Fixer" }, { slotKey: "self_healing.stale_pr_cleanup", name: "AI-DLC Stale PR Cleanup" }],
  },
  {
    id: "opsReliability",
    label: "Status reports",
    recommended: true,
    summary: "Tells you what is stuck and which decisions wait for you.",
    example: "Every hour: two changes wait for your signoff, one task is stuck.",
    jobs: [{ slotKey: "ops.reliability_digest", name: "AI-DLC Ops Reliability & Digest" }],
  },
  {
    id: "incidentIntake",
    label: "Errors from your app",
    recommended: false,
    summary: "Turns error alerts into tasks, one per problem.",
    example: "Backend exception hits webhook -> deduplicates via fp-<hash> -> routes fix or flags needs-decision.",
    jobs: [{ slotKey: "incident.error_intake", name: "AI-DLC Error Alert Intake" }],
  },
  {
    id: "releases",
    label: "Releases",
    recommended: false,
    summary: "Releases verified work to production on a schedule and tells the team what changed.",
    example: "Promotes dev-verified main commit twice daily after full regression unless release-hold is open.",
    jobs: [{ slotKey: "releases.scheduled_promotion", name: "AI-DLC Scheduled Release" }, { slotKey: "releases.notes", name: "AI-DLC Release Notes" }],
  },
];

export function recommendedAidlcConfig(): AidlcConfig {
  return aidlcConfigSchema.parse({
    version: 1,
    upstream: { repository: "awslabs/aidlc-workflows", channel: "latest", autoUpdate: false },
    harnesses: ["claude", "kiro", "codex", "cursor", "pi"],
    rolesPool: ["tech_lead", "qa_reviewer"],
    enabledScopes: ["feature", "bugfix", "hotfix", "refactor", "infra", "security_patch", "poc"],
    defaultDepth: "standard",
    allowSkipPerConversation: true,
    modules: {
      coreDelivery: { enabled: true },
      selfHealing: { enabled: true },
      opsReliability: { enabled: true },
      incidentIntake: { enabled: false },
      releases: { enabled: false },
    },
    mergePolicy: {
      autoMergeCategories: ["hotfix", "small_fix", "non_user_facing", "non_security"],
      requireHumanSignoffForUserFacing: true,
      requireHumanSignoffForSecurity: true,
      requireHumanSignoffOnAmbiguous: true,
      protectedPaths: ["migrations/", "auth/", "security/", ".github/workflows/"],
      maxAutoMergeChangedFiles: 12,
      maxAutoMergeDiffLines: 400,
    },
    identities: {
      implementerRole: "implementer_github",
      reviewerRole: "reviewer_github",
      notificationsRole: "notifications",
    },
    labels: {
      handoff: "aidlc-handoff",
      aiTask: "ai-task",
      needsDecision: "needs-decision",
      keepOpen: "keep-open",
      releaseHold: "release-hold",
      prodError: "prod-error",
    },
  });
}

export function aidlcCatalog() {
  return {
    roles: AIDLC_ROLES,
    workTypes: AIDLC_WORK_TYPES,
    modules: AIDLC_MODULES,
    codeHosts: CODE_HOSTS,
    taskTrackers: TASK_TRACKERS,
    otherSources: OTHER_SOURCES,
    recommended: recommendedAidlcConfig(),
  };
}
