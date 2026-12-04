// The Teams page (/teams, /teams/<id>): the person's teams on every machine down the side, and the chat with the chosen
// team's Chief. It is the control center in team context with everything else put away: the team list is the
// sidebar's Teams section, the chat is the team's own (control-team.js). On a phone the list fills the screen until a
// team is chosen, and Back returns to it.
import { api } from './api.js';
import { controlContext } from './control-views.js';
import { setMobileView } from './layout.js';
import { state } from './state.js';

if (state.teamsPage) {
  document.body.classList.add('teams-view');
  const phone = matchMedia('(max-width: 700px)');

  // The address names the open team, so the page can be bookmarked or put on a home screen as it is.
  window.addEventListener('team-context-changed', () => {
    const teamId = controlContext().replace(/^remote:/, '');
    const path = teamId ? `/teams/${encodeURIComponent(teamId)}` : '/teams';
    if (location.pathname !== path) history.replaceState(history.state, '', path);
  });

  // No team in the address: a wide screen opens the first one, a phone shows the list (auth.js opens a named one).
  window.addEventListener('app-signed-in', async () => {
    setMobileView('control');
    if (state.initialTeamId || phone.matches) return;
    const { teams } = await api('/api/team-hub');
    if (teams.length && !controlContext()) window.dispatchEvent(new CustomEvent('open-team-workspace', { detail: { teamId: teams[0].id, tab: 'live' } }));
  }, { once: true });
}
