// The Teams page on a phone (≤700 px): a frosted bar at the bottom with a team's four places, in place of the row of
// tabs at the top, and the Settings place that lists the team's other sections. control-team.js decides what each place shows.
import { makeNode } from './relay-ui.js';

const PLACES = [['teams', 'Teams'], ['threads', 'Threads'], ['chat', 'Chat'], ['settings', 'Settings']];
/** The team sections reached from Settings, with what each one holds. */
const SECTIONS = [
  ['assistants', 'Members & Work', 'Who is on the team, their agent model, and what each one is doing'],
  ['memory', 'Memory', 'What the team keeps in mind'],
  ['storage', 'Storage', 'Where the memory lives, and its backups'],
  ['telegram', 'Telegram', "The team's bot, your account and its groups"],
  ['channels', 'Channels', 'Direct phone links and the report link'],
  ['settings', 'Settings', "Name, voice, members' agents, sharing and sub-teams"],
];

/** The bar, added to the page. `onPick` gets the place chosen. */
export function createTeamPhoneBar(onPick) {
  const bar = makeNode('nav', 'team-phone-bar');
  bar.dataset.testid = 'team-phone-bar';
  bar.setAttribute('aria-label', 'Team places');
  const buttons = new Map(PLACES.map(([id, label]) => {
    const button = makeNode('button', 'team-phone-place');
    button.type = 'button';
    button.dataset.testid = `team-place-${id}`;
    button.dataset.place = id;
    button.append(makeNode('span', 'team-phone-place-icon'), makeNode('span', 'team-phone-place-label', label));
    button.addEventListener('click', () => onPick(id));
    bar.append(button);
    return [id, button];
  }));
  document.body.append(bar);
  return {
    /** Marks the place shown; the team's own places can be opened only once there is a team to open. */
    show(place, hasTeam) {
      for (const [id, button] of buttons) {
        button.classList.toggle('active', id === place);
        if (id === place) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
        button.disabled = id !== 'teams' && !hasTeam;
      }
    },
  };
}

/** The Settings place: one row for each section of the team. A team on another machine shows only what it has here. */
export function teamSettingsHub(local, onOpen) {
  const hub = makeNode('div', 'team-phone-hub');
  hub.append(makeNode('h2', 'team-phone-heading', 'Settings'));
  for (const [id, label, hint] of local ? SECTIONS : SECTIONS.slice(0, 1)) {
    const row = makeNode('button', 'team-phone-hub-row');
    row.type = 'button';
    row.dataset.testid = `team-hub-${id}`;
    const copy = makeNode('span', 'team-phone-hub-copy');
    copy.append(makeNode('strong', '', label), makeNode('small', '', local ? hint : 'Who is on the team; the rest is kept on its own machine'));
    row.append(copy);
    row.addEventListener('click', () => onOpen(id));
    hub.append(row);
  }
  return hub;
}
