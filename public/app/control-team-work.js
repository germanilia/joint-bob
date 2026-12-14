// A team's chat and its side panel, for a team on this machine or on another machine of the cluster (/api/team-hub).
import { api as request } from './api.js';
import { renderMarkdown } from '../markdown.js';
import { makeNode, makeButton } from './relay-ui.js';
import { makeLoading, openExecutionDetailModal, openInlineBrowserLogin, openMemberConnectionsModal } from './control-team-modals.js';
import { confirmAction, toast } from './shell.js';
import { createBrowserViewer } from './browser-viewer.js';
import { blobBase64, canRecord, createVoiceRecorder, voiceReply } from './team-voice.js';
import { state } from './state.js';
import { attachMentionPicker, leadingMention } from './team-mentions.js';
import { createTeamFilePicker } from './team-files.js';
import { onPageWake, pageActive } from './paced.js';

/** Per-browser marker of the last team message read here; it draws the Unread divider and counters. */
export const TEAM_READ_KEY = 'jb.team.readAt.';

/** Initials on a colour that is always the same for the same name. */
function avatar(name) {
  const words = String(name).replace(/\s*\([^)]*\)\s*$/, '').replace(/^\//, '').trim().split(/[\s._-]+/).filter(Boolean);
  const face = makeNode('span', 'team-avatar', (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase());
  let hue = 0;
  for (const char of String(name)) hue = (hue * 31 + char.charCodeAt(0)) % 360;
  face.style.setProperty('--avatar-hue', String(hue));
  face.setAttribute('aria-hidden', 'true');
  return face;
}

const api = (path, options = {}) => request(path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
/** Sent for the person when they press New team, so Chief speaks first; the chat does not show it as their message. */
export const SETUP_OPENER = 'Help me set up this team.';
/**
 * How long one refresh may wait for its answers. Without it a host that never answered left "Loading the conversation…"
 * up for good, because the next poll waits for this one. A relay waits up to 30 s for a free slot before passing a request on.
 */
const TEAM_READ_TIMEOUT_MS = 45_000;

const REASONS = {
  dispatch_outcome_unknown: 'stopped without a result; what it already did stays done',
  runtime_unavailable: 'its machine or model was not ready; nothing ran',
  child_outcome_requires_reconciliation: 'waiting on delegated work that stopped',
  awaiting_proposal_approval: 'waiting for a team member to approve proposed assistant changes',
  cancelled_by_human: 'cancelled',
};
const ago = createdAt => {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(createdAt)) / 60000));
  return minutes < 1 ? 'just now' : minutes < 90 ? `${minutes}m ago` : minutes < 2160 ? `${Math.round(minutes / 60)}h ago` : `${Math.round(minutes / 1440)}d ago`;
};
/** The time of day, with the date once it is not today's. */
const clock = iso => {
  const date = new Date(iso), time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
};
const duration = (from, to) => {
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const timeNode = (iso, className = '') => {
  const node = makeNode('time', className, clock(iso));
  node.dateTime = iso; node.title = new Date(iso).toLocaleString();
  return node;
};
/** A running count, kept current by each refresh without redrawing the thread. */
const elapsedNode = since => {
  const node = makeNode('span', '', duration(since));
  node.dataset.since = since;
  return node;
};
const clip = (s, n) => (!s ? '' : s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * One team's chat: messages oldest first with Chief's plans and access requests inline, the reply box
 * under them, and a side panel saying who is on the team and what is still not connected.
 */
export function createTeamWork(teamId, members, { isCurrent, fail, noticeIfGone, isLocal = true, hostName = 'Host', teamName = () => null, openConversation, onRequestsUpdated, onProposalDecided, onThreadChosen }) {
  const node = makeNode('section', 'team-work');
  node.dataset.testid = 'team-work';
  const side = makeNode('details', 'team-side'); side.dataset.testid = 'team-side';
  side.open = window.matchMedia('(min-width: 1101px)').matches;
  const sideSummary = makeNode('summary', 'team-side-summary');
  const sideBody = makeNode('div', 'team-side-body');
  side.append(sideSummary, sideBody);
  const thread = makeNode('div', 'team-thread');
  const list = makeNode('div', 'team-work-list'); list.dataset.testid = 'team-work-requests';
  const sending = makeNode('div', 'team-turn'); sending.hidden = true;
  const away = makeNode('p', 'team-muted', `${hostName} is not answering. The chat updates when it is back.`);
  away.dataset.testid = 'team-host-away'; away.setAttribute('role', 'status'); away.hidden = true;
  const proposalsList = makeNode('div', 'team-work-proposals'); proposalsList.dataset.testid = 'team-work-proposals';
  const accessList = makeNode('div', 'team-work-access'); accessList.dataset.testid = 'team-work-access';
  const automationsList = makeNode('div', 'team-work-automations'); automationsList.dataset.testid = 'team-work-automations';
  const signInList = makeNode('div', 'team-work-signins'); signInList.dataset.testid = 'team-work-signins';
  const form = makeNode('div', 'team-work-form');
  const text = makeNode('textarea'); text.dataset.testid = 'team-work-message'; text.rows = 1; text.placeholder = 'Message your team…';
  let timer;
  let lastRequests = [];
  /** The chat around the requests, from a host that has it: the default Telegram group, its other messages, and who wrote what. */
  let chat = { defaultChat: null, messages: [], authors: {} };
  let roster = [];
  let subteams = [];
  /** The conversation the page is showing and replies go to; null shows all and lets the team file each message. */
  let focus = null;
  let access = [];
  let allAccess = [];
  let proposals = [];
  let automations = [];
  let chosenAccess = null;
  let threadSignature = '';
  let sideSignature = '';
  let lastAccessSignature = '';
  let recentlyGrantedNote = null;
  let signInKey = '';
  let signInViewer = null;
  /** What the thread has shown, so only what is new comes in moving; null until the first drawing, which shows all at once. */
  let seenEntries = null;
  /** The phone's Threads place: every conversation, to pick the one the chat shows. */
  const threads = makeNode('div', 'team-threads'); threads.dataset.testid = 'team-threads';
  const threadsLoading = makeLoading('Loading threads…');
  threadsLoading.classList.add('team-loading-center');
  threads.append(threadsLoading);
  let threadsSignature = '';
  /** Each spoken answer's player, kept so redrawing the thread neither fetches the audio again nor stops it. */
  const players = new Map();
  /** Requests spoken in this page: their answers play by themselves, once. */
  const spokenHere = new Set();
  // The clicked button shows a spinner and takes no second click until its action is done, so a press is always seen.
  const run = fn => event => {
    const button = event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
    if (button?.getAttribute('aria-busy') === 'true') return;
    button?.setAttribute('aria-busy', 'true');
    if (button) button.disabled = true;
    return Promise.resolve().then(fn).catch(fail).finally(() => {
      button?.removeAttribute('aria-busy');
      if (button) button.disabled = false;
    });
  };
  const memberLabel = member => {
    if (!member) return null;
    const name = member.name?.trim();
    if (member.coordinator) return name && name.toLowerCase() !== 'chief' ? `${name} (chief)` : 'Chief';
    return name || `/${member.role}`;
  };
  const nameOf = role => memberLabel(roster.find(member => member.role === role)) || `/${role}`;
  const coordinatorName = () => memberLabel(roster.find(member => member.coordinator)) || 'Chief';
  const stripRolePrefix = (value, role) => (role && value.startsWith(`${role}: `) ? value.slice(role.length + 2) : value);

  const KIND_TITLES = { secret: 'Key needed', browser_login: 'Sign in', mcp: 'Allow tools', skill: 'Allow skill' };
  const KIND_NEEDS = { secret: 'needs key', browser_login: 'needs sign-in', mcp: 'needs approval', skill: 'needs approval' };

  const resolveAccess = async (requestId, decision, extra = {}) => {
    await api(`/api/assistant-teams/${encodeURIComponent(teamId)}/access-requests/${encodeURIComponent(requestId)}/resolve`, {
      method: 'POST',
      body: { decision, ...extra },
    });
    lastAccessSignature = '';
    await refresh();
    onProposalDecided?.();
  };

  function accessRequestCard(req) {
    const item = makeNode('article', 'team-record team-proposal-card team-access-card');
    item.dataset.state = req.state;
    item.dataset.testid = `team-access-card-${req.id}`;
    const left = access.length > 1 ? ` · ${access.length} left` : '';
    const head = makeNode('div', 'team-row-head');
    head.append(makeNode('strong', '', `${KIND_TITLES[req.kind] || req.kind}: ${req.label}`), makeNode('span', 'team-muted', `for ${nameOf(req.targetRole)}${left}`));
    item.append(head, makeNode('p', '', req.why));
    // The request shows wherever the chat is open; secrets, sign-ins and connections are added on the team's own machine.
    if (!isLocal) {
      item.append(makeNode('p', 'team-muted', `Answer this on ${hostName}, where the team keeps its secrets and sign-ins.`));
      return item;
    }
    item.append(makeNode('p', 'team-muted', 'What you type here never goes into the chat. Change or remove it later under Members.'));

    const actions = makeNode('div', 'team-row-actions');
    if (req.kind === 'secret') {
      const fields = makeNode('div', 'team-access-fields');
      const inputs = (req.variableNames ?? []).map(varName => {
        const labelEl = makeNode('label', 'team-field');
        const inputEl = document.createElement('input');
        inputEl.type = 'password';
        inputEl.autocomplete = 'off';
        inputEl.placeholder = `Paste ${varName} (stored securely, never sent to chat)`;
        inputEl.dataset.varName = varName;
        labelEl.append(makeNode('span', '', varName), inputEl);
        fields.append(labelEl);
        return { varName, inputEl };
      });
      item.append(fields);
      const saveBtn = makeButton('Save & Grant Access', `team-access-grant-${req.id}`, run(async () => {
        const variables = inputs.map(({ varName, inputEl }) => ({ name: varName, value: inputEl.value.trim() })).filter(v => v.value);
        if (variables.length !== inputs.length) throw new Error('Fill in every requested secret field before saving.');
        saveBtn.disabled = true;
        try {
          const created = await api(`/api/assistant-teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(req.targetRole)}/secrets`, {
            method: 'POST',
            body: { label: req.label, variables },
          });
          await resolveAccess(req.id, 'granted', { resourceId: created.secret?.id });
          recentlyGrantedNote = `Access granted for /${req.targetRole}: ${req.label}`;
          toast(`Saved & attached "${req.label}" to /${req.targetRole}`);
        } finally { saveBtn.disabled = false; }
      }));
      saveBtn.className = 'primary compact';
      actions.append(saveBtn);
    } else if (req.kind === 'browser_login') {
      if (req.url) item.append(makeNode('p', 'team-muted', `Sign-in URL: ${req.url}`));
      const signBtn = makeButton('Sign in live →', `team-access-grant-${req.id}`, run(async () => {
        signBtn.disabled = true;
        try {
          const created = await api(`/api/assistant-teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(req.targetRole)}/logins`, {
            method: 'POST',
            quietStatuses: [409],
            body: { label: req.label, url: req.url },
          });
          openInlineBrowserLogin(created.session, {
            teamId,
            profileId: created.login.profileId,
            role: req.targetRole,
            label: req.label,
            hostName,
            onSignedIn: async () => {
              await resolveAccess(req.id, 'granted', { resourceId: created.login.profileId });
              recentlyGrantedNote = `Browser login granted for /${req.targetRole}: ${req.label}`;
              toast(`Persistent login "${req.label}" saved for /${req.targetRole}`);
            },
          });
        } catch (err) {
          // A name another saved login has is the person's to settle: a warning, not a reported error.
          if (err.status !== 409) throw err;
          toast(err.cause.message, 8000, 'warning');
        } finally { signBtn.disabled = false; }
      }));
      signBtn.className = 'primary compact';
      const existingBtn = makeButton('Attach existing…', `team-access-existing-${req.id}`, () => {
        openMemberConnectionsModal(teamId, req.targetRole, { initialTab: 'logins', onSaved: () => void resolveAccess(req.id, 'granted') });
      });
      existingBtn.className = 'ghost compact';
      actions.append(signBtn, existingBtn);
    } else if (req.kind === 'mcp') {
      item.append(makeNode('p', 'team-muted', `MCP server: ${req.mcpServer}`));
      const approveBtn = makeButton(`Approve & Attach ${req.mcpServer}`, `team-access-grant-${req.id}`, run(async () => {
        await resolveAccess(req.id, 'granted', { resourceId: req.mcpServer });
        recentlyGrantedNote = `MCP access granted for /${req.targetRole}: ${req.mcpServer}`;
        toast(`Attached MCP "${req.mcpServer}" to /${req.targetRole}`);
      }));
      approveBtn.className = 'primary compact';
      actions.append(approveBtn);
    } else {
      if (req.skillName) item.append(makeNode('p', 'team-muted', `Skill: ${req.skillName}`));
      const approveBtn = makeButton(req.skillName ? `Enable ${req.skillName}` : 'Configure Skills…', `team-access-grant-${req.id}`, run(async () => {
        if (req.skillName) {
          await resolveAccess(req.id, 'granted', { resourceId: req.skillName });
          recentlyGrantedNote = `Skill enabled for /${req.targetRole}: ${req.skillName}`;
          toast(`Enabled skill "${req.skillName}" for /${req.targetRole}`);
        } else {
          openMemberConnectionsModal(teamId, req.targetRole, { initialTab: 'skills', onSaved: () => void resolveAccess(req.id, 'granted') });
        }
      }));
      approveBtn.className = 'primary compact';
      actions.append(approveBtn);
    }

    const declineBtn = makeButton('Decline', `team-access-decline-${req.id}`, run(async () => {
      await resolveAccess(req.id, 'declined');
      toast(`Declined access request for /${req.targetRole}`);
    }));
    declineBtn.className = 'ghost compact';
    actions.append(declineBtn);
    item.append(actions);
    return item;
  }

  const decideProposal = (proposalId, decision) => run(async () => {
    await api(`/api/team-hub/${encodeURIComponent(teamId)}/proposals/${encodeURIComponent(proposalId)}/decide`, { method: 'POST', body: { decision } });
    await refresh();
    onProposalDecided?.();
  });

  function proposalRow(proposal) {
    const item = makeNode('article', 'team-record team-proposal-card'); item.dataset.state = proposal.state;
    const creates = proposal.changes.some(change => change.kind === 'create_member');
    item.append(makeNode('h3', '', creates ? 'Here is the team I suggest' : proposal.summary), makeNode('p', 'team-muted', proposal.rationale));
    const changesList = makeNode('ul', 'team-proposal-changes');
    proposal.previews.forEach((preview, index) => {
      const change = proposal.changes[index];
      const details = makeNode('details', 'team-proposal-change-row');
      details.append(makeNode('summary', '', change.kind === 'create_member' ? change.name : preview.headline), makeNode('p', 'team-muted', preview.headline), makeNode('pre', 'team-memory-read', preview.detail));
      const li = makeNode('li', ''); li.append(details);
      changesList.append(li);
    });
    const approve = makeButton(creates ? 'Create this team' : 'Apply changes', `team-proposal-approve-${proposal.id}`, decideProposal(proposal.id, 'approve'));
    approve.className = 'primary compact';
    const change = makeButton('Change something', `team-proposal-change-${proposal.id}`, () => text.focus());
    change.className = 'ghost compact';
    const reject = makeButton('Reject', `team-proposal-reject-${proposal.id}`, decideProposal(proposal.id, 'reject'));
    reject.className = 'ghost compact';
    const actions = makeNode('div', 'team-row-actions');
    actions.append(approve, change, reject);
    item.append(changesList, actions);
    return item;
  }

  const decideAutomation = (requestId, decision) => run(async () => {
    await api(`/api/team-hub/${encodeURIComponent(teamId)}/automations/requests/${encodeURIComponent(requestId)}/decide`, { method: 'POST', body: { decision } });
    await refresh();
  });

  function automationCard(entry, isRequest) {
    const item = makeNode('article', 'team-record team-proposal-card');
    const head = makeNode('div', 'team-row-head');
    const label = isRequest
      ? `/${entry.requestedByRole} requests ${entry.trigger}: ${entry.name}`
      : `${entry.trigger === 'schedule' ? 'Schedule' : 'Webhook'}: ${entry.name}`;
    const stateLabel = isRequest ? entry.state.replaceAll('_', ' ') : (entry.enabled ? 'active' : 'paused');
    head.append(makeNode('strong', '', label), makeNode('span', `team-pill state-${isRequest ? entry.state : (entry.enabled ? 'done' : 'stopped')}`, stateLabel));
    item.append(head);
    const meta = [entry.targetRole ? `/${entry.targetRole}` : null, entry.scheduleSummary || (entry.trigger === 'webhook' ? 'Webhook trigger' : null)].filter(Boolean).join(' · ');
    if (meta) item.append(makeNode('p', 'team-muted', meta));
    if (isRequest && entry.rationale) item.append(makeNode('p', 'team-muted', entry.rationale));
    if (isRequest && entry.state === 'pending_chief') {
      const actions = makeNode('div', 'team-row-actions');
      const approve = makeButton('Approve', `team-auto-approve-${entry.id}`, decideAutomation(entry.id, 'approve'));
      approve.className = 'primary compact';
      const reject = makeButton('Reject', `team-auto-reject-${entry.id}`, decideAutomation(entry.id, 'reject'));
      reject.className = 'ghost compact';
      actions.append(approve, reject);
      item.append(actions);
    }
    return item;
  }

  /** One card at a time: the one picked in the side panel, else the oldest still waiting. */
  function renderAccess() {
    const current = access.find(req => req.id === chosenAccess) ?? access[0];
    const signature = `${current?.id ?? ''}|${access.length}|${recentlyGrantedNote || ''}`;
    if (signature === lastAccessSignature || accessList.contains(document.activeElement)) return false;
    lastAccessSignature = signature;
    const nodes = current ? [accessRequestCard(current)] : [];
    if (!current && recentlyGrantedNote) {
      const doneBanner = makeNode('div', 'team-record team-access-done');
      const noteText = recentlyGrantedNote;
      doneBanner.append(makeNode('span', '', `${noteText}.`));
      const resumeBtn = makeButton('Tell Chief to continue →', 'team-access-resume', run(async () => {
        recentlyGrantedNote = null;
        lastAccessSignature = '';
        await api(`/api/team-hub/${encodeURIComponent(teamId)}/assign`, { method: 'POST', body: { role: null, message: `${noteText}. Please verify access and continue.` } });
        await refresh();
      }));
      resumeBtn.className = 'primary compact';
      doneBanner.append(resumeBtn);
      nodes.push(doneBanner);
    }
    accessList.replaceChildren(...nodes);
    return true;
  }

  function setupStatus() {
    if (proposals.length) return 'Waiting for your approval';
    const waiting = access.filter(req => req.state === 'pending').length;
    if (waiting) return `${waiting} connection${waiting === 1 ? '' : 's'} left`;
    return roster.length > 1 ? 'Ready' : 'Setting up';
  }

  function connectionLine(req) {
    const button = makeButton(`${req.label} · ${KIND_NEEDS[req.kind]}`, `team-side-connect-${req.id}`, () => {
      chosenAccess = req.id;
      if (!window.matchMedia('(min-width: 1101px)').matches) side.open = false;
      document.activeElement.blur();
      renderAccess();
      accessList.scrollIntoView({ block: 'end' });
    });
    button.className = 'team-side-need';
    return button;
  }

  /** A titled group of the side panel; a group with nothing in it is left out. */
  function sideSection(title, rows) {
    if (!rows.length) return [];
    const section = makeNode('section', 'team-side-section');
    section.append(makeNode('h4', 'team-side-heading', title), ...rows);
    return [section];
  }

  /** A member with one line for its connected accounts (each named on hover) and a button for each one still missing. */
  function sideMember(title, subtitle, connections = []) {
    const item = makeNode('div', 'team-side-member');
    const head = makeNode('div', 'team-side-member-head');
    head.append(makeNode('strong', '', title), makeNode('small', 'team-muted', subtitle));
    item.append(head);
    const granted = connections.filter(req => req.state === 'granted');
    if (granted.length) {
      const ok = makeNode('span', 'team-side-ok', `✓ ${granted.length === 1 ? granted[0].label : `${granted.length} connections`}`);
      ok.title = granted.map(req => req.label).join('\n');
      item.append(ok);
    }
    item.append(...connections.filter(req => req.state !== 'granted').map(connectionLine));
    return item;
  }

  const conversationTitle = title => {
    if (title === SETUP_OPENER) return 'Team setup';
    const match = roster.find(member => title.startsWith(`${member.role}: `));
    return clip(match ? title.slice(match.role.length + 2) : title, 60);
  };
  function conversations() {
    const found = new Map();
    for (const view of [...lastRequests].reverse()) if (view.subject) found.set(view.subject.id, { id: view.subject.id, title: conversationTitle(view.subject.title), state: view.state, at: view.createdAt });
    return [...found.values()];
  }

  function focusOn(id) {
    focus = id;
    threadSignature = ''; sideSignature = '';
    const chosen = conversations().find(item => item.id === id);
    replyTo.replaceChildren(...(chosen ? [makeNode('span', '', `In: ${chosen.title}`), makeButton('Show all', 'team-reply-all', () => focusOn(null))] : []));
    replyTo.hidden = !chosen;
    text.placeholder = chosen ? `Reply in “${chosen.title}”…` : chat.defaultChat ? 'Message the team and its Telegram group…' : 'Message your team…';
    refresh().catch(fail);
  }

  function conversationList() {
    const items = conversations();
    if (items.length < 2) return [];
    const pick = (label, id, testid) => {
      const button = makeButton(label, testid, () => focusOn(id));
      button.className = `team-side-conversation${focus === id ? ' is-on' : ''}`;
      return button;
    };
    return [pick('All', null, 'team-conversation-all'), ...items.map(item => pick(`${item.title}${['running', 'queued'].includes(item.state) ? ' · working' : item.state === 'needs_you' ? ' · needs you' : ''}`, item.id, `team-conversation-${item.id}`))];
  }

  const threadState = item => (['running', 'queued'].includes(item.state) ? 'Working on it' : item.state === 'needs_you' ? 'Needs you' : `Last message ${ago(item.at)}`);

  function renderThreads() {
    const items = conversations().sort((left, right) => right.at.localeCompare(left.at));
    const signature = JSON.stringify([items, focus]);
    if (signature === threadsSignature) return;
    threadsSignature = signature;
    const row = (title, hint, id, testid) => {
      const button = makeButton('', testid, () => { focusOn(id); onThreadChosen?.(); }, `team-thread-row${focus === id ? ' is-on' : ''}`);
      button.append(makeNode('strong', '', title), makeNode('small', '', hint));
      return button;
    };
    threads.replaceChildren(makeNode('h2', 'team-phone-heading', 'Threads'),
      row('All conversations', 'Everything said to the team; it files each new message', null, 'team-thread-all'),
      ...items.map(item => row(item.title, threadState(item), item.id, `team-thread-${item.id}`)),
      ...(items.length ? [] : [makeNode('p', 'team-muted team-threads-empty', 'No threads yet. Say something in Chat and the team starts one.')]));
  }

  function renderSide(allAccess) {
    const proposed = proposals.flatMap(proposal => proposal.changes);
    const name = teamName() || proposed.find(change => change.kind === 'rename_team')?.name;
    const signature = JSON.stringify([name, roster, subteams, proposals.map(p => p.id), allAccess.map(r => [r.id, r.state]), automations, conversations(), focus]);
    if (signature === sideSignature) return;
    sideSignature = signature;
    sideSummary.replaceChildren(makeNode('span', '', name || 'Your team'), makeNode('small', 'team-muted', setupStatus()));
    sideBody.replaceChildren(
      ...sideSection('Conversations', conversationList()),
      ...sideSection('Members', [
        ...roster.map(member => sideMember(member.name || `/${member.role}`, member.coordinator ? 'Coordinates the team' : `/${member.role}`,
          allAccess.filter(req => req.targetRole === member.role && req.state !== 'declined'))),
        ...subteams.map(sub => sideMember(sub.chief?.name?.trim() || (sub.chief?.role ? `/${sub.chief.role}` : 'Chief'), `Chief of ${sub.name}`)),
        ...proposed.filter(change => change.kind === 'create_member').map(change => sideMember(change.name, 'proposed')),
      ]),
      ...sideSection('Automations', automations.map(entry => sideMember(entry.name, `${entry.trigger === 'schedule' ? 'Schedule' : 'Webhook'} · ${entry.enabled ? 'active' : 'paused'}`))),
    );
  }

  /**
   * A member's browser that stopped at a sign-in, a code or a challenge it must not answer itself. The card for it
   * belongs to the member's own conversation, which nobody watches, so it is shown here, in the team's chat.
   */
  function renderSignIns(sessions) {
    const roles = new Map(lastRequests.flatMap(view => view.assignments.filter(part => part.conversationId).map(part => [part.conversationId, part.role])));
    const pending = sessions.filter(row => row.state === 'running' && row.loginRequest && row.id && row.nodeId && roles.has(row.conversationId));
    const key = JSON.stringify(pending.map(row => [row.id, row.loginRequest.id]));
    if (key === signInKey) return false;
    signInKey = key;
    signInViewer?.dispose(); signInViewer = null;
    signInList.replaceChildren(...pending.map(row => signInCard(row, roles.get(row.conversationId))));
    return true;
  }

  function signInCard(row, role) {
    const item = makeNode('article', 'team-record team-proposal-card team-signin-card');
    item.dataset.testid = `team-signin-${row.id}`;
    item.append(makeNode('strong', '', `${nameOf(role)} needs you to sign in`),
      makeNode('p', 'team-muted', row.loginRequest.label || `Sign in to ${row.loginRequest.expectedOrigin}`),
      makeNode('p', 'team-muted', 'Type the code or password into the page below. It goes straight to the browser, not into the chat.'));
    const live = makeNode('div', 'team-signin-live browser-login-inline browser-login-mfa-message');
    const open = makeButton('Open the sign-in', `team-signin-open-${row.id}`, () => {
      signInViewer?.dispose();
      open.hidden = true;
      signInViewer = createBrowserViewer(live, {
        api: request, identity: { projectId: row.projectId, engine: row.engine, conversationId: row.conversationId, appNodeId: row.appNodeId },
        sessionId: row.id, nodeId: row.nodeId, confirm: confirmAction, loginMode: true,
        onClose: () => { signInViewer?.dispose(); signInViewer = null; live.replaceChildren(); open.hidden = false; },
        isCurrent: () => isCurrent() && live.isConnected,
      });
    });
    open.className = 'primary compact';
    item.append(open, live);
    return item;
  }

  /** A message waiting in "Sending…" steps aside as soon as the real one is in the conversation, so it is never shown twice. */
  function dropDelivered() {
    const knownRequests = new Set(lastRequests.map(view => view.id));
    const knownMessages = new Set([
      ...chat.messages.map(entry => entry.id),
      ...Object.values(chat.authors).map(author => author?.messageId).filter(Boolean),
    ]);
    for (const item of [...sending.children]) {
      const matched = (item.dataset.requestId && knownRequests.has(item.dataset.requestId))
        || (item.dataset.messageId && knownMessages.has(item.dataset.messageId));
      if (matched) item.remove();
    }
    sending.hidden = !sending.childElementCount;
  }

  const getReadAt = () => { try { return localStorage.getItem(TEAM_READ_KEY + teamId); } catch { return null; } };
  let readAt = getReadAt();
  let newestAt = null;
  let replyTarget = null;
  const unreadBar = makeNode('div', 'team-unread-bar');
  unreadBar.dataset.testid = 'team-unread-bar';
  unreadBar.hidden = true;
  const unreadLabel = makeNode('span', 'team-unread-count');
  const markReadBtn = makeButton('Mark all as read', 'team-mark-read', () => markAllRead());
  markReadBtn.className = 'ghost compact';
  unreadBar.append(unreadLabel, markReadBtn);
  const replyQuote = makeNode('div', 'team-reply-quote');
  replyQuote.dataset.testid = 'team-reply-quote';
  replyQuote.hidden = true;
  function setReplyTarget(next) {
    replyTarget = next;
    if (!next) { replyQuote.hidden = true; replyQuote.replaceChildren(); return; }
    const cancel = makeButton('Cancel', 'team-reply-cancel', () => setReplyTarget(null));
    cancel.className = 'team-turn-link';
    replyQuote.replaceChildren(makeNode('span', 'team-reply-quote-text', `Replying to ${next.author}: ${clip(next.excerpt, 100)}`), cancel);
    replyQuote.hidden = false;
    text.focus();
  }
  function markAllRead(at = newestAt || new Date().toISOString()) {
    readAt = at;
    try { localStorage.setItem(TEAM_READ_KEY + teamId, at); } catch { /* ignore private mode */ }
    window.dispatchEvent(new CustomEvent('team-read-updated', { detail: { teamId, readAt: at } }));
    renderThread();
  }
  function renderThread() {
    dropDelivered();
    const shown = lastRequests.filter(view => !focus || view.subject?.id === focus).slice(0, 30).reverse();
    // The group's other messages belong to no conversation: they show with everything, not in one thread.
    const oldest = lastRequests.length > 30 ? shown[0]?.createdAt : null;
    const said = focus ? [] : chat.messages.filter(entry => !oldest || entry.createdAt >= oldest);
    const signature = JSON.stringify([shown, said, chat.authors, roster, focus, conversations().length, readAt]);
    if (signature === threadSignature) return false;
    threadSignature = signature;
    const empty = makeNode('p', 'team-muted team-thread-empty');
    if (roster.length > 1) empty.textContent = 'Say what you want the team to do.';
    else empty.append(makeNode('span', 'team-spinner'), `${coordinatorName()} is joining…`);
    list.replaceChildren(...(shown.length || said.length ? timeline(shown, said) : [empty]));
    return true;
  }

  const refresh = async () => {
    if (!isCurrent()) { stop(); return; }
    // A 404 may mean the team is gone, and another machine's 503 that it is away: said once in place rather than toasted on every poll.
    const quiet = { quietStatuses: isLocal ? [404] : [404, 503], signal: AbortSignal.timeout(TEAM_READ_TIMEOUT_MS) };
    const read = path => api(`/api/team-hub/${encodeURIComponent(teamId)}/${path}`, quiet);
    // All four are asked at once, but the conversation is drawn as soon as its own read answers: through a slow link
    // the side lists were the wait (2026-12-12, a Contigos relay page at 30–120 KB/s). A side list that does not answer keeps what it showed.
    const side = Promise.all(['proposals', 'automations', 'access-requests'].map(path => read(path).catch(() => null)));
    let answered;
    try {
      answered = await read('requests');
    } catch (error) {
      if (error.status === 404 && (!isCurrent() || await noticeIfGone())) return;
      if (isLocal || ![404, 503].includes(error.status)) throw error;
      away.hidden = false;
      return;
    }
    away.hidden = true;
    const { requests, chat: around } = answered;
    if (!isCurrent()) return;
    lastRequests = requests ?? [];
    const shared = Boolean(around?.defaultChat) !== Boolean(chat.defaultChat);
    chat = around ?? { defaultChat: null, messages: [], authors: {} };
    if (shared) setMembers(roster);
    onRequestsUpdated?.(lastRequests);
    const atBottom = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
    const wasAtBottom = atBottom();
    const messagesChanged = renderThread();
    for (const node of list.querySelectorAll('[data-since]')) node.textContent = duration(node.dataset.since);
    if (wasAtBottom && messagesChanged) thread.scrollTop = thread.scrollHeight;
    const [proposalsRes, automationsRes, accessRes] = await side;
    if (!isCurrent()) return;
    const stillAtBottom = atBottom();
    if (accessRes) {
      allAccess = [...(accessRes.requests ?? [])].reverse();
      access = allAccess.filter(r => r.state === 'pending');
    }
    let proposalsChanged = false;
    if (proposalsRes) {
      const pending = (proposalsRes.proposals ?? []).filter(p => p.state === 'pending');
      proposalsChanged = pending.map(p => p.id).join() !== proposals.map(p => p.id).join();
      proposals = pending;
    }
    if (automationsRes) automations = automationsRes.automations ?? [];
    if (proposalsChanged) proposalsList.replaceChildren(...proposals.map(proposalRow));
    const accessChanged = renderAccess();
    // Asking every browser machine is not free: only while the team has work under way.
    const working = isLocal && lastRequests.some(view => ['running', 'queued', 'needs_you'].includes(view.state));
    const signInsChanged = renderSignIns(working ? (await api('/api/browser/sessions', quiet).catch(() => ({ sessions: [] }))).sessions ?? [] : []);
    if (!isCurrent()) return;
    if (automationsRes) automationsList.replaceChildren(...(automationsRes.requests ?? []).filter(r => r.state === 'pending_chief').map(r => automationCard(r, true)));
    renderSide(allAccess);
    renderThreads();
    if (stillAtBottom && (proposalsChanged || accessChanged || signInsChanged)) thread.scrollTop = thread.scrollHeight;
  };

  const act = (verb, shortId) => run(async () => { await api(`/api/team-hub/${encodeURIComponent(teamId)}/${verb}`, { method: 'POST', body: { ref: shortId } }); await refresh(); });

  function bubble(who, className) {
    const box = makeNode('div', `team-msg ${className}`);
    if (who) box.append(makeNode('div', 'team-msg-who', who));
    return box;
  }

  /** A message with the face of who said it beside it: the person's on the right, a member's on the left. */
  function withAvatar(box, name, mine) {
    const row = makeNode('div', `team-msg-row${mine ? ' is-me' : ''}`);
    row.append(avatar(name), box);
    return row;
  }

  function turnActions(view, publisher) {
    const bar = makeNode('div', 'team-turn-actions');
    const awaitingApproval = view.assignments.some(part => part.reason === 'awaiting_proposal_approval');
    const add = (label, testid, handler) => {
      const button = makeButton(label, testid, handler);
      button.className = 'team-turn-link';
      bar.append(button);
    };
    // The same action ends every open request; only work that is still going can be "stopped".
    const end = { running: 'Stop', queued: 'Stop', needs_you: 'Cancel', stopped: 'Dismiss' }[view.state];
    if (!awaitingApproval && end) add(end, `team-work-cancel-${view.shortId}`, act('cancel', view.shortId));
    const filing = view.assignments.some(part => ['routing', 'subject_clarification'].includes(part.reason));
    if (!awaitingApproval && !filing && ['stopped', 'needs_you', 'cancelled'].includes(view.state)) add('Run again', `team-work-retry-${view.shortId}`, act('retry', view.shortId));
    if (isLocal && publisher?.id) add('Details', `team-inspect-${publisher.id}`, () => void openExecutionDetailModal(teamId, publisher.id, { openConversation }));
    return bar;
  }

  /** What the model provider said, and when the turn is tried again if it will be. */
  function failureText(part) {
    // Providers often wrap their sentence in JSON; show the sentence.
    const sentence = part.error.match(/"message":\s*"([^"]+)"/)?.[1] ?? part.error;
    const said = `${nameOf(part.role)} couldn't answer: ${clip(sentence, 200)}`;
    if (!part.retryAt) return said;
    const at = new Date(part.retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return `${said} Trying again by itself at ${at} (retry ${part.retries}).`;
  }

  /** Who was asked, how it stands, and since when, so slow work can be told from stuck work. */
  function delegatedLine(view, part) {
    const line = makeNode('p', 'team-muted team-turn-delegated', `Asked ${nameOf(part.role)} · ${part.state.replaceAll('_', ' ')}`);
    if (part.state === 'running' && part.startedAt) line.append(' · since ', timeNode(part.startedAt), ' · ', elapsedNode(part.startedAt));
    else if (part.state === 'queued' && memberBusy(view, part.role)) line.append(' · waiting for its earlier task');
    else if (part.state !== 'queued' && part.startedAt && part.finishedAt) line.append(' · ', timeNode(part.finishedAt), ` · took ${duration(part.startedAt, part.finishedAt)}`);
    return line;
  }

  /** A member runs one task per conversation, and three at once (MEMBER_TURN_LIMIT on the server). */
  const memberBusy = (view, role) => {
    const running = lastRequests.flatMap(other => other.assignments.filter(part => part.role === role && part.state === 'running').map(() => other.subject?.id));
    return running.length >= 3 || running.includes(view.subject?.id);
  };

  /** Asked when the team could not tell which conversation a message is for. */
  function whichConversation(part) {
    const card = makeNode('div', 'team-record team-proposal-card team-which');
    card.dataset.testid = `team-which-${part.id}`;
    card.append(makeNode('strong', '', 'Which conversation is this for?'));
    const actions = makeNode('div', 'team-row-actions');
    // One answer at a time: a second press while the first is being filed would be refused.
    const choose = route => run(async () => {
      for (const button of actions.children) button.disabled = true;
      try {
        await api(`/api/team-hub/${encodeURIComponent(teamId)}/route`, { method: 'POST', body: { assignmentId: part.id, route } });
        await refresh();
      } finally {
        for (const button of actions.children) button.disabled = false;
      }
    });
    for (const item of conversations()) {
      const button = makeButton(item.title, `team-which-${part.id}-${item.id}`, choose({ kind: 'continue', subjectId: item.id }));
      button.className = 'ghost compact';
      actions.append(button);
    }
    const fresh = makeButton('New conversation', `team-which-${part.id}-new`, choose({ kind: 'new' }));
    fresh.className = 'primary compact';
    actions.append(fresh);
    card.append(actions);
    return card;
  }

  /** Requests where they were asked and answers where they arrived: a long answer lands at the bottom, not above later messages. */
  function timeline(views, said = []) {
    const entries = views.flatMap(view => {
      const { asked, answer } = turn(view);
      const author = chat.authors[view.id] ?? { name: null, mine: true };
      return [
        { at: view.createdAt, node: asked, key: `${view.id}:asked`, incoming: !author.mine && view.text !== SETUP_OPENER },
        ...(answer ? [{ ...answer, key: `${view.id}:answer`, incoming: true }] : []),
      ];
    });
    for (const entry of said) entries.push({ at: entry.createdAt, node: groupMessage(entry), key: `said:${entry.id}`, incoming: !entry.mine });
    if (seenEntries) for (const entry of entries) if (!seenEntries.has(entry.key)) entry.node.classList.add('team-enter');
    seenEntries = new Set([...(seenEntries ?? []), ...entries.map(entry => entry.key)]);
    entries.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
    newestAt = entries.length ? entries[entries.length - 1].at : newestAt;
    let unreadCount = 0;
    let firstUnreadIndex = -1;
    entries.forEach((entry, index) => {
      const unread = entry.incoming && (!readAt || entry.at > readAt);
      entry.node.classList.toggle('is-unread', unread);
      if (unread) {
        unreadCount++;
        if (firstUnreadIndex === -1) firstUnreadIndex = index;
      }
    });
    unreadLabel.textContent = `${unreadCount} unread`;
    unreadBar.hidden = unreadCount === 0;
    const nodes = entries.map(entry => entry.node);
    if (firstUnreadIndex > 0) {
      const divider = makeNode('div', 'team-unread-divider');
      divider.dataset.testid = 'team-unread-divider';
      divider.append(makeNode('span', '', 'Unread'));
      nodes.splice(firstUnreadIndex, 0, divider);
    }
    return nodes;
  }

  /** Something said in the default group that is not a request: a person talking, or a note the team posted. */
  function groupMessage(entry) {
    const item = makeNode('article', 'team-turn team-group-said'); item.dataset.testid = 'team-group-message';
    const who = entry.role ? nameOf(entry.role) : entry.mine ? (state.username || 'You') : entry.author;
    const bodyText = entry.role ? stripRolePrefix(entry.text, entry.role) : entry.text;
    const box = bubble(entry.mine ? null : who, entry.mine ? 'team-msg-me' : entry.role ? 'team-msg-reply' : 'team-msg-other');
    if (entry.role) { const body = makeNode('div', 'markdown'); renderMarkdown(body, bodyText); box.append(body); }
    else box.append(makeNode('div', '', bodyText));
    const replyBtn = makeButton('Reply', 'team-msg-reply', () => setReplyTarget({ author: who, excerpt: bodyText.replace(/\s+/g, ' ').trim(), subjectId: null }));
    replyBtn.className = 'team-turn-link';
    const actions = makeNode('div', 'team-turn-actions');
    actions.append(replyBtn);
    item.append(withAvatar(box, who, entry.mine), timeNode(entry.createdAt, `team-muted team-msg-time${entry.mine ? ' team-msg-time-me' : ''}`), actions);
    return item;
  }

  /** The player of a spoken request's answer, read aloud on the team's machine. */
  function spokenAnswer(view) {
    if (!players.has(view.id)) players.set(view.id, voiceReply(`/api/assistant-teams/${encodeURIComponent(teamId)}/requests/${view.id}/voice`, spokenHere.delete(view.id)));
    return players.get(view.id);
  }

  /** One request and what came of it: what was asked and who was asked, and the answer as its own entry at the time it came. */
  function turn(view) {
    const item = makeNode('article', 'team-turn'); item.dataset.state = view.state; item.title = `#${view.shortId} · ${ago(view.createdAt)}`;
    if (view.text !== SETUP_OPENER) {
      // Someone else's request, from the group or another person in the app, is on the left with their name.
      const author = chat.authors[view.id] ?? { name: null, mine: true };
      const mine = bubble(author.mine ? null : author.name || 'Someone', author.mine ? 'team-msg-me' : 'team-msg-other');
      mine.append(makeNode('div', '', view.text));
      if (view.voice) {
        const mark = makeNode('span', 'team-voice-mark', 'Voice message');
        mark.dataset.testid = 'team-voice-mark';
        mine.prepend(mark);
      }
      item.append(withAvatar(mine, author.mine ? state.username || 'You' : author.name || '?', author.mine), timeNode(view.createdAt, `team-muted team-msg-time${author.mine ? ' team-msg-time-me' : ''}`));
    }
    const publisher = view.assignments.find(part => !part.delegated && part.result) ?? view.assignments.find(part => !part.delegated);
    const who = publisher ? nameOf(publisher.role) : coordinatorName();
    if (!focus && view.subject && conversations().length > 1) {
      const chip = makeButton(conversationTitle(view.subject.title), `team-turn-conversation-${view.shortId}`, () => focusOn(view.subject.id));
      chip.className = 'team-turn-conversation';
      item.append(chip);
    }
    if (publisher?.reason === 'routing') {
      const finding = makeNode('p', 'team-muted team-thinking');
      finding.append(makeNode('span', 'team-spinner'), 'Finding the right conversation…');
      item.append(finding, turnActions(view, null));
      return { asked: item, answer: null };
    }
    if (publisher?.reason === 'subject_clarification') {
      item.append(whichConversation(publisher), turnActions(view, null));
      return { asked: item, answer: null };
    }
    for (const part of view.assignments.filter(entry => entry.delegated)) item.append(delegatedLine(view, part));
    // A finished answer is its own entry at the time it came; whatever follows it (a stop, a retry) goes with it.
    let end = item, answer = null;
    if (publisher?.result) {
      end = makeNode('article', 'team-turn team-turn-answer'); end.dataset.state = view.state; end.title = item.title;
      if (view.text !== SETUP_OPENER) end.append(makeNode('p', 'team-muted team-turn-answers', `Answer to: ${view.text.length > 90 ? `${view.text.slice(0, 90)}…` : view.text}`));
      const reply = bubble(who, 'team-msg-reply');
      reply.firstChild.append(' · ', timeNode(publisher.finishedAt, 'team-msg-time'));
      const body = makeNode('div', 'markdown');
      renderMarkdown(body, publisher.result);
      reply.append(body);
      if (view.voice && isLocal) reply.append(spokenAnswer(view));
      end.append(withAvatar(reply, who, false));
      answer = { at: publisher.finishedAt, node: end };
    }
    const failed = view.assignments.find(entry => entry.error);
    if (failed) end.append(makeNode('p', 'team-turn-error', failureText(failed)));
    if (['running', 'queued'].includes(view.state) && !failed?.retryAt) {
      const thinking = makeNode('p', 'team-muted team-thinking');
      thinking.append(makeNode('span', 'team-spinner'), `${who} is thinking… `, elapsedNode(view.createdAt));
      end.append(thinking);
    }
    const why = view.assignments.find(entry => entry.reason && REASONS[entry.reason])?.reason;
    // A stop says why it stopped, under the error that ended it; a turn that will be tried again says only when.
    if (!failed?.retryAt && ['stopped', 'needs_you'].includes(view.state) && why && why !== 'awaiting_proposal_approval') end.append(makeNode('p', 'team-muted', `${who}: ${REASONS[why]}`));
    if (view.state === 'cancelled') end.append(makeNode('p', 'team-muted', 'Cancelled'));
    const actions = turnActions(view, publisher);
    if (publisher?.result) {
      const replyBtn = makeButton('Reply', 'team-msg-reply', () => setReplyTarget({ author: who, excerpt: publisher.result.replace(/\s+/g, ' ').trim(), subjectId: view.subject?.id ?? null }));
      replyBtn.className = 'team-turn-link';
      actions.prepend(replyBtn);
    }
    end.append(actions);
    return { asked: item, answer };
  }

  function setMembers(next) {
    roster = next;
    text.placeholder = focus ? text.placeholder : chat.defaultChat ? 'Message the team and its Telegram group…' : 'Message your team…';
  }
  function setSubteams(next) {
    subteams = next ?? [];
    sideSignature = '';
  }

  /**
   * Shows the message at once and empties the box, so a slow machine never looks like a lost message and the
   * next one can be typed straight away. The text goes back into the box if it could not be sent.
   */
  function showPending(message, waiting) {
    const pending = makeNode('div', 'team-turn team-enter');
    const wait = makeNode('p', 'team-muted team-thinking');
    wait.append(makeNode('span', 'team-spinner'), waiting);
    pending.append(withAvatar(makeNode('div', 'team-msg team-msg-me', message), state.username || 'You', true), wait);
    sending.append(pending);
    sending.hidden = false;
    thread.scrollTop = thread.scrollHeight;
    return pending;
  }

  async function send() {
    const typed = text.value.trim(), attached = files.chosen();
    if (!typed && !attached.length) throw new Error('Write what the team should do.');
    // A file sent on its own still needs words for the team: they name the file.
    const message = typed || `See the attached ${attached.length > 1 ? 'files' : 'file'}.`;
    // "@qa …" addresses that member; otherwise the Chief (or the group's reply setting) handles it.
    const mention = leadingMention(message, roster);
    if (mention && !mention.rest) throw new Error(`Write what @${mention.member.role} should do.`);
    const role = mention && !(mention.member.coordinator && !chat.defaultChat) ? mention.member.role : null;
    const quote = replyTarget;
    const bodyText = mention ? mention.rest : message;
    const wireMessage = quote ? `> ${quote.author}: ${clip(quote.excerpt, 160)}\n\n${bodyText}` : bodyText;
    const targetSubjectId = focus || quote?.subjectId || null;
    const pending = showPending([quote ? `↩ ${quote.author}: ${clip(quote.excerpt, 80)}\n${message}` : message, ...attached.map(file => `📎 ${file.name}`)].join('\n'), 'Sending…');
    text.value = '';
    files.clear();
    setReplyTarget(null);
    if (newestAt) markAllRead(newestAt);
    try {
      const sent = attached.length ? await files.read(attached) : [];
      const { request, message: posted } = await api(`/api/team-hub/${encodeURIComponent(teamId)}/assign`, { method: 'POST', body: { role, message: wireMessage, ...(sent.length ? { files: sent } : {}), ...(targetSubjectId ? { subjectId: targetSubjectId } : {}), ...(chat.defaultChat ? { chat: true } : {}) } });
      // Posted to the group, it shows as soon as the chat is read again; a request shows as its own entry.
      if (request) pending.dataset.requestId = request.id;
      if (posted) pending.dataset.messageId = posted.id;
      if (request || posted) dropDelivered();
      await refresh();
      thread.scrollTop = thread.scrollHeight;
    } catch (error) {
      if (!text.value.trim()) text.value = typed;
      if (!files.chosen().length) files.restore(attached);
      throw error;
    } finally {
      pending.remove();
      sending.hidden = !sending.childElementCount;
    }
  }

  /** A recording, turned into words on the team's machine and sent as the person's message; its answer comes back read aloud. */
  async function sendVoice(blob) {
    const pending = showPending('Voice message', 'Listening…');
    try {
      const body = { audio: await blobBase64(blob), mimeType: blob.type, role: null, requestId: crypto.randomUUID(), ...(focus ? { subjectId: focus } : {}) };
      const { request } = await api(`/api/assistant-teams/${encodeURIComponent(teamId)}/voice-requests`, { method: 'POST', quietStatuses: [409, 422], body });
      spokenHere.add(request.id);
      pending.dataset.requestId = request.id;
      dropDelivered();
      await refresh();
      thread.scrollTop = thread.scrollHeight;
    } catch (err) {
      // No voice engine on the team machine, or no words in the recording, is the person's to settle: a warning, not a reported error.
      if (![409, 422].includes(err.status)) throw err;
      toast(err.cause.message, 8000, 'warning');
    } finally {
      pending.remove();
      sending.hidden = !sending.childElementCount;
    }
  }

  // Send shows its own "Sending…" and stays free for the next message.
  const sendBtn = makeButton('Send', 'team-work-send', () => { send().catch(fail); });
  sendBtn.className = 'primary compact team-send';
  sendBtn.title = 'Send'; sendBtn.setAttribute('aria-label', 'Send');
  // Enter sends from a keyboard; on a touch screen it stays a new line.
  // Registered before the Enter-to-send listener: picking a member with Enter does not send.
  const mentions = attachMentionPicker(text, () => roster);
  text.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || window.matchMedia('(pointer: coarse)').matches) return;
    event.preventDefault();
    sendBtn.click();
  });
  setMembers(members);
  const initialLoading = makeLoading('Loading the conversation…');
  initialLoading.classList.add('team-loading-center');
  list.replaceChildren(initialLoading);
  const replyTo = makeNode('div', 'team-reply-to'); replyTo.hidden = true;
  const files = createTeamFilePicker(fail);
  const sendRow = makeNode('div', 'team-send-row');
  sendRow.append(files.button, files.input, text);
  // The team's own machine turns speech into words and back; a team on another machine is reached in text only.
  if (isLocal && canRecord()) {
    const recorder = createVoiceRecorder(sendRow, { onRecorded: blob => run(() => sendVoice(blob))(), fail });
    sendRow.append(recorder.line, recorder.mic);
  }
  sendRow.append(sendBtn);
  form.append(away, unreadBar, replyTo, replyQuote, mentions, files.list, sendRow);
  thread.append(list, sending, proposalsList, accessList, signInList, automationsList);
  const scrollBottomBtn = makeButton('↓', 'team-scroll-bottom', () => {
    thread.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' });
  }, 'team-scroll-bottom');
  scrollBottomBtn.title = 'Scroll to bottom';
  scrollBottomBtn.setAttribute('aria-label', 'Scroll to bottom');
  scrollBottomBtn.hidden = true;
  const syncScrollBottom = () => {
    scrollBottomBtn.hidden = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120;
  };
  thread.addEventListener('scroll', syncScrollBottom, { passive: true });
  const column = makeNode('div', 'team-thread-column');
  column.append(thread, scrollBottomBtn, form);
  node.append(side, column);
  let loaded = false, polling = null;
  // A slow host is asked again only once it has answered, so waiting requests never pile up behind each other.
  const poll = () => {
    if (polling) return polling;
    polling = refresh().then(() => { loaded = true; syncScrollBottom(); }, error => {
      // The first load failing says so in place of the spinner; the next poll tries again by itself.
      if (!loaded) list.replaceChildren(makeNode('p', 'team-muted team-load-failed', `The conversation did not load: ${error.message}. Trying again…`));
      fail(error);
    }).finally(() => { polling = null; });
    return polling;
  };
  poll();
  const isVisible = () => options.isVisible ? options.isVisible() : true;
  const wake = () => { if (isCurrent() && pageActive() && isVisible()) void poll(); };
  timer = setInterval(() => { if (pageActive() && isVisible()) void poll(); }, 4000);
  const stopWake = onPageWake(wake);
  function stop() { clearInterval(timer); stopWake(); signInViewer?.dispose(); signInViewer = null; }
  return { node, threads, setMembers, setSubteams, refresh, wake, stop, latestRequests: () => lastRequests };
}
