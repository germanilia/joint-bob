// Settings → Control panel: the projects whose costs are followed, each with the machine that hosts them, and the way to follow
// another one. It is the same on every machine that has the projects. Everything about a project's costs is on its own page.
import { dollars } from "./aws-cost-charts.js";
import { ago, roughly } from "./aws-costs-format.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { followedProjects, isWhole, readFollowed } from "./control-panel.js";
import { makeButton, makeNode } from "./relay-ui.js";
import { createSearchableSelect } from "./searchable-select.js";
import { closeSettings } from "./settings.js";
import { state } from "./state.js";

const list = document.querySelector("#awsCostProjects");
const picker = createSearchableSelect({ id: "awsCostProject", testid: "aws-cost-project", label: "Another project", prompt: "Choose a project", placeholder: "Search projects", emptyText: "No projects found" });
const start = makeButton("Set up", "aws-cost-project-start", () => open(picker.value), "primary compact");
document.querySelector("#awsCostProjectStart").replaceChildren(picker.root, start);
picker.onChange((projectId) => { start.disabled = !projectId; });

function open(projectId, tab) {
  closeSettings();
  void openProjectCosts(projectId, tab);
}

const spending = ({ spent, forecast, budget }) => `${dollars(spent)} this month, heading for ${roughly(forecast)}${budget === null ? "" : ` with a budget of ${roughly(budget)}`}`;
/** Which account it is, or how many there are; nothing before the first reading. */
const accountWords = ({ account, accounts }) => account !== null ? `Account ${account}` : accounts > 1 ? `${accounts} accounts` : "";
const hostWords = ({ nodeId, machine }) => `Host: ${machine}${nodeId === state.localNodeId ? " (this machine)" : ""}`;
const reading = ({ enabled, checkedAt }) => `${enabled ? "" : "Paused. "}${checkedAt === null ? "Not read yet" : `Read ${ago(checkedAt)}`}`;

function projectRow(project) {
  const row = makeNode("div", "relay-row"), main = makeNode("div", "relay-row-main"), buttons = makeNode("div", "relay-row-actions"), host = makeNode("p", "relay-row-meta", hostWords(project));
  row.dataset.testid = "aws-cost-project-row";
  host.dataset.testid = "aws-cost-project-host";
  main.append(makeNode("strong", "relay-row-name", project.name), host, makeNode("p", "relay-row-meta", project.checkedAt === null || !accountWords(project) ? reading(project) : `${spending(project)}. ${accountWords(project)}. ${reading(project)}.`));
  if (project.error) main.append(makeNode("p", "relay-row-meta aws-problem", `It could not be read: ${project.error}`));
  buttons.append(makeButton("Settings", "aws-cost-project-settings", () => open(project.projectId, "settings")), makeButton("Open", "aws-cost-project-open", () => open(project.projectId)));
  row.append(main, buttons);
  return row;
}

function draw() {
  const projects = followedProjects(), followed = new Set(projects.map(({ projectId }) => projectId));
  list.replaceChildren(...projects.length ? projects.map(projectRow) : [makeNode("p", "relay-empty", "No project's costs are followed yet.")], ...isWhole() ? [] : [makeNode("p", "relay-empty", "A machine did not answer, so there can be more.")]);
  picker.setOptions(state.projects.filter(({ id }) => !followed.has(id)).map(({ id, name }) => ({ value: id, label: name })));
}
window.addEventListener("control-panel-projects", draw);

export async function loadCostProjects() {
  picker.setValue("");
  start.disabled = true;
  // What is known shows at once: a machine that sleeps takes a while not to answer.
  if (followedProjects().length) draw();
  else list.replaceChildren(makeNode("p", "relay-empty", "Reading…"));
  await readFollowed();
}
