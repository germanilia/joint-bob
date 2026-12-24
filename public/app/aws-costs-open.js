// The ways into a project's AWS costs that are not its menu: a link in a notification, an alert on the page, and Settings.
import { toast } from "./shell.js";
import { state } from "./state.js";

/** Opens the page, on a view when one is asked for. It is loaded when it is first wanted. */
export async function openProjectCosts(projectId, tab = null) {
  try {
    const project = state.projects.find(({ id }) => id === projectId);
    if (!project) throw new Error("This project is not on this machine");
    const { openAwsCosts } = await import("./aws-costs.js");
    await openAwsCosts(project, tab);
  } catch (error) { toast.error(error.message); }
}

const ALERT_MS = 15_000;
const ALERT_LENGTH = 240;

/** An alert that arrived while the app is open. It stays longer than a confirmation, and leads to the page it is about. */
export function showCostAlert({ projectId, title, text, page }) {
  const words = [title, text].filter(Boolean).join(". ").replaceAll("\n", " ");
  toast(words.length > ALERT_LENGTH ? `${words.slice(0, ALERT_LENGTH)}…` : words, ALERT_MS, "warning", { key: `aws-costs-${projectId}`, label: "Show", run: () => void openProjectCosts(projectId, page) });
}
