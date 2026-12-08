// The Settings tab's "Members' agents" card: the harness, model and effort each member, the Chief included, runs on.
// Auto leaves the choice to Bob's routing. The choices come from the team machine's catalog.
import { makeNode, makeButton } from './relay-ui.js';

const AUTO = '';

function fillModels(model, effort, harness, chosen) {
  model.replaceChildren(...(harness?.models ?? []).map(item => new Option(item.label, `${item.provider}|${item.modelId}`)));
  if (chosen && [...model.options].some(option => option.value === chosen)) model.value = chosen;
  fillEfforts(effort, harness, model.value);
}

function fillEfforts(effort, harness, modelKey, chosen = effort.value) {
  const levels = harness?.models.find(item => `${item.provider}|${item.modelId}` === modelKey)?.thinkingLevels ?? [];
  effort.replaceChildren(...levels.map(level => new Option(level, level)));
  if (levels.includes(chosen)) effort.value = chosen;
  else if (levels.includes('medium')) effort.value = 'medium';
}

function memberRow(agent, harnesses, save, fail) {
  const current = agent.profile.executionSettings;
  const row = makeNode('div', 'team-agent-row');
  row.dataset.testid = `team-agent-${agent.role}`;
  const name = makeNode('div', 'team-link-info');
  name.append(makeNode('strong', '', agent.profile.name), makeNode('code', 'team-inline-code', `/${agent.role}${agent.coordinator ? ' · Chief' : ''}`));
  const harness = makeNode('select');
  harness.dataset.testid = 'team-agent-harness';
  harness.setAttribute('aria-label', `Harness for /${agent.role}`);
  harness.append(new Option('Auto (Bob chooses)', AUTO), ...harnesses.filter(item => item.ready).map(item => new Option(item.label, item.harnessId)));
  if (current && ![...harness.options].some(option => option.value === current.harnessId)) harness.append(new Option(`${current.harnessId} (unavailable)`, current.harnessId));
  harness.value = current?.harnessId ?? AUTO;
  const model = makeNode('select');
  model.dataset.testid = 'team-agent-model';
  model.setAttribute('aria-label', `Model for /${agent.role}`);
  const effort = makeNode('select');
  effort.dataset.testid = 'team-agent-effort';
  effort.setAttribute('aria-label', `Effort for /${agent.role}`);
  const picked = () => harnesses.find(item => item.harnessId === harness.value);
  const sync = () => { model.hidden = effort.hidden = harness.value === AUTO; };
  fillModels(model, effort, picked(), current ? `${current.provider}|${current.modelId}` : '');
  if (current) fillEfforts(effort, picked(), model.value, current.reasoning);
  sync();
  harness.addEventListener('change', () => { fillModels(model, effort, picked(), ''); sync(); });
  model.addEventListener('change', () => fillEfforts(effort, picked(), model.value));
  const saveButton = makeButton('Save', 'team-agent-save', () => Promise.resolve().then(() => {
    if (harness.value === AUTO) return save(agent.role, null);
    const [provider, ...rest] = model.value.split('|');
    if (!rest.length || !effort.value) throw new Error(`Choose a model and effort for /${agent.role}.`);
    return save(agent.role, { harnessId: harness.value, provider, modelId: rest.join('|'), reasoning: effort.value });
  }).catch(fail));
  saveButton.className = 'ghost compact';
  const pickers = makeNode('div', 'team-inline-bar');
  pickers.append(harness, model, effort, saveButton);
  row.append(name, pickers);
  return row;
}

/** `save(role, settings)` stores one member's choice; `fail` shows why it was refused. */
export function memberAgentsCard(agents, harnesses, save, fail) {
  const card = makeNode('section', 'team-card');
  card.dataset.testid = 'team-agents-card';
  card.append(makeNode('h3', '', "Members' agents"), makeNode('p', 'team-muted', 'The harness, model and effort each member runs on. Auto lets Bob choose for every request. A change takes effect from the member\'s next turn.'));
  const members = agents.filter(agent => agent.profile).sort((a, b) => Number(b.coordinator) - Number(a.coordinator));
  if (!members.length) card.append(makeNode('p', 'team-muted', 'No members yet.'));
  if (!harnesses.length) card.append(makeNode('p', 'team-muted', 'The team machine reported no harnesses, so only Auto is offered.'));
  for (const agent of members) card.append(memberRow(agent, harnesses, save, fail));
  return card;
}
