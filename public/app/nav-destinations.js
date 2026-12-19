// The places of the app, read from the workspace's left column: it stays the one source of what exists, what each
// place does, which is open and what it counts. The other navigation layouts (nav-layout.js) hide that column and
// press its buttons for the person, and the search (spotlight.js) offers the same places.

const PLACES = [
  { id: "home", label: "Home", source: "#workspaceNavHomeButton" },
  { id: "inbox", label: "Inbox", source: "#workspaceInboxButton", badge: "#workspaceInboxNote" },
  { id: "projects", label: "Projects", source: "#workspaceProjectsButton" },
  { id: "bob", label: "Bob", source: "#openControlCenterButton", badge: "#openControlCenterButton .control-icon-badge" },
  { id: "automations", label: "Automations", source: "#workspaceAutomationsButton" },
  { id: "project-knowledge", label: "Project knowledge", source: "#workspaceProjectKnowledgeButton" },
  { id: "costs", label: "Costs", source: ".ws-places > [data-usage-open]" },
  { id: "settings", label: "Settings", source: "#settingsButton" },
];

/** A count as the source shows it ("16 need you" counts 16); nothing when the source shows none. */
function countOf(node) {
  if (!node || node.hidden) return "";
  return node.textContent.match(/\d+/)?.[0] ?? "";
}

function place({ id, label, source, badge }) {
  const button = document.querySelector(source);
  return button && {
    id, label, picture: id === "project-knowledge" ? "file" : id,
    badge: badge ? countOf(document.querySelector(badge)) : "",
    active: button.classList.contains("on"),
    run: () => button.click(),
  };
}

/** Bob's pages that are places of their own (Dashboard, Dashboards, Assistants...): his tabs the column shows. */
function tabPlaces() {
  const tabs = [...document.querySelectorAll("#controlTabs .control-tab")];
  return tabs.filter((tab) => !["live", "automations", "memory"].includes(tab.dataset.view)).map((tab) => ({
    id: tab.dataset.view,
    label: [...tab.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join("").trim(),
    badge: countOf(tab.querySelector(".control-tab-badge")),
    active: tab.classList.contains("active") && document.body.classList.contains("view-control"),
    // The tabs are drawn anew whenever a count changes, so the tab is looked up when it is pressed.
    run: () => document.querySelector(`#controlTabs .control-tab[data-view="${tab.dataset.view}"]`).click(),
  }));
}

export function teamDestinations() {
  const list = document.getElementById("teamSidebarList");
  const teams = list ? [...list.children].filter((item) => item.tagName !== "P") : [];
  const create = document.getElementById("teamSidebarNew");
  return [
    ...teams.map((item, index) => ({ id: `team-${index}`, picture: "team", label: item.querySelector("strong").textContent.trim(), badge: "", active: false, run: () => item.click() })),
    ...(create ? [{ id: "new-team", picture: "plus", label: "New team", badge: "", active: false, run: () => create.click() }] : []),
  ];
}

/** Every place, in the column's order. */
export function navDestinations() {
  const [home, inbox, projects, bob, automations, knowledge, costs, settings] = PLACES.map(place);
  return [home, inbox, projects, bob, automations, ...tabPlaces(), knowledge, costs, settings].filter(Boolean);
}
