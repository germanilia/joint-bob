// Settings → AWS costs: the projects whose costs this machine follows, and the way to follow another one. Everything about a
// project's costs is on its own page.
import { api } from "./api.js";
import { dollars } from "./aws-cost-charts.js";
import { ago, roughly } from "./aws-costs-format.js";
import { openProjectCosts } from "./aws-costs-open.js";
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
/** Which AWS account it is, or how many there are; nothing before the first reading. */
const accountWords = ({ account, accounts }) => account !== null ? `Account ${account}` : accounts > 1 ? `${accounts} AWS accounts` : "";
const reading = ({ enabled, checkedAt }) => `${enabled ? "" : "Paused. "}${checkedAt === null ? "Not read yet" : `Read ${ago(checkedAt)}`}`;

function projectRow(project) {
  const row = makeNode("div", "relay-row"), main = makeNode("div", "relay-row-main"), buttons = makeNode("div", "relay-row-actions");
  row.dataset.testid = "aws-cost-project-row";
  main.append(makeNode("strong", "relay-row-name", project.name), makeNode("p", "relay-row-meta", project.checkedAt === null || !accountWords(project) ? reading(project) : `${spending(project)}. ${accountWords(project)}. ${reading(project)}.`));
  if (project.error) main.append(makeNode("p", "relay-row-meta aws-problem", `AWS could not be read: ${project.error}`));
  buttons.append(makeButton("Open", "aws-cost-project-open", () => open(project.projectId)));
  row.append(main, buttons);
  return row;
}

export async function loadCostProjects() {
  const { projects } = await api("/api/aws-costs/projects"), followed = new Set(projects.map(({ projectId }) => projectId));
  list.replaceChildren(...projects.length ? projects.map(projectRow) : [makeNode("p", "relay-empty", "No project's AWS costs are followed on this machine yet.")]);
  picker.setOptions(state.projects.filter(({ id }) => !followed.has(id)).map(({ id, name }) => ({ value: id, label: name })));
  picker.setValue("");
  start.disabled = true;
}
