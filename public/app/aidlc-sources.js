// The AI-DLC wizard's "Tools & accounts" step: one card for each thing the automations work with (code, tasks,
// pipelines, errors, deployments), each with its own tool, place, account and rules.
import { pickupText } from "./aidlc-flow.js";
import { makeNode } from "./relay-ui.js";
import { secretAccounts } from "./secrets.js";

export function field(labelText, control, testid) {
  const label = makeNode("label", "", labelText);
  control.dataset.testid = testid;
  label.append(control);
  return label;
}

export const helpText = (text) => makeNode("p", "muted compact-copy", text);

export function accountSelect(wizard, labelText, testid, currentValue, onChange, { providers = [], none = "Choose an account" } = {}) {
  const select = makeNode("select");
  select.append(new Option(none, ""));
  for (const account of secretAccounts) {
    if (providers.length && !providers.includes(account.provider) && account.id !== currentValue) continue;
    const server = wizard.gitlabServers[account.id]?.replace("https://", "");
    select.append(new Option(`${account.label} (${server ? `${account.provider}: ${server}` : account.provider})`, account.id));
  }
  select.value = currentValue ?? "";
  select.addEventListener("change", () => onChange(select.value || null));
  return field(labelText, select, testid);
}

export function card(title, purpose, ...rows) {
  const box = makeNode("section", "aidlc-connection");
  box.append(makeNode("strong", "", title), helpText(purpose), ...rows);
  return box;
}

function textInput(value, placeholder, onInput) {
  const input = makeNode("input");
  input.value = value;
  input.placeholder = placeholder;
  input.addEventListener("input", () => onInput(input.value.trim()));
  return input;
}

/** Another tool needs another place and account, so `onChange` lets go of the previous tool's. */
function toolSelect(ctx, tools, connection, onChange) {
  const select = makeNode("select");
  select.append(...tools.map((tool) => new Option(tool.label, tool.id)));
  select.value = connection.provider;
  select.addEventListener("change", () => {
    const previous = connection.provider;
    connection.provider = select.value;
    onChange(previous);
    ctx.rerender();
  });
  return select;
}

/** Where a GitLab of one's own is named: in the account, so its token is never sent to an address from the repository. */
function gitlabServerHelp({ gitlabServers }, testid) {
  const saved = secretAccounts.filter((account) => gitlabServers[account.id]).map((account) => `${account.label}: ${gitlabServers[account.id]}`);
  const help = helpText(`GitLab.com or your own GitLab server. The address is the one in the account you choose here (GITLAB_URL, https). ${saved.length ? `Saved accounts: ${saved.join("; ")}.` : "No GitLab account is saved yet: add one in Settings → Secrets with GITLAB_URL, for example https://gitlab.example.com, and GITLAB_TOKEN, then reopen this wizard."}`);
  help.dataset.testid = testid;
  return help;
}

function rulesRows(connection, example, testid) {
  const required = connection.provider === "other";
  const notes = makeNode("textarea");
  notes.rows = 3;
  notes.maxLength = 4_000;
  notes.value = connection.notes;
  notes.placeholder = required ? "Its address and API, the variables its account has, and how to propose or update things there" : `Example: ${example}`;
  notes.addEventListener("input", () => { connection.notes = notes.value; });
  return [
    field(required ? "How to reach it" : "Extra rules (optional)", notes, testid),
    helpText(`${required ? "The automations follow this to work with it." : "Plain sentences that every automation reads before it works here. Leave it empty if you have none."} Saved in the repository, so never put a secret here.`),
  ];
}

/** The place and account of tasks, pipelines, errors or deployments. In the code's own tool both may stay the code's. */
function placeRows(ctx, id, tool) {
  const { config, bindings } = ctx.wizard;
  const connection = config.connections[id];
  const shared = connection.provider === config.connections.code.provider && connection.provider !== "other";
  // "Empty: the code repository" holds only while both are in one tool.
  const label = shared ? tool.locationLabel : tool.locationLabel.replace(/ \(empty: .*\)$/, "");
  return [
    field(label, textInput(connection.location, tool.locationPlaceholder, (text) => { connection.location = text; }), `aidlc-${id}-location`),
    ...(connection.provider === "gitlab" && config.connections.code.provider !== "gitlab" ? [gitlabServerHelp(ctx.wizard, `aidlc-${id}-gitlab-server`)] : []),
    accountSelect(ctx.wizard, `Account: ${tool.accountHint}`, `aidlc-binding-${id}`, bindings[`${id}AccountId`], (value) => { bindings[`${id}AccountId`] = value; },
      { providers: tool.accountProviders, none: shared ? "The same account as the code" : "Choose an account" }),
    helpText(`It needs: ${tool.permissions}.`),
  ];
}

const PICKUP_WAYS = [["label", "it has a label"], ["status", "it is moved to a status, column or list"], ["assignee", "it is assigned to someone"]];

/** What makes the AI start a task, and the labels that stop it. */
function pickupRows(ctx) {
  const { config } = ctx.wizard;
  const { pickup } = config.connections.tasks;
  const sentence = helpText("");
  sentence.dataset.testid = "aidlc-pickup-summary";
  const paint = () => { sentence.textContent = `The AI starts working on a ${ctx.taskTracker().item} when it ${pickupText(config)}. Creating one is not enough, and it ignores every other one.`; };
  const way = makeNode("select");
  way.append(...PICKUP_WAYS.map(([id, text]) => new Option(text, id)));
  way.value = pickup.by;
  way.addEventListener("change", () => { pickup.by = way.value; pickup.value = ""; ctx.rerender(); });
  const text = (value, onInput) => textInput(value, "", (typed) => { onInput(typed); paint(); });
  const names = { label: "Label name", status: "Status, column or list name", assignee: "User name" };
  const value = pickup.by === "label" ? text(config.labels.aiTask, (typed) => { config.labels.aiTask = typed; }) : text(pickup.value, (typed) => { pickup.value = typed; });
  paint();
  return [
    field("The AI starts a task when", way, "aidlc-pickup-by"),
    field(names[pickup.by], value, "aidlc-pickup-value"),
    sentence,
    field("Label the AI adds when it needs your decision", text(config.labels.needsDecision, (typed) => { config.labels.needsDecision = typed; }), "aidlc-label-needs-decision"),
    field("Label you add to make the AI leave something alone", text(config.labels.keepOpen, (typed) => { config.labels.keepOpen = typed; }), "aidlc-label-keep-open"),
  ];
}

function moveTasks(wizard, provider) {
  wizard.bindings.tasksAccountId = null;
  Object.assign(wizard.config.connections.tasks, { provider, location: "", pickup: { by: "label", value: "" } });
}

function codeCard(ctx) {
  const { wizard } = ctx;
  const { config, bindings, catalog } = wizard;
  const { code, tasks } = config.connections;
  const host = ctx.codeHost();
  const changeHost = (previous) => {
    bindings.implementerAccountId = null;
    bindings.reviewerAccountId = null;
    // Tasks that were at the previous host move along; tasks in a tool of their own stay there.
    if (tasks.provider === previous && previous !== "other" && code.provider !== "other") moveTasks(wizard, code.provider);
  };
  const account = (label, id, key) => accountSelect(wizard, `${label}: ${host.accountHint}`, id, bindings[key], (value) => { bindings[key] = value; }, { providers: host.accountProviders });
  return card("Code", `Where the automations read the code and open each ${host.change}.`,
    field("Code host", toolSelect(ctx, catalog.codeHosts, code, changeHost), "aidlc-code-provider"),
    field("Repository (empty: the project's own remote)", textInput(bindings.repoSlug ?? "", host.repositoryPlaceholder, (text) => { bindings.repoSlug = text || null; }), "aidlc-repo-slug-input"),
    ...(code.provider === "gitlab" ? [gitlabServerHelp(wizard, "aidlc-gitlab-server")] : []),
    account("The AI developer", "aidlc-binding-implementer", "implementerAccountId"),
    helpText(`Pushes changes and opens every ${host.change} as this user. It needs: ${host.permissions}.`),
    account("The AI reviewer", "aidlc-binding-reviewer", "reviewerAccountId"),
    helpText(`Reviews and approves as this user. Use a different ${host.label} user than the developer, because nobody can approve their own ${host.change}. If you leave it empty, the developer account reviews and ${ctx.hasMergeGate() ? "nothing can merge by itself" : "its approval does not count"}.`),
    ...(ctx.hasMergeGate() ? [] : [helpText(`Automatic merging works only with the code on GitHub and the pipelines in GitHub Actions. Here you merge every ${host.change} yourself after the reviewer approves it.`)]),
    ...rulesRows(code, "Run make test before you propose a change. Branch names start with ai/.", "aidlc-code-notes"));
}

function tasksCard(ctx) {
  const { wizard } = ctx;
  const { tasks } = wizard.config.connections;
  const tracker = ctx.taskTracker();
  return card("Tasks", `Where the automations read, create and update each ${tracker.item}. It can be another tool than the code.`,
    field("Task tool", toolSelect(ctx, wizard.catalog.taskTrackers, tasks, () => moveTasks(wizard, tasks.provider)), "aidlc-tasks-provider"),
    ...placeRows(ctx, "tasks", tracker),
    ...pickupRows(ctx),
    ...rulesRows(tasks, "Use the issue type Story. Move a task to Done only after the release.", "aidlc-tasks-notes"));
}

function otherCard(ctx, source) {
  const { config, bindings, catalog } = ctx.wizard;
  const connection = config.connections[source.id];
  const tool = source.tools.find((item) => item.id === connection.provider);
  const module = catalog.modules.find((item) => item.id === source.moduleId);
  const usedBy = config.modules[source.moduleId].enabled ? `Used by the module “${module.label}”.` : `Used by the module “${module.label}”, which is off. You can turn it on in Delivery modules.`;
  const letGo = () => { connection.location = ""; bindings[`${source.id}AccountId`] = null; };
  return card(source.title, `${source.purpose} ${usedBy}`,
    field("Tool", toolSelect(ctx, source.tools, connection, letGo), `aidlc-${source.id}-provider`),
    ...(tool.locationLabel === null ? [] : [...placeRows(ctx, source.id, tool), ...rulesRows(connection, "Look only at the production environment.", `aidlc-${source.id}-notes`)]));
}

export function renderSourcesStep(container, ctx) {
  const wrap = makeNode("div", "aidlc-accounts");
  wrap.dataset.testid = "aidlc-sources";
  wrap.append(
    helpText("An account is a saved sign-in from Settings → Secrets. The automations use it instead of your own login. If one is missing, add it there and reopen this wizard. Accounts stay on this machine and never enter the repository."),
    codeCard(ctx), tasksCard(ctx), ...ctx.wizard.catalog.otherSources.map((source) => otherCard(ctx, source)),
  );
  container.append(wrap);
}
