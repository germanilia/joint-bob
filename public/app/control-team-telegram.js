import { api as request } from './api.js';
const api = (path, options = {}) => request(path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
import { makeNode, makeButton, makeTwoStepButton } from './relay-ui.js';
import { qrSvg } from './qr.js';

const challenges = new Map();
const time = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const groupName = group => group.title ? `${group.title} (${group.chatId})` : `Group ${group.chatId}`;
export async function renderTeamTelegram(parent, base, fail, refresh) {
  parent.append(await drawTeamTelegram(base, fail, refresh));
}

/** The panel is made whole before it replaces the old one, so the page never empties or jumps while it reloads. */
async function drawTeamTelegram(base, fail, refresh) {
  const status = await api(`${base}/telegram`);
  const panel = makeNode('div', 'team-telegram');
  // While an action runs its button shows it is working and nothing else can be pressed twice.
  const run = fn => event => {
    const button = event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
    panel.setAttribute('aria-busy', 'true');
    if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
    return Promise.resolve().then(fn).catch(fail).finally(() => {
      panel.removeAttribute('aria-busy');
      if (button) { button.disabled = false; button.removeAttribute('aria-busy'); }
    });
  };
  const redraw = async () => {
    const next = await drawTeamTelegram(base, fail, refresh);
    if (panel.isConnected) panel.replaceWith(next);
  };
  // Whole-group visibility matters only to a team that reads the whole conversation.
  panel.append(makeNode('p', '', status.confidentiality));
  panel.append(listeningChoice(status.listening, run(async () => {
    await api(`${base}/telegram/listening`, { method: 'PUT', body: { mode: panel.querySelector('input[name="team-telegram-listening"]:checked').value } });
    await redraw();
  })));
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
    panel.append(...connectedSteps(status, base, run, redraw, refresh));
    watchChallenge(panel, base, status, redraw);
  }
  return panel;
}

/** What the team answers in its Telegram group: only messages addressed to it, or anything in the conversation. */
function listeningChoice(current, choose) {
  const field = makeNode('fieldset', 'team-telegram-listening');
  field.dataset.testid = 'team-telegram-listening';
  field.append(makeNode('legend', '', "In the group, and in the app's chat when a group is the team chat, the team answers"));
  for (const [mode, title, detail] of [
    ['addressed', 'Only messages addressed to it', 'A /role call, a mention of the bot, or a reply to one of its messages. Everything else is left alone.'],
    ['all', 'The whole conversation', 'The team reads every message and decides what needs it. The bot needs privacy mode off in BotFather.'],
  ]) {
    const label = makeNode('label', 'team-telegram-listening-option');
    const input = document.createElement('input');
    input.type = 'radio'; input.name = 'team-telegram-listening'; input.value = mode; input.checked = current === mode;
    input.dataset.testid = `team-telegram-listening-${mode}`;
    input.addEventListener('change', () => { if (input.checked) choose(); });
    const copy = makeNode('span');
    copy.append(makeNode('strong', '', title), makeNode('small', '', detail));
    label.append(input, copy);
    field.append(label);
  }
  return field;
}

/** The three steps after the bot is connected: the bot, the person's own Telegram account, then the groups. */
function connectedSteps(status, base, run, redraw, refresh) {
  const bot = `@${status.botUsername}`;
  const step = (title, ...content) => {
    const box = makeNode('div', 'team-telegram-step');
    box.append(makeNode('strong', '', title), ...content);
    return box;
  };
  const botRow = makeNode('div', 'team-row-actions');
  botRow.append(makeTwoStepButton({
    label: 'Disconnect', armedLabel: 'Disconnect the bot? Click again', testid: 'team-telegram-disconnect',
    onConfirm: run(async () => { await api(`${base}/telegram`, { method: 'DELETE' }); challenges.delete(base); await redraw(); refresh(); }),
  }));
  if (status.listening === 'all') botRow.append(makeButton('Refresh visibility', 'team-telegram-refresh', run(async () => { await api(`${base}/telegram/refresh`, { method: 'POST', body: {} }); await redraw(); })));
  const issued = challenges.get(base);
  const live = issued && Date.parse(issued.expiresAt) > Date.now() ? issued : null;
  const confirmButton = pending => makeButton(pending.kind === 'member' ? `Confirm ${pending.name ?? 'this Telegram account'}` : `Confirm group ${pending.target}`, 'team-enrollment-confirm',
    run(async () => {
      await api(`${base}/telegram/${pending.kind === 'member' ? 'enrollment' : 'group'}/${encodeURIComponent(pending.id)}/confirm`, { method: 'POST', body: {} });
      challenges.delete(base); await redraw();
    }));
  const waiting = kind => status.pending.filter(pending => pending.kind === kind).map(pending => Number(pending.expiresAt) <= Date.now()
    ? makeNode('p', 'team-muted', 'Expired — create a new challenge')
    : (() => { const row = makeNode('p', 'team-telegram-waiting', pending.kind === 'member' ? `${pending.name ?? 'A Telegram account'} pressed Start. Is that you?` : `Group ${pending.target} sent the code.`); row.append(' ', confirmButton(pending)); return row; })());

  const me = status.members.find(member => member.mine);
  const enrollment = [];
  if (live?.link) {
    const qr = qrSvg(live.link, 'Open team enrollment in Telegram'); qr.dataset.testid = 'team-enrollment-qr';
    const link = makeNode('a', '', `Open ${bot} in Telegram`); link.href = live.link; link.target = '_blank'; link.rel = 'noopener'; link.dataset.testid = 'team-enrollment-link';
    enrollment.push(makeNode('p', '', `Open the link (or scan the code with your phone) and press Start in the chat with ${bot}. Valid until ${time(live.expiresAt)}.`), link, qr);
  }
  const you = step('2. Your Telegram account',
    makeNode('p', 'team-muted', status.enrolled
      ? `Enrolled${me ? ` as ${me.name}` : ''}. The team knows your messages in its groups are yours, and you can link groups.`
      : 'Enroll once to link groups and so the team knows your messages are yours. Anyone in a linked group can talk to the team, enrolled or not.'),
    makeButton(status.enrolled ? 'Enroll a different Telegram account' : 'Enroll my Telegram identity', 'team-enroll', run(async () => {
      challenges.set(base, await api(`${base}/telegram/enrollment`, { method: 'POST', body: {} })); await redraw();
    })), ...enrollment, ...waiting('member'));

  const binding = [];
  if (live && !live.link) {
    const command = `/bind ${live.code}`;
    const line = makeNode('p', 'team-telegram-command');
    line.append(makeNode('code', '', command), ' ', makeButton('Copy', 'team-group-copy', () => { void navigator.clipboard.writeText(command); }));
    binding.push(makeNode('p', '', `Send this in the group (valid until ${time(live.expiresAt)}). ${bot} answers there; then confirm here.`), line);
  }
  const groups = step('3. Groups',
    makeNode('p', 'team-muted', `In Telegram, add ${bot} to the group first. Then press “Link a group”, send the command it shows in that group, and confirm here. Repeat for each group.`),
    makeButton('Link a group', 'team-group', run(async () => {
      challenges.set(base, await api(`${base}/telegram/group`, { method: 'POST', body: {} })); await redraw();
    })), ...binding, ...waiting('group'));
  if (!status.enrolled) groups.querySelector('[data-testid="team-group"]').disabled = true;
  const linked = makeNode('ul', 'team-telegram-groups');
  for (const group of status.groups) {
    const shared = group.chatId === status.defaultChat;
    const item = makeNode('li', '', `Linked: ${groupName(group)}`);
    item.dataset.testid = `team-telegram-group-${group.chatId}`;
    if (shared) item.append(' ', makeNode('strong', 'team-telegram-default', '· the team chat'));
    item.append(' ', makeButton(shared ? 'Keep apart from the app' : 'Make it the team chat', `team-group-default-${group.chatId}`, run(async () => {
      await api(`${base}/telegram/default`, { method: 'PUT', body: { chatId: shared ? null : group.chatId } }); await redraw(); refresh();
    })), ' ', makeTwoStepButton({
      label: 'Unlink', armedLabel: 'Unlink this group? Click again', testid: `team-group-unlink-${group.chatId}`,
      onConfirm: run(async () => {
        await api(`${base}/telegram/group/${encodeURIComponent(group.chatId)}`, { method: 'DELETE' }); await redraw(); refresh();
      }),
    }));
    linked.append(item);
  }
  groups.append(status.groups.length ? linked : makeNode('p', 'team-muted', 'No group is linked yet.'));
  if (status.groups.length) groups.append(makeNode('p', 'team-muted', status.defaultChat
    ? "The team chat group and the team's chat in the app are one conversation: what is written in either shows in both, the answer too, and automation results are posted there. Anyone in the group can talk to the team."
    : "Make a group the team chat to have it show the same conversation as the team's chat in the app."));

  const others = status.members.filter(member => !member.mine);
  const people = others.length ? [makeNode('p', 'team-muted', `Also enrolled: ${others.map(member => member.name).join(', ')}`)] : [];
  const ready = status.ready || status.listening === 'addressed';
  const privacy = ready ? [] : [makeNode('p', 'team-muted', `To read the whole conversation, ${bot} needs privacy mode off: in Telegram, send /setprivacy to @BotFather, choose ${bot}, then Disable, and press “Refresh visibility”. Or choose “Only messages addressed to it” above.`)];
  return [step(`1. Bot: ${bot} · ${ready ? 'Ready' : 'Not ready'}`, ...privacy, botRow), you, groups, ...people];
}

/** While a link or code is out, the panel looks for the answer from Telegram by itself, so Confirm appears without a reload. */
function watchChallenge(panel, base, status, redraw) {
  const issued = challenges.get(base);
  if (!issued || Date.parse(issued.expiresAt) <= Date.now()) return;
  const seen = JSON.stringify([status.pending, status.groups, status.members]);
  const look = async () => {
    if (!panel.isConnected || challenges.get(base) !== issued) return;
    const now = await api(`${base}/telegram`).catch(() => null);
    if (now && JSON.stringify([now.pending, now.groups, now.members]) !== seen) { await redraw(); return; }
    if (Date.parse(issued.expiresAt) > Date.now()) setTimeout(look, 3000);
  };
  setTimeout(look, 3000);
}
