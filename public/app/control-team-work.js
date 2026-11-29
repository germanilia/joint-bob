// A team's chat and its side panel, for a team on this machine or on another machine of the cluster (/api/team-hub).
import { api as request } from './api.js';
import { renderMarkdown } from '../markdown.js';
import { makeNode, makeButton } from './relay-ui.js';
import { openExecutionDetailModal, openInlineBrowserLogin, openMemberConnectionsModal } from './control-team-modals.js';
import { toast } from './shell.js';

const api = (path, options = {}) => request(path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
/** Sent for the person when they press New team, so Chief speaks first; the chat does not show it as their message. */
export const SETUP_OPENER = 'Help me set up this team.';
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
const clip = (s, n) => (!s ? '' : s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * One team's chat: messages oldest first with Chief's plans and access requests inline, the reply box
 * under them, and a side panel saying who is on the team and what is still not connected.
 */
export function createTeamWork(teamId, members, { isCurrent, fail, noticeIfGone, isLocal = true, hostName = 'Host', teamName = () => null, openConversation, onRequestsUpdated, onProposalDecided }) {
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
  const proposalsList = makeNode('div', 'team-work-proposals'); proposalsList.dataset.testid = 'team-work-proposals';
  const accessList = makeNode('div', 'team-work-access'); accessList.dataset.testid = 'team-work-access';
  const automationsList = makeNode('div', 'team-work-automations'); automationsList.dataset.testid = 'team-work-automations';
  const form = makeNode('div', 'team-work-form');
  const target = makeNode('select'); target.dataset.testid = 'team-work-role'; target.setAttribute('aria-label', 'Send to');
  const text = makeNode('textarea'); text.dataset.testid = 'team-work-message'; text.rows = 1; text.placeholder = 'Reply to your team…';
  let timer;
  let lastRequests = [];
  let roster = [];
  let access = [];
  let proposals = [];
  let automations = [];
  let chosenAccess = null;
  let threadSignature = '';
  let sideSignature = '';
  let lastAccessSignature = '';
  let recentlyGrantedNote = null;
  const run = fn => () => Promise.resolve().then(fn).catch(fail);
  const nameOf = role => roster.find(member => member.role === role)?.name || `/${role}`;
  const coordinatorName = () => roster.find(member => member.coordinator)?.name || 'Chief';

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
            body: { label: req.label, url: req.url },
          });
          openInlineBrowserLogin(created.session, {
            role: req.targetRole,
            label: req.label,
            hostName,
            onDone: async () => {
              await resolveAccess(req.id, 'granted', { resourceId: created.login?.id });
              recentlyGrantedNote = `Browser login granted for /${req.targetRole}: ${req.label}`;
              toast(`Persistent login "${req.label}" saved for /${req.targetRole}`);
            },
          });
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
    await api(`/api/assistant-teams/${encodeURIComponent(teamId)}/automations/requests/${encodeURIComponent(requestId)}/decide`, { method: 'POST', body: { decision } });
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
    if (req.state === 'granted') return makeNode('span', 'team-side-ok', `✓ ${req.label}`);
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

  function sideMember(title, subtitle, connections = []) {
    const item = makeNode('div', 'team-side-member');
    item.append(makeNode('strong', '', title), makeNode('small', 'team-muted', subtitle), ...connections.map(connectionLine));
    return item;
  }

  function renderSide(allAccess) {
    const proposed = proposals.flatMap(proposal => proposal.changes);
    const name = teamName() || proposed.find(change => change.kind === 'rename_team')?.name;
    const signature = JSON.stringify([name, roster, proposals.map(p => p.id), allAccess.map(r => [r.id, r.state]), automations]);
    if (signature === sideSignature) return;
    sideSignature = signature;
    sideSummary.replaceChildren(makeNode('span', '', 'Your team'), makeNode('small', 'team-muted', setupStatus()));
    const nameBlock = makeNode('div', 'team-side-member');
    nameBlock.append(makeNode('small', 'team-muted', 'Name'), makeNode(name ? 'strong' : 'span', name ? '' : 'team-muted', name || 'not decided yet'));
    sideBody.replaceChildren(
      nameBlock,
      ...roster.map(member => sideMember(member.name || `/${member.role}`, member.coordinator ? 'Coordinates the team' : `/${member.role}`,
        allAccess.filter(req => req.targetRole === member.role && req.state !== 'declined'))),
      ...proposed.filter(change => change.kind === 'create_member').map(change => sideMember(change.name, 'proposed')),
      ...automations.map(entry => sideMember(entry.name, `${entry.trigger === 'schedule' ? 'Schedule' : 'Webhook'} · ${entry.enabled ? 'active' : 'paused'}`)),
    );
  }

  function renderThread() {
    const shown = lastRequests.slice(0, 30).reverse();
    const signature = JSON.stringify([shown, roster]);
    if (signature === threadSignature) return false;
    threadSignature = signature;
    const empty = makeNode('p', 'team-muted team-thread-empty');
    if (roster.length > 1) empty.textContent = 'Say what you want the team to do.';
    else empty.append(makeNode('span', 'team-spinner'), `${coordinatorName()} is joining…`);
    list.replaceChildren(...(shown.length ? shown.map(turn) : [empty]));
    return true;
  }

  const refresh = async () => {
    if (!isCurrent()) { stop(); return; }
    // A 404 may mean the team is gone, which is said once in place rather than toasted on every poll.
    const quiet = { quietStatuses: [404] };
    let loaded;
    try {
      loaded = await Promise.all([
        api(`/api/team-hub/${encodeURIComponent(teamId)}/requests`, quiet),
        api(`/api/team-hub/${encodeURIComponent(teamId)}/proposals`, quiet).catch(() => ({ proposals: [] })),
        isLocal ? api(`/api/assistant-teams/${encodeURIComponent(teamId)}/automations`, quiet).catch(() => ({ automations: [], requests: [] })) : Promise.resolve({ automations: [], requests: [] }),
        isLocal ? api(`/api/assistant-teams/${encodeURIComponent(teamId)}/access-requests`, quiet).catch(() => ({ requests: [] })) : Promise.resolve({ requests: [] }),
      ]);
    } catch (error) {
      if (error.status === 404 && (!isCurrent() || await noticeIfGone())) return;
      throw error;
    }
    const [{ requests }, proposalsRes, automationsRes, accessRes] = loaded;
    if (!isCurrent()) return;
    lastRequests = requests ?? [];
    onRequestsUpdated?.(lastRequests);
    const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
    const allAccess = [...(accessRes.requests ?? [])].reverse();
    access = allAccess.filter(r => r.state === 'pending');
    const pending = (proposalsRes.proposals ?? []).filter(p => p.state === 'pending');
    const proposalsChanged = pending.map(p => p.id).join() !== proposals.map(p => p.id).join();
    proposals = pending;
    automations = automationsRes.automations ?? [];
    const messagesChanged = renderThread();
    if (proposalsChanged) proposalsList.replaceChildren(...proposals.map(proposalRow));
    const accessChanged = renderAccess();
    automationsList.replaceChildren(...(automationsRes.requests ?? []).filter(r => r.state === 'pending_chief').map(r => automationCard(r, true)));
    renderSide(allAccess);
    if (atBottom && (messagesChanged || proposalsChanged || accessChanged)) thread.scrollTop = thread.scrollHeight;
  };

  const act = (verb, shortId) => run(async () => { await api(`/api/team-hub/${encodeURIComponent(teamId)}/${verb}`, { method: 'POST', body: { ref: shortId } }); await refresh(); });

  function bubble(who, className) {
    const box = makeNode('div', `team-msg ${className}`);
    if (who) box.append(makeNode('div', 'team-msg-who', who));
    return box;
  }

  function turnActions(view, publisher) {
    const bar = makeNode('div', 'team-turn-actions');
    const awaitingApproval = view.assignments.some(part => part.reason === 'awaiting_proposal_approval');
    const add = (label, testid, handler) => {
      const button = makeButton(label, testid, handler);
      button.className = 'team-turn-link';
      bar.append(button);
    };
    if (!awaitingApproval && ['running', 'queued', 'needs_you', 'stopped'].includes(view.state)) add('Stop', `team-work-cancel-${view.shortId}`, act('cancel', view.shortId));
    if (!awaitingApproval && ['stopped', 'needs_you', 'cancelled'].includes(view.state)) add('Run again', `team-work-retry-${view.shortId}`, act('retry', view.shortId));
    if (isLocal && publisher?.id) add('Details', `team-inspect-${publisher.id}`, () => void openExecutionDetailModal(teamId, publisher.id, { openConversation }));
    return bar;
  }

  /** One request and what came of it, read top to bottom: what was asked, who was asked, the answer. */
  function turn(view) {
    const item = makeNode('article', 'team-turn'); item.dataset.state = view.state; item.title = `#${view.shortId} · ${ago(view.createdAt)}`;
    if (view.text !== SETUP_OPENER) {
      const mine = bubble(null, 'team-msg-me');
      mine.textContent = view.text;
      item.append(mine);
    }
    const publisher = view.assignments.find(part => !part.delegated && part.result) ?? view.assignments.find(part => !part.delegated);
    const who = publisher ? nameOf(publisher.role) : coordinatorName();
    for (const part of view.assignments.filter(entry => entry.delegated)) {
      item.append(makeNode('p', 'team-muted team-turn-delegated', `Asked ${nameOf(part.role)} · ${part.state.replaceAll('_', ' ')}`));
    }
    if (publisher?.result) {
      const reply = bubble(who, 'team-msg-reply');
      const body = makeNode('div', 'markdown');
      renderMarkdown(body, publisher.result);
      reply.append(body);
      item.append(reply);
    }
    if (['running', 'queued'].includes(view.state)) {
      const thinking = makeNode('p', 'team-muted team-thinking');
      thinking.append(makeNode('span', 'team-spinner'), `${who} is thinking…`);
      item.append(thinking);
    }
    const why = view.assignments.find(entry => entry.reason && REASONS[entry.reason])?.reason;
    if (['stopped', 'needs_you'].includes(view.state) && why && why !== 'awaiting_proposal_approval') item.append(makeNode('p', 'team-muted', `${who}: ${REASONS[why]}`));
    if (view.state === 'cancelled') item.append(makeNode('p', 'team-muted', 'Cancelled'));
    item.append(turnActions(view, publisher));
    return item;
  }

  function setMembers(next) {
    roster = next;
    const chosen = target.value;
    target.replaceChildren(...next.map(member => new Option(`${member.coordinator ? `Chief (/${member.role})` : `/${member.role}`}${member.name ? ` — ${member.name}` : ''}${member.ready ? '' : ' (not ready)'}`, member.coordinator ? '' : member.role)));
    if ([...target.options].some(option => option.value === chosen)) target.value = chosen;
    // A team that is only its Chief has nobody to choose between.
    target.hidden = next.length < 2;
  }

  /** Shows the message at once, so a slow machine never looks like a lost one. */
  async function send() {
    const message = text.value.trim();
    if (!message) throw new Error('Write what the team should do.');
    const mine = makeNode('div', 'team-msg team-msg-me', message);
    const wait = makeNode('p', 'team-muted team-thinking');
    wait.append(makeNode('span', 'team-spinner'), 'Sending…');
    sending.replaceChildren(mine, wait);
    sending.hidden = false;
    sendBtn.disabled = true;
    thread.scrollTop = thread.scrollHeight;
    try {
      await api(`/api/team-hub/${encodeURIComponent(teamId)}/assign`, { method: 'POST', body: { role: target.value || null, message } });
      text.value = '';
      await refresh();
      thread.scrollTop = thread.scrollHeight;
    } finally { sending.hidden = true; sendBtn.disabled = false; }
  }

  const sendBtn = makeButton('Send', 'team-work-send', run(send));
  sendBtn.className = 'primary compact';
  // Enter sends from a keyboard; on a touch screen it stays a new line.
  text.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || window.matchMedia('(pointer: coarse)').matches) return;
    event.preventDefault();
    if (!sendBtn.disabled) sendBtn.click();
  });
  setMembers(members);
  const sendRow = makeNode('div', 'team-send-row');
  sendRow.append(text, sendBtn);
  form.append(target, sendRow);
  thread.append(list, sending, proposalsList, accessList, automationsList);
  const column = makeNode('div', 'team-thread-column');
  column.append(thread, form);
  node.append(side, column);
  refresh().catch(fail);
  timer = setInterval(() => refresh().catch(fail), 4000);
  function stop() { clearInterval(timer); }
  return { node, setMembers, refresh, stop, latestRequests: () => lastRequests };
}
