/**
 * Where a project keeps its code and tasks, and where its pipelines, errors and deployments are. Each can be in a
 * tool of its own. Everything AI-DLC says or does differently per tool is in these entries, so supporting another
 * one means adding an entry here.
 */

export const SOURCE_IDS = ["code", "tasks", "pipelines", "errors", "deployments"] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

export const CODE_HOST_IDS = ["github", "gitlab", "other"] as const;
export type CodeHostId = (typeof CODE_HOST_IDS)[number];

export const TASK_TRACKER_IDS = ["github", "gitlab", "jira", "trello", "linear", "other"] as const;
export type TaskTrackerId = (typeof TASK_TRACKER_IDS)[number];

/** "code": wherever the code is. */
export const PIPELINE_TOOL_IDS = ["code", "github", "gitlab", "jenkins", "other"] as const;
/** "any": nothing is assumed; whatever is given the address may call it. */
export const ERROR_TOOL_IDS = ["any", "sentry", "datadog", "grafana", "cloudwatch", "other"] as const;
export const DEPLOYMENT_TOOL_IDS = ["any", "github", "gitlab", "jenkins", "other"] as const;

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
  /** Joint Bob can install a merge gate and a test workflow there. */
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
const GITLAB_API = "Use the REST API at $GITLAB_URL/api/v4 with $GITLAB_TOKEN in the PRIVATE-TOKEN header.";
const GITLAB = {
  label: "GitLab",
  accountProviders: ["gitlab", "custom"],
  accountHint: "GitLab account with GITLAB_URL and GITLAB_TOKEN",
  permissions: "A token with the api scope and at least the Developer role (Maintainer to let Joint Bob create the webhooks)",
};

/** A tool for pipelines, errors or deployments. */
export interface SourceTool extends Connector {
  id: string;
  /** Null: it needs no place, account or rules of its own. */
  locationLabel: string | null;
  locationPlaceholder: string;
  connect: ConnectPoint;
}

const OTHER_TOOL = {
  id: "other",
  label: "Other",
  accountProviders: [],
  accountHint: "Any account with the variables your notes name",
  permissions: "Whatever your notes need",
  howTo: "Follow the project's notes below to reach it.",
};
const JENKINS = {
  id: "jenkins",
  label: "Jenkins",
  accountProviders: ["custom"],
  accountHint: "Custom account with JENKINS_URL, JENKINS_USER and JENKINS_TOKEN",
  permissions: "Read access to the job and its console output; Build as well to start it again",
  howTo: "Use the REST API at $JENKINS_URL with basic *** from $JENKINS_USER and $JENKINS_TOKEN. A job's runs are at /job/NAME/api/json and the log of one is at /job/NAME/NUMBER/consoleText.",
  locationLabel: "Jenkins job",
  locationPlaceholder: "folder/job-name",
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
    howTo: GITLAB_API,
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

/** Pipelines, errors and deployments: what the wizard asks about each, and the tools it can be in. */
export const OTHER_SOURCES: Array<{ id: "pipelines" | "errors" | "deployments"; title: string; purpose: string; moduleId: "selfHealing" | "incidentIntake" | "releases"; tools: SourceTool[] }> = [
  {
    id: "pipelines", title: "CI pipelines", moduleId: "selfHealing",
    purpose: "Where failed runs are read, to repair them.",
    tools: [
      { ...OTHER_TOOL, id: "code", label: "The same place as the code", howTo: "", locationLabel: null, locationPlaceholder: "", connect: { place: "", events: [] } },
      { ...GITHUB, id: "github", label: "GitHub Actions", locationLabel: "Repository with the pipelines (empty: the code repository)", locationPlaceholder: "owner/repository", connect: CODE_HOSTS[0].connect.pipeline },
      { ...GITLAB, id: "gitlab", label: "GitLab CI/CD", howTo: GITLAB_API, locationLabel: "Project with the pipelines (empty: the code project)", locationPlaceholder: "group/project, or its full address", connect: CODE_HOSTS[1].connect.pipeline },
      { ...JENKINS, connect: { place: "Jenkins → the job: a last step that sends the result to this address", events: [] } },
      { ...OTHER_TOOL, locationLabel: "Pipeline or project", locationPlaceholder: "Where the runs are", connect: { place: "Your CI's webhook settings: finished pipelines", events: [] } },
    ],
  },
  {
    id: "errors", title: "Errors from your app", moduleId: "incidentIntake",
    purpose: "Where error alerts come from, to turn them into tasks.",
    tools: [
      { ...OTHER_TOOL, id: "any", label: "Whatever calls the address", howTo: "", locationLabel: null, locationPlaceholder: "", connect: { place: "Your app or monitoring tool: error alerts", events: [] } },
      {
        id: "sentry", label: "Sentry", accountProviders: ["custom"], accountHint: "Custom account with SENTRY_AUTH_TOKEN (and SENTRY_URL for your own server)", permissions: "A token that can read issues and events of the project",
        howTo: "Use the REST API at https://sentry.io/api/0, or at $SENTRY_URL/api/0 when that is set, with $SENTRY_AUTH_TOKEN as a bearer token. The project's issues are at /projects/ORGANIZATION/PROJECT/issues/.",
        locationLabel: "Sentry organization and project", locationPlaceholder: "organization/project",
        connect: { place: "Sentry → Settings → Custom Integrations: a webhook address, with alert rules that use it", events: [] },
      },
      {
        id: "datadog", label: "Datadog", accountProviders: ["datadog", "custom"], accountHint: "Datadog account with DD_API_KEY and DD_APP_KEY (and DD_SITE outside datadoghq.com)", permissions: "Keys that can read logs and monitors",
        howTo: "Use the API at https://api.datadoghq.com, or at https://api.$DD_SITE when that is set, with $DD_API_KEY in the DD-API-KEY header and $DD_APP_KEY in the DD-APPLICATION-KEY header.",
        locationLabel: "Datadog service or log query", locationPlaceholder: "service:my-app",
        connect: { place: "Datadog → Integrations → Webhooks, then name that webhook in the monitor's message", events: [] },
      },
      {
        id: "grafana", label: "Grafana", accountProviders: ["grafana", "custom"], accountHint: "Grafana account with GRAFANA_API_KEY", permissions: "A service account token with the Viewer role",
        howTo: "Use the Grafana HTTP API at the address above with $GRAFANA_API_KEY as a bearer token.",
        locationLabel: "Address of your Grafana", locationPlaceholder: "https://grafana.example.com",
        connect: { place: "Grafana → Alerting → Contact points: Webhook", events: [] },
      },
      {
        id: "cloudwatch", label: "AWS CloudWatch", accountProviders: ["aws", "custom"], accountHint: "AWS account", permissions: "Read access to the log group and its alarms",
        howTo: "The AWS CLI is signed in. Read the log group with aws logs filter-log-events.",
        locationLabel: "Log group and region", locationPlaceholder: "/aws/lambda/my-app in eu-central-1",
        connect: { place: "The SNS topic of your CloudWatch alarms: an HTTPS subscription. Its first call only asks to confirm it: open the SubscribeURL in it", events: [] },
      },
      { ...OTHER_TOOL, locationLabel: "Project or service", locationPlaceholder: "Where the errors are", connect: { place: "Your monitoring tool's webhook settings: error alerts", events: [] } },
    ],
  },
  {
    id: "deployments", title: "Deployments", moduleId: "releases",
    purpose: "What releases your app, to start a release and to write about finished ones.",
    tools: [
      { ...OTHER_TOOL, id: "any", label: "Whatever calls the address", howTo: "", locationLabel: null, locationPlaceholder: "", connect: { place: "Your deployment pipeline: a call when it finishes", events: [] } },
      {
        ...GITHUB, id: "github", label: "GitHub Actions", howTo: `${GITHUB.howTo} Act only on deployments whose status is success.`,
        locationLabel: "Repository that deploys (empty: the code repository)", locationPlaceholder: "owner/repository",
        connect: { place: "GitHub repository → Settings → Webhooks: Deployment statuses", events: ["deployment_status"] },
      },
      {
        ...GITLAB, id: "gitlab", label: "GitLab CI/CD", howTo: `${GITLAB_API} Act only on deployments whose status is success.`,
        locationLabel: "Project that deploys (empty: the code project)", locationPlaceholder: "group/project, or its full address",
        connect: { place: "GitLab project → Settings → Webhooks: Deployment events", events: ["deployment_events"] },
      },
      { ...JENKINS, connect: { place: "Jenkins → the job that deploys: a last step that calls this address", events: [] } },
      { ...OTHER_TOOL, locationLabel: "Pipeline or environment", locationPlaceholder: "Where it is deployed from", connect: { place: "Your deployment tool's webhook settings: finished deployments", events: [] } },
    ],
  },
];

interface OtherSource<Id> { provider: Id; location: string; notes: string }

export interface AidlcConnections {
  code: { provider: CodeHostId; notes: string };
  tasks: { provider: TaskTrackerId; location: string; notes: string; pickup: { by: "label" | "status" | "assignee"; value: string } };
  pipelines: OtherSource<(typeof PIPELINE_TOOL_IDS)[number]>;
  errors: OtherSource<(typeof ERROR_TOOL_IDS)[number]>;
  deployments: OtherSource<(typeof DEPLOYMENT_TOOL_IDS)[number]>;
}

export function codeHost(connections: AidlcConnections): CodeHost {
  return CODE_HOSTS.find((host) => host.id === connections.code.provider)!;
}

export function taskTracker(connections: AidlcConnections): TaskTracker {
  return TASK_TRACKERS.find((tracker) => tracker.id === connections.tasks.provider)!;
}

export function otherSourceTool(connections: AidlcConnections, source: "pipelines" | "errors" | "deployments"): SourceTool {
  return OTHER_SOURCES.find((item) => item.id === source)!.tools.find((tool) => tool.id === connections[source].provider)!;
}

/** The tool a source is in; "the same place as the code" is the code host. */
export function sourceProvider(connections: AidlcConnections, source: SourceId): string {
  const { provider } = connections[source];
  return provider === "code" ? connections.code.provider : provider;
}

/** A source in the code's own tool uses the code's repository and account until it is given its own. */
export function sharesCode(connections: AidlcConnections, source: SourceId): boolean {
  const { provider } = connections[source];
  return source !== "code" && (provider === "code" || provider === connections.code.provider && provider !== "other");
}

/** The generated gate and test workflow run in GitHub Actions. Without both on GitHub a person merges everything. */
export function hasMergeGate(connections: AidlcConnections): boolean {
  return codeHost(connections).hasMergeGate && sourceProvider(connections, "pipelines") === "github";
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

/** Null when nothing was chosen for it. */
export function describeOtherSource(connections: AidlcConnections, source: "pipelines" | "errors" | "deployments"): string | null {
  const tool = otherSourceTool(connections, source);
  if (tool.locationLabel === null) return null;
  const { location, notes } = connections[source];
  return [`${OTHER_SOURCES.find((item) => item.id === source)!.title}: ${tool.label}${location ? `, ${location}` : ""}.`, tool.howTo, notes && `Project notes: ${notes}`].filter(Boolean).join(" ");
}

/** The rule that makes the AI start a task, as a condition and as what to do to meet it. */
export function pickupRule(config: { connections: AidlcConnections; labels: { aiTask: string } }): { when: string; apply: string } {
  const { by, value } = config.connections.tasks.pickup;
  if (by === "status") return { when: `is in the status, column or list "${value}"`, apply: `move it to "${value}"` };
  if (by === "assignee") return { when: `is assigned to "${value}"`, apply: `assign it to "${value}"` };
  return { when: `has the label "${config.labels.aiTask}"`, apply: `add the label "${config.labels.aiTask}"` };
}
