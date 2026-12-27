// Alerts at the end of the left bar: what the teams wait for, what the Control panel raised in any project, and what the
// system found wrong with itself. While they are further down than the bar shows, their heading stays at its lower edge, so
// that there are alerts is always in view; it leads to them. While the bar shows another list, a project's or the Inbox, the
// same row is above the person's name and opens them. Each alert opens the place it is about.
import { ago, moment } from "./aws-costs-format.js";
import { followedProjects } from "./control-panel.js";
import { openProjectCosts } from "./aws-costs-open.js";

/** How many show before "Show more". */
const SHOWN = 6;
/** The alerts this person closed, or opened when they were only news, on this device: the last ones only, since old ones leave by themselves. */
const SEEN_KEY = "joint-bob-alerts-seen", SEEN_KEPT = 300;
const head = document.querySelector("#barAlertsHead"), count = document.querySelector("#barAlertsCount"), list = document.querySelector("#barAlertsList"), more = document.querySelector("#barAlertsMore");
const column = document.querySelector("#workspaceRecent"), footHead = document.querySelector("#footAlertsHead"), footList = document.querySelector("#footAlertsList");
/** Since when this device knows of an alert that does not say when it began. */
const NOTICED_KEY = "joint-bob-alerts-noticed";
const others = new Map();
let expanded = false, total = 0, drawn = "";

const readSeen = () => JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
function markSeen(key) {
  localStorage.setItem(SEEN_KEY, JSON.stringify([...readSeen().filter((item) => item !== key), key].slice(-SEEN_KEPT)));
  draw();
}

/** The alerts of every project whose costs are followed. One that goes on stays until it is over, also after it was opened. */
function costAlerts() {
  return followedProjects().flatMap(({ projectId, name, error, checkedAt, alerts = [] }) => [
    ...(error ? [{ key: `unread:${projectId}:${error}`, title: "An account could not be read", detail: error, from: name, at: checkedAt, costs: true, open: () => openProjectCosts(projectId, "settings") }] : []),
    ...alerts.map(({ id, title, at, going }) => ({ key: `cost:${id}:${at}`, title, from: name, at, going, costs: true, open: () => openProjectCosts(projectId, "alerts", { raised: id }) })),
  ]);
}

/** Those that tell no time get the one they were noticed at. It is forgotten when they are over, so one that comes back is new, also after it was closed. */
function timed(source, alerts) {
  const known = JSON.parse(localStorage.getItem(NOTICED_KEY) ?? "{}"), noticed = Object.fromEntries(alerts.map(({ key }) => [key, known[source]?.[key] ?? Date.now()]));
  localStorage.setItem(NOTICED_KEY, JSON.stringify({ ...known, [source]: noticed }));
  return alerts.map((alert) => ({ ...alert, key: `${alert.key}:${noticed[alert.key]}`, at: noticed[alert.key] }));
}

/** `costs`: it leads to the Control panel. `going`: it waits for somebody or is not over, so opening it does not take it off the list. */
function alertRow({ key, title, detail = "", from, at, going, costs, open }) {
  const line = document.createElement("div"), row = document.createElement("button"), name = document.createElement("strong"), facts = document.createElement("small");
  line.className = "bar-alert";
  row.type = "button";
  row.className = `ghost bar-alert-open${costs ? " costs" : ""}`;
  row.dataset.testid = "bar-alert";
  name.textContent = title;
  facts.textContent = [moment(at), from].join(" · ");
  row.title = [title, detail, from, `${moment(at)} (${ago(at)})`].filter(Boolean).join("\n");
  row.append(name, facts);
  row.addEventListener("click", () => {
    if (footList.matches(":popover-open")) footList.hidePopover();
    void open();
    if (!going) markSeen(key);
  });
  line.append(row);
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "ghost bar-alert-close";
  dismiss.dataset.testid = "bar-alert-close";
  dismiss.textContent = "×";
  dismiss.title = "Dismiss";
  dismiss.setAttribute("aria-label", `Dismiss “${title}”`);
  dismiss.addEventListener("click", () => markSeen(key));
  line.append(dismiss);
  return line;
}

function draw() {
  const seen = new Set(readSeen()), all = [...costAlerts(), ...[...others.values()].flat()].filter(({ key }) => !seen.has(key)).sort((left, right) => right.at - left.at);
  // The teams tell theirs every few seconds: rows that say the same stay, with the pointer and the focus on them.
  const signature = JSON.stringify([expanded, all.map((alert) => [alert, ago(alert.at)])]);
  if (signature === drawn) return;
  drawn = signature;
  total = all.length;
  head.hidden = list.hidden = !total;
  count.textContent = footHead.querySelector("b").textContent = total > 99 ? "99+" : String(total);
  for (const button of [head, footHead]) button.setAttribute("aria-label", total === 1 ? "1 alert" : `${total} alerts`);
  more.hidden = all.length <= SHOWN;
  more.textContent = expanded ? "Show fewer" : `Show ${all.length - SHOWN} more`;
  list.replaceChildren(...(expanded ? all : all.slice(0, SHOWN)).map(alertRow));
  footList.replaceChildren(...all.map(alertRow));
  if (!total && footList.matches(":popover-open")) footList.hidePopover();
  placeFoot();
}

/** One of the two rows shows: this one while the list of recent conversations and projects does not. */
function placeFoot() { footHead.hidden = !total || column.offsetParent !== null; }
// The row changes the height of the list, so it waits for the next frame.
new ResizeObserver(() => requestAnimationFrame(placeFoot)).observe(column);
footList.addEventListener("toggle", (event) => {
  if (event.newState !== "open") return;
  const row = footHead.getBoundingClientRect();
  footList.style.left = `${row.left}px`;
  footList.style.bottom = `${innerHeight - row.top + 6}px`;
  footList.style.minWidth = `${row.width}px`;
});

head.addEventListener("click", () => list.scrollIntoView({ block: "nearest", behavior: "smooth" }));
more.addEventListener("click", () => { expanded = !expanded; draw(); });
window.addEventListener("control-panel-projects", draw);
/** The teams and the system tell their alerts, all of them each time. */
window.addEventListener("bar-alerts", ({ detail: { source, alerts } }) => {
  others.set(source, source === "system" ? timed(source, alerts) : alerts);
  draw();
});
