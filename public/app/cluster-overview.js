import { api } from "./api.js";
import { loadNodeBlocks, loadTerminalPolicy } from "./node-admin.js";

/**
 * Settings > Cluster > This machine: everything this node shares, item by cluster, and what other machines may do here.
 * It only reads: a cluster's name opens its own "I share" tab, and the permissions open the section that holds them.
 */

const shares = document.getElementById("clusterMachineShares");
const permissions = document.getElementById("clusterMachinePermissions");
let revision = 0;

function text(tag, value, className) {
  const node = document.createElement(tag); node.textContent = value;
  if (className) node.className = className;
  return node;
}

/** `rows` are `{ name, note, sharedWith }`, where `sharedWith` holds the ids of the clusters that get the item. */
function matrix(label, clusters, rows, openCluster) {
  const table = document.createElement("table"); table.className = "cluster-matrix";
  const head = document.createElement("tr");
  head.append(text("th", label), ...clusters.map((cluster) => {
    const cell = document.createElement("th"); cell.scope = "col";
    const open = text("button", cluster.name, "cluster-matrix-open"); open.type = "button";
    open.dataset.testid = `cluster-shares-open-${cluster.id}`;
    open.title = `Change what you share with ${cluster.name}`;
    open.addEventListener("click", () => openCluster(cluster.id));
    cell.append(open);
    return cell;
  }));
  const thead = document.createElement("thead"); thead.append(head);
  const body = document.createElement("tbody");
  for (const row of rows) {
    const line = document.createElement("tr"); line.dataset.testid = "cluster-shares-row";
    const name = text("th", row.name); name.scope = "row";
    if (row.note) name.append(text("small", row.note));
    line.append(name, ...clusters.map((cluster) => {
      const shared = row.sharedWith.has(cluster.id), cell = text("td", shared ? "✓" : "–");
      cell.dataset.shared = String(shared);
      cell.setAttribute("aria-label", shared ? `Shared with ${cluster.name}` : `Not shared with ${cluster.name}`);
      return cell;
    }));
    body.append(line);
  }
  table.append(thead, body);
  const scroll = document.createElement("div"); scroll.className = "cluster-matrix-scroll"; scroll.append(table);
  return scroll;
}

/** Collects one row per shared item from what each cluster gets. */
function sharedRows(perCluster, idsKey, itemsKey, describe) {
  const rows = new Map();
  for (const { cluster, data } of perCluster) {
    for (const id of data[idsKey]) {
      if (!rows.has(id)) rows.set(id, { ...describe(data[itemsKey].find((item) => item.id === id)), sharedWith: new Set() });
      rows.get(id).sharedWith.add(cluster.id);
    }
  }
  return [...rows.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export async function renderMachineShares(clusters, openCluster) {
  const current = ++revision;
  if (!clusters.length) { shares.replaceChildren(text("p", "This machine is in no cluster, so nothing is shared.", "cluster-muted")); return; }
  if (!shares.childElementCount) shares.replaceChildren(text("p", "Loading what you share…", "settings-load-status is-loading"));
  let perCluster;
  try {
    perCluster = await Promise.all(clusters.map(async (cluster) => {
      const [sharing, secrets] = await Promise.all([api(`/api/clusters/${cluster.id}/sharing`), api(`/api/clusters/${cluster.id}/secrets`)]);
      return { cluster, data: { ...sharing, ...secrets } };
    }));
  } catch (error) {
    if (current === revision) shares.replaceChildren(text("p", `Could not load what you share: ${error.message}`, "cluster-muted"));
    return;
  }
  if (current !== revision) return;
  const places = [
    ...sharedRows(perCluster, "workspaceIds", "workspaces", (item) => ({ name: item.label, note: "Whole workspace" })),
    ...sharedRows(perCluster, "projectIds", "projects", (item) => ({ name: item.name, note: "" })),
  ];
  const accounts = sharedRows(perCluster, "granted", "available", (item) => ({ name: item.label, note: "" }));
  const nodes = [text("p", "Everything of yours that other people's machines can reach. Choose a cluster's name to change it.", "cluster-muted")];
  if (places.length) nodes.push(text("h4", "Workspaces and projects", "cluster-section-title"), matrix("Item", clusters, places, openCluster));
  if (accounts.length) nodes.push(text("h4", "Secret accounts", "cluster-section-title"), matrix("Account", clusters, accounts, openCluster));
  if (!places.length && !accounts.length) nodes.push(text("p", "Nothing of yours is shared yet.", "cluster-muted"));
  shares.replaceChildren(...nodes);
}

const checked = (id) => document.getElementById(id).checked;
const allowed = (value) => value ? "Allowed" : "Not allowed";

/** The values are the ones in Settings > This machine, which holds the controls. */
export async function renderMachinePermissions() {
  try { await Promise.all([loadTerminalPolicy(), loadNodeBlocks()]); }
  catch (error) { permissions.replaceChildren(text("p", `Could not load the permissions: ${error.message}`, "cluster-muted")); return; }
  const blocked = document.querySelectorAll("#nodeBlockList > li:not(.settings-hint)").length;
  const lines = [
    ["Open a terminal here", document.getElementById("terminalPolicyMode").selectedOptions[0].textContent],
    ["Your twins open a terminal here", allowed(checked("settingsRemoteTerminalTwins"))],
    ["Other machines open a terminal here", allowed(checked("settingsRemoteTerminalOtherNodes"))],
    ["Other people start conversations here", allowed(checked("settingsRunnerConversations"))],
    ["Other people run automations here", allowed(checked("settingsRunnerAutomations"))],
    ["Blocked machines", blocked ? String(blocked) : "None"],
  ];
  const list = document.createElement("dl"); list.className = "cluster-permissions";
  for (const [name, value] of lines) list.append(text("dt", name), text("dd", value));
  const change = text("button", "Change permissions", "ghost compact"); change.type = "button";
  change.dataset.testid = "cluster-permissions-change";
  change.addEventListener("click", () => document.querySelector('[data-settings-tab="node"]').click());
  permissions.replaceChildren(text("p", "What other machines and people may do on this machine.", "cluster-muted"), list, change);
}
