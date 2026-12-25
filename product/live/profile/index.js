// The Profile page. The profile itself is stored in the Today journal, in the same shape as before.
import {refreshFieldValidity, toast} from '../ui.js';

const preferences = [
  ['timing', 'Preferred time', ['Morning', 'Afternoon', 'Evening', 'Flexible']],
  ['availability', 'Time available', ['5 minutes', '15 minutes', '30+ minutes', 'Varies']],
  ['focus', 'Focus', ['Training', 'Nutrition', 'Quit', 'Patterns', 'Routine']],
  ['coaching', 'Coaching style', ['Brief', 'Explained']]
];
const fields = [
  ['name', 'Name'], ['goals', 'Goals'], ['routine', 'Prior routine'],
  ['fallback', 'A fallback for disrupted days'], ['targetWeight', 'Target weight in kg'],
  ['training', 'Training preferences'], ['food', 'Food preferences'], ['wellbeing', 'Wellbeing notes']
];
let pendingDraft = null;

const el = (tag, textContent = '', className = '') => Object.assign(document.createElement(tag), {textContent, className});
const object = value => value && typeof value === 'object' ? value : {};
const cleaned = profile => {
  const copy = structuredClone(profile);
  for (const [key] of fields) if (typeof copy[key] === 'string' && !copy[key].trim()) delete copy[key];
  return copy;
};
const same = (a, b) => JSON.stringify(cleaned(a)) === JSON.stringify(cleaned(b));

function field(name, title, control) {
  const wrap = el('div', '', 'pf-field');
  const label = el('label', title);
  control.id = 'profile-' + name; control.name = name; label.htmlFor = control.id;
  wrap.append(label, control);
  return wrap;
}

function section(title, ...content) {
  const node = el('section');
  node.append(el('h2', title), ...content);
  return node;
}

// The shell keeps these radios and the sidebar's in step.
function appearance() {
  const group = el('fieldset', '', 'pf-segmented');
  group.append(el('legend', 'Appearance', 'pf-visually-hidden'));
  for (const [value, title] of [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]) {
    const label = el('label');
    const radio = el('input');
    Object.assign(radio, {type: 'radio', name: 'profile-appearance', value, autocomplete: 'off', checked: value === 'system'});
    label.append(radio, el('span', title));
    group.append(label);
  }
  return section('Appearance', group);
}

export function mount(host, ctx) {
  const header = el('header', '', 'pf-page-header');
  header.append(el('h1', 'Profile'), el('p', 'All fields are optional and saved locally on this Mac. Clear a field or choose Not set, then save to remove it.'));
  const rest = [appearance(), section('Privacy', el('p', 'Online Coach and goal suggestions share selected details when you ask.', 'profile-privacy'))];
  const source = ctx.get('today');
  if (Number.isInteger(source.version) && source.version > 1) {
    host.append(header, el('p', 'This journal was created by a newer version. Update Pacefold to open it.'), ...rest);
    return () => host.replaceChildren();
  }

  let saved = object(source.profile);
  let draft = structuredClone(pendingDraft ?? saved);
  let busy = false;
  let disposed = false;
  let detachedDraft = null;
  const form = el('form', '', 'profile-form');
  const grid = el('div', '', 'profile-fields');
  const recovery = el('p', 'Your unsaved changes are still here.', 'profile-recovery');
  recovery.hidden = !pendingDraft;
  const status = el('p', '', 'profile-status');
  status.setAttribute('role', 'status');

  const controls = [];
  for (const [key, title, options] of preferences) {
    const control = el('select');
    for (const value of ['', ...options]) control.append(Object.assign(el('option', value || 'Not set'), {value}));
    control.addEventListener('change', () => {
      const chosen = {...object(draft.preferences)};
      if (control.value) chosen[key] = control.value; else delete chosen[key];
      if (Object.keys(chosen).length) draft.preferences = chosen; else delete draft.preferences;
    });
    controls.push(() => { control.value = options.includes(draft.preferences?.[key]) ? draft.preferences[key] : ''; });
    grid.append(field(key, title, control));
  }
  for (const [key, title] of fields) {
    const control = el('input');
    control.type = 'text';
    if (key === 'targetWeight') Object.assign(control, {type: 'number', min: '0.1', step: 'any', inputMode: 'decimal'});
    control.addEventListener('input', () => { draft[key] = control.value; });
    controls.push(() => {
      control.value = typeof draft[key] === 'string' ? draft[key] : '';
      if (key === 'targetWeight') refreshFieldValidity(control);
    });
    const wrap = field(key, title, control);
    if (key === 'targetWeight') wrap.append(Object.assign(el('p', 'Enter a number of 0.1 or more.', 'pf-field__error'), {id: 'profile-weight-error'}));
    grid.append(wrap);
  }
  const fill = () => { for (const apply of controls) apply(); };

  const save = el('button', 'Save profile', 'pf-btn pf-btn--primary');
  save.type = 'submit';
  const cancel = el('button', 'Cancel changes', 'pf-btn pf-btn--quiet');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    recovery.hidden = true;
    status.textContent = '';
    if (same(draft, saved)) return;
    const discarded = draft;
    draft = structuredClone(saved);
    pendingDraft = null;
    fill();
    toast('Changes discarded', {actionLabel: 'Undo', onAction: () => { draft = discarded; fill(); }});
  });
  const actions = el('div', '', 'profile-actions');
  actions.append(save, cancel);
  form.append(recovery, grid, actions, status);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    cancel.disabled = true;
    save.setAttribute('aria-busy', 'true');
    status.textContent = '';
    const profile = cleaned(draft);
    const latest = ctx.get('today');
    try {
      await ctx.save('today', {...latest, version: 1, profile, days: object(latest.days)});
      saved = profile;
      if (!disposed || (pendingDraft === detachedDraft && detachedDraft && same(detachedDraft, profile))) pendingDraft = null;
      recovery.hidden = true;
      // Keep anything typed while the save was running.
      if (same(draft, profile)) { draft = structuredClone(profile); fill(); }
      toast('Profile saved');
    } catch {
      status.textContent = 'Could not save. Your changes are still here. Try again.';
    } finally {
      busy = false;
      cancel.disabled = false;
      save.removeAttribute('aria-busy');
    }
  });

  fill();
  host.append(header, form, ...rest);
  return () => {
    disposed = true;
    detachedDraft = !busy && same(draft, saved) ? null : structuredClone(draft);
    pendingDraft = detachedDraft;
    host.replaceChildren();
  };
}
