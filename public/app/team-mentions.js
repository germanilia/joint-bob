// Typing "@" in a team's message box lists its members; a message that starts with @role goes to that member.

/** Kept free of other app modules so its matching can be tested outside a browser. */
function makeNode(tag, className, content) {
  const node = document.createElement(tag);
  node.className = className;
  if (content) node.textContent = content;
  return node;
}

/** The member a message's leading @name calls (its role, or @chief for the coordinator), with the rest of the message. */
export function leadingMention(message, members) {
  const match = message.match(/^@(\w+)(?:\s+|$)/);
  if (!match) return null;
  const alias = match[1].toLowerCase();
  const member = members.find(m => m.role.toLowerCase() === alias) || (alias === 'chief' ? members.find(m => m.coordinator) : undefined);
  return member ? { member, rest: message.slice(match[0].length).trim() } : null;
}

/** Members whose role or name starts with what was typed after "@". */
export function mentionMatches(typed, members) {
  const start = typed.toLowerCase();
  return members.filter(m => m.role.toLowerCase().startsWith(start) || (m.name || '').toLowerCase().startsWith(start));
}

/**
 * The list shown while an "@word" is being typed at the caret. Arrow keys move, Enter or Tab picks, Escape closes.
 * Call before any other keydown listener on the box, so picking a member never also sends the message.
 */
export function attachMentionPicker(text, members) {
  const list = makeNode('div', 'team-mentions');
  list.hidden = true; list.dataset.testid = 'team-mentions'; list.setAttribute('role', 'listbox');
  let shown = [], active = 0;
  const close = () => { list.hidden = true; shown = []; };
  const typedAtCaret = () => text.value.slice(0, text.selectionStart).match(/(?:^|\s)@(\w*)$/);
  function choose(member) {
    const caret = text.selectionStart;
    const before = text.value.slice(0, caret).replace(/@\w*$/, `@${member.role} `);
    text.value = before + text.value.slice(caret).replace(/^ +/, '');
    text.setSelectionRange(before.length, before.length);
    text.focus();
    close();
  }
  function update() {
    const typed = typedAtCaret();
    shown = typed ? mentionMatches(typed[1], members()) : [];
    if (!shown.length) return close();
    active = Math.min(active, shown.length - 1);
    list.replaceChildren(...shown.map((member, index) => {
      const option = makeNode('button', `team-mention${index === active ? ' active' : ''}`, `@${member.role}`);
      option.type = 'button'; option.setAttribute('role', 'option'); option.setAttribute('aria-selected', String(index === active));
      const about = member.coordinator ? `Chief${member.name ? ` — ${member.name}` : ''}` : member.name;
      if (about) option.append(makeNode('span', 'team-muted', about));
      // mousedown, not click: the box keeps its focus and caret while the member is picked.
      option.addEventListener('mousedown', event => { event.preventDefault(); choose(member); });
      return option;
    }));
    list.hidden = false;
  }
  text.addEventListener('input', () => { active = 0; update(); });
  text.addEventListener('click', update);
  text.addEventListener('blur', close);
  text.addEventListener('keydown', event => {
    if (list.hidden || event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      update();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault(); event.stopImmediatePropagation();
      choose(shown[active]);
    } else if (event.key === 'Escape') {
      event.preventDefault(); close();
    }
  });
  return list;
}
