// The team's report link (Channels & Settings): anything that can send a POST tells the Chief that something happened,
// and the Chief posts a short note to the team's Telegram group. The link is shown once, when it is made.
import { api as request } from './api.js';
import { copyText, makeButton, makeNode, makeTwoStepButton } from './relay-ui.js';

const api = (path, options = {}) => request(path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });

export async function renderTeamReportLink(host, base, fail) {
  const run = fn => () => Promise.resolve().then(fn).catch(fail);
  const draw = async (made = null) => {
    const { createdAt } = made ?? await api(`${base}/report-link`);
    const box = makeNode('div', 'team-report-link');
    box.dataset.testid = 'team-report-link';
    box.append(makeNode('p', 'team-muted', 'Send the Chief a report, for example from an automation or a script: it writes a short note to the team\'s Telegram group. POST the message as plain text, or as JSON {"message": "…", "from": "…", "id": "…"}; the same id is one report however often it is sent.'));
    for (const { label, url } of made?.links ?? []) {
      const row = makeNode('div', 'team-link-row');
      const info = makeNode('div', 'team-link-info');
      info.append(makeNode('strong', '', label), makeNode('code', 'team-link-url', url));
      const copy = makeButton('Copy link', 'team-report-link-copy', () => { void copyText(url, 'Report link copied'); });
      copy.className = 'ghost compact';
      row.append(info, copy);
      box.append(row);
    }
    if (made) box.append(makeNode('p', 'team-muted', 'Copy it now: the link is shown only once. Anyone with it can report to the team.'));
    else if (createdAt) box.append(makeNode('p', 'team-muted', `A report link made ${new Date(createdAt).toLocaleString()} is in use.`));
    const actions = makeNode('div', 'team-row-actions');
    actions.append(makeButton(createdAt ? 'Make a new link' : 'Make a report link', 'team-report-link-make', run(async () => draw(await api(`${base}/report-link`, { method: 'POST', body: {} })))));
    if (createdAt) actions.append(makeTwoStepButton({ label: 'Turn off', armedLabel: 'Turn off the link? Click again', testid: 'team-report-link-revoke', onConfirm: run(async () => { await api(`${base}/report-link`, { method: 'DELETE' }); await draw(); }) }));
    box.append(actions);
    host.replaceChildren(box);
  };
  await draw();
}
