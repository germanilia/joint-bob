import { fuzzyMatch } from "./fuzzy.js";

/**
 * The list beside the open cluster: this machine, its twins, then the clusters, each with its size and what this
 * machine shares into it and gets from it. Typing in the search box narrows the list to clusters whose name, or one of
 * whose nodes, fuzzily matches.
 */

function text(tag, value, className) {
  const node = document.createElement(tag); node.textContent = value;
  if (className) node.className = className;
  return node;
}

function initials(name) {
  const words = String(name || "?").replace(/'s\b/g, "").trim().split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2)).toUpperCase();
}

export function nodeAvatar(member, { local, manager, twin, small = false }) {
  const avatar = text("span", initials(member.name || member.nodeId), "cluster-avatar");
  if (local) avatar.dataset.local = "true";
  if (twin) avatar.dataset.twin = "true";
  if (small) avatar.dataset.small = "true";
  if (manager) avatar.append(text("span", "★", "cluster-avatar-manager"));
  avatar.setAttribute("aria-hidden", "true");
  return avatar;
}

export function clusterProjectCounts(cluster, projects, twinNodeIds = []) {
  const inCluster = projects.filter((project) => project.clusterIds?.includes(cluster.id));
  const shared = inCluster.filter((project) => project.locallyOwned !== false || twinNodeIds.includes(project.ownerNodeId)).length;
  return { shared, received: inCluster.length - shared };
}

/** Which clusters and nodes match `query`, best cluster first. An empty query matches everything. */
export function searchClusters(clusters, query) {
  const results = new Map();
  for (const cluster of clusters) {
    const clusterScore = query ? fuzzyMatch(query, cluster.name) : 0;
    const nodes = query ? cluster.members.filter((member) => fuzzyMatch(query, member.name, member.url) !== null).map((member) => member.nodeId) : [];
    const nodeScore = Math.max(...cluster.members.map((member) => fuzzyMatch(query, member.name, member.url) ?? -Infinity));
    const score = clusterScore ?? (nodes.length ? nodeScore : null);
    if (score !== null) results.set(cluster.id, { score, nodes });
  }
  return results;
}

/** The clusters matching the search, best first, then by name. */
export function visibleClusters(clusters, matches) {
  return clusters.filter((cluster) => matches.has(cluster.id))
    .sort((left, right) => matches.get(right.id).score - matches.get(left.id).score || left.name.localeCompare(right.name));
}

function clusterButton(cluster, { projects, twinNodeIds, selected, matched, onSelect }) {
  const item = document.createElement("button");
  item.type = "button"; item.className = "cluster-item cluster-map-node";
  item.dataset.testid = "cluster-item"; item.dataset.clusterId = cluster.id;
  item.setAttribute("aria-pressed", String(selected));
  const counts = clusterProjectCounts(cluster, projects, twinNodeIds);
  const top = document.createElement("span"); top.className = "cluster-item-top";
  top.append(text("strong", cluster.name), text("span", `${cluster.members.length} node${cluster.members.length === 1 ? "" : "s"}`));
  const names = matched.map((nodeId) => cluster.members.find((member) => member.nodeId === nodeId)?.name).filter(Boolean);
  const summary = text("span", `you share ${counts.shared} · you get ${counts.received}${names.length ? ` · matches ${names.join(", ")}` : ""}`, "cluster-item-counts");
  summary.dataset.testid = "cluster-item-counts";
  item.append(top, summary);
  item.setAttribute("aria-label", `${cluster.name}, ${cluster.members.length} nodes, you share ${counts.shared}, you get ${counts.received}`);
  item.addEventListener("click", () => onSelect(cluster.id));
  return item;
}

function nodeButton({ member, kind, caption, state, pressed, onClick }) {
  const button = document.createElement("button");
  button.type = "button"; button.className = `cluster-map-node cluster-map-${kind}`;
  button.dataset.testid = `cluster-map-${kind}`; button.dataset.nodeId = member.nodeId;
  if (state) button.dataset.state = state;
  button.setAttribute("aria-pressed", String(pressed));
  const label = document.createElement("span"); label.className = "cluster-map-label";
  label.append(text("strong", member.name || member.nodeId), text("small", caption));
  button.append(nodeAvatar(member, { local: kind === "local", twin: kind === "twin" }), label);
  button.addEventListener("click", onClick);
  return button;
}

/**
 * Draws the list into `container`. `twins` are `{ nodeId, name, caption, state }`; `selected` is
 * `{ kind: "cluster" | "machine" | "node", id }`.
 */
export function renderClusterMap(container, clusters, { projects, local, twins, selected, matches, query, onSelectCluster, onSelectNode, onSelectMachine }) {
  const heading = (value) => text("h4", value, "cluster-map-heading");
  const twinNodeIds = twins.map((twin) => twin.nodeId);
  const visible = visibleClusters(clusters, matches);
  container.replaceChildren(nodeButton({ member: local, kind: "local", caption: "This machine", pressed: selected.kind === "machine", onClick: onSelectMachine }));
  if (twins.length) container.append(heading("Your other machines"), ...twins.map((twin) =>
    nodeButton({ member: twin, kind: "twin", caption: twin.caption, state: twin.state, pressed: selected.kind === "node" && selected.id === twin.nodeId, onClick: () => onSelectNode(twin.nodeId) })));
  container.append(heading("Clusters"), ...visible.map((cluster) =>
    clusterButton(cluster, { projects, twinNodeIds, selected: selected.kind === "cluster" && selected.id === cluster.id, matched: matches.get(cluster.id).nodes, onSelect: onSelectCluster })));
  if (visible.length) return;
  const note = text("p", clusters.length ? `No cluster or node matches “${query}”.` : "You are not in a cluster yet. Create one, or join one with a link from another node. Membership alone shares nothing.", "cluster-list-empty");
  note.dataset.testid = clusters.length ? "cluster-list-no-match" : "cluster-list-empty";
  container.append(note);
}
