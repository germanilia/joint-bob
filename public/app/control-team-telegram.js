import { api as request } from './api.js';
const api = (path, options = {}) => request(path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
import { makeNode, makeButton, makeTwoStepButton } from './relay-ui.js';
import { qrSvg } from './qr.js';

const challenges = new Map();
export async function renderTeamTelegram(parent, base, fail, refresh) {
  const status = await api(`${base}/telegram`);
  const panel = makeNode('div', 'team-telegram');
  const run = fn => () => Promise.resolve().then(fn).catch(fail);
  const redraw = async () => {
    const summary = parent.querySelector('summary');
    const open = parent.open;
    parent.replaceChildren(...(summary ? [summary] : []));
    parent.open = open;
    await renderTeamTelegram(parent, base, fail, refresh);
  };
  // Whole-group visibility matters only to a team that reads the whole conversation.
  panel.append(...(status.listening === 'all' ? [makeNode('p', '', status.visibility)] : []), makeNode('p', '', status.confidentiality));
  panel.append(listeningChoice(status.listening, mode => Promise.resolve()
    .then(() => api(`${base}/telegram/listening`, { method: 'PUT', body: { mode } }))
    .then(redraw).catch(fail)));
  if (!status.connected) {
    // Enrolling people and linking groups come after the bot: without it there is nothing to link them to.
    panel.append(makeNode('p', 'team-muted', "Connect the team's bot first: create one with @BotFather in Telegram and paste its token here. Then \u201cEnroll my Telegram identity\u201d and \u201cBind group\u201d appear, and you can link as many groups as you like."));
    const label = makeNode('label', 'team-field', 'Team bot token');
    const token = makeNode('input'); token.type = 'password'; token.autocomplete = 'new-password'; token.dataset.testid = 'team-token';
    label.append(token); panel.append(label);
    panel.append(makeButton('Connect bot', 'team-connect', run(async () => {
      let value = token.value; token.value = '';
      try { await api(`${base}/telegram/connect`, { method: 'POST', body: { token: value } }); await redraw(); }
      finally { value = ''; }
    })));
  } else {
    panel.append(makeNode('p', '', `@${status.botUsername} · ${status.ready || status.listening === 'addressed' ? 'Ready' : 'Not ready'}`));
    if (status.listening === 'all') panel.append(makeButton('Refresh visibility', 'team-telegram-refresh', run(() => api(`${base}/telegram/refresh`, { method: 'POST', body: {} }))));
    panel.append(makeTwoStepButton({
      label: 'Disconnect', armedLabel: 'Disconnect the bot? Click again', testid: 'team-telegram-disconnect',
      onConfirm: run(async () => { await api(`${base}/telegram`, { method: 'DELETE' }); challenges.delete(base); await redraw(); refresh(); }),
    }));
    const enrollment = makeNode('div');
    const drawChallenge = issued => {
      enrollment.replaceChildren();
      if (Date.parse(issued.expiresAt) <= Date.now()) { enrollment.append(makeNode('p', '', 'Enrollment expired. Create a new link.')); return; }
      if (!issued.link) { enrollment.append(makeNode('p', '', `Send /bind ${issued.code} in the group, then confirm here. Expires ${issued.expiresAt}.`)); return; }
      const qr = qrSvg(issued.link, 'Open team enrollment in Telegram'); qr.dataset.testid = 'team-enrollment-qr';
      const link = makeNode('a', '', 'Open enrollment'); link.href = issued.link; link.dataset.testid = 'team-enrollment-link';
      const expiry = makeNode('p', '', `Expires ${new Date(issued.expiresAt).toLocaleString()}`);
      enrollment.append(qr, link, expiry);
      setTimeout(() => { if (expiry.isConnected) { expiry.textContent = 'Enrollment expired. Create a new link.'; qr.remove(); link.remove(); } }, Math.max(0, Date.parse(issued.expiresAt) - Date.now()));
    };
    if (challenges.has(base)) drawChallenge(challenges.get(base));
    panel.append(makeButton('Enroll my Telegram identity', 'team-enroll', run(async () => {
      const issued = await api(`${base}/telegram/enrollment`, { method: 'POST', body: {} });
      challenges.set(base, issued); await redraw();
    })), enrollment);
    panel.append(makeButton('Bind group', 'team-group', run(async () => {
      const issued = await api(`${base}/telegram/group`, { method: 'POST', body: {} });
      challenges.set(base, issued); await redraw();
    })));
  }
  for (const pending of status.pending) {
    const expired = Number(pending.expiresAt) <= Date.now();
    const row = makeNode('p', '', `${pending.kind}: ${pending.name ?? ''} ${pending.target ?? ''} · ${expired ? 'Expired — create a new challenge' : 'Pending your same-account confirmation'}`);
    if (!expired) row.append(makeButton('Confirm this identity', 'team-enrollment-confirm', run(() => api(`${base}/telegram/${pending.kind === 'member' ? 'enrollment' : 'group'}/${encodeURIComponent(pending.id)}/confirm`, { method: 'POST', body: {} }))));
    panel.append(row);
  }
  for (const member of status.members ?? []) panel.append(makeNode('p', '', `Enrolled: ${member.name} (${member.telegramId})`));
  for (const group of status.groups ?? []) panel.append(makeNode('p', '', `Bound group: ${group.chatId}`));
  parent.append(panel);
}

/** What the team answers in its Telegram group: only messages addressed to it, or anything in the conversation. */
function listeningChoice(current, choose) {
  const field = makeNode('fieldset', 'team-telegram-listening');
  field.dataset.testid = 'team-telegram-listening';
  field.append(makeNode('legend', '', 'In the group, the team answers'));
  for (const [mode, title, detail] of [
    ['addressed', 'Only messages addressed to it', 'A /role call, a mention of the bot, or a reply to one of its messages. Everything else is left alone.'],
    ['all', 'The whole conversation', 'The team reads every message and decides what needs it. The bot needs privacy mode off in BotFather.'],
  ]) {
    const label = makeNode('label', 'team-telegram-listening-option');
    const input = document.createElement('input');
    input.type = 'radio'; input.name = 'team-telegram-listening'; input.value = mode; input.checked = current === mode;
    input.dataset.testid = `team-telegram-listening-${mode}`;
    input.addEventListener('change', () => { if (input.checked) choose(mode); });
    const copy = makeNode('span');
    copy.append(makeNode('strong', '', title), makeNode('small', '', detail));
    label.append(input, copy);
    field.append(label);
  }
  return field;
}
