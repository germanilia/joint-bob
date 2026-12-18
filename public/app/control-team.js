import { state } from './state.js';
// Shared host team workspace: first-class Teams sidebar, Chat, Members & Work, Memory CRUD, Channels & Settings.
import { api as request } from './api.js';
import { makeNode, makeButton, copyText } from './relay-ui.js';
import { currentControlView, registerContextView, setControlContext, showControlView } from './control-views.js';
import { renderTeamTelegram } from './control-team-telegram.js';
import { renderTeamReportLink } from './control-team-report-link.js';
import { memberAgentsCard, memberAgentEditor } from './control-team-agents.js';
import { subteamsCard } from './control-team-subteams.js';
import { createTeamWork, SETUP_OPENER, TEAM_READ_KEY } from './control-team-work.js';
import { makeLoading, openExecutionDetailModal, openMemberConnectionsModal } from './control-team-modals.js';
import { applyNewTeamStorage, openNewTeamWizard, renderStoragePanel, shortTermBlock } from './control-team-storage.js';
import { isControlCenterOpen, openConversation } from './control-center.js';
import { chooseOption, confirmAction, toast } from './shell.js';
import { setMobileView } from './layout.js';
import { animate } from './motion.js';
import { createTeamPhoneBar, teamSettingsHub } from './team-phone-bar.js';
import { onPageWake, pageActive } from './paced.js';

const api = (path, options = {}) => request(path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
const tagged = (node, id) => { node.dataset.testid = id; return node; };
const clip = (s, n) => (!s ? '' : s.length > n ? `${s.slice(0, n - 1)}…` : s);

const panels = Object.fromEntries(['assistants', 'live', 'memory'].map(id => {
  const panel = makeNode('section', 'control-view team-control');
  panel.dataset.testid = `team-${id}-view`;
  panel.setAttribute('role', 'tabpanel');
  document.querySelector('#controlViews').append(panel);
  registerContextView(id, panel);
  return [id, panel];
}));
const channelsWorkspacePanel = makeNode('section', 'control-view team-control team-settings-workspace');
channelsWorkspacePanel.dataset.testid = 'team-channels-view';
channelsWorkspacePanel.hidden = true;
document.querySelector('#controlViews').append(channelsWorkspacePanel);
const settingsWorkspacePanel = makeNode('section', 'control-view team-control team-settings-workspace');
settingsWorkspacePanel.dataset.testid = 'team-settings-view';
settingsWorkspacePanel.hidden = true;
document.querySelector('#controlViews').append(settingsWorkspacePanel);
const storageWorkspacePanel = makeNode('section', 'control-view team-control team-settings-workspace');
storageWorkspacePanel.dataset.testid = 'team-storage-view';
storageWorkspacePanel.hidden = true;
document.querySelector('#controlViews').append(storageWorkspacePanel);
// Telegram has a tab of its own: the bot, the person's account and the linked groups.
const telegramWorkspacePanel = makeNode('section', 'control-view team-control team-settings-workspace');
telegramWorkspacePanel.dataset.testid = 'team-telegram-view';
telegramWorkspacePanel.hidden = true;
document.querySelector('#controlViews').append(telegramWorkspacePanel);
// A phone's Threads and Settings places (team-phone-bar.js); a wide screen has the tabs and the chat's side panel instead.
const phonePanel = (testid, label) => {
  const panel = makeNode('section', 'control-view team-control team-phone-panel');
  panel.dataset.testid = testid;
  panel.setAttribute('aria-label', label);
  panel.hidden = true;
  document.querySelector('#controlViews').append(panel);
  return panel;
};
const threadsWorkspacePanel = phonePanel('team-threads-view', 'Threads');
const teamSessions = tagged(makeNode('section', 'team-session-list'), 'team-sessions-view');
const hubWorkspacePanel = phonePanel('team-hub-view', 'Settings');
// Tabs drawn in the team workspace itself rather than as control views.
const workspacePanels = { storage: storageWorkspacePanel, telegram: telegramWorkspacePanel, channels: channelsWorkspacePanel, settings: settingsWorkspacePanel, threads: threadsWorkspacePanel, hub: hubWorkspacePanel };

const settingsPanel = document.querySelector('#settingsPanel-account');
const select = tagged(makeNode('select'), 'team-select');
select.setAttribute('aria-label', 'Shared team');
const error = tagged(makeNode('p', 'team-error-inline'), 'team-error'); error.setAttribute('role', 'alert');
const saved = makeNode('p', 'team-status-inline'); saved.setAttribute('role', 'status');

// Legacy top selector kept hidden on desktop (bob-page.css) & synced for mobile/tests.
const contextLabel = makeNode('label', 'team-context-label', 'Context ');
const newTeamButtons = makeNode('span', 'team-new-buttons');
contextLabel.append(select, newTeamButtons);
document.querySelector('#controlTabs').before(contextLabel);

// First-class Teams section for desktop sidebar (moved into #workspaceSide by bob-page.js).
const sidebarSection = makeNode('section', 'team-sidebar-section');
sidebarSection.dataset.testid = 'team-sidebar-section';

// Alerts section above the team list: shows pending approvals, access requests, and clarifications across all teams.
const sidebarAlerts = makeNode('div', 'team-sidebar-alerts');
sidebarAlerts.dataset.testid = 'team-sidebar-alerts';
const alertsHeader = makeNode('div', 'team-sidebar-alerts-head');
const alertsIcon = makeNode('span', 'team-sidebar-alerts-icon');
alertsIcon.setAttribute('aria-hidden', 'true');
{
  // Built as real SVG nodes, never from markup strings.
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '14', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(name, value);
  for (const d of ['M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0']) {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', d);
    svg.append(line);
  }
  alertsIcon.append(svg);
}
const alertsCount = makeNode('span', 'team-sidebar-alerts-badge');
alertsCount.dataset.testid = 'team-sidebar-alerts-count';
alertsCount.hidden = true;
alertsHeader.append(alertsIcon, makeNode('span', 'team-sidebar-alerts-title', 'Alerts'), alertsCount);
const alertsList = makeNode('div', 'team-sidebar-alerts-list');
alertsList.dataset.testid = 'team-sidebar-alerts-list';
sidebarAlerts.append(alertsHeader, alertsList);

const sidebarHeader = makeNode('div', 'team-sidebar-header');
const sidebarHead = tagged(makeNode('button', 'ws-section-toggle team-sidebar-head', 'Teams'), 'team-sidebar-toggle');
sidebarHead.type = 'button';
sidebarHead.id = 'teamSidebarToggle';
sidebarHead.setAttribute('aria-expanded', 'true');
sidebarHead.setAttribute('aria-controls', 'teamSidebarSearch teamSidebarList');
const sidebarNewBtn = makeButton('+ New', 'team-sidebar-new', () => startNewTeam().catch(fail));
const workspaceNewTeam = document.querySelector('#workspaceNewTeam');
workspaceNewTeam.addEventListener('click', () => startNewTeam().catch(fail));
sidebarNewBtn.id = 'teamSidebarNew';
sidebarNewBtn.className = 'ghost compact team-sidebar-new';
sidebarNewBtn.title = 'New team';
sidebarHeader.append(sidebarHead, sidebarNewBtn);

let teamSearchQuery = '';
const sidebarSearch = document.createElement('input');
sidebarSearch.type = 'search';
sidebarSearch.id = 'teamSidebarSearch';
sidebarSearch.className = 'team-sidebar-search';
sidebarSearch.placeholder = 'Search teams…';
sidebarSearch.setAttribute('aria-label', 'Search teams');
sidebarSearch.dataset.testid = 'team-sidebar-search';
sidebarSearch.addEventListener('input', () => { teamSearchQuery = sidebarSearch.value.trim().toLowerCase(); renderSidebarTeams(); });

const sidebarList = makeNode('div', 'team-sidebar-list');
sidebarList.id = 'teamSidebarList';
sidebarList.dataset.testid = 'team-sidebar-list';
sidebarSection.append(sidebarAlerts, sidebarHeader, sidebarSearch, sidebarList);
document.querySelector('#controlTabs').before(sidebarSection);

// Persistent 4-tab bar inside the Team Workspace (always visible when a team is selected).
const workspaceBar = makeNode('nav', 'team-workspace-tabs');
workspaceBar.dataset.testid = 'team-workspace-tabs';
workspaceBar.hidden = true;
export const TAB_DEFS = [
  ['live', 'Chat'],
  ['threads', 'Conversations'],
  ['assistants', 'Members & Work'],
  ['memory', 'Memory'],
  ['storage', 'Storage'],
  ['telegram', 'Telegram'],
  ['channels', 'Channels'],
  ['settings', 'Settings'],
];
let activeTeamTab = 'live';
const tabButtons = new Map();
for (const [id, label] of TAB_DEFS) {
  const btn = makeNode('button', 'team-ws-tab', label);
  btn.type = 'button';
  btn.dataset.testid = `team-tab-${id}`;
  const badge = makeNode('span', 'team-tab-badge');
  badge.hidden = true;
  btn.append(badge);
  btn.addEventListener('click', () => switchTeamTab(id));
  tabButtons.set(id, { btn, badge });
  workspaceBar.append(btn);
}
document.querySelector('#controlViews').prepend(workspaceBar);
const gone = tagged(makeNode('p', 'team-error-inline team-gone', 'This team no longer exists. Updates have stopped.'), 'team-gone');
gone.setAttribute('role', 'status');
gone.hidden = true;
workspaceBar.after(gone);

const button = (text, id, fn) => makeButton(text, id, () => Promise.resolve().then(fn).catch(fail));
const backToAssistants = button('← Back to Personal Bob', 'team-back-to-assistants', () => exitTeamContext());
backToAssistants.className = 'ghost compact team-back-btn';
backToAssistants.hidden = true;
workspaceBar.append(backToAssistants);

const mobileEntry = button('Teams', 'team-phone-open', async () => { await loadTeams(true); showControlView('assistants'); });
mobileEntry.classList.add('team-phone-entry');
document.querySelector('.control-chat-head')?.append(mobileEntry);
window.addEventListener('control-view-changed', event => {
  document.body.classList.toggle('team-phone-live', event.detail.id === 'live');
  if (select.value && ['live', 'assistants', 'memory'].includes(event.detail.id) && !workspacePanels[activeTeamTab]) {
    activeTeamTab = event.detail.id;
    syncWorkspaceTabUi();
  }
});
const mobileSelect = tagged(makeNode('select'), 'team-phone-select');
mobileSelect.setAttribute('aria-label', 'Shared team on phone');
mobileSelect.addEventListener('change', () => { select.value = mobileSelect.value; select.dispatchEvent(new Event('change')); });
const mobileContext = makeNode('label', 'team-phone-context', 'Team '); mobileContext.append(mobileSelect);
document.querySelector('#controlViews').prepend(mobileContext);

const settingsMirror = makeNode('section', 'team-control team-settings-area');
settingsMirror.append(makeNode('h2', '', 'Shared team settings · personal Bob is separate'));
settingsPanel.append(settingsMirror);

const phone = matchMedia('(max-width: 700px)');
/** The bar's place for each tab; every other tab is a section reached from Settings. */
const PLACE_OF_TAB = { live: 'chat', threads: 'threads' };
const TAB_OF_PLACE = { chat: 'live', threads: 'threads', settings: 'hub' };
/** The team last open, which the bar opens again from the team list. */
let lastTeamId = null;
const phoneBar = createTeamPhoneBar(place => {
  if (place === 'teams') exitTeamContext();
  else if (select.value) switchTeamTab(TAB_OF_PLACE[place]);
  else selectTeamById(lastTeamId, TAB_OF_PLACE[place]);
});
phoneBar.show('teams', false);
// The phone's places are not offered on a wide screen.
phone.addEventListener('change', () => { if (!phone.matches && ['threads', 'hub'].includes(activeTeamTab)) switchTeamTab('live'); });
// Back on a phone climbs the team's places before it leaves the team: a section returns to Settings, Threads and Settings to the chat.
window.addEventListener('team-phone-back', event => {
  if (!select.value || activeTeamTab === 'live') return;
  event.preventDefault();
  switchTeamTab(['threads', 'hub'].includes(activeTeamTab) ? 'live' : 'hub');
});

let team, stream, work, hubTeams = new Map(), knownClusters = [];
let generation = 0, refreshGeneration = 0, editingSettings = false, drawnSettingsKey = '';
let latestAgents = null, latestRequests = [], latestCatalog = null, selectedMemberRole = null, lastMemberDetailSig = '';
let selectedMemoryKey = null, memoryDirty = false, activeSettingsSubtab = 'general';
let mountedShortTerm = { teamId: null, role: null, node: null };

const base = () => `/api/assistant-teams/${encodeURIComponent(select.value)}`;
const current = (mine, url) => mine === generation && select.value && base() === url;
const fail = e => {
  error.textContent = e.message;
  toast.error(e.message);
};

function syncWorkspaceTabUi() {
  const inTeam = Boolean(select.value);
  workspaceBar.hidden = !inTeam;
  backToAssistants.hidden = !inTeam;
  for (const [id, panel] of Object.entries(workspacePanels)) panel.hidden = !inTeam || activeTeamTab !== id;
  document.body.classList.toggle('team-phone-settings', inTeam && Boolean(workspacePanels[activeTeamTab]));
  if (inTeam && workspacePanels[activeTeamTab]) {
    for (const panel of Object.values(panels)) panel.hidden = true;
  }
  for (const [id, { btn }] of tabButtons) {
    btn.classList.toggle('active', activeTeamTab === id);
    btn.setAttribute('aria-selected', String(activeTeamTab === id));
  }
  phoneBar.show(inTeam ? PLACE_OF_TAB[activeTeamTab] ?? 'settings' : 'teams', inTeam || Boolean(lastTeamId));
}

function switchTeamTab(id) {
  const from = activeTeamTab;
  activeTeamTab = id;
  if (workspacePanels[id]) {
    syncWorkspaceTabUi();
  } else {
    for (const panel of Object.values(workspacePanels)) panel.hidden = true;
    showControlView(id);
    syncWorkspaceTabUi();
  }
  if (from !== id && phone.matches) animate(workspacePanels[id] ?? panels[id], [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], 260);
}

/** The team's chat, its threads and its Settings place, once its chat is made. */
function placeWork(local) {
  panels.live.append(work.node);
  threadsWorkspacePanel.replaceChildren(teamSessions, work.threads);
  renderTeamSessions();
  hubWorkspacePanel.replaceChildren(teamSettingsHub(local, id => switchTeamTab(id)));
  switchTeamTab('live');
}

let conversationCards = [];
let sessionsSignature = '';
function renderTeamSessions() {
  const teamId = select.value.replace(/^remote:/, '');
  const cards = conversationCards.filter(card => card.team.id === teamId);
  const signature = JSON.stringify([teamId, cards.map(card => [card.projectId, card.conversationId, card.title, card.column, card.updatedAt])]);
  if (signature === sessionsSignature) return;
  sessionsSignature = signature;
  const groups = [
    ['needs-you', 'Needs you'], ['running', 'Running'], ['review', 'To review'],
    ['other', 'Earlier'],
  ];
  teamSessions.replaceChildren(makeNode('h2', 'team-phone-heading', 'Team conversations'));
  for (const [status, label] of groups) {
    const listed = cards.filter(card => status === 'other' ? !['needs-you', 'running', 'review'].includes(card.column) : card.column === status)
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    if (!listed.length) continue;
    const section = makeNode('section', 'team-session-group');
    section.append(makeNode('h3', '', `${label} · ${listed.length}`));
    for (const card of listed) {
      const row = makeButton('', 'team-session-row', () => openConversation(card), 'team-thread-row');
      row.append(makeNode('strong', '', card.title || 'Conversation'), makeNode('small', '', card.projectName));
      section.append(row);
    }
    teamSessions.append(section);
  }
  if (!cards.length) teamSessions.append(makeNode('p', 'team-muted', 'No team conversations yet.'));
}
window.addEventListener('team-conversation-cards', event => {
  conversationCards = event.detail.cards;
  renderTeamSessions();
});

function exitTeamContext() {
  if (!select.value) return;
  select.value = '';
  select.dispatchEvent(new Event('change'));
}

function selectTeamById(teamId, preferredTab = 'live') {
  const item = hubTeams.get(teamId);
  const val = item ? (item.local ? item.id : `remote:${item.id}`) : teamId;
  if (!document.body.classList.contains('view-control')) setMobileView('control');
  if (select.value !== val) {
    select.value = val;
    select.dispatchEvent(new Event('change'));
  }
  switchTeamTab(preferredTab);
}

export async function openTeamPicker(name = '', tab = 'live') {
  await loadTeams(true, { fresh: false });
  const all = [...hubTeams.values()];
  const matches = all.filter(item => (item.name || item.clusterName).toLowerCase().includes(name.toLowerCase()));
  const exact = matches.filter(item => (item.name || item.clusterName).toLowerCase() === name.toLowerCase());
  const teams = exact.length ? exact : matches;
  if (name && !teams.length) { toast('No matching team. Check the team name.'); return; }
  if (!teams.length) { toast('No teams yet. Tap + and choose Team to create one.'); return; }
  const teamId = teams.length === 1 && (!name || exact.length) ? teams[0].id : await chooseOption({
    eyebrow: 'Teams', title: 'Open a team', confirmLabel: 'Open',
    options: teams.map(item => ({ value: item.id, label: item.name || item.clusterName, hint: item.local ? '' : `Hosted on ${item.hostName}` })),
  });
  if (teamId && hubTeams.has(teamId)) selectTeamById(teamId, tab);
}

const readAtOf = teamId => { try { return localStorage.getItem(TEAM_READ_KEY + teamId); } catch { return null; } };
const unreadCountOf = item => {
  const times = item.status?.activityTimes ?? [];
  if (!times.length) return 0;
  const readAt = readAtOf(item.id);
  if (!readAt) return times.length;
  return times.filter(ts => ts > readAt).length;
};

function renderSidebarAlerts() {
  const all = [...hubTeams.values()].flatMap(item =>
    (item.status?.alerts ?? []).map(alert => ({ teamId: item.id, teamName: item.name || item.clusterName, ...alert }))
  ).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  alertsCount.textContent = all.length > 99 ? '99+' : String(all.length);
  alertsCount.hidden = all.length === 0;
  sidebarAlerts.classList.toggle('has-alerts', all.length > 0);
  alertsList.replaceChildren();
  if (!all.length) {
    alertsList.append(makeNode('p', 'team-sidebar-empty', 'No alerts'));
    return;
  }
  for (const alert of all.slice(0, 10)) {
    const row = makeNode('button', 'team-sidebar-alert-item');
    row.type = 'button';
    row.dataset.testid = `team-sidebar-alert-${alert.id}`;
    row.append(makeNode('strong', '', alert.teamName), makeNode('small', '', alert.title));
    row.addEventListener('click', () => selectTeamById(alert.teamId, 'live'));
    alertsList.append(row);
  }
}

function renderSidebarTeams() {
  renderSidebarAlerts();
  sidebarList.replaceChildren();
  const activeId = select.value.startsWith('remote:') ? select.value.slice(7) : select.value;
  if (!hubTeams.size) {
    sidebarList.append(makeNode('p', 'team-sidebar-empty', 'No teams yet'));
    return;
  }
  const matches = [...hubTeams.values()].filter(item => {
    if (!teamSearchQuery) return true;
    const hay = [item.name, item.clusterName, item.hostName, ...item.members.flatMap(m => [m.name, m.role])].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(teamSearchQuery);
  });
  if (!matches.length) {
    sidebarList.append(makeNode('p', 'team-sidebar-empty', 'No matching teams'));
    return;
  }
  for (const item of matches) {
    const working = (item.status?.working ?? 0) > 0 || (activeId === item.id && latestRequests.some(r => r.state === 'running' || r.state === 'queued'));
    const unread = unreadCountOf(item);
    const pill = makeNode('button', `team-sidebar-pill${activeId === item.id ? ' active' : ''}${working ? ' is-working' : ''}`);
    pill.type = 'button';
    pill.dataset.testid = `team-sidebar-item-${item.id}`;
    const dot = makeNode('span', `team-live-dot${working ? ' working' : ''}`);
    if (working) dot.setAttribute('aria-label', 'Working');
    const copy = makeNode('span', 'team-sidebar-copy');
    const chief = item.members.find(m => m.coordinator);
    copy.append(
      makeNode('strong', '', item.name || item.clusterName),
      makeNode('small', '', chief ? `Chief: ${chief.name || `/${chief.role}`}${item.local ? '' : ` · ${item.hostName}`}` : (item.local ? item.hostName : `on ${item.hostName}`)),
    );
    pill.append(dot, copy);
    if (unread > 0) {
      const badge = makeNode('span', 'team-sidebar-unread', unread > 99 ? '99+' : String(unread));
      badge.dataset.testid = `team-sidebar-unread-${item.id}`;
      pill.append(badge);
    }
    pill.addEventListener('click', () => selectTeamById(item.id, activeId === item.id ? activeTeamTab : 'live'));
    sidebarList.append(pill);
  }
}
window.addEventListener('team-read-updated', () => renderSidebarTeams());
// The server answers with the teams it saw in the last 15 s and looks again behind its answer (team-hub.ts), telling the
// pages when their alerts changed. A fresh look from every open window every 12 s asked every machine of every cluster
// each time, and the window waited for the slowest: 2.7 s a request, five a minute, on the Mac on 2026-12-10.
setInterval(() => { if (pageActive() && hubTeams.size) void loadTeams(true, { fresh: false }).catch(() => {}); }, 12_000);

const syncMobile = () => {
  mobileSelect.replaceChildren(...[...select.options].map(option => new Option(option.text, option.value)));
  mobileSelect.value = select.value;
  renderSidebarTeams();
};

function input(parent, label, id, value, type = 'text') {
  const wrapper = makeNode('label', 'team-field');
  wrapper.append(makeNode('span', '', label));
  const field = tagged(makeNode(type === 'textarea' ? 'textarea' : 'input'), id);
  if (type !== 'textarea') field.type = type;
  field.value = value ?? '';
  wrapper.append(field);
  parent.append(wrapper);
  return field;
}

const deleteButton = (teamId, name) => {
  const btn = button('Delete team', 'team-delete', async () => {
    if (!await confirmAction({ eyebrow: 'Assistant team', title: `Delete "${name}"?`, message: "Its members stay as assistants; work it is still doing is stopped, its Telegram bot is disconnected, and the team's conversations, memory and requests are removed.", confirmLabel: 'Delete team', destructive: true })) return;
    // A refused delete (409) is something the person settles, so it is a
    // warning with the server's reason, not a reported error.
    try { await api(`/api/team-hub/${encodeURIComponent(teamId)}`, { method: 'DELETE', quietStatuses: [409] }); }
    catch (error) {
      if (error.status !== 409) throw error;
      toast(`"${name}" was not deleted. ${error.cause.message}`, 8000, 'warning');
      return;
    }
    // Leave first: reloading drops the deleted team's option and clears the picker without a change event,
    // which would leave its view and polling open. The phone's bar no longer offers to open it again.
    lastTeamId = null;
    exitTeamContext();
    await loadTeams(true);
    toast(`Deleted ${name}`);
  });
  btn.className = 'ghost compact danger';
  return btn;
};

let teamsLoaded = false, teamsLoadPromise = null;

let creatingTeam = false;

// Covers the page while a team is created, so the wait is plainly work in progress.
const creatingCover = tagged(makeNode('div', 'team-creating'), 'team-creating');
creatingCover.setAttribute('role', 'status');
creatingCover.hidden = true;
creatingCover.append(makeLoading('Creating your team…'));
document.body.append(creatingCover);

/** Creating a team takes a while (every machine is asked first), so the page shows that it is working. */
function showTeamCreating(busy) {
  creatingCover.hidden = !busy;
  workspaceNewTeam.disabled = busy;
  sidebarNewBtn.disabled = busy;
  sidebarNewBtn.setAttribute('aria-busy', String(busy));
  sidebarNewBtn.textContent = busy ? 'Creating team…' : '+ New team';
  for (const other of newTeamButtons.querySelectorAll('button')) other.disabled = busy;
}

/** Asks where the team's memory lives, creates the team with a Chief and opens its chat, where Chief interviews the person to set the team up. */
async function startNewTeam(clusterId = null) {
  if (creatingTeam) return;
  creatingTeam = true;
  try {
    await loadTeams(true);
    if (state.isRemoteLogin && !knownClusters.length) {
      toast('Sign in on your home machine to create a local team.', 8000, 'warning');
      return;
    }
    const plan = await openNewTeamWizard({ clusterId, clusters: knownClusters, allowLocal: !state.isRemoteLogin });
    if (!plan) return;
    showTeamCreating(true);
    const { team: created } = await api('/api/assistant-teams', { method: 'POST', body: { clusterId: plan.clusterId, ...(plan.name ? { name: plan.name } : {}) } });
    await api(`/api/assistant-teams/${encodeURIComponent(created.id)}/chief`, { method: 'POST', body: { mode: 'create', name: 'Chief', role: 'chief' } });
    await applyNewTeamStorage(`/api/assistant-teams/${encodeURIComponent(created.id)}`, plan);
    await loadTeams(true);
    // Open the chat first: accepting the request can take a while, and the chat shows it as soon as it lands.
    selectTeamById(created.id, 'live');
    showTeamCreating(false);
    await api(`/api/team-hub/${encodeURIComponent(created.id)}/assign`, { method: 'POST', body: { role: null, message: SETUP_OPENER } });
  } finally { creatingTeam = false; showTeamCreating(false); }
}

let teamNamesByProject = new Map();

export function teamNameForProject(projectId) {
  return teamNamesByProject.get(projectId);
}

async function loadTeams(force = false, { fresh = force } = {}) {
  if (!force && teamsLoaded) return;
  if (!force && teamsLoadPromise) return teamsLoadPromise;
  const run = (async () => {
    const previous = select.value;
    const [{ clusters }, { teams }] = await Promise.all([
      api('/api/clusters'),
      api(fresh ? '/api/team-hub?fresh=1' : '/api/team-hub'),
    ]);
    knownClusters = clusters ?? [];
    hubTeams = new Map((teams ?? []).map(item => [item.id, item]));
    const names = new Map(teams.map(team => [team.projectId, team.name || team.clusterName]));
    if (names.size !== teamNamesByProject.size || [...names].some(([id, name]) => teamNamesByProject.get(id) !== name)) {
      teamNamesByProject = names;
      window.dispatchEvent(new Event("team-project-names-changed"));
    }
    teamsLoaded = true;
    const options = [new Option('Select a team', '')];
    for (const item of teams) {
      const label = item.name || item.clusterName;
      options.push(new Option(item.local ? label : `${label} — on ${item.hostName}`, item.local ? item.id : `remote:${item.id}`));
    }
    select.replaceChildren(...options);
    if (previous && [...select.options].some(o => o.value === previous)) select.value = previous;
    newTeamButtons.replaceChildren(...clusters.map(cluster => button(`+ New team (${cluster.name})`, 'team-new', () => startNewTeam(cluster.id))));
    if (!clusters.length && !state.isRemoteLogin) newTeamButtons.append(button('+ New team', 'team-new', () => startNewTeam()));
    syncMobile();
  })().finally(() => { if (teamsLoadPromise === run) teamsLoadPromise = null; });
  teamsLoadPromise = run;
  return run;
}

function updateLiveBadges() {
  const runningRoles = new Set();
  for (const req of latestRequests) {
    if (['running', 'queued'].includes(req.state)) {
      for (const a of req.assignments) if (['running', 'queued', 'accepted'].includes(a.state)) runningRoles.add(a.role);
    }
  }
  const mBadge = tabButtons.get('assistants')?.badge;
  if (mBadge) {
    mBadge.textContent = runningRoles.size ? `${runningRoles.size} live` : String(latestAgents?.agents?.length ?? 0);
    mBadge.classList.toggle('is-live', runningRoles.size > 0);
    mBadge.hidden = !latestAgents?.agents?.length && !runningRoles.size;
  }
}

function memberWorkGroups(role) {
  const active = [];
  const past = [];
  for (const req of latestRequests) {
    for (const part of req.assignments) {
      if (part.role !== role) continue;
      const entry = { req, part };
      if (['running', 'queued', 'accepted', 'waiting_for_human'].includes(part.state)) active.push(entry);
      else past.push(entry);
    }
  }
  return { active, past };
}

async function saveMemberAgent(role, executionSettings) {
  await api(`${base()}/members/${encodeURIComponent(role)}/connections`, { method: 'PUT', body: { executionSettings } });
  toast(`/${role} agent saved`);
  lastMemberDetailSig = '';
  await refresh(true);
}

function updateMemberRail(rail, rows, detail, teamId, readiness) {
  const buttons = new Map([...rail.querySelectorAll('.team-member-item[data-role]')].map(el => [el.dataset.role, el]));
  for (const row of rows) {
    const btn = buttons.get(row.role);
    if (!btn) continue;
    const { active, past } = memberWorkGroups(row.role);
    btn.classList.toggle('selected', selectedMemberRole === row.role);
    const dot = btn.querySelector('.team-live-dot');
    if (dot) dot.classList.toggle('working', active.length > 0);
    const statusEl = btn.querySelector('small');
    if (statusEl) {
      statusEl.className = active.length ? 'team-working-line' : 'team-muted';
      statusEl.textContent = active.length
        ? `Working: ${clip(active[0].part.prompt || active[0].req.text, 64)}`
        : `Idle · ${past.length} past task${past.length === 1 ? '' : 's'} · ${row.readiness.length ? 'needs attention' : 'ready'}`;
    }
    btn.onclick = () => {
      selectedMemberRole = row.role;
      lastMemberDetailSig = '';
      drawMemberDetail(detail, teamId, rows, readiness);
      for (const el of rail.querySelectorAll('.team-member-item')) el.classList.toggle('selected', el === btn);
    };
  }
}

async function renderMembersWorkspace(teamId, url, agents, readiness) {
  const mine = generation;
  const [{ assistants }, { subteams = [] }] = await Promise.all([
    api(`${url}/available-assistants`),
    api(`${url}/subteams`).catch(() => ({ subteams: [] })),
  ]);
  if (!current(mine, url)) return;
  work?.setSubteams?.(subteams);
  const rows = agents.agents.map(agent => ({ role: agent.role, assistantId: agent.assistantId, profile: agent.profile, readiness: agent.readiness, coordinator: agent.coordinator }));
  if (!selectedMemberRole || !rows.some(r => r.role === selectedMemberRole)) selectedMemberRole = rows.find(r => r.coordinator)?.role ?? rows[0]?.role ?? null;

  const rosterKey = `${teamId}:${rows.map(r => `${r.role}:${r.assistantId}:${r.coordinator}`).join(',')}:${subteams.map(s => s.id).join(',')}`;
  const existingSplit = panels.assistants.querySelector('.team-split');
  if (existingSplit && existingSplit.dataset.rosterKey === rosterKey) {
    const rail = existingSplit.querySelector('.team-rail');
    const detail = existingSplit.querySelector('.team-detail');
    if (rail && detail) {
      updateMemberRail(rail, rows, detail, teamId, readiness);
      drawMemberDetail(detail, teamId, rows, readiness, { skipIfUnchanged: true });
      return;
    }
  }

  panels.assistants.replaceChildren();
  const split = makeNode('div', 'team-split');
  split.dataset.rosterKey = rosterKey;
  const rail = makeNode('aside', 'team-rail');
  const detail = makeNode('div', 'team-detail');

  rail.append(makeNode('p', 'team-rail-hint', 'Select a member to inspect live work, agent model & service connections:'));
  for (const row of rows) {
    const { active, past } = memberWorkGroups(row.role);
    const btn = makeNode('button', `team-member-item${selectedMemberRole === row.role ? ' selected' : ''}`);
    btn.type = 'button';
    btn.dataset.role = row.role;
    btn.dataset.testid = `team-member-select-${row.role}`;
    const top = makeNode('div', 'team-member-item-top');
    top.append(
      makeNode('span', `team-live-dot${active.length ? ' working' : ''}`),
      makeNode('strong', '', row.profile?.name ?? row.role),
      makeNode('code', '', `/${row.role}`),
      ...(row.coordinator ? [makeNode('span', 'team-pill state-done', 'Chief')] : []),
    );
    const statusText = active.length
      ? `Working: ${clip(active[0].part.prompt || active[0].req.text, 64)}`
      : `Idle · ${past.length} past task${past.length === 1 ? '' : 's'} · ${row.readiness.length ? 'needs attention' : 'ready'}`;
    btn.append(top, makeNode('small', active.length ? 'team-working-line' : 'team-muted', statusText));
    btn.onclick = () => { selectedMemberRole = row.role; lastMemberDetailSig = ''; drawMemberDetail(detail, teamId, rows, readiness); for (const el of rail.querySelectorAll('.team-member-item')) el.classList.toggle('selected', el === btn); };
    rail.append(btn);
  }
  for (const sub of subteams) {
    const subBtn = makeNode('button', 'team-member-item team-subteam-member');
    subBtn.type = 'button';
    subBtn.dataset.testid = `team-subteam-member-${sub.id}`;
    const top = makeNode('div', 'team-member-item-top');
    const chiefName = sub.chief?.name?.trim() || (sub.chief?.role ? `/${sub.chief.role}` : 'Chief');
    top.append(
      makeNode('span', 'team-live-dot'),
      makeNode('strong', '', chiefName),
      ...(sub.chief?.role ? [makeNode('code', '', `/${sub.chief.role}`)] : []),
      makeNode('span', 'team-pill', 'Sub-team chief'),
    );
    subBtn.append(top, makeNode('small', 'team-muted', `Leads sub-team ${sub.name} · Open team →`));
    subBtn.addEventListener('click', () => selectTeamById(sub.id, 'live'));
    rail.append(subBtn);
  }

  drawMemberDetail(detail, teamId, rows, readiness);
  split.append(rail, detail);
  panels.assistants.append(split);

  // Collapsible Roster Management (keeps existing add/remove/rename/coordinator flows).
  const rosterDetails = makeNode('details', 'team-roster-manage');
  rosterDetails.append(makeNode('summary', '', `Manage Roster (${rows.length} members)`));
  let coordinator = agents.coordinatorRole;
  const saveRoster = async () => {
    const result = await api(`${url}/members`, { method: 'PUT', body: { expectedRevision: team.revision, coordinatorRole: rows.some(row => row.role === coordinator) ? coordinator : null, members: rows.map(({ role, assistantId }) => ({ role, assistantId })) } });
    team.revision = result.revision; error.textContent = ''; await refresh(true);
  };
  const cards = tagged(makeNode('div', 'team-cards'), 'team-members');
  for (const row of rows) {
    const card = tagged(makeNode('article', 'team-card'), 'team-agent-card'); card.dataset.role = row.role;
    card.append(makeNode('h4', '', `/${row.role} · ${row.profile?.name ?? 'deleted assistant'}${row.role === coordinator ? ' · Chief' : ''}`));
    const roleField = input(card, 'Role (Telegram command)', 'team-member-role', row.role);
    roleField.addEventListener('change', () => { if (coordinator === row.role) coordinator = roleField.value.trim(); row.role = roleField.value.trim(); });
    const actions = makeNode('div', 'team-row-actions');
    if (row.role !== coordinator) actions.append(button('Make Chief', 'team-member-coordinator', () => { coordinator = row.role; return saveRoster(); }));
    actions.append(button('Remove', 'team-member-remove', () => { rows.splice(rows.indexOf(row), 1); return saveRoster(); }));
    card.append(actions);
    cards.append(card);
  }
  const add = makeNode('div', 'team-settings');
  const choices = assistants.filter(item => !item.inTeam);
  const pick = tagged(makeNode('select'), 'team-member-pick'); pick.setAttribute('aria-label', 'Assistant to add');
  pick.replaceChildren(...(choices.length ? choices.map(item => new Option(`${item.name} — ${item.uses.join(', ') || 'no extra resources'}`, item.id)) : [new Option('No other assistants on this host', '')]));
  const newRole = input(add, 'Role', 'team-member-new-role', '');
  add.prepend(pick);
  add.append(button('Add to team', 'team-member-add', () => {
    if (!pick.value) throw new Error('Create an assistant on this host first.');
    if (!newRole.value.trim()) throw new Error('Give the new member a role, for example finance.');
    rows.push({ role: newRole.value.trim(), assistantId: pick.value });
    return saveRoster();
  }), button('Save roles', 'team-members-save', saveRoster));
  rosterDetails.append(cards, add);
  panels.assistants.append(rosterDetails);
}

function memberDetailSignature(teamId, member, readiness, active, past) {
  const es = member?.profile?.executionSettings;
  return JSON.stringify([
    teamId,
    member?.role ?? null,
    member?.profile?.name ?? null,
    member?.profile?.uses ?? [],
    es ? [es.harnessId, es.provider, es.modelId, es.reasoning] : null,
    (latestCatalog?.catalog?.harnesses ?? []).map(h => `${h.harnessId}:${h.ready}:${h.models.length}`),
    member?.readiness ?? [],
    readiness?.host?.name ?? null,
    active.map(({ req, part }) => [req.id, part.id, part.state, part.prompt]),
    past.slice(0, 15).map(({ req, part }) => [req.id, part.id, part.state, part.result?.length ?? 0]),
  ]);
}

function drawMemberDetail(container, teamId, rows, readiness, { skipIfUnchanged = false } = {}) {
  const member = rows.find(r => r.role === selectedMemberRole);
  if (!member) {
    lastMemberDetailSig = '';
    mountedShortTerm = { teamId: null, role: null, node: null };
    container.replaceChildren(makeNode('p', 'team-muted', 'No members in this team yet. Ask Chief in Team Chat to set up the team.'));
    return;
  }
  const { active, past } = memberWorkGroups(member.role);
  const sig = memberDetailSignature(teamId, member, readiness, active, past);
  if (skipIfUnchanged && sig === lastMemberDetailSig) return;
  if (skipIfUnchanged && document.activeElement instanceof HTMLElement && container.contains(document.activeElement) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
  lastMemberDetailSig = sig;
  const scroll = panels.assistants.scrollTop;

  // Keep the mounted short-term memory node across live updates for the same member so it never collapses and reappears.
  let shortTermNode = mountedShortTerm.teamId === teamId && mountedShortTerm.role === member.role ? mountedShortTerm.node : null;
  if (!shortTermNode) {
    shortTermNode = shortTermBlock(base(), [member.role], { only: member.role, onTyping: typing => { memoryDirty = typing; } });
    mountedShortTerm = { teamId, role: member.role, node: shortTermNode };
  }

  container.replaceChildren();
  const head = makeNode('div', 'team-detail-head');
  const headCopy = makeNode('div', '');
  const titleRow = makeNode('div', 'team-detail-title-row');
  titleRow.append(makeNode('h2', '', member.profile?.name ?? member.role), makeNode('code', 'team-inline-code', `/${member.role}`), ...(member.coordinator ? [makeNode('span', 'team-pill state-done', 'Chief')] : []));
  const es = member.profile?.executionSettings;
  const agentSummary = es ? `${es.harnessId} · ${es.modelId} (${es.reasoning})` : 'Auto (Bob chooses)';
  headCopy.append(titleRow, makeNode('p', 'team-muted', `${agentSummary} · ${(member.profile?.uses ?? []).join(' · ') || 'No extra services attached'} · Host: ${readiness.host.name}`));
  const memBtn = makeButton(`View /${member.role} memory →`, `team-member-view-memory-${member.role}`, () => {
    selectedMemoryKey = `member:${member.role}:playbook`;
    switchTeamTab('memory');
  });
  memBtn.className = 'ghost compact';
  head.append(headCopy, memBtn);
  container.append(head);

  if (member.readiness.length) {
    container.append(makeNode('p', 'team-error-inline', `Readiness: ${member.readiness.join(' · ')}`));
  }
  container.append(shortTermNode);

  // Currently Working On
  const activeSec = makeNode('section', 'team-detail-section');
  activeSec.append(makeNode('span', 'team-section-eyebrow', 'CURRENTLY WORKING ON'));
  if (!active.length) {
    activeSec.append(makeNode('div', 'team-empty-box', 'Idle — no task running right now.'));
  } else {
    for (const { req, part } of active) {
      const box = makeNode('article', 'team-work-card is-active');
      const top = makeNode('div', 'team-row-head');
      top.append(makeNode('span', `team-pill state-${part.state}`, part.state.replaceAll('_', ' ')), makeNode('code', 'team-short-id', `#${req.shortId}`));
      const actions = makeNode('div', 'team-row-actions');
      const waiting = part.state === 'waiting_for_human';
      const respondBtn = makeButton('Respond in Chat →', `team-member-respond-${req.shortId}`, () => switchTeamTab('live'));
      respondBtn.className = waiting ? 'primary compact' : 'ghost compact';
      actions.append(respondBtn);
      if (part.id) {
        const inspect = makeButton('Inspect live execution →', `team-member-inspect-${part.id}`, () => void openExecutionDetailModal(teamId, part.id, { openConversation }));
        inspect.className = waiting ? 'ghost compact' : 'primary compact';
        actions.append(inspect);
      }
      const stopBtn = makeButton('Stop', `team-member-stop-${req.shortId}`, async () => {
        stopBtn.disabled = true;
        stopBtn.textContent = 'Stopping…';
        try {
          await api(`/api/team-hub/${encodeURIComponent(teamId)}/cancel`, { method: 'POST', body: { ref: req.id || req.shortId } });
          lastMemberDetailSig = '';
          toast(`Stopped #${req.shortId}`);
          await work?.refresh();
        } catch (err) {
          stopBtn.disabled = false;
          stopBtn.textContent = 'Stop';
          fail(err);
        }
      });
      stopBtn.className = 'ghost compact';
      actions.append(stopBtn);
      top.append(actions);
      box.append(top, makeNode('p', '', clip(part.prompt || req.text, 300)));
      activeSec.append(box);
    }
  }
  container.append(activeSec);

  // Agent & Model selector (Auto or specific harness/model/effort)
  const agentSec = tagged(makeNode('section', 'team-detail-section'), 'team-member-agent-section');
  agentSec.append(makeNode('span', 'team-section-eyebrow', 'AGENT & MODEL'));
  const agentBox = makeNode('div', 'team-card team-member-agent-card');
  agentBox.append(memberAgentEditor(member, latestCatalog?.catalog?.harnesses ?? [], saveMemberAgent, fail, { showIdentity: false }));
  agentSec.append(agentBox);
  container.append(agentSec);

  // Service Connections (stays inside team!)
  const connSec = makeNode('section', 'team-detail-section');
  connSec.append(makeNode('span', 'team-section-eyebrow', `SERVICE CONNECTIONS (STAYS INSIDE ${team.name || 'THIS TEAM'})`));
  const connBox = makeNode('div', 'team-conn-row');
  const connInfo = makeNode('div', '');
  connInfo.append(makeNode('strong', '', 'Secrets, MCP Servers, Skills & Live Browser Logins'), makeNode('p', 'team-muted', (member.profile?.uses ?? []).join(' · ') || 'No services connected yet'));
  const connBtn = makeButton('Connect / Configure', `team-member-connect-${member.role}`, () => {
    void openMemberConnectionsModal(teamId, member.role, { onSaved: () => void refresh(true) });
  });
  connBtn.className = 'primary compact';
  connBox.append(connInfo, connBtn);
  connSec.append(connBox);
  container.append(connSec);

  // Past Work
  const pastSec = makeNode('section', 'team-detail-section');
  pastSec.append(makeNode('span', 'team-section-eyebrow', `PAST WORK (${past.length})`));
  if (!past.length) {
    pastSec.append(makeNode('div', 'team-empty-box', 'No completed tasks yet for this role.'));
  } else {
    for (const { req, part } of past.slice(0, 15)) {
      const card = makeNode('article', 'team-work-card');
      const top = makeNode('div', 'team-row-head');
      const meta = makeNode('div', 'team-row-meta');
      meta.append(makeNode('code', 'team-short-id', `#${req.shortId}`), makeNode('span', `team-pill state-${part.state}`, part.state), ...(part.delegated ? [makeNode('span', 'team-muted', 'from Chief')] : []));
      top.append(meta);
      if (part.id) {
        const inspect = makeButton('Inspect execution →', `team-member-past-inspect-${part.id}`, () => void openExecutionDetailModal(teamId, part.id, { openConversation }));
        inspect.className = 'ghost compact';
        top.append(inspect);
      }
      card.append(top, makeNode('p', 'team-work-prompt', clip(part.prompt || req.text, 220)));
      if (part.result) card.append(makeNode('p', 'team-muted', clip(part.result, 240)));
      pastSec.append(card);
    }
  }
  container.append(pastSec);
  panels.assistants.scrollTop = scroll;
}

let memoryQuery = '';
async function renderMemoryWorkspace(url, agents) {
  const mine = generation;
  const [topicsRes, changesRes, statusRes] = await Promise.all([
    api(`${url}/memory/topics?scope=all&limit=100&q=${encodeURIComponent(memoryQuery)}`),
    api(`${url}/memory/changes?limit=40`),
    api(`${url}/memory/status`),
  ]);
  if (!current(mine, url)) return;

  const topics = topicsRes.topics ?? [];
  const changes = changesRes.changes ?? [];
  const badge = tabButtons.get('memory')?.badge;
  if (badge) { badge.textContent = String(topics.length); badge.hidden = !topics.length; }

  panels.memory.replaceChildren();
  const roles = (agents?.agents ?? []).map(a => a.role);
  panels.memory.append(shortTermBlock(url, roles, { onTyping: typing => { memoryDirty = typing; } }));
  const longHead = makeNode('div', 'team-row-head');
  longHead.append(makeNode('h3', '', 'Long-term memory'), button('Where it is kept →', 'team-memory-storage', () => switchTeamTab('storage')));
  const search = tagged(makeNode('input', 'team-memory-search'), 'team-memory-search');
  search.type = 'search';
  search.placeholder = 'Search topics, folders and text';
  search.value = memoryQuery;
  let searchTimer;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { memoryQuery = search.value.trim(); void renderMemoryWorkspace(url, agents).then(() => { const again = panels.memory.querySelector('[data-testid="team-memory-search"]'); again?.focus(); again?.setSelectionRange(again.value.length, again.value.length); }).catch(fail); }, 250);
  });
  panels.memory.append(longHead, search);
  const collective = topics.filter(t => t.scope === 'team');
  const memberTopics = topics.filter(t => t.scope === 'member');

  const split = makeNode('div', 'team-split');
  const rail = makeNode('aside', 'team-rail');
  const editorPane = makeNode('div', 'team-detail');

  const railTop = makeNode('div', 'team-row-head');
  railTop.append(makeNode('strong', '', 'Memory Topics'));
  const newBtn = makeButton('+ New topic', 'team-memory-new', () => openMemoryEditor(editorPane, url, null, roles));
  newBtn.className = 'primary compact';
  railTop.append(newBtn);
  rail.append(railTop);

  const keyOf = t => `${t.scope}:${t.role ?? ''}:${t.name}`;
  if (!selectedMemoryKey || (!topics.some(t => keyOf(t) === selectedMemoryKey) && !selectedMemoryKey.startsWith('new:'))) {
    selectedMemoryKey = topics[0] ? keyOf(topics[0]) : null;
  }

  // Grouped by folder, topics without one first.
  const addGroup = (title, items) => {
    rail.append(makeNode('span', 'team-section-eyebrow', title));
    if (!items.length) { rail.append(makeNode('p', 'team-muted', memoryQuery ? 'Nothing matches' : 'None yet')); return; }
    let folder;
    for (const item of [...items].sort((a, b) => (a.role ?? '').localeCompare(b.role ?? '') || (a.folder ?? '').localeCompare(b.folder ?? ''))) {
      if ((item.folder ?? null) !== folder) {
        folder = item.folder ?? null;
        if (folder) rail.append(tagged(makeNode('p', 'team-memory-folder', `📁 ${folder}`), `team-memory-folder-${folder}`));
      }
      const k = keyOf(item);
      const btn = makeNode('button', `team-member-item${selectedMemoryKey === k ? ' selected' : ''}`);
      btn.type = 'button';
      btn.dataset.testid = `team-memory-item-${item.name}`;
      const top = makeNode('div', 'team-member-item-top');
      top.append(makeNode('strong', '', item.name), ...(item.role ? [makeNode('code', '', `/${item.role}`)] : [makeNode('span', 'team-pill', 'team')]), makeNode('span', 'team-muted', `v${item.revision}`));
      btn.append(top, makeNode('small', 'team-muted', clip(item.description, 80)));
      btn.addEventListener('click', () => {
        selectedMemoryKey = k;
        for (const el of rail.querySelectorAll('.team-member-item')) el.classList.toggle('selected', el === btn);
        void openMemoryEditor(editorPane, url, item, roles);
      });
      rail.append(btn);
    }
  };

  addGroup(`TEAM COLLECTIVE MEMORY (${collective.length})`, collective);
  addGroup(`MEMBER MEMORY BY ROLE (${memberTopics.length})`, memberTopics);

  const chosen = topics.find(t => keyOf(t) === selectedMemoryKey) ?? null;
  if (chosen) void openMemoryEditor(editorPane, url, chosen, roles);
  else editorPane.append(makeNode('div', 'team-empty-box', 'Select a memory topic on the left, or click + New topic to create collective team memory or role-specific memory.'));

  split.append(rail, editorPane);
  panels.memory.append(split);

  const attention = (statusRes.learning ?? []).filter(entry => ['waiting', 'decision_unavailable', 'writer_unavailable', 'memory_failed', 'file_pending'].includes(entry.status));
  const learning = tagged(makeNode('p', 'team-muted team-learning-line'), 'team-learning');
  learning.textContent = attention.length ? `Memory learning: ${attention.map(e => `${e.message_id}: ${e.status.replaceAll('_', ' ')}`).join(' · ')}` : 'Memory learning: Chief updates collective team memory on reviews; specialists maintain their own role memory.';
  panels.memory.append(learning);

  const changesDet = makeNode('details', 'team-changes-details');
  changesDet.append(tagged(makeNode('summary', '', `Recent Memory Changes (${changes.length})`), 'team-changes-toggle'));
  const changesList = makeNode('div', 'team-work-list');
  for (const ch of changes.slice(0, 25)) {
    const rec = makeNode('article', 'team-record');
    const top = makeNode('div', 'team-row-head');
    const action = ch.after_text === null ? 'deleted' : ch.before_text === null ? 'created' : 'updated';
    top.append(makeNode('strong', '', `${ch.topic} ${ch.role ? `(/${ch.role})` : '(team)'} · ${action} v${ch.revision}`), makeNode('span', 'team-muted', `${ch.actor} · ${ch.created_at}`));
    const revBtn = button('Revert', `team-memory-revert-${ch.id}`, async () => {
      await api(`${url}/memory/changes/${ch.id}/revert`, { method: 'POST', body: { expectedRevision: ch.revision } });
      toast(`Reverted ${ch.topic}`);
      await renderMemoryWorkspace(url, agents);
    });
    revBtn.className = 'ghost compact';
    rec.append(top, revBtn);
    changesList.append(rec);
  }
  changesDet.append(changesList);
  panels.memory.append(changesDet);
}

async function openMemoryEditor(pane, url, topicItem, roles) {
  memoryDirty = false;
  pane.replaceChildren(makeNode('p', 'team-muted', 'Loading topic…'));
  let loaded = { text: '', revision: 0, description: '', body: '' };
  if (topicItem) {
    const qs = topicItem.role ? `?role=${encodeURIComponent(topicItem.role)}` : '';
    loaded = await api(`${url}/memory/topics/${encodeURIComponent(topicItem.name)}${qs}`);
  }
  const editor = makeNode('div', 'team-editor team-memory-crud');
  const isNew = !topicItem;
  editor.append(makeNode('h3', '', isNew ? 'New Memory Topic' : `${topicItem.name} ${topicItem.role ? `(/${topicItem.role})` : '(Team Collective)'} · rev ${loaded.revision}`));

  const scopeWrap = makeNode('label', 'team-field');
  scopeWrap.append(makeNode('span', '', 'Scope'));
  const scopeSelect = document.createElement('select');
  scopeSelect.dataset.testid = 'team-memory-scope';
  scopeSelect.append(new Option('Team Collective Memory (shared by all roles)', 'team:'));
  for (const role of roles) scopeSelect.append(new Option(`Member Memory · /${role} only`, `member:${role}`));
  scopeSelect.value = topicItem?.role ? `member:${topicItem.role}` : 'team:';
  scopeSelect.disabled = !isNew;
  scopeWrap.append(scopeSelect);
  editor.append(scopeWrap);

  const name = input(editor, 'Topic slug (lowercase letters, digits, hyphens)', 'team-memory-name', topicItem?.name ?? '');
  name.disabled = !isNew;
  const folder = input(editor, 'Folder (optional, lowercase, e.g. clients)', 'team-memory-folder', topicItem?.folder ?? '');
  const description = input(editor, 'Description', 'team-memory-description', loaded.description || (isNew ? '' : topicItem.name));
  const body = input(editor, 'Markdown body', 'team-memory-body', loaded.body || '', 'textarea');
  body.rows = 12;
  for (const el of [name, folder, description, body]) el.addEventListener('input', () => { memoryDirty = true; });

  const actions = makeNode('div', 'team-row-actions');
  const saveBtn = button('Save memory', 'team-memory-save', async () => {
    const [scope, role] = scopeSelect.value.split(':');
    const slug = name.value.trim().toLowerCase();
    if (!slug) throw new Error('Enter a topic slug, e.g. playbook or billing-rules.');
    await api(`${url}/memory/topics/${encodeURIComponent(slug)}`, {
      method: 'PUT',
      body: {
        expectedRevision: loaded.revision,
        description: description.value.trim() || slug,
        body: body.value.trim(),
        sourceMessageIds: [],
        scope,
        folder: folder.value.trim().toLowerCase() || null,
        ...(scope === 'member' ? { role } : {}),
      },
    });
    memoryDirty = false;
    selectedMemoryKey = `${scope}:${role || ''}:${slug}`;
    toast(`Saved memory topic "${slug}"`);
    await renderMemoryWorkspace(url, latestAgents);
  });
  saveBtn.className = 'primary compact';
  actions.append(saveBtn);

  if (!isNew) {
    const delBtn = button('Delete topic', 'team-memory-delete', async () => {
      if (!await confirmAction({ eyebrow: 'Team memory', title: `Delete "${topicItem.name}"?`, message: 'The topic file will be removed, and the deletion is recorded in Recent Memory Changes so you can revert it later.', confirmLabel: 'Delete topic', destructive: true })) return;
      await api(`${url}/memory/topics/${encodeURIComponent(topicItem.name)}`, {
        method: 'DELETE',
        body: { expectedRevision: loaded.revision, ...(topicItem.role ? { role: topicItem.role } : {}) },
      });
      memoryDirty = false;
      selectedMemoryKey = null;
      toast(`Deleted "${topicItem.name}"`);
      await renderMemoryWorkspace(url, latestAgents);
    });
    delBtn.className = 'ghost compact danger';
    actions.append(delBtn);
  }
  editor.append(actions);
  pane.replaceChildren(editor);
}

// Which clusters see the team. The administrator of the team's machine ticks them; everyone else reads the list.
function sharedWithCard(url, sharing) {
  const card = tagged(makeNode('section', 'team-card'), 'team-sharing');
  card.append(makeNode('h3', '', 'Shared with'), makeNode('p', 'team-muted', sharing.canEdit
    ? 'Everyone in a ticked cluster sees this team and uses it in full: chat, members, memory and storage. Unticking a cluster takes the team away from its machines; nothing is deleted here.'
    : 'The clusters whose people see and use this team. Only the administrator of the team machine changes this.'));
  const boxes = sharing.clusters.map(cluster => {
    const row = makeNode('label', 'team-check-row'), box = tagged(document.createElement('input'), `team-share-${cluster.id}`);
    box.type = 'checkbox';
    box.value = cluster.id;
    box.checked = cluster.shared;
    box.disabled = cluster.own || !sharing.canEdit;
    box.addEventListener('change', () => { editingSettings = true; });
    row.append(box, makeNode('span', '', cluster.own ? `${cluster.name} · the team's own cluster` : cluster.name));
    card.append(row);
    return box;
  });
  if (!sharing.canEdit) return card;
  const save = button('Save sharing', 'team-sharing-save', async () => {
    await api(`${url}/sharing`, { method: 'PUT', body: { clusterIds: boxes.filter(box => box.checked).map(box => box.value) } });
    editingSettings = false;
    toast('Team sharing saved');
    await loadTeams(true);
  });
  save.className = 'primary compact';
  card.append(save);
  return card;
}

async function renderChannelsWorkspace(url) {
  const mine = generation;
  const reportHost = makeNode('div', 'team-report-link-host');
  await renderTeamReportLink(reportHost, url, fail);
  if (!current(mine, url)) return;

  const scroll = channelsWorkspacePanel.scrollTop;
  channelsWorkspacePanel.replaceChildren();
  const wrap = makeNode('div', 'team-settings-stack');
  wrap.append(makeNode('h2', '', 'Channels & Links'));

  const channelsCard = makeNode('section', 'team-card');
  channelsCard.append(makeNode('h3', '', 'Direct Phone Links'));
  const uiRow = makeNode('div', 'team-conn-row');
  uiRow.append(makeNode('span', '', 'Joint Bob UI · Desktop & mobile workspace'), makeNode('span', 'team-pill state-done', 'Active'));
  channelsCard.append(uiRow);
  const chatDirectUrl = `${location.origin}/team/${encodeURIComponent(team.id)}`;
  const settingsDirectUrl = `${location.origin}/team/${encodeURIComponent(team.id)}/settings`;
  const linksBox = makeNode('div', 'team-direct-links');
  linksBox.append(makeNode('p', 'team-muted', 'Works over Relay, Tailscale, or localhost (no subdomain needed). Open the Chat link on your phone and tap Share → Add to Home Screen for a 1-tap app icon.'));
  for (const [label, href, testid] of [
    ['Team Chat', chatDirectUrl, 'team-copy-chat-link'],
    ['Team Settings', settingsDirectUrl, 'team-copy-settings-link'],
  ]) {
    const linkRow = makeNode('div', 'team-link-row');
    const info = makeNode('div', 'team-link-info');
    info.append(makeNode('strong', '', label), makeNode('code', 'team-link-url', href));
    const copyBtn = makeButton('Copy link', testid, () => { void copyText(href, `${label} link copied`); });
    copyBtn.className = 'ghost compact';
    linkRow.append(info, copyBtn);
    linksBox.append(linkRow);
  }
  channelsCard.append(linksBox);
  const tgRow = makeNode('div', 'team-conn-row');
  tgRow.append(makeNode('span', '', 'Telegram · Bot, account & linked groups'), makeButton('Open Telegram tab →', 'team-channels-open-telegram', () => switchTeamTab('telegram'), 'ghost compact'));
  channelsCard.append(tgRow);

  const reportCard = makeNode('section', 'team-card');
  reportCard.append(makeNode('h3', '', 'Report link'), reportHost);
  wrap.append(channelsCard, reportCard);

  channelsWorkspacePanel.append(wrap);
  channelsWorkspacePanel.scrollTop = scroll;
}

async function renderSettingsWorkspace(url, readiness) {
  const mine = generation;
  const catalogRes = latestCatalog;
  const sharing = await api(`${url}/sharing`);
  if (!current(mine, url)) return;

  // Drawn again in place: the page keeps where it was scrolled to.
  const scroll = settingsWorkspacePanel.scrollTop;
  settingsWorkspacePanel.replaceChildren();
  const wrap = makeNode('div', 'team-settings-stack');
  wrap.append(makeNode('h2', '', 'Team Settings'), error, saved);

  // Clean sub-tabs inside Settings so General, Agents, and Sharing/Sub-teams don't crowd one wall.
  const subBar = makeNode('div', 'team-subtabs');
  subBar.dataset.testid = 'team-settings-subtabs';
  subBar.setAttribute('role', 'tablist');
  const subPanes = new Map();
  const SUB_DEFS = [
    ['general', 'General'],
    ['agents', "Members' agents"],
    ['sharing', 'Sharing & Sub-teams'],
  ];
  const syncSubtabs = () => {
    for (const [id, { btn, pane }] of subPanes) {
      const on = activeSettingsSubtab === id;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
      pane.hidden = !on;
    }
  };
  for (const [id, label] of SUB_DEFS) {
    const btn = makeNode('button', 'team-subtab', label);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.dataset.testid = `team-settings-subtab-${id}`;
    const pane = makeNode('div', 'team-settings-pane');
    pane.dataset.testid = `team-settings-pane-${id}`;
    btn.addEventListener('click', () => { activeSettingsSubtab = id; syncSubtabs(); });
    subBar.append(btn);
    subPanes.set(id, { btn, pane });
  }
  wrap.append(subBar);

  // 1. General pane: Identity, Bob Integration & Thresholds, Voice, Host & Danger Zone
  const coreCard = makeNode('section', 'team-card');
  coreCard.append(makeNode('h3', '', 'Identity, Bob Integration & Thresholds'));
  const nameField = input(coreCard, 'Team Name', 'team-name-input', team.name || hubTeams.get(team.id)?.clusterName || '');
  const bobRow = makeNode('label', 'team-check-row');
  const bobBox = document.createElement('input');
  bobBox.type = 'checkbox';
  bobBox.checked = team.settings.allowBob !== false;
  bobBox.dataset.testid = 'team-allow-bob';
  bobRow.append(bobBox, makeNode('span', '', `Allow Personal Bob on ${readiness.host.name} to interact with this team's Chief`));
  coreCard.append(bobRow);

  const thresholds = makeNode('div', 'team-settings');
  const ask = input(thresholds, 'Ask (%)', 'team-ask', Math.round(team.settings.askThreshold * 100), 'number');
  const act = input(thresholds, 'Act (%)', 'team-act', Math.round(team.settings.actThreshold * 100), 'number');
  for (const field of [nameField, ask, act]) field.addEventListener('input', () => { editingSettings = true; });
  coreCard.append(thresholds);

  // The voice that reads the team's answers: this machine's choice (Settings → Voice), or the team's own.
  coreCard.append(makeNode('h4', '', 'Voice for spoken answers'));
  const voiceBar = makeNode('div', 'team-inline-bar');
  const voiceProvider = document.createElement('select');
  voiceProvider.dataset.testid = 'team-voice-provider';
  voiceProvider.append(
    new Option("This machine's choice (Settings → Voice)", ''),
    new Option(`Kokoro on the team machine, English only${catalogRes?.voice?.local?.installed ? ' · Ready' : ''}`, 'kokoro'),
    new Option('OpenAI (Hebrew and English)', 'openai'),
    new Option('ElevenLabs (cloud voice)', 'elevenlabs'),
  );
  voiceProvider.value = team.settings.voiceProvider || '';
  const openaiVoice = document.createElement('select');
  openaiVoice.dataset.testid = 'team-openai-voice';
  for (const v of catalogRes?.voice?.openaiVoices ?? ['coral']) openaiVoice.append(new Option(v[0].toUpperCase() + v.slice(1), v));
  openaiVoice.value = team.settings.openaiVoice || 'coral';
  openaiVoice.addEventListener('change', () => { editingSettings = true; });
  const kokoroVoice = document.createElement('select');
  kokoroVoice.dataset.testid = 'team-kokoro-voice';
  for (const v of catalogRes?.voice?.kokoroVoices ?? [{ id: 'af_heart', label: 'Heart · American, female' }]) {
    kokoroVoice.append(new Option(v.label, v.id));
  }
  kokoroVoice.value = team.settings.kokoroVoice || 'af_heart';
  const syncVoice = () => { kokoroVoice.hidden = voiceProvider.value !== 'kokoro'; openaiVoice.hidden = voiceProvider.value !== 'openai'; };
  voiceProvider.addEventListener('change', () => { editingSettings = true; syncVoice(); });
  syncVoice();
  voiceBar.append(voiceProvider, kokoroVoice, openaiVoice);
  coreCard.append(voiceBar);

  const saveBtn = button('Save team settings', 'team-settings-save', async () => {
    const a = Number(ask.value), b = Number(act.value);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b > 100 || a >= b) throw new Error('Ask must be below Act (0–100%).');
    const updated = await api(`${url}/settings`, {
      method: 'PUT',
      body: {
        expectedRevision: team.revision,
        name: nameField.value.trim() || null,
        settings: {
          askThreshold: a / 100,
          actThreshold: b / 100,
          allowBob: bobBox.checked,
          voiceProvider: voiceProvider.value || null,
          kokoroVoice: kokoroVoice.value,
          ...(voiceProvider.value === 'openai' ? { openaiVoice: openaiVoice.value } : {}),
        },
      },
    });
    team = updated.team;
    editingSettings = false;
    document.body.dataset.teamName = team.name || hubTeams.get(team.id)?.clusterName || 'Assistant Team';
    window.dispatchEvent(new CustomEvent('team-context-changed'));
    saved.dataset.testid = 'team-saved';
    saved.textContent = 'Saved';
    toast('Team settings saved');
    await loadTeams(true);
  });
  saveBtn.className = 'primary compact';
  coreCard.append(saveBtn);

  const sysCard = makeNode('section', 'team-card');
  sysCard.append(makeNode('h3', '', 'Host & Danger Zone'), makeNode('p', 'team-muted', `Host: ${readiness.host.name} · Decision model: ${readiness.decision.model ?? 'not selected'} (${readiness.decision.ready ? 'ready' : 'unavailable'})`));
  const rowActions = makeNode('div', 'team-row-actions');
  rowActions.append(
    button('System AI settings', 'team-decision-settings', async () => (await import('./settings.js')).openSettings('system-ai')),
    deleteButton(team.id, team.name || hubTeams.get(team.id)?.clusterName || 'this team'),
  );
  sysCard.append(rowActions);
  subPanes.get('general').pane.append(coreCard, sysCard);

  // 2. Agents pane: Members' agents
  subPanes.get('agents').pane.append(memberAgentsCard(latestAgents?.agents ?? [], catalogRes?.catalog?.harnesses ?? [], saveMemberAgent, fail));

  // 3. Sharing & Sub-teams pane
  subPanes.get('sharing').pane.append(sharedWithCard(url, sharing), subteamsCard(url, fail));

  for (const { pane } of subPanes.values()) wrap.append(pane);
  syncSubtabs();

  settingsWorkspacePanel.append(wrap);
  settingsWorkspacePanel.scrollTop = scroll;
  settingsMirror.replaceChildren(makeNode('h2', '', 'Shared team settings · open the Settings tab inside your Team Workspace.'));
}

/**
 * The Telegram tab. Its new content is made before the old one is taken away, so a redraw never empties the page or moves
 * where it is scrolled to.
 */
async function renderTelegramWorkspace(url) {
  const mine = generation;
  const content = makeNode('div', 'team-settings-stack');
  content.append(makeNode('h2', '', 'Telegram'));
  const pairing = makeNode('section', 'team-card');
  pairing.append(makeNode('h3', '', 'Bot, account and groups'));
  content.append(pairing);
  await renderTeamTelegram(pairing, url, fail, () => refresh(true));
  if (!current(mine, url)) return;
  const scroll = telegramWorkspacePanel.scrollTop;
  telegramWorkspacePanel.replaceChildren(content);
  telegramWorkspacePanel.scrollTop = scroll;
}

// A 404 alone does not prove a team is gone: a host that is briefly away can answer the same.
async function teamIsGone(teamId, remoteClusterId) {
  const quiet = { quietStatuses: [0, 404] };
  if (!remoteClusterId) return api(`/api/assistant-teams/${encodeURIComponent(teamId)}`, quiet).then(() => false, e => e.status === 404);
  const { teams, unreachable } = await api('/api/team-hub?fresh=1', quiet);
  return !teams.some(item => item.id === teamId) && !unreachable.includes(remoteClusterId);
}

/**
 * When the open team is confirmed gone, says so in place and stops everything that asks for it. The view stays as it is:
 * only the person leaves it. Resolves true when the caller's failure needs no further report.
 */
async function noticeIfGone(teamId, remoteClusterId) {
  const mine = generation;
  if (!await teamIsGone(teamId, remoteClusterId)) return false;
  if (mine !== generation) return true;
  ++generation; stream?.close(); stream = undefined; work?.stop();
  error.textContent = '';
  gone.hidden = false;
  return true;
}

/**
 * Follows the changes of a team hosted here. A phone put away, a network change or a restarting server drops the
 * stream: the chat keeps polling meanwhile, and the stream is opened again until the person leaves the team or
 * the poll finds it deleted.
 */
let teamRefreshDeferred = false;
const teamViewVisible = () => isControlCenterOpen() && Boolean(select.value);

function flushTeamView() {
  if (!pageActive() || !teamViewVisible()) return;
  work?.wake?.();
  if (teamRefreshDeferred && !select.value.startsWith('remote:')) {
    teamRefreshDeferred = false;
    refresh(false).catch(fail);
  }
}

onPageWake(() => {
  if (hubTeams.size) void loadTeams(true, { fresh: false }).catch(() => {});
  flushTeamView();
});
window.addEventListener('app-view-changed', flushTeamView);

function followTeam(teamId, here) {
  const connection = new EventSource(`/api/assistant-teams/${encodeURIComponent(teamId)}/events`);
  stream = connection;
  connection.onmessage = () => {
    if (stream !== connection) return;
    if (!pageActive() || !teamViewVisible()) { teamRefreshDeferred = true; return; }
    refresh(false).catch(fail);
  };
  connection.onerror = () => {
    // The browser reconnects a lost connection itself; one the server refused stays closed.
    if (stream !== connection || connection.readyState !== EventSource.CLOSED) return;
    setTimeout(() => { if (here === generation && stream === connection) followTeam(teamId, here); }, 5_000);
  };
}

let catalogRequest = null;

async function refresh(force = false) {
  const mine = generation;
  if (!force && (memoryDirty || editingSettings || document.querySelector('.team-modal-dialog[open]'))) return;
  const refreshRequest = ++refreshGeneration;
  if (!select.value) {
    team = undefined; latestAgents = null; latestRequests = [];
    for (const panel of [...Object.values(panels), ...Object.values(workspacePanels)]) panel.replaceChildren();
    return;
  }
  const teamId = select.value, url = base(), quiet = { quietStatuses: [404] };
  // Only entering the team or changing its configuration needs live harness discovery.
  if (force && !catalogRequest) {
    catalogRequest = api(`${url}/catalog`, quiet).then(catalog => {
      if (generation === mine) latestCatalog = catalog;
    }).catch(() => {}).finally(() => {
      if (generation === mine) catalogRequest = null;
    });
  }
  let loaded;
  try {
    loaded = await Promise.all([
      api(url, quiet),
      api(`${url}/agents`, quiet),
      api(`${url}/readiness`, quiet),
      catalogRequest,
    ]);
  }
  catch (e) {
    if (e.status === 404 && (mine !== generation || await noticeIfGone(teamId))) return;
    throw e;
  }
  const [record, agents, readiness] = loaded;
  if (mine !== generation || refreshRequest !== refreshGeneration) return;
  team = record.team;
  latestAgents = agents;
  const displayName = team.name || hubTeams.get(team.id)?.clusterName || 'Assistant Team';
  document.body.dataset.teamName = displayName;
  document.body.dataset.teamSubtitle = `${agents.agents.length} member${agents.agents.length === 1 ? '' : 's'} · Host: ${readiness.host.name}`;
  window.dispatchEvent(new CustomEvent('team-context-changed'));

  if (work) {
    work.setMembers(agents.agents.map(agent => ({ role: agent.role, name: agent.profile?.name ?? null, coordinator: agent.coordinator, ready: !agent.readiness.length })));
    if (!panels.live.contains(work.node)) panels.live.replaceChildren(work.node);
  }
  updateLiveBadges();
  // The team's live updates (work starting and ending) change nothing in Settings or Telegram: those are drawn again only when
  // asked to, or when the team itself changed, so the page does not jump while the person reads or fills it.
  const settingsKey = `${teamId}:${team.revision}`;
  const redrawSettings = force || drawnSettingsKey !== settingsKey;
  drawnSettingsKey = settingsKey;
  await Promise.all([
    renderMembersWorkspace(teamId, url, agents, readiness),
    renderMemoryWorkspace(url, agents),
    redrawSettings ? renderChannelsWorkspace(url) : null,
    redrawSettings ? renderSettingsWorkspace(url, readiness) : null,
    redrawSettings ? renderTelegramWorkspace(url) : null,
    renderStoragePanel(storageWorkspacePanel, url, fail),
  ]);
  syncWorkspaceTabUi();
}

function syncTeamManifest(teamId) {
  const link = document.querySelector('link[rel="manifest"]');
  if (!link) return;
  link.href = teamId && !teamId.startsWith('remote:')
    ? `/team/${encodeURIComponent(teamId)}/manifest.webmanifest`
    : '/manifest.webmanifest';
}

select.addEventListener('change', () => {
  ++generation; stream?.close(); stream = undefined; team = undefined; latestAgents = null; latestRequests = []; latestCatalog = null; catalogRequest = null; lastMemberDetailSig = '';
  editingSettings = false; memoryDirty = false; memoryQuery = ''; error.textContent = ''; gone.hidden = true;
  activeSettingsSubtab = 'general'; mountedShortTerm = { teamId: null, role: null, node: null };
  work?.stop(); work = undefined;
  sessionsSignature = '';
  syncMobile();
  const inTeam = Boolean(select.value);
  syncTeamManifest(select.value);
  document.body.classList.toggle('team-context-active', inTeam);
  if (!inTeam) {
    delete document.body.dataset.teamName;
    delete document.body.dataset.teamSubtitle;
  } else {
    const chosen = hubTeams.get(select.value.replace(/^remote:/, ''));
    if (chosen) document.body.dataset.teamName = chosen.name || chosen.clusterName;
  }
  for (const panel of [...Object.values(panels), ...Object.values(workspacePanels)]) panel.replaceChildren();
  setControlContext(select.value);
  window.dispatchEvent(new CustomEvent('team-context-changed'));
  if (!inTeam) { syncWorkspaceTabUi(); return; }

  lastTeamId = select.value.replace(/^remote:/, '');
  activeTeamTab = 'live';
  if (select.value.startsWith('remote:')) {
    const remote = hubTeams.get(select.value.slice(7)), mine = generation;
    document.body.dataset.teamName = remote.name || remote.clusterName;
    document.body.dataset.teamSubtitle = `Hosted on ${remote.hostName}`;
    window.dispatchEvent(new CustomEvent('team-context-changed'));
    const intro = makeNode('section', 'team-card');
    intro.append(makeNode('h2', '', `${remote.name || remote.clusterName}`), makeNode('p', 'team-muted', `Hosted on ${remote.hostName}. Send it work and read its answers here; member connections and memory are managed on ${remote.hostName}.`));
    const ul = makeNode('ul', '');
    for (const member of remote.members) ul.append(makeNode('li', '', `/${member.role}${member.coordinator ? ' (Chief)' : ''}${member.name ? ` — ${member.name}` : ''}${member.ready ? '' : ' · not ready'}`));
    intro.append(ul);
    // A team reached through a cluster it is shared with is deleted only from its own cluster.
    if (!remote.shared) intro.append(deleteButton(remote.id, remote.name || remote.clusterName));
    panels.assistants.append(intro);
    work = createTeamWork(remote.id, remote.members, { teamName: () => hubTeams.get(remote.id)?.name, isCurrent: () => mine === generation, isVisible: teamViewVisible, fail, noticeIfGone: () => noticeIfGone(remote.id, remote.clusterId), isLocal: false, hostName: remote.hostName, openConversation, onThreadChosen: () => switchTeamTab('live') });
    placeWork(false);
    return;
  }

  const here = generation, teamId = select.value;
  panels.assistants.append(makeLoading('Loading members…'));
  panels.memory.append(makeLoading('Loading memory…'));
  channelsWorkspacePanel.append(makeLoading('Loading channels…'));
  settingsWorkspacePanel.append(makeLoading('Loading settings…'));
  telegramWorkspacePanel.append(makeLoading('Loading Telegram…'));
  storageWorkspacePanel.append(makeLoading('Loading storage…'));
  work = createTeamWork(teamId, hubTeams.get(select.value)?.members ?? [], {
    isCurrent: () => here === generation,
    isVisible: teamViewVisible,
    fail,
    noticeIfGone: () => noticeIfGone(teamId),
    isLocal: true,
    hostName: hubTeams.get(select.value)?.hostName ?? 'Host',
    // The saved name only: the team list falls back to the cluster's name for a team nobody has named yet.
    teamName: () => team?.name,
    openConversation,
    onRequestsUpdated: reqs => {
      latestRequests = reqs;
      updateLiveBadges();
      renderSidebarTeams();
      if (activeTeamTab === 'assistants' && latestAgents && team) {
        const detail = panels.assistants.querySelector('.team-detail');
        const rail = panels.assistants.querySelector('.team-rail');
        if (detail && !document.querySelector('.team-modal-dialog[open]')) {
          const rows = latestAgents.agents.map(a => ({ role: a.role, assistantId: a.assistantId, profile: a.profile, readiness: a.readiness, coordinator: a.coordinator }));
          const hostReadiness = { host: { name: hubTeams.get(teamId)?.hostName ?? 'Host' } };
          if (rail) updateMemberRail(rail, rows, detail, teamId, hostReadiness);
          drawMemberDetail(detail, teamId, rows, hostReadiness, { skipIfUnchanged: true });
        }
      }
    },
    // An approved proposal can rename the team, so the sidebar and picker are reloaded with the view.
    onProposalDecided: () => { void loadTeams(true).catch(fail); void refresh(true); },
    onThreadChosen: () => switchTeamTab('live'),
  });
  placeWork(true);

  followTeam(teamId, here);
  refresh(true).catch(error => {
    // A spinner left turning would say the screen is still coming.
    for (const panel of [panels.assistants, panels.memory, channelsWorkspacePanel, settingsWorkspacePanel, telegramWorkspacePanel, storageWorkspacePanel]) {
      panel.querySelector(':scope > [data-testid="team-loading"]')?.replaceWith(makeNode('p', 'team-error-inline', error.message));
    }
    fail(error);
  });
});

window.addEventListener('open-team-workspace', async event => {
  await loadTeams(false);
  const tab = ['live', 'assistants', 'memory', 'storage', 'telegram', 'channels', 'settings'].includes(event.detail?.tab) ? event.detail.tab : 'live';
  if (event.detail?.teamId) selectTeamById(event.detail.teamId, tab);
});
window.addEventListener('exit-team-context', () => exitTeamContext());
window.addEventListener('pagehide', () => { ++generation; stream?.close(); stream = undefined; work?.stop(); });
// A page brought back as it was left, as Back does, opens its team again: nothing in it is being followed any more.
window.addEventListener('pageshow', event => { if (event.persisted && select.value) select.dispatchEvent(new Event('change')); });
window.addEventListener('control-center-activated', () => loadTeams().catch(fail));
document.querySelector('#openControlCenterButton')?.addEventListener('click', () => loadTeams().catch(fail));
window.addEventListener('app-signed-in', () => loadTeams().catch(() => undefined));
