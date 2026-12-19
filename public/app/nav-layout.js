// The desktop's navigation layouts. "classic" is the left column of workspace.js. The others hide that column's
// places and draw their own bar, dock or tree, which press the column's buttons (nav-destinations.js), so every
// place keeps one behaviour. The choice is a display preference of this browser; until one is made, the app asks
// once per load. The phone has its own interface and is never changed. Styles: public/nav-layout.css.

import { chordLabel, isMacPlatform } from "../keymap.js";
import { navDestinations, teamDestinations } from "./nav-destinations.js";
import { seatConversations } from "./nav-tree.js";
import { openSpotlight } from "./spotlight.js";
import { releaseLabel } from "./release-version.js";
import { systemStrip } from "./inbox-system.js";
import { state } from "./state.js";

const NAV_LAYOUT_KEY = "joint-bob-nav-layout";
export const NAV_LAYOUTS = [
  { id: "top", title: "Top bar", detail: "Main sections across the top, projects and conversations below." },
  { id: "command", title: "Command bar", detail: "One search box for every page and project. Only conversations on the side." },
  { id: "dock", title: "Bottom dock", detail: "Projects get the full height, with the menu under them." },
  { id: "tree", title: "Project tree", detail: "Projects open to show their conversations, in one column." },
  { id: "classic", title: "Classic", detail: "The menu, teams and projects in one left column." },
];

const desktop = matchMedia("(min-width: 701px)");
const body = document.body;
const shell = document.querySelector(".shell");
const byId = (id) => document.getElementById(id);
const chatsPanel = byId("chatsPanel");

function storedLayout() {
  try {
    const stored = localStorage.getItem(NAV_LAYOUT_KEY);
    return NAV_LAYOUTS.some((layout) => layout.id === stored) ? stored : null;
  } catch { return null; }
}
let choice = storedLayout();
/** The layout drawn now: the choice on the desktop interface, classic on the phone, in the focus interface and on /teams. */
let drawn = "classic";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const ICONS = {
  home: "M4 10.5 12 4l8 6.5V20H4z", inbox: "M4 13h4l2 2.500h4L16 13h4M4 13l2.500-8h11L20 13v6H4z", projects: "M3.500 7h6l2 2h9v10h-17z",
  bob: "M12 3.500v2.600M12 17.900v2.600M3.500 12h2.600M17.900 12h2.600M12 8.800a3.200 3.200 0 1 0 0 6.400 3.200 3.200 0 0 0 0-6.400z",
  agents: "M5 8h14v12H5zM12 4v4M9 13h.01M15 13h.01M9.500 17h5", automations: "M13 3 5 14h6l-1 7 8-11h-6z",
  dashboard: "M4 4h6v9H4zM14 4h6v5h-6zM14 13h6v7h-6zM4 17h6v3H4z", boards: "M4 5h16v14H4zM9.300 5v14M14.700 5v14",
  team: "M9 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3.500 19c0-3.500 2.500-5 5.500-5s5.500 1.500 5.500 5M16 6a3 3 0 0 1 0 5M17 14c2.300.400 3.500 2 3.500 5", plus: "M12 5v14M5 12h14",
  appearance: "M12 3.500a8.500 8.500 0 1 0 0 17c1.200 0 1.800-.9 1.400-1.900-.5-1.2.3-2.4 1.600-2.4H17a3.500 3.500 0 0 0 3.500-3.500c0-5.1-3.8-9.2-8.5-9.2z", costs: "M12 6v12M15 8.500h-4.500a2 2 0 0 0 0 4h3a2 2 0 0 1 0 4H9",
  search: "M11 4.500a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13zM20 20l-4.200-4.200", more: "M5 12h.01M12 12h.01M19 12h.01",
  settings: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M5.600 18.400l2.100-2.100M16.300 7.700l2.100-2.100",
};
// "my-dashboard" is the Dashboard place, "dashboards" the list of them.
const ICON_OF = { "my-dashboard": "dashboard", dashboards: "boards", assistants: "agents" };

function icon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[ICON_OF[id] ?? id] ?? ICONS.more);
  svg.append(path);
  return svg;
}

function navButton({ id, picture = id, label, badge, active, run }, className = "nav-item", testid = `nav-${id}`) {
  const button = element("button", `ghost ${className}${active ? " on" : ""}`);
  button.type = "button";
  button.dataset.testid = testid;
  button.title = label;
  button.append(icon(picture), element("span", "nav-label", label));
  if (badge) button.append(element("b", "nav-badge", badge));
  button.addEventListener("click", run);
  return button;
}

/* ---------- a menu of places ---------- */

const menu = element("div", "ws-menu nav-menu");
menu.id = "navMenu";
menu.popover = "auto";
menu.setAttribute("role", "menu");
menu.dataset.testid = "nav-menu";
body.append(menu);

function openMenu(anchor, items) {
  menu.replaceChildren(...items.map((item) => {
    if ("heading" in item) return element("div", "nav-menu-heading", item.heading);
    const button = navButton({ ...item, run: () => { menu.hidePopover(); item.run(); } }, "ws-menu-item", `nav-menu-${item.id}`);
    button.setAttribute("role", "menuitem");
    return button;
  }));
  menu.showPopover();
  const box = anchor.getBoundingClientRect();
  const own = menu.getBoundingClientRect();
  const below = box.bottom + 6;
  menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - own.width - 8))}px`;
  menu.style.top = `${below + own.height > innerHeight - 8 ? Math.max(8, box.top - own.height - 6) : below}px`;
  menu.querySelector("button")?.focus({ preventScroll: true });
}

/** A button that opens a menu of places; it is lit, and counts, for what is in it. `items` is read when it is pressed. */
function menuButton(id, label, items, className = "nav-item") {
  const inside = items();
  const total = inside.reduce((sum, item) => sum + Number(item.badge || 0), 0);
  const button = navButton({ id, label, badge: total ? String(total) : "", active: inside.some((item) => item.active), run: () => {} }, className);
  button.setAttribute("aria-haspopup", "menu");
  button.addEventListener("click", () => openMenu(button, items()));
  return button;
}

const appearance = { id: "appearance", label: "Theme and text size", badge: "", active: false, run: () => byId("workspacePersonButton").click() };
const pick = (ids) => () => ids.map((id) => navDestinations().find((item) => item.id === id)).filter(Boolean);
/** A menu's teams under their own heading: a team's name can be any word, also a place's. */
const teamItems = () => {
  const teams = teamDestinations();
  return teams.length ? [{ heading: "Teams" }, ...teams] : [];
};
/** Every place not shown on the bar itself, then the teams, then settings and the appearance. */
const others = (shown) => () => {
  const rest = navDestinations().filter((item) => !shown.includes(item.id));
  const last = rest.filter((item) => item.id === "settings");
  return [...rest.filter((item) => item.id !== "settings"), ...teamItems(), { heading: "" }, ...last, appearance];
};

/* ---------- the pieces of each layout ---------- */

const brand = () => {
  const button = element("button", "ghost nav-brand");
  button.type = "button";
  button.title = "Home";
  button.dataset.testid = "nav-brand";
  const mark = element("img");
  mark.src = "/icon-mark.svg";
  mark.alt = "";
  const version = element("span", "ws-version");
  releaseLabel.then((label) => { version.textContent = label; });
  button.append(mark, element("span", "", "Joint Bob"), version);
  button.addEventListener("click", () => byId("workspaceHomeButton").click());
  return button;
};

const searchKey = () => (isMacPlatform() ? chordLabel(["meta", "K"]) : "Ctrl+K");

function searchButton(label, className) {
  const button = element("button", `ghost ${className}`);
  button.type = "button";
  button.title = "Search or ask Bob";
  button.setAttribute("aria-label", "Search or ask Bob");
  button.dataset.testid = "nav-search";
  button.append(icon("search"));
  if (label) button.append(element("span", "nav-label", label), element("kbd", "", searchKey()));
  button.addEventListener("click", () => openSpotlight(""));
  return button;
}

/** The account button: the person's initial, over a menu of what has no place of its own on a bar. */
function accountButton(items) {
  const button = element("button", "ghost nav-account", byId("workspaceAvatar").textContent || "·");
  button.type = "button";
  button.title = "More: pages, settings and theme";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-haspopup", "menu");
  button.dataset.testid = "nav-account";
  button.addEventListener("click", () => openMenu(button, items()));
  return button;
}

function projectSwitcher() {
  const project = state.projects?.find((item) => item.id === state.activeProjectId);
  const button = element("button", "ghost nav-project", `${project?.name ?? "Choose a project"} ▾`);
  button.type = "button";
  button.dataset.testid = "nav-project";
  button.addEventListener("click", () => openSpotlight(""));
  return button;
}

// The bar of "top" and "command" sits above the frame; "dock" and "tree" use a head and a foot inside the column.
const bar = element("header", "nav-bar");
bar.dataset.testid = "nav-bar";
const head = element("div", "nav-head");
head.dataset.testid = "nav-head";
const foot = element("nav", "nav-dock-bar");
foot.setAttribute("aria-label", "Places");
foot.dataset.testid = "nav-dock";
const group = (className, ...children) => {
  const node = element("div", className);
  node.append(...children);
  return node;
};

/** Controls that move rather than being drawn: New, the ⋯ menu and the system messages keep their own listeners. */
const MOVED = () => ({ create: byId("workspaceNewButton"), more: byId("workspaceMoreButton") });
const homes = new Map();
function borrow(node, target) {
  if (!homes.has(node)) {
    const marker = document.createComment(`${node.id || node.className} lives here in the classic layout`);
    node.before(marker);
    homes.set(node, marker);
  }
  target.append(node);
}
function giveBack() {
  for (const [node, marker] of homes) marker.replaceWith(node);
  homes.clear();
}

function drawTopBar() {
  const [inbox, projects] = pick(["inbox", "projects"])();
  const nav = group("nav-segments", navButton(inbox), navButton(projects),
    menuButton("agents", "Agents", () => [...pick(["bob", "assistants"])(), ...teamItems()]),
    menuButton("dashboards", "Dashboards", pick(["my-dashboard", "dashboards"])));
  const { create, more } = MOVED();
  const end = group("nav-end", searchButton("Search or ask Bob…", "nav-field"));
  bar.replaceChildren(group("nav-start", brand()), nav, end);
  borrow(systemStrip, end);
  borrow(more, end);
  borrow(create, end);
  end.append(accountButton(() => [...pick(["home", "automations", "project-knowledge", "costs", "settings"])(), appearance]));
}

function drawCommandBar() {
  const { create, more } = MOVED();
  const inbox = pick(["inbox"])()[0];
  const end = group("nav-end");
  bar.replaceChildren(group("nav-start", brand(), projectSwitcher()), searchButton("Go to a project, page or conversation…", "nav-field nav-field-wide"), end);
  borrow(systemStrip, end);
  end.append(navButton(inbox));
  borrow(more, end);
  borrow(create, end);
  end.append(accountButton(others(["inbox"])));
}

function drawColumn(shown) {
  const { create, more } = MOVED();
  head.replaceChildren(brand(), searchButton("", "nav-icon"));
  borrow(more, head);
  borrow(create, head);
  const places = pick(shown)().map((item) => navButton(item));
  foot.replaceChildren();
  borrow(systemStrip, foot);
  foot.append(group("nav-dock-items", ...places, menuButton("more", "More", others(shown))));
}

/** The tree keeps its three main places over the projects; the rest are in the row under them. */
function drawTree() {
  drawColumn(["home", "automations", "costs", "settings"]);
  head.append(group("nav-tree-places", ...pick(["inbox", "projects", "bob"])().map((item) => navButton(item))));
}

/** What the drawn pieces show; the same again is not drawn again, so focus and hover stay where they are. */
let shownSignature = "";
const signature = () => JSON.stringify([
  [...navDestinations(), ...teamDestinations()].map(({ id, label, badge, active }) => [id, label, badge, active]),
  state.projects?.find((item) => item.id === state.activeProjectId)?.name, byId("workspaceAvatar").textContent,
]);

function draw() {
  shownSignature = signature();
  giveBack();
  if (drawn === "top") drawTopBar();
  else if (drawn === "command") drawCommandBar();
  else if (drawn === "dock") drawColumn(["home", "inbox", "projects", "bob"]);
  else if (drawn === "tree") drawTree();
  // Drawing moves nodes in and out of the column; those changes are its own, not news.
  columnObserver.takeRecords();
}

// The tree has no folded strip of its own, so a conversations column folded in another layout opens here.
// (Removing a class that is not there still counts as a change, so it is only removed when present.)
function unfoldInTree() {
  if (drawn === "tree" && chatsPanel.classList.contains("collapsed")) chatsPanel.classList.remove("collapsed");
}
new MutationObserver(unfoldInTree)
  .observe(chatsPanel, { attributes: true, attributeFilter: ["class"] });

/* ---------- applying ---------- */

function wanted() {
  // A team's own page (/teams) has one layout of its own: its teams down the side and the chosen team beside them.
  if (state.teamsPage) return "classic";
  return desktop.matches && !body.classList.contains("focus-ui") ? choice ?? "classic" : "classic";
}

function apply() {
  const next = wanted();
  if (next === drawn) return;
  giveBack();
  drawn = next;
  bar.remove();
  head.remove();
  foot.remove();
  for (const { id } of NAV_LAYOUTS) body.classList.toggle(`nav-${id}`, drawn === id && id !== "classic");
  // Folding the left column is the classic layout's; the others lay the column out their own way.
  body.classList.toggle("nav-fixed", drawn !== "classic");
  if (drawn === "top" || drawn === "command") shell.before(bar);
  if (drawn === "dock" || drawn === "tree") {
    byId("workspaceSide").prepend(head);
    byId("workspaceFoot").append(foot);
  }
  draw();
  unfoldInTree();
  seatConversations();
  window.dispatchEvent(new CustomEvent("app-nav-layout-changed", { detail: { layout: drawn } }));
}

/** Counts, the open place and the project's name follow the column, which is drawn by many modules. */
let redrawing = false;
function redraw() {
  if (drawn === "classic" || redrawing) return;
  redrawing = true;
  requestAnimationFrame(() => {
    redrawing = false;
    if (signature() !== shownSignature && !menu.matches(":popover-open") && !byId("workspaceMoreMenu").matches(":popover-open") && !byId("workspaceNewMenu").matches(":popover-open")) draw();
  });
}

const watched = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "hidden"] };
const columnObserver = new MutationObserver(redraw);
columnObserver.observe(byId("workspaceSide"), watched);
window.addEventListener("project-selected", () => { redraw(); requestAnimationFrame(seatConversations); });
window.addEventListener("app-view-changed", redraw);
window.addEventListener("control-view-changed", redraw);
new MutationObserver(apply).observe(body, { attributes: true, attributeFilter: ["class"] });
desktop.addEventListener("change", apply);

/* ---------- choosing ---------- */

export function setNavLayout(id) {
  choice = id;
  try { localStorage.setItem(NAV_LAYOUT_KEY, id); } catch { /* private mode: the choice lasts the page */ }
  apply();
  renderSettingsChoices();
}

/** A small picture of a layout, drawn from boxes (styles). */
function preview(id) {
  const picture = element("span", `nav-preview nav-preview-${id}`);
  picture.setAttribute("aria-hidden", "true");
  for (const part of ["a", "b", "c", "d"]) picture.append(element("i", part));
  return picture;
}

function tile({ id, title, detail }, testid, onChoose) {
  const button = element("button", "ghost nav-tile");
  button.type = "button";
  button.dataset.testid = `${testid}-${id}`;
  button.setAttribute("aria-pressed", String(choice === id));
  button.append(preview(id), element("strong", "", title), element("small", "", detail));
  button.addEventListener("click", () => onChoose(id));
  return button;
}

const settingsHost = byId("settingsNavLayouts");
function renderSettingsChoices() {
  settingsHost.replaceChildren(...NAV_LAYOUTS.map((layout) => tile(layout, "settings-nav-layout", setNavLayout)));
}
renderSettingsChoices();

const chooser = element("dialog", "nav-chooser");
chooser.dataset.testid = "nav-chooser";
chooser.setAttribute("aria-labelledby", "navChooserTitle");
const title = element("h2", "", "Choose your layout");
title.id = "navChooserTitle";
const tiles = element("div", "nav-tiles");
const later = element("button", "ghost compact", "Decide later");
later.type = "button";
later.dataset.testid = "nav-chooser-later";
later.addEventListener("click", () => chooser.close());
chooser.append(title, element("p", "", "How the menu, projects and conversations are arranged. You can change it any time in Settings → Appearance."), tiles, later);
body.append(chooser);

/** Asked as the app starts, so a person who puts it off is asked again the next time it loads. */
function askForLayout() {
  if (choice || state.teamsPage || !desktop.matches || body.classList.contains("focus-ui") || document.querySelector("dialog[open]")) return;
  tiles.replaceChildren(...NAV_LAYOUTS.map((layout) => tile(layout, "nav-chooser", (id) => { chooser.close(); setNavLayout(id); })));
  chooser.showModal();
}
window.addEventListener("app-signed-in", askForLayout);

apply();
