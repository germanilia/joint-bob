/**
 * Where a project keeps its code and its tasks. Everything AI-DLC says or does differently per provider is in
 * these entries, so supporting another one means adding an entry here.
 */

export const CODE_HOST_IDS = ["github", "gitlab", "other"] as const;
export type CodeHostId = (typeof CODE_HOST_IDS)[number];

export const TASK_TRACKER_IDS = ["github", "gitlab", "jira", "trello", "linear", "other"] as const;
export type TaskTrackerId = (typeof TASK_TRACKER_IDS)[number];

/** Where an automation's address goes: in words for the person, and as the provider's own event names when Joint Bob can add it. */
export interface ConnectPoint { place: string; events: string[] }

interface Connector {
  label: string;
  /** Secret account kinds that sign in to it. Empty: any. */
  accountProviders: string[];
  accountHint: string;
  /** What the account must be allowed to do. */
  permissions: string;
  /** What an agent needs to know to work with it. */
  howTo: string;
}

export interface CodeHost extends Connector {
  id: CodeHostId;
  /** What the host calls a proposed change. */
  change: string;
  repositoryPlaceholder: string;
  /** Joint Bob installs a merge gate and a test workflow there. Without them a person merges everything. */
  hasMergeGate: boolean;
  connect: { review: ConnectPoint; change: ConnectPoint; pipeline: ConnectPoint };
}

export interface TaskTracker extends Connector {
  id: TaskTrackerId;
  /** What the tracker calls one task. */
  item: string;
  locationLabel: string;
  locationPlaceholder: string;
  connect: ConnectPoint;
}

const GITHUB = {
  label: "GitHub",
  accountProviders: ["github", "custom"],
  accountHint: "GitHub account",
  permissions: "Read and write code, pull requests and issues (a classic token with repo, or a fine-grained token). To let Joint Bob create the webhooks, the user must be an admin of the repository; a fine-grained token also needs Webhooks: write",
  howTo: "The gh CLI and the GitHub API are signed in.",
};
const GITLAB = {
  label: "GitLab",
  accountProviders: ["gitlab", "custom"],
  accountHint: "GitLab account with GITLAB_URL and GITLAB_TOKEN",
  permissions: "A token with the api scope and at least the Developer role (Maintainer to let Joint Bob create the webhooks)",
};

export const CODE_HOSTS: CodeHost[] = [
  {
    ...GITHUB,
    id: "github",
    change: "pull request",
    repositoryPlaceholder: "owner/repository",
    hasMergeGate: true,
    connect: {
      review: { place: "GitHub repository → Settings → Webhooks: Pull request reviews", events: ["pull_request_review", "pull_request_review_comment"] },
      change: { place: "GitHub repository → Settings → Webhooks: Pull requests", events: ["pull_request"] },
      pipeline: { place: "GitHub repository → Settings → Webhooks: Workflow runs", events: ["workflow_run"] },
    },
  },
  {
    ...GITLAB,
    id: "gitlab",
    howTo: "Use the REST API at $GITLAB_URL/api/v4 with $GITLAB_TOKEN in the PRIVATE-TOKEN header. To open a merge request, send your changed files with POST /projects/:id/repository/commits (a new branch with start_branch set to the default branch), then POST /projects/:id/merge_requests; add later changes as commits to that branch. The Joint Bob worktree pr and merge commands work only with GitHub, so do not use them.",
    change: "merge request",
    repositoryPlaceholder: "group/project, or its full address",
    hasMergeGate: false,
    connect: {
      review: { place: "GitLab project → Settings → Webhooks: Comments", events: ["note_events"] },
      change: { place: "GitLab project → Settings → Webhooks: Merge request events", events: ["merge_requests_events"] },
      pipeline: { place: "GitLab project → Settings → Webhooks: Pipeline events", events: ["pipeline_events"] },
    },
  },
  {
    id: "other",
    label: "Other",
    accountProviders: [],
    accountHint: "Any account with the variables your notes name",
    permissions: "Whatever your notes need",
    howTo: "Follow the project's notes below to reach it. The Joint Bob worktree pr and merge commands work only with GitHub, so do not use them.",
    change: "change request",
    repositoryPlaceholder: "Repository address",
    hasMergeGate: false,
    connect: {
      review: { place: "Your code host's webhook settings: review comments", events: [] },
      change: { place: "Your code host's webhook settings: change requests opened or updated", events: [] },
      pipeline: { place: "Your code host's or CI's webhook settings: finished pipelines", events: [] },
    },
  },
];

export const TASK_TRACKERS: TaskTracker[] = [
  {
    ...GITHUB,
    id: "github",
    label: "GitHub Issues",
    item: "GitHub issue",
    locationLabel: "Repository with the issues (empty: the code repository)",
    locationPlaceholder: "owner/repository",
    connect: { place: "GitHub repository → Settings → Webhooks: Issues and Issue comments", events: ["issues", "issue_comment"] },
  },
  {
    ...GITLAB,
    id: "gitlab",
    label: "GitLab Issues",
    howTo: "Use the REST API at $GITLAB_URL/api/v4 with $GITLAB_TOKEN in the PRIVATE-TOKEN header.",
    item: "GitLab issue",
    locationLabel: "Project with the issues (empty: the code project)",
    locationPlaceholder: "group/project",
    connect: { place: "GitLab project → Settings → Webhooks: Issues events and Comments", events: ["issues_events", "note_events"] },
  },
  {
    id: "jira",
    label: "Jira",
    accountProviders: ["jira", "custom"],
    accountHint: "Jira account with JIRA_URL, JIRA_EMAIL and JIRA_API_TOKEN",
    permissions: "Create, edit, comment on and move issues in the project",
    howTo: "Use the Jira Cloud REST API at $JIRA_URL/rest/api/3 with basic auth from $JIRA_EMAIL and $JIRA_API_TOKEN. Move the issue through its workflow as the work progresses, using only the transitions it offers.",
    item: "Jira issue",
    locationLabel: "Jira project key",
    locationPlaceholder: "APP",
    connect: { place: "Jira → Settings → System → WebHooks: Issue created and updated, Comment created", events: [] },
  },
  {
    id: "trello",
    label: "Trello",
    accountProviders: ["custom"],
    accountHint: "Custom account with TRELLO_API_KEY and TRELLO_TOKEN",
    permissions: "A token with read and write access to the board",
    howTo: "Use the REST API at https://api.trello.com/1 with $TRELLO_API_KEY and $TRELLO_TOKEN in the Authorization header (OAuth oauth_consumer_key=\"…\", oauth_token=\"…\"). Labels are the board's labels; create a missing one. Move the card between the board's lists as the work progresses.",
    item: "Trello card",
    locationLabel: "Trello board address",
    locationPlaceholder: "https://trello.com/b/…",
    connect: { place: "Trello has no webhook page. Ask an agent with the Trello account to create a webhook for the board with this address (POST /1/webhooks)", events: [] },
  },
  {
    id: "linear",
    label: "Linear",
    accountProviders: ["custom"],
    accountHint: "Custom account with LINEAR_API_KEY",
    permissions: "A key that can edit the team's issues",
    howTo: "Use the GraphQL API at https://api.linear.app/graphql with $LINEAR_API_KEY in the Authorization header. Move the issue through its team's states as the work progresses.",
    item: "Linear issue",
    locationLabel: "Linear team key",
    locationPlaceholder: "APP",
    connect: { place: "Linear → Settings → API → Webhooks: Issues and Comments", events: [] },
  },
  {
    id: "other",
    label: "Other",
    accountProviders: [],
    accountHint: "Any account with the variables your notes name",
    permissions: "Whatever your notes need",
    howTo: "Follow the project's notes below to reach it. If it has no labels, use the closest thing it has and say so.",
    item: "task",
    locationLabel: "Board, project or list",
    locationPlaceholder: "Where the tasks are",
    connect: { place: "Your task tool's webhook settings: tasks and comments created or updated", events: [] },
  },
];

export interface AidlcConnections {
  code: { provider: CodeHostId; notes: string };
  tasks: { provider: TaskTrackerId; location: string; notes: string; pickup: { by: "label" | "status" | "assignee"; value: string } };
}

export function codeHost(connections: AidlcConnections): CodeHost {
  return CODE_HOSTS.find((host) => host.id === connections.code.provider)!;
}

export function taskTracker(connections: AidlcConnections): TaskTracker {
  return TASK_TRACKERS.find((tracker) => tracker.id === connections.tasks.provider)!;
}

/** Tasks kept on the code host use its account; a second one for the same provider would clash with it. */
export function tasksShareCodeAccount(connections: AidlcConnections): boolean {
  return connections.tasks.provider === connections.code.provider && connections.code.provider !== "other";
}

export function describeTasks(connections: AidlcConnections): string {
  const tracker = taskTracker(connections);
  const { location, notes } = connections.tasks;
  return [`Tasks: ${tracker.label}${location ? `, ${location}` : ""}.`, tracker.howTo, notes && `Project notes: ${notes}`].filter(Boolean).join(" ");
}

export function describeCode(connections: AidlcConnections, repository: string | null): string {
  const host = codeHost(connections);
  const { notes } = connections.code;
  return [`Code: ${host.label}, ${repository ? `repository ${repository}` : "the current repository remote"}.`, host.howTo, notes && `Project notes: ${notes}`].filter(Boolean).join(" ");
}

/** The rule that makes the AI start a task, as a condition and as what to do to meet it. */
export function pickupRule(config: { connections: AidlcConnections; labels: { aiTask: string } }): { when: string; apply: string } {
  const { by, value } = config.connections.tasks.pickup;
  if (by === "status") return { when: `is in the status, column or list "${value}"`, apply: `move it to "${value}"` };
  if (by === "assignee") return { when: `is assigned to "${value}"`, apply: `assign it to "${value}"` };
  return { when: `has the label "${config.labels.aiTask}"`, apply: `add the label "${config.labels.aiTask}"` };
}
