import { createMultiSelect } from "./multi-select.js";

// One project selection for the Inbox and Projects, including the choices saved before Projects had a picker.
const PROJECTS_KEY = "joint-bob-inbox-projects";
function storedProjects() {
  try { return new Set(JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? "[]")); } catch { return new Set(); }
}
export let chosenProjects = storedProjects();
const listeners = new Set();
export const onProjectFilterChange = (listener) => listeners.add(listener);
export function chooseProjects(values) {
  chosenProjects = values;
  try { localStorage.setItem(PROJECTS_KEY, JSON.stringify([...values])); } catch { /* private mode: the choice lasts the page */ }
  for (const listener of listeners) listener();
}

export function createProjectPicker(id, testid, projectNames) {
  const select = createMultiSelect({ id, testid, label: "Projects", prompt: "All projects", placeholder: "Search projects" });
  select.onChange(chooseProjects);
  let drawn = "";
  function update() {
    const options = [...projectNames()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
    const drawing = JSON.stringify(options);
    if (drawing !== drawn) { drawn = drawing; select.setOptions(options); }
  }
  const sync = () => select.setValues(chosenProjects);
  onProjectFilterChange(sync);
  sync();
  return { root: select.root, update };
}
