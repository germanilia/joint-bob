// Files attached to a message in a team's chat: a paperclip opens the picker, the chosen files show above the box until
// the message is sent, and each one travels with it for the team's machine to save in the team's project.
import { makeNode } from './relay-ui.js';
import { blobBase64 } from './team-voice.js';

const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024;

export function createTeamFilePicker(fail) {
  let chosen = [];
  const input = makeNode('input');
  input.type = 'file'; input.multiple = true; input.hidden = true; input.dataset.testid = 'team-file-input';
  const button = makeNode('button', 'team-attach');
  button.type = 'button'; button.dataset.testid = 'team-attach'; button.title = 'Attach files'; button.setAttribute('aria-label', 'Attach files');
  button.addEventListener('click', () => input.click());
  const list = makeNode('div', 'team-files'); list.hidden = true; list.dataset.testid = 'team-files';
  function show() {
    list.replaceChildren(...chosen.map((file, index) => {
      const chip = makeNode('span', 'team-file', file.name);
      const remove = makeNode('button', 'team-file-remove', '×');
      remove.type = 'button'; remove.setAttribute('aria-label', `Remove ${file.name}`);
      remove.addEventListener('click', () => { chosen.splice(index, 1); show(); });
      chip.append(remove);
      return chip;
    }));
    list.hidden = !chosen.length;
  }
  input.addEventListener('change', () => {
    const added = [...input.files];
    input.value = '';
    const tooBig = added.find(file => file.size > MAX_BYTES);
    if (tooBig) fail(new Error(`${tooBig.name} is larger than 10 MB.`));
    chosen = [...chosen, ...added.filter(file => file.size <= MAX_BYTES)].slice(0, MAX_FILES);
    if (chosen.length + added.length > MAX_FILES && added.length) fail(new Error(`Attach at most ${MAX_FILES} files to one message.`));
    show();
  });
  return {
    input, button, list,
    names: () => chosen.map(file => file.name),
    /** The chosen files as the team's machine takes them, read only when the message is sent. */
    read: list => Promise.all(list.map(async file => ({ name: file.name, mimeType: file.type || 'application/octet-stream', data: await blobBase64(file) }))),
    clear: () => { chosen = []; show(); },
    restore: files => { chosen = files; show(); },
    chosen: () => [...chosen],
  };
}
