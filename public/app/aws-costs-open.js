// The ways into a project's AWS costs that are not its menu: a link in a notification, an alert on the page, and Settings.
import { toast } from "./shell.js";
import { state } from "./state.js";

/** Opens the page, on a view and at a place in it when they are asked for. It is loaded when it is first wanted. */
export async function openProjectCosts(projectId, tab = null, place = null) {
  try {
    const project = state.projects.find(({ id }) => id === projectId);
    if (!project) throw new Error("This project is not on this machine");
    const { openAwsCosts } = await import("./aws-costs.js");
    await openAwsCosts(project, tab, place);
  } catch (error) { toast.error(error.message); }
}

/** The longest a timer can wait: the notice stays until the person closes it. */
const UNTIL_CLOSED = 2 ** 31 - 1;
const ALERT_LENGTH = 240;
/** The notice of each project that nobody has closed yet, and the alerts it stands for, the last one first. */
const notices = new Map();

/** An alert that arrived while the app is open. It stays until it is seen, and leads to the page it is about. A project has one notice, with its last alert on it and the one before that: one deed often leads to two. */
export function showCostAlert({ projectId, title, text, page }) {
  const open = notices.get(projectId), earlier = open?.node.isConnected ? open.titles : [], words = [title, text].filter(Boolean).join(". ").replaceAll("\n", " ");
  if (earlier.length) open.node.remove();
  const shown = words.length > ALERT_LENGTH ? `${words.slice(0, ALERT_LENGTH)}…` : words, before = earlier.length > 0 && `Before that: ${earlier[0]}${earlier.length > 1 ? ` (and ${earlier.length - 1} more)` : ""}`;
  const node = toast([shown, before].filter(Boolean).join(" "), UNTIL_CLOSED, "warning", { key: `aws-costs-${projectId}`, label: "Show", run: () => void openProjectCosts(projectId, page) });
  notices.set(projectId, { node, titles: [title, ...earlier] });
}
