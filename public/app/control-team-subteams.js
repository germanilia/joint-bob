// Sub-teams (Channels & Settings): other teams on this machine the Chief can hand work to. Each stays a team of its own.
import { api as request } from './api.js';
import { makeNode, makeButton, makeTwoStepButton } from './relay-ui.js';

const api = (path, options = {}) => request(path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });

/** The card, drawn again in place after each change. */
export function subteamsCard(url, fail) {
  const card = makeNode('section', 'team-card');
  card.dataset.testid = 'team-subteams';
  const draw = view => {
    const list = makeNode('ul', 'team-subteam-list');
    for (const team of view.subteams) {
      const item = makeNode('li', '', team.name);
      item.dataset.testid = `team-subteam-${team.id}`;
      item.append(' ', makeTwoStepButton({
        label: 'Remove', armedLabel: `Remove ${team.name}? Click again`, testid: `team-subteam-remove-${team.id}`,
        onConfirm: () => api(`${url}/subteams/${encodeURIComponent(team.id)}`, { method: 'DELETE' }).then(draw).catch(fail),
      }));
      list.append(item);
    }
    const content = [
      makeNode('h3', '', 'Sub-teams'),
      makeNode('p', 'team-muted', "Teams on this machine the Chief can hand work to. A sub-team's Chief runs it with its own members and answers back here; what you ask the sub-team directly stays its own work, answered in its own chat and groups."),
      view.subteams.length ? list : makeNode('p', 'team-muted', 'No sub-team yet.'),
    ];
    if (view.candidates.length) {
      const row = makeNode('div', 'team-inline-bar'), pick = makeNode('select');
      pick.dataset.testid = 'team-subteam-pick';
      for (const team of view.candidates) { const option = makeNode('option', '', team.name); option.value = team.id; pick.append(option); }
      const add = makeButton('Add sub-team', 'team-subteam-add', event => {
        const button = event.currentTarget; button.disabled = true;
        api(`${url}/subteams`, { method: 'POST', body: { subteamId: pick.value } }).then(draw).catch(fail).finally(() => { button.disabled = false; });
      }, 'primary compact');
      row.append(pick, add);
      content.push(row);
    } else if (!view.subteams.length) content.push(makeNode('p', 'team-muted', 'Make another team on this machine with + New team, then add it here.'));
    card.replaceChildren(...content);
  };
  card.append(makeNode('h3', '', 'Sub-teams'), makeNode('p', 'team-muted', 'Loading sub-teams…'));
  api(`${url}/subteams`).then(draw).catch(fail);
  return card;
}
