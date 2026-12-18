import { api } from "./api.js";
import { callSummary, element, flowView } from "./inbox-master-flow.js";
import { isNodeAdmin } from "./node-admin.js";
import { state } from "./state.js";

function button(label, action) {
  const node = element("button", "ghost compact", label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

const historyPath = "/api/bob-master/history";
const dialog = element("dialog", "inbox-system-dialog master-history");
dialog.dataset.testid = "master-history";
dialog.setAttribute("aria-label", "Master Bob conversations");
const body = element("div", "master-history-body");
const tools = element("div", "master-history-tools");
const notice = element("p", "master-history-note");
notice.setAttribute("role", "status");
const header = element("header", "master-history-header");
header.append(element("strong", "", "Master Bob"), tools, button("Close", () => dialog.close()));
dialog.append(header, notice, body);
document.body.append(dialog);

let generation = 0;
let observer;
function reset() {
  generation++;
  observer?.disconnect();
  notice.textContent = "";
  tools.replaceChildren();
  body.replaceChildren();
  body.scrollTop = 0;
  return generation;
}
dialog.addEventListener("close", reset);

function date(value) {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function turnRow(turn) {
  const row = element("article", "master-turn " + turn.status);
  const info = element("div", "master-turn-info");
  const status = { completed: "Completed", failed: "Failed", interrupted: "Interrupted", ignored: "Not acted on" }[turn.status];
  info.append(element("b", "", status), element("span", "", date(turn.startedAt)),
    element("span", "", (turn.durationMs / 1000).toFixed(1) + " s"));
  row.append(info, element("p", "master-request", turn.request));
  if (turn.result) row.append(element("p", "master-reply", turn.result));
  if (turn.error) row.append(element("p", "master-error", turn.error));
  const flow = flowView(turn);
  if (flow) row.append(flow);
  // No planner read speech Bob did not act on.
  if (turn.status !== "ignored") row.append(element("small", "", ["Planner · " + turn.planner, ...turn.actions].join("  →  ")));
  const copy = button("Copy turn", async () => {
    try {
      await navigator.clipboard.writeText([...row.children].filter(node => node !== copy).map(node => node.innerText).join("\n"));
      copy.textContent = "Copied";
    } catch { notice.textContent = "Copy unavailable. Select the text to copy it."; }
  });
  row.append(copy);
  return row;
}

async function showCall(id) {
  const current = reset();
  const path = historyPath + "/" + encodeURIComponent(id);
  const remove = button("Delete call", async () => {
    if (remove.textContent === "Delete call") {
      remove.textContent = "Confirm delete";
      notice.textContent = "Remove this conversation from this machine? This cannot be undone.";
      return;
    }
    remove.disabled = true;
    try {
      await api(path, { method: "DELETE" });
      if (current === generation) showSessions();
    } catch (error) {
      if (current === generation) notice.textContent = error.message;
      remove.disabled = false;
    }
  });
  // A turn has a problem when it did not complete, or when Bob missed something on the way to it.
  const problems = button("Problems only", () => {
    const only = problems.getAttribute("aria-pressed") !== "true";
    problems.setAttribute("aria-pressed", String(only));
    for (const row of body.children) row.hidden = only && row.classList.contains("completed") && !row.querySelector(".master-flow-broke");
  });
  problems.setAttribute("aria-pressed", "false");
  tools.append(button("All calls", showSessions), button("Refresh", () => showCall(id)), problems, remove);
  notice.textContent = "Loading turns…";
  try {
    const { turns } = await api(path);
    if (current !== generation) return;
    notice.textContent = turns.length ? "This machine · " + callSummary(turns) : "This conversation has been deleted.";
    body.append(...turns.map(turnRow));
  } catch (error) { if (current === generation) notice.textContent = error.message; }
}

function showSessions() {
  const current = reset();
  tools.append(button("Refresh", showSessions));
  notice.textContent = "This machine · Newest calls first";
  async function load(before) {
    const next = element("div", "master-history-note", "Loading conversations…");
    body.append(next);
    try {
      const { sessions } = await api(historyPath + (before ? "?before=" + before : ""));
      if (current !== generation) return;
      next.remove();
      for (const session of sessions) {
        const row = button("", () => showCall(session.sessionId));
        row.className = "master-session";
        row.append(element("span", "", session.request), element("small", "",
          date(session.startedAt) + " · " + session.turns + (session.turns === 1 ? " turn" : " turns")));
        body.append(row);
      }
      if (!before && !sessions.length) notice.textContent = "No calls on this machine yet. New Bob Master conversations will appear here.";
      if (sessions.length === 40) {
        body.append(next);
        observer = new IntersectionObserver(([entry]) => {
          if (!entry.isIntersecting || current !== generation) return;
          observer.disconnect();
          next.remove();
          void load(sessions.at(-1).position);
        }, { root: body, rootMargin: "200px" });
        observer.observe(next);
      }
    } catch (error) { if (current === generation) next.textContent = error.message; }
  }
  void load();
}

export function addMasterInbox(host) {
  if (!state.authenticated || !isNodeAdmin()) return;
  const section = element("section", "ws-group");
  section.dataset.testid = "workspace-group-master-bob";
  section.dataset.group = "master-bob";
  const open = button("", () => {
    dialog.showModal();
    showSessions();
  });
  open.className = "master-inbox-open";
  open.dataset.testid = "master-inbox-open";
  open.append(element("strong", "", "Master Bob"), element("span", "", "Call history  ›"));
  section.append(open);
  const scheduled = host.querySelector('[data-group="scheduled"]');
  if (scheduled) scheduled.after(section);
  else host.prepend(section);
}
