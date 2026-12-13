// Agent (harness, model and effort) selector used in Settings → Agents and in Members & Work.
// Auto leaves the choice to Bob's routing. The choices come from the team machine's catalog.
import { makeNode, makeButton } from './relay-ui.js';

import {api} from "./api.js";
import {modelOrder} from "./model-order.js";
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

function fieldBox(labelText, control, extraClass = '') {
  const wrap = makeNode('label', `team-agent-field${extraClass ? ` ${extraClass}` : ''}`);
  wrap.append(makeNode('span', 'team-agent-field-label', labelText), control);
  return wrap;
}

/** Reusable harness/model/effort editor for one member (used in Members & Work and Settings → Agents). */
export function memberAgentEditor(agent, harnesses, save, fail, { showIdentity = true } = {}) {
  const current = agent.profile?.executionSettings ?? null;
  const order=structuredClone(current?.preferredModels??[]);
  const pool=makeNode("select");
  pool.append(new Option("Inherit",""));
  if(current?.providerPoolId) pool.append(new Option("Saved pool",current.providerPoolId,true,true));
  api("/api/provider-profiles/pools").then(({pools})=>{
    pool.replaceChildren(new Option("Inherit",""),...pools.filter(p=>p.automationSelectable || p.id===current?.providerPoolId).map(p=>new Option(p.name,p.id)));
    pool.value=current?.providerPoolId??"";
  }).catch(fail);
  const readyHarnesses = harnesses.filter(item => item.ready);
  const row = makeNode('div', `team-agent-row${showIdentity ? '' : ' is-embedded'}`);
  row.dataset.testid = `team-agent-${agent.role}`;

  const top = makeNode('div', 'team-agent-top');
  if (showIdentity) {
    const name = makeNode('div', 'team-agent-who');
    name.append(
      makeNode('strong', '', agent.profile?.name ?? agent.role),
      makeNode('code', 'team-inline-code', `/${agent.role}`),
      ...(agent.coordinator ? [makeNode('span', 'team-pill state-done', 'Chief')] : []),
    );
    top.append(name);
  } else {
    const summary = makeNode('div', 'team-agent-who');
    summary.append(makeNode('strong', '', 'Agent & model'));
    top.append(summary);
  }

  const modeGroup = makeNode('div', 'team-segmented');
  modeGroup.setAttribute('role', 'group');
  modeGroup.setAttribute('aria-label', `Mode for /${agent.role}`);
  const autoBtn = makeNode('button', 'team-seg-btn', 'Auto');
  autoBtn.type = 'button';
  autoBtn.dataset.testid = 'team-agent-mode-auto';
  const specificBtn = makeNode('button', 'team-seg-btn', 'Specific');
  specificBtn.type = 'button';
  specificBtn.dataset.testid = 'team-agent-mode-specific';
  specificBtn.disabled = !readyHarnesses.length && !current;
  modeGroup.append(autoBtn, specificBtn);
  top.append(modeGroup);

  const harness = makeNode('select');
  harness.dataset.testid = 'team-agent-harness';
  harness.setAttribute('aria-label', `Harness for /${agent.role}`);
  harness.append(new Option('Auto (Bob chooses)', AUTO), ...readyHarnesses.map(item => new Option(item.label, item.harnessId)));
  if (current && ![...harness.options].some(option => option.value === current.harnessId)) {
    harness.append(new Option(`${current.harnessId} (unavailable)`, current.harnessId));
  }
  harness.value = current?.harnessId ?? AUTO;

  const model = makeNode('select');
  model.dataset.testid = 'team-agent-model';
  model.setAttribute('aria-label', `Model for /${agent.role}`);

  const effort = makeNode('select');
  effort.dataset.testid = 'team-agent-effort';
  effort.setAttribute('aria-label', `Effort for /${agent.role}`);

  const harnessWrap = fieldBox('Harness', harness);
  const modelWrap = fieldBox('Model', model);
  const effortWrap = fieldBox('Effort', effort);
  const autoNote = makeNode('div', 'team-agent-auto-note', 'Bob chooses the best harness, model, and effort for each request.');

  const savedSig = current ? `${current.harnessId}|${current.provider}|${current.modelId}|${current.reasoning}` : AUTO;
  const currentSig = () => (harness.value === AUTO ? AUTO : `${harness.value}|${model.value}|${effort.value}`);

  const saveButton = makeButton('Save', 'team-agent-save', () => Promise.resolve().then(() => {
    const assignment={providerPoolId:pool.value||null,preferredModels:order};
    if (harness.value === AUTO) {
      if(!pool.value&&!order.length) return save(agent.role,null);
      const first=readyHarnesses.find(h=>h.models?.length);
      if(!first) throw new Error("Choose an available harness");
      const model=first.models[0];
      return save(agent.role,{...assignment,harnessId:first.harnessId,provider:model.provider,modelId:model.modelId,reasoning:"default"});
    }
    const [provider, ...rest] = model.value.split('|');
    if (!rest.length || !effort.value) throw new Error(`Choose a model and effort for /${agent.role}.`);
    return save(agent.role, { ...assignment, harnessId: harness.value, provider, modelId: rest.join('|'), reasoning: effort.value });
  }).catch(fail));

  const picked = () => harnesses.find(item => item.harnessId === harness.value);
  const sync = () => {
    const isAuto = harness.value === AUTO;
    modelWrap.hidden = effortWrap.hidden = model.hidden = effort.hidden = isAuto;
    autoNote.hidden = !isAuto;
    autoBtn.classList.toggle('active', isAuto);
    autoBtn.setAttribute('aria-pressed', String(isAuto));
    specificBtn.classList.toggle('active', !isAuto);
    specificBtn.setAttribute('aria-pressed', String(!isAuto));
    const dirty = currentSig() !== savedSig;
    saveButton.className = dirty ? 'primary compact team-agent-save-btn' : 'ghost compact team-agent-save-btn';
  };

  fillModels(model, effort, picked(), current ? `${current.provider}|${current.modelId}` : '');
  if (current) fillEfforts(effort, picked(), model.value, current.reasoning);
  sync();

  autoBtn.addEventListener('click', () => {
    if (harness.value === AUTO) return;
    harness.value = AUTO;
    fillModels(model, effort, undefined, '');
    sync();
  });
  specificBtn.addEventListener('click', () => {
    if (harness.value !== AUTO) return;
    const first = readyHarnesses[0]?.harnessId;
    if (!first) return;
    harness.value = first;
    fillModels(model, effort, picked(), '');
    sync();
  });
  harness.addEventListener('change', () => { fillModels(model, effort, picked(), ''); sync(); });
  model.addEventListener('change', () => { fillEfforts(effort, picked(), model.value); sync(); });
  effort.addEventListener('change', () => sync());

  const grid = makeNode('div', 'team-agent-grid');
  grid.append(harnessWrap, modelWrap, effortWrap, autoNote, saveButton);
  row.append(top, grid, fieldBox("Pool",pool),modelOrder(order,harnesses.flatMap(h=>h.models??[])));
  return row;
}

/** `save(role, settings)` stores one member's choice; `fail` shows why it was refused. */
export function memberAgentsCard(agents, harnesses, save, fail) {
  const card = makeNode('section', 'team-card team-agents-card');
  card.dataset.testid = 'team-agents-card';
  card.append(
    makeNode('h3', '', "Members' agents"),
    makeNode('p', 'team-muted', 'Choose Auto to let Bob pick per request, or pin a specific harness, model, and effort. Changes take effect on the member\'s next turn.'),
  );
  const members = agents.filter(agent => agent.profile).sort((a, b) => Number(b.coordinator) - Number(a.coordinator));
  if (!members.length) card.append(makeNode('p', 'team-muted', 'No members yet.'));
  if (!harnesses.length) card.append(makeNode('p', 'team-muted', 'The team machine reported no harnesses, so only Auto is offered.'));
  const list = makeNode('div', 'team-agent-list');
  for (const agent of members) list.append(memberAgentEditor(agent, harnesses, save, fail));
  card.append(list);
  return card;
}
