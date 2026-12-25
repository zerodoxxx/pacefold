// The ⌘K command palette: a combobox over a listbox. It keeps nothing between openings.
import {icon} from './icons.js';

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
export const shortcutHint = mac ? '⌘K' : 'Ctrl K';
export const shortcutKeys = mac ? 'Meta+K' : 'Control+K';
const isShortcut = event => event.key?.toLowerCase() === 'k' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
  !event.altKey && !event.shiftKey;
const groupNames = ['Pages', 'Actions'];

const inOrder = (query, text) => {
  let at = 0;
  for (const letter of text) if (letter === query[at]) at++;
  return at === query.length;
};
// Lower is better: the name starts with the text, a word in it does, an alias does, then letters in order.
function rank(query, {label, aliases = []}) {
  const name = label.toLowerCase();
  if (name.startsWith(query)) return 0;
  if (` ${name.replace(/[^\p{L}\p{N}]+/gu, ' ')}`.includes(` ${query}`)) return 1;
  if (aliases.some(alias => alias.startsWith(query))) return 2;
  if (inOrder(query, name)) return 3;
  return aliases.some(alias => inOrder(query, alias)) ? 4 : null;
}

const element = (tag, className, attributes = {}) => {
  const node = document.createElement(tag);
  node.className = className;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
};

// commands() lists what can run now. A command with stays leaves the person on the page, so focus goes back.
export function createPalette({commands, onOpen, restoreFocus}) {
  let view;

  function close({restore = true} = {}) {
    if (!view) return;
    const {layer, box, opener} = view;
    view = undefined;
    layer.remove();
    box.remove();
    if (restore) restoreFocus(opener);
  }

  function run(command) {
    const {opener} = view;
    close({restore: false});
    command.run();
    if (command.stays) restoreFocus(opener);
  }

  function open(opener = document.activeElement) {
    if (view) return;
    onOpen?.();
    const items = commands();
    const layer = element('div', 'pf-palette-layer');
    const box = element('div', 'pf-palette', {role: 'dialog', 'aria-label': 'Command palette'});
    const search = element('div', 'pf-palette__search');
    const input = element('input', '', {
      role: 'combobox', 'aria-label': 'Search pages and actions', 'aria-autocomplete': 'list', 'aria-controls': 'pf-palette-list',
      placeholder: 'Search', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false'
    });
    const list = element('div', 'pf-palette__list', {id: 'pf-palette-list', role: 'listbox', 'aria-label': 'Results'});
    const empty = element('p', 'pf-palette__empty', {role: 'status'});
    search.append(icon('search'), input);
    box.append(search, list, empty);
    let shown = [], active = 0;

    function select(index, scroll = true) {
      shown[active]?.row.setAttribute('aria-selected', 'false');
      active = index;
      const row = shown[active]?.row;
      if (!row) { input.removeAttribute('aria-activedescendant'); return; }
      row.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', row.id);
      if (!scroll) return;
      if (active) row.scrollIntoView({block: 'nearest'});
      else list.scrollTop = 0;
    }

    function render() {
      const query = input.value.trim().toLowerCase();
      const matches = items.map((command, id) => ({command, id, rank: query ? rank(query, command) : 0})).filter(match => match.rank !== null);
      const groups = groupNames.map(name => ({name, matches: matches.filter(match => match.command.group === name).sort((a, b) => a.rank - b.rank)}))
        .filter(group => group.matches.length)
        // The group holding the best match comes first, so Enter runs that match. A tie keeps Pages first.
        .sort((a, b) => a.matches[0].rank - b.matches[0].rank);
      shown = [];
      list.replaceChildren(...groups.map(group => {
        const titleId = `pf-palette-${group.name.toLowerCase()}`;
        const section = element('div', '', {role: 'group', 'aria-labelledby': titleId});
        const title = element('div', 'pf-palette__group', {id: titleId, role: 'presentation'});
        title.textContent = group.name;
        section.append(title, ...group.matches.map(({command, id}) => {
          const row = element('div', 'pf-palette__option', {id: `pf-palette-option-${id}`, role: 'option', 'aria-selected': 'false'});
          const label = element('span', 'pf-palette__label');
          label.textContent = command.label;
          const hint = element('span', 'pf-palette__hint');
          hint.textContent = command.hint || '';
          row.append(icon(command.icon), label, hint);
          row.addEventListener('pointermove', () => {
            const index = shown.findIndex(item => item.row === row);
            if (index !== active) select(index, false);
          });
          row.addEventListener('click', () => run(command));
          shown.push({command, row});
          return row;
        }));
        return section;
      }));
      list.hidden = !shown.length;
      input.setAttribute('aria-expanded', String(shown.length > 0));
      empty.textContent = shown.length ? '' : `No matches for “${input.value.trim()}”.`;
      active = 0;
      select(0);
    }

    input.addEventListener('input', render);
    layer.addEventListener('mousedown', event => event.preventDefault());
    layer.addEventListener('click', () => close());
    // Focus stays in the input. The list itself is left alone so its scrollbar can be dragged.
    box.addEventListener('mousedown', event => { if (event.target !== input && event.target !== list) event.preventDefault(); });
    list.addEventListener('mouseup', () => input.focus({preventScroll: true}));
    view = {layer, box, input, opener, key(event) {
      if (event.key === 'Escape') close();
      // The input is the only tab stop: the options are reached with the arrows.
      else if (event.key === 'Tab') input.focus();
      else if (event.key === 'ArrowDown') select((active + 1) % (shown.length || 1));
      else if (event.key === 'ArrowUp') select((active - 1 + shown.length) % (shown.length || 1));
      else if (event.key === 'Home' && !event.shiftKey) select(0);
      else if (event.key === 'End' && !event.shiftKey) select(Math.max(0, shown.length - 1));
      else if (event.key === 'Enter') { if (shown[active]) run(shown[active].command); }
      else return false;
      return true;
    }};
    document.body.append(layer, box);
    render();
    input.focus({preventScroll: true});
  }

  // Capture, so that while open the keys work wherever focus is and nothing underneath reacts to them.
  document.addEventListener('keydown', event => {
    if (isShortcut(event)) {
      event.preventDefault();
      if (event.repeat) return;
      if (view) close();
      else open();
      return;
    }
    if (!view || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const {input} = view;
    if (view.key(event)) {
      event.preventDefault();
      event.stopPropagation();
    } else if (document.activeElement !== input) input.focus({preventScroll: true});
  }, true);
  // The page that arrives takes focus.
  window.addEventListener('hashchange', () => close({restore: false}));

  return {open};
}
