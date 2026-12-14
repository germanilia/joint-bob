// Team memory storage: where long-term memory lives, backups, the daily index check, members' short-term memory,
// and the New team wizard that asks where memory lives before the team is made.
import { api as request } from './api.js';
import { makeButton, makeNode } from './relay-ui.js';
import { createDialog } from './control-team-modals.js';
import { confirmAction, toast } from './shell.js';

const api = (path, options = {}) => request(path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
const tagged = (node, id) => { node.dataset.testid = id; return node; };

const STORES = {
  folder: { icon: '📁', name: 'Folder on the machine', what: 'Markdown files on the team’s machine. Add git to keep every change in a repository.' },
  s3: { icon: '🪣', name: 'Amazon S3', what: 'A bucket you choose. Versioning must be on, so every change can be restored.' },
  gdrive: { icon: '△', name: 'Google Drive', what: 'A Drive folder shared with a service account.' },
  postgres: { icon: '🐘', name: 'Postgres', what: 'A database table, joint_bob_team_memory, created when you test.' },
};
// The secret variable each place needs, as the server checks it.
const NEEDS = { git: 'GH_TOKEN', s3: 'AWS_ACCESS_KEY_ID', gdrive: 'GOOGLE_CREDENTIALS_JSON', postgres: 'DATABASE_URL' };
const BACKUPS = {
  github: { icon: '⎇', name: 'GitHub repository', secret: 'git', placeholder: 'https://github.com/owner/team-memory-backup.git' },
  s3: { icon: '🪣', name: 'Amazon S3', secret: 's3', placeholder: 's3://my-backups/team' },
  gdrive: { icon: '△', name: 'Google Drive', secret: 'gdrive', placeholder: 'Drive folder link or ID' },
};
const SCHEDULES = { hourly: 'Every hour', daily: 'Every day', weekly: 'Every week' };
const when = iso => iso ? new Date(iso).toLocaleString() : 'not yet';

/** Secret accounts as /api/secrets lists them, reduced to what a picker shows: the label and where it fits. */
export const accountsFromSecrets = accounts => accounts
  .map(account => ({ id: account.id, label: account.label, fits: Object.entries(NEEDS).filter(([, name]) => account.variables.some(variable => variable.name === name)).map(([kind]) => kind) }))
  .filter(account => account.fits.length);

function field(label, control) {
  const wrap = makeNode('label', 'team-field');
  wrap.append(makeNode('span', '', label), control);
  return wrap;
}
function textInput(label, value, onInput, placeholder, testid) {
  const input = tagged(makeNode('input'), testid);
  input.value = value ?? '';
  input.placeholder = placeholder ?? '';
  input.addEventListener('input', () => onInput(input.value.trim()));
  return field(label, input);
}
function choice(label, options, value, onChange, testid) {
  const select = tagged(makeNode('select'), testid);
  for (const [id, text] of Object.entries(options)) select.append(new Option(text, id));
  select.value = String(value);
  select.addEventListener('change', () => onChange(select.value));
  return field(label, select);
}
/** Accounts are listed by label only. */
function accountPicker(accounts, kind, value, onChange, testid) {
  const fitting = accounts.filter(account => account.fits.includes(kind));
  if (!fitting.length) return makeNode('p', 'team-error-inline', `Add a secret account with ${NEEDS[kind]} in Settings → Secrets first.`);
  if (!fitting.some(account => account.id === value)) onChange(fitting[0].id);
  return choice('Secret account', Object.fromEntries(fitting.map(account => [account.id, account.label])), value ?? fitting[0].id, onChange, testid);
}

/** The place as the API takes it. */
export function storeFromDraft(draft) {
  if (draft.kind === 'folder') return { kind: 'folder', path: draft.path || null, git: draft.git ? { repo: draft.repo ?? '', secretAccountId: draft.secretAccountId ?? null } : null };
  if (draft.kind === 's3') return { kind: 's3', bucket: draft.bucket ?? '', prefix: draft.prefix ?? '', region: draft.region ?? '', secretAccountId: draft.secretAccountId };
  if (draft.kind === 'gdrive') return { kind: 'gdrive', folderId: /folders\/([A-Za-z0-9_-]+)/.exec(draft.folderId ?? '')?.[1] ?? draft.folderId ?? '', secretAccountId: draft.secretAccountId };
  return { kind: 'postgres', secretAccountId: draft.secretAccountId };
}
const draftFromStore = store => ({ ...store, ...(store.kind === 'folder' ? { git: Boolean(store.git), repo: store.git?.repo, secretAccountId: store.git?.secretAccountId } : {}) });
/** The default folder without git needs no test: it is where memory already is. */
const isDefault = draft => draft.kind === 'folder' && !draft.path && !draft.git;

function describeStore(store, workingCopy) {
  if (store.kind === 'folder') return `${store.path ?? workingCopy}${store.git ? ` · git: ${store.git.repo}` : ''}`;
  if (store.kind === 's3') return `s3://${store.bucket}/${store.prefix} · ${store.region} · versioning on`;
  if (store.kind === 'gdrive') return `Drive folder ${store.folderId}`;
  return 'Postgres table joint_bob_team_memory';
}

/** Picks a place and tests it. onReady(true) once the place is usable: tested, or the default folder.
 * A rejected setting (400, such as a relative folder path) is shown beside the button, so callers keep it out of error reports. */
export function storeChooser(draft, { accounts, test, onReady }) {
  const box = makeNode('div', 'team-store-chooser');
  const paint = () => {
    const cards = makeNode('div', 'team-store-cards');
    for (const [kind, store] of Object.entries(STORES)) {
      const card = tagged(makeNode('button', 'team-store-card'), `team-store-kind-${kind}`);
      card.type = 'button';
      card.setAttribute('aria-pressed', String(draft.kind === kind));
      card.append(makeNode('strong', '', `${store.icon} ${store.name}`), makeNode('small', '', store.what));
      card.addEventListener('click', () => { draft.kind = kind; draft.tested = false; paint(); });
      cards.append(card);
    }
    const status = tagged(makeNode('span', 'team-muted'), 'team-store-test-status');
    const changed = () => { draft.tested = false; status.textContent = ''; onReady(isDefault(draft)); };
    const set = key => value => { draft[key] = value; changed(); };
    const fields = makeNode('div', 'team-store-fields');
    if (draft.kind === 'folder') {
      fields.append(textInput('Folder (leave empty for the team’s own folder)', draft.path, set('path'), '/full/path/to/team-memory', 'team-store-path'));
      const gitRow = makeNode('label', 'team-check-row'), box = tagged(makeNode('input'), 'team-store-git');
      box.type = 'checkbox';
      box.checked = Boolean(draft.git);
      box.addEventListener('change', () => { draft.git = box.checked; changed(); paint(); });
      gitRow.append(box, makeNode('span', '', 'Also keep it in git: every change is committed and pushed'));
      fields.append(gitRow);
      if (draft.git) fields.append(textInput('Repository URL (new, or one other teams use too)', draft.repo, set('repo'), 'https://github.com/owner/team-memory.git', 'team-store-repo'),
        makeNode('p', 'team-muted', 'The team’s files go in its own folder, teams/<team id>/, so several teams can share one repository.'),
        accountPicker(accounts, 'git', draft.secretAccountId, set('secretAccountId'), 'team-store-account'));
    } else if (draft.kind === 's3') {
      draft.region ??= 'us-east-1';
      fields.append(textInput('Bucket', draft.bucket, set('bucket'), 'my-team-memory', 'team-store-bucket'), textInput('Folder in the bucket', draft.prefix, set('prefix'), 'team', 'team-store-prefix'),
        textInput('Region', draft.region, set('region'), 'us-east-1', 'team-store-region'), accountPicker(accounts, 's3', draft.secretAccountId, set('secretAccountId'), 'team-store-account'),
        makeNode('p', 'team-muted', 'Versioning must be on for the bucket. Testing checks it and refuses the bucket until it is.'));
    } else if (draft.kind === 'gdrive') {
      fields.append(textInput('Drive folder link or ID', draft.folderId, set('folderId'), 'https://drive.google.com/drive/folders/…', 'team-store-folder-id'), accountPicker(accounts, 'gdrive', draft.secretAccountId, set('secretAccountId'), 'team-store-account'),
        makeNode('p', 'team-muted', 'Share the folder with the service account’s email as an editor first.'));
    } else fields.append(accountPicker(accounts, 'postgres', draft.secretAccountId, set('secretAccountId'), 'team-store-account'));
    const testButton = makeButton('Test connection', 'team-store-test', async () => {
      status.textContent = 'Testing…';
      try { status.textContent = `✓ ${await test(storeFromDraft(draft))}`; draft.tested = true; onReady(true); }
      catch (error) { status.textContent = `✗ ${error.message}`; draft.tested = false; onReady(false); }
    });
    const row = makeNode('div', 'team-inline-bar');
    row.append(testButton, status);
    if (draft.tested) status.textContent = '✓ Tested';
    fields.append(row);
    box.replaceChildren(makeNode('span', 'team-section-eyebrow', 'Where the team’s long-term memory lives'), cards, fields);
    onReady(draft.tested || isDefault(draft));
  };
  paint();
  return box;
}

function openBackupDialog(accounts, onSave) {
  const { dialog, body } = createDialog('team-backup-dialog', 'Add a backup', 'A dated copy of the whole memory, made on a schedule.');
  const draft = { kind: 'github', target: '', schedule: 'daily', secretAccountId: null };
  const paint = () => {
    const add = makeButton('Add backup', 'team-backup-save', async () => {
      if (!draft.target) { toast.error('Say where to copy to'); return; }
      try { await onSave({ ...draft }); dialog.close(); } catch (error) { toast.error(error.message); }
    }, 'primary compact');
    body.replaceChildren(
      choice('Copy to', Object.fromEntries(Object.entries(BACKUPS).map(([id, kind]) => [id, `${kind.icon} ${kind.name}`])), draft.kind, value => { draft.kind = value; draft.secretAccountId = null; paint(); }, 'team-backup-kind'),
      textInput('Where', draft.target, value => { draft.target = value; }, BACKUPS[draft.kind].placeholder, 'team-backup-target'),
      ...(draft.kind === 'github' ? [makeNode('p', 'team-muted', 'Copies go in the team’s own folder, teams/<team id>/, so several teams can back up to one repository.')] : []),
      accountPicker(accounts, BACKUPS[draft.kind].secret, draft.secretAccountId, value => { draft.secretAccountId = value; }, 'team-backup-account'),
      choice('When', SCHEDULES, draft.schedule, value => { draft.schedule = value; }, 'team-backup-schedule'),
      add,
    );
  };
  paint();
}

function backupList(backups, accounts, { onAdd, onRun, onRemove }) {
  const box = tagged(makeNode('div', 'team-backups'), 'team-backups');
  const label = id => accounts.find(account => account.id === id)?.label ?? 'secret account';
  for (const backup of backups) {
    const row = tagged(makeNode('div', 'team-conn-row'), 'team-backup-row');
    const info = makeNode('div', '');
    const last = backup.lastRunAt ? `last: ${when(backup.lastRunAt)} ${backup.lastOk ? '✓' : '✗'}` : 'last: not yet';
    info.append(makeNode('strong', '', `${BACKUPS[backup.kind].icon} ${BACKUPS[backup.kind].name}`), makeNode('p', 'team-muted', `${backup.target} · ${label(backup.secretAccountId)}`), makeNode('p', 'team-muted', `${SCHEDULES[backup.schedule]} · ${last}`));
    if (backup.lastMessage) info.append(makeNode('p', backup.lastOk ? 'team-muted' : 'team-error-inline', backup.lastMessage));
    const actions = makeNode('div', 'team-row-actions');
    if (onRun) actions.append(makeButton('Run now', 'team-backup-run', () => onRun(backup)));
    actions.append(makeButton('Remove', 'team-backup-remove', () => onRemove(backup)));
    row.append(info, actions);
    box.append(row);
  }
  if (!backups.length) box.append(makeNode('div', 'team-empty-box', 'No backup yet: the memory exists in one place only.'));
  box.append(makeButton('+ Add a backup', 'team-backup-add', () => openBackupDialog(accounts, onAdd)));
  return box;
}

function checkSummary(check) {
  if (!check) return 'Runs once a day. Not run yet.';
  return `${when(check.at)} · ${check.results.map(result => result.error ? `${result.where}: ✗ ${result.error}`
    : `${result.where}: ${result.rewritten.length ? `${result.rewritten.length} file${result.rewritten.length === 1 ? '' : 's'} rewritten` : 'all files match'}, ${result.indexes} index${result.indexes === 1 ? '' : 'es'}${result.stray.length ? `, stray: ${result.stray.join(', ')}` : ''}`).join(' · ')}`;
}

/** The Storage tab of the team workspace. */
export async function renderStoragePanel(panel, url, fail) {
  const view = await api(`${url}/storage`);
  const repaint = () => renderStoragePanel(panel, url, fail).catch(fail);
  const act = fn => () => Promise.resolve().then(fn).then(repaint).catch(fail);
  const { storage, workingCopy, secretAccounts: accounts } = view;
  const wrap = makeNode('div', 'team-settings-stack');
  wrap.append(makeNode('h2', '', 'Storage'), makeNode('p', 'team-muted', 'Where the team’s memory lives, where copies go, and how much each member keeps in mind.'));

  const where = makeNode('section', 'team-card');
  const row = makeNode('div', 'team-conn-row'), info = makeNode('div', '');
  info.append(makeNode('strong', '', `${STORES[storage.store.kind].icon} ${STORES[storage.store.kind].name}`), tagged(makeNode('p', 'team-muted', describeStore(storage.store, workingCopy)), 'team-storage-where'));
  row.append(info, makeButton('Change', 'team-storage-change', () => openStoreDialog(url, storage.store, accounts, repaint)));
  where.append(makeNode('h3', '', 'Stored in'), row);
  if (view.pending) where.append(tagged(makeNode('p', 'team-error-inline', `${view.pending} change${view.pending === 1 ? '' : 's'} wait to be copied (retried every minute and on Check now): ${view.pendingError}`), 'team-storage-pending'));
  wrap.append(where);

  const backups = makeNode('section', 'team-card');
  backups.append(makeNode('h3', '', 'Backups'), backupList(storage.backups, accounts, {
    onAdd: async draft => { await api(`${url}/storage/backups`, { method: 'POST', body: draft }); toast('Backup added'); await repaint(); },
    onRun: act(async backup => { const { backup: done } = await api(`${url}/storage/backups/${backup.id}/run`, { method: 'POST' }); (done.lastOk ? toast : toast.error)(done.lastMessage); }),
    onRemove: act(async backup => {
      if (!await confirmAction({ eyebrow: 'Team memory', title: 'Remove this backup?', message: 'Copies already made stay where they are.', confirmLabel: 'Remove', destructive: true })) return;
      await api(`${url}/storage/backups/${backup.id}`, { method: 'DELETE' });
    }),
  }));
  wrap.append(backups);

  const check = makeNode('section', 'team-card');
  const checkRow = makeNode('div', 'team-conn-row'), checkInfo = makeNode('div', '');
  checkInfo.append(makeNode('strong', '', 'Daily index check'), makeNode('p', 'team-muted', 'Compares the files with the saved revisions, rewrites missing or changed ones, reports stray files and rebuilds each folder’s INDEX.md. No AI.'), tagged(makeNode('p', 'team-muted', checkSummary(storage.check)), 'team-storage-check-result'));
  checkRow.append(checkInfo, makeButton('Check now', 'team-storage-check', act(async () => { await api(`${url}/storage/check`, { method: 'POST' }); toast('Index check done'); })));
  check.append(makeNode('h3', '', 'Index check'), checkRow);
  wrap.append(check);

  const short = makeNode('section', 'team-card');
  const saveLimits = act(async () => { await api(`${url}/storage/short-term`, { method: 'PUT', body: limits }); toast('Short-term memory limits saved'); });
  const limits = { ...storage.shortTerm };
  const bar = makeNode('div', 'team-inline-bar');
  bar.append(
    choice('Notes kept per member', Object.fromEntries([5, 10, 20, 40, 80].map(n => [n, `${n} notes`])), limits.maxItems, value => { limits.maxItems = Number(value); saveLimits(); }, 'team-short-term-max'),
    choice('Keep notes for', Object.fromEntries([1, 3, 7, 14, 30].map(n => [n, n === 1 ? '1 day' : `${n} days`])), limits.days, value => { limits.days = Number(value); saveLimits(); }, 'team-short-term-days'),
  );
  short.append(makeNode('h3', '', 'Short-term memory'), makeNode('p', 'team-muted', 'Each member has its own short-term notes, given only to that member with every request. Older or extra notes are dropped.'), bar);
  wrap.append(short);
  panel.replaceChildren(wrap);
}

function openStoreDialog(url, store, accounts, done) {
  const { dialog, body } = createDialog('team-store-dialog', 'Move the memory', 'Joint Bob tests the new place, copies every topic there, then switches. The old place is left as it was.');
  const go = makeButton('Copy and switch', 'team-store-save', async () => {
    go.disabled = true;
    try { await api(`${url}/storage/store`, { method: 'PUT', body: { store: storeFromDraft(draft) } }); dialog.close(); toast('Memory moved'); await done(); }
    catch (error) { toast.error(error.message); go.disabled = false; }
  }, 'primary compact');
  const draft = { ...draftFromStore(store), tested: false };
  body.append(storeChooser(draft, { accounts, test: async value => (await api(`${url}/storage/test`, { method: 'POST', quietStatuses: [400], body: { store: value } })).message, onReady: ok => { go.disabled = !ok; } }), go);
}

/** A member's short-term notes; without `only`, member chips pick whose. */
export function shortTermBlock(url, roles, { only = null, onTyping = () => {} } = {}) {
  const box = tagged(makeNode('section', 'team-short-term'), only ? 'team-member-short-term' : 'team-short-term');
  let who = only ?? roles[0];
  const paint = async () => {
    if (!who) { box.replaceChildren(); return; }
    const header = [makeNode('span', 'team-section-eyebrow', only ? 'Short-term memory' : 'Short-term memory · each member’s own'), makeNode('p', 'team-muted', `Only /${who} gets these, with every request it works on.`)];
    if (!box.childElementCount) box.replaceChildren(...header);
    const { notes } = await api(`${url}/memory/short-term?role=${encodeURIComponent(who)}`);
    const parts = [...header];
    if (!only) {
      const chips = makeNode('div', 'team-member-chips');
      for (const role of roles) {
        const chip = tagged(makeNode('button', 'team-member-chip', `/${role}`), `team-short-term-chip-${role}`);
        chip.type = 'button';
        chip.setAttribute('aria-pressed', String(role === who));
        chip.addEventListener('click', () => { who = role; void paint(); });
        chips.append(chip);
      }
      parts.push(chips);
    }
    const list = makeNode('div', 'team-short-term-list');
    for (const note of notes) {
      const row = tagged(makeNode('div', 'team-conn-row'), 'team-short-term-note');
      row.append(makeNode('span', '', note.text), makeButton('✕', `team-short-term-remove-${note.id}`, async () => {
        await api(`${url}/memory/short-term/${note.id}`, { method: 'DELETE', body: { role: who } });
        await paint();
      }));
      list.append(row);
    }
    if (!notes.length) list.append(makeNode('p', 'team-muted', `Nothing in mind right now. /${who} adds notes here as it works.`));
    const input = tagged(makeNode('input'), 'team-short-term-input');
    input.placeholder = `Add something /${who} should keep in mind…`;
    input.addEventListener('input', () => onTyping(Boolean(input.value)));
    const add = makeButton('Add', 'team-short-term-add', async () => {
      if (!input.value.trim()) return;
      await api(`${url}/memory/short-term`, { method: 'POST', body: { role: who, text: input.value } });
      onTyping(false);
      await paint();
    });
    const addRow = makeNode('div', 'team-inline-bar');
    addRow.append(input, add);
    box.replaceChildren(...parts, list, addRow);
  };
  paint().catch(error => box.replaceChildren(makeNode('p', 'team-error-inline', error.message)));
  return box;
}

/** New team: Name → Memory → Backups. Resolves with the plan, or null when the person cancels. */
export function openNewTeamWizard({ clusterId, clusters, allowLocal }) {
  return new Promise(resolve => {
    const { dialog, body, head } = createDialog('team-wizard', 'New team', 'A Chief and the members you give it. Memory and backups can be changed later in the Storage tab.');
    let step = 0, accounts = [], result = null;
    const scopes = Object.fromEntries(clusters.map(cluster => [cluster.id, cluster.name]));
    if (allowLocal) scopes[''] = 'Only me on this machine';
    const plan = { clusterId: clusterId ?? (allowLocal ? undefined : clusters[0].id), name: '', store: { kind: 'folder', tested: false }, backups: [] };
    const steps = ['Name', 'Memory', 'Backups'];
    const stepsRow = makeNode('ol', 'team-wizard-steps');
    head.querySelector('.team-modal-titles').append(stepsRow);
    dialog.addEventListener('close', () => resolve(result));
    const paint = () => {
      stepsRow.replaceChildren(...steps.map((name, index) => makeNode('li', index < step ? 'done' : index === step ? 'now' : '', `${index < step ? '✓' : index + 1} ${name}`)));
      const back = makeButton(step ? 'Back' : 'Cancel', 'team-wizard-back', () => { if (step) { step -= 1; paint(); } else dialog.close(); });
      const last = step === steps.length - 1;
      const next = makeButton(last ? 'Create team' : 'Next', last ? 'team-wizard-create' : 'team-wizard-next', () => {
        if (!last) { step += 1; paint(); return; }
        result = { clusterId: plan.clusterId, name: plan.name, store: storeFromDraft(plan.store), backups: plan.backups };
        dialog.close();
      }, 'primary compact');
      const content = makeNode('div', 'team-wizard-body');
      if (step === 0) {
        const placeholder = () => plan.clusterId ? scopes[plan.clusterId] : 'Local team';
        const name = textInput('Name', plan.name, value => { plan.name = value; }, placeholder(), 'team-wizard-name');
        content.append(name);
        if (Object.keys(scopes).length > 1) content.append(choice('Who can use this team?', scopes, plan.clusterId ?? '', value => {
          plan.clusterId = value || undefined;
          name.querySelector('input').placeholder = placeholder();
        }, 'team-wizard-access'));
      }
      else if (step === 1) content.append(storeChooser(plan.store, { accounts, test: async store => (await api('/api/assistant-teams/storage-test', { method: 'POST', quietStatuses: [400], body: { clusterId: plan.clusterId, store } })).message, onReady: ok => { next.disabled = !ok; } }));
      else {
        const holder = makeNode('div', '');
        const repaint = () => holder.replaceChildren(makeNode('p', 'team-muted', 'Optional. Without a backup the memory exists in one place only.'), backupList(plan.backups, accounts, {
          onAdd: async draft => { plan.backups.push(draft); repaint(); },
          onRemove: backup => { plan.backups.splice(plan.backups.indexOf(backup), 1); repaint(); },
        }));
        repaint();
        content.append(holder);
      }
      const footer = makeNode('div', 'team-row-actions team-wizard-footer');
      footer.append(makeNode('span', 'team-muted', `Step ${step + 1} of ${steps.length}`), back, next);
      body.replaceChildren(content, footer);
    };
    paint();
    api('/api/secrets').then(({ accounts: all }) => { accounts = accountsFromSecrets(all); if (step) paint(); }).catch(() => undefined);
  });
}

/** After the team is made: the chosen place and backups. A failure leaves memory in the team's own folder, said so. */
export async function applyNewTeamStorage(url, plan) {
  try {
    if (!isDefault(plan.store.kind === 'folder' ? { kind: 'folder', path: plan.store.path, git: plan.store.git } : plan.store)) await api(`${url}/storage/store`, { method: 'PUT', body: { store: plan.store } });
    for (const backup of plan.backups) await api(`${url}/storage/backups`, { method: 'POST', body: backup });
  } catch (error) { toast.error(`The team was made, but its storage was not set: ${error.message}. Set it in the Storage tab.`); }
}
