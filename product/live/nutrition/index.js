import { read, shift, totals, estimate, saveTemplate, shortcut, prepareChange, appendBatch, undoBatch, proteinReference } from './model.js';
import { mountSuggestions } from './suggestions.js';
import { toast, openPanel, closePanel, initChecklist, formatDay, formatRange } from '../ui.js';
export { summarize } from './model.js';

const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const number = (value) => Number.isFinite(value) ? String(Math.round(value * 10) / 10) : '—';
// Model messages carry stored dates; show them the way the rest of the page does.
const humanDates = text => text.replace(/(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/g, (_, from, to) => formatRange(from, to));
// Add and quick add share one panel, so closing it discards all of these together.
const addForms = ['food', 'shortcut', 'preview', 'template'];

// Drafts live only for the lifetime of this page and are separated by date.
const drafts = new Map();
let lastDate = null;
let inFlight = null;
let inFlightRegion = 'food';
let lastId = 0;

export function mount(host, ctx) {
  if (inFlight) {
    let active = true, cleanup = null;
    const region = inFlightRegion;
    host.replaceChildren(el('p', 'Saving your previous entry…'));
    inFlight.then(ok => {
      if (!active) return;
      cleanup = mount(host, ctx);
      if (!ok) {
        const status = host.querySelector(`.status[data-region="${region}"]`);
        if (status) status.textContent = 'Could not save. Your entry is still here. Please try again.';
      }
    });
    return () => { active = false; if (cleanup) cleanup(); };
  }
  let state;
  try { state = read(ctx.get('nutrition')); }
  catch {
    host.replaceChildren(el('p', 'Nutrition data could not be read. Your saved data has not been changed.'));
    return;
  }
  let date = lastDate && lastDate <= ctx.today() ? lastDate : ctx.today(), editIndex = null, dirty = false, pending = false, active = true;
  let preview = null, creatingTemplate = false, foodOpen = false, mode = 'new', cleanupSuggestions = null, dismissUndo = null;
  let statuses = {};
  const batches = new Map(), batchVersions = new Map();
  const history = ctx.history?.apple?.mass || [];
  const dayOf = (s, d) => s.days[d] || { foods: [], complete: false };
  const current = () => dayOf(state, date);
  const draft = () => { if (!drafts.has(date)) drafts.set(date, {forms:{}}); return drafts.get(date); };
  // Row identities exist only in memory. They distinguish identical foods across list changes.
  function foodIds(at = date) {
    if (!drafts.has(at)) drafts.set(at, {forms:{}});
    const view = drafts.get(at), foods = dayOf(state, at).foods;
    if (view.foodSnapshot !== JSON.stringify(foods)) {
      view.foodIds = foods.map(() => ++lastId);
      view.foodSnapshot = JSON.stringify(foods);
    }
    return view.foodIds || [];
  }
  function saveView() { Object.assign(draft(), {editIndex, dirty, preview: structuredClone(preview), creatingTemplate, foodOpen, mode}); lastDate = date; }
  function loadView() {
    const d = draft();
    editIndex = d.editIndex ?? null; dirty = !!d.dirty; preview = structuredClone(d.preview ?? null); creatingTemplate = !!d.creatingTemplate; mode = d.mode || 'new';
    if (editIndex !== null && !current().foods[editIndex]) { editIndex = null; dirty = false; }
    foodOpen = editIndex === null && (!!d.foodOpen || dirty || !!preview || creatingTemplate);
  }
  loadView();
  function capture(event) {
    const form = event.target.closest('form[data-draft]');
    if (!form) return;
    draft().forms[form.dataset.draft] = [...form.querySelectorAll('input:not([type=search])')].map(input => ({value:input.value, checked:input.checked}));
    if (form.dataset.draft === 'template') draft().templateFoodIds = [...foodIds()];
    saveView();
  }
  host.addEventListener('input', capture);
  host.addEventListener('change', capture);
  function say(message, region = 'food') {
    if (active && statuses[region]) statuses[region].textContent = message;
  }
  function statusFor(region) {
    const node = el('p', '', 'status'); node.dataset.region = region; node.setAttribute('role', 'status');
    statuses[region] = node;
    return node;
  }
  function field(container, label, type, value = '', options = {}, error = '') {
    const wrap = el('div', undefined, 'pf-field');
    const caption = el('label', label), input = el('input');
    input.id = caption.htmlFor = `nf-${++lastId}`;
    input.type = type;
    for (const [key, val] of Object.entries(options)) input[key] = val;
    input.value = value;
    wrap.append(caption, input);
    if (error) { const note = el('span', error, 'pf-field__error'); note.id = `${input.id}-error`; wrap.append(note); }
    container.append(wrap);
    return input;
  }
  function button(parent, label, action, variant = 'secondary') {
    const node = el('button', label, `pf-btn pf-btn--${variant}`); node.type = 'button';
    if (action) node.addEventListener('click', action);
    parent.append(node); return node;
  }
  function submitButton(parent, label, variant = 'primary') {
    const node = button(parent, label, null, variant); node.type = 'submit'; return node;
  }
  function footer(parent) {
    const node = el('div', undefined, 'pf-panel__footer'); parent.append(node); return node;
  }
  function abandonDraft() {
    if (preview || creatingTemplate) { say('Apply or cancel the quick add draft before changing the page.'); return false; }
    if (dirty) { say('Save or cancel the food you are editing before changing the page.'); return false; }
    // An untouched edit row closes, so a change to the list cannot leave it pointing at another food.
    editIndex = null;
    return true;
  }
  function offerUndo(message, onAction) {
    // A toast stays clickable while it fades, and a second Undo would restore the entry twice.
    let used = false;
    dismissUndo = toast(message, {actionLabel: 'Undo', onAction: () => { if (!used) { used = true; onAction(); } }});
  }
  function focusOn(selector) { host.querySelector(selector)?.focus({preventScroll: true}); }
  // Opens the panel that the current view state describes and moves focus to its first field.
  function focusPanel() {
    const editing = editIndex !== null;
    const trigger = host.querySelector(editing ? `[data-edit="${editIndex}"]` : '.add-food');
    const panel = host.querySelector(editing ? '.food-edit' : '.food-add');
    if (trigger && panel) openPanel(trigger, panel);
  }
  function onPanelClose(trigger, panel) {
    if (pending) { openPanel(trigger, panel); return; }
    const editing = editIndex;
    const keys = editing === null ? addForms : ['food'];
    const changed = dirty || (editing === null && (!!preview || creatingTemplate || !!draft().forms.shortcut?.[0]?.value));
    const kept = changed ? {date, editIndex, editFoodId: editIndex === null ? null : foodIds()[editIndex], templateFoodIds: [...(draft().templateFoodIds || foodIds())], dirty, preview: structuredClone(preview), creatingTemplate, mode,
      forms: structuredClone(Object.fromEntries(keys.filter(key => draft().forms[key]).map(key => [key, draft().forms[key]])))} : null;
    for (const key of keys) delete draft().forms[key];
    editIndex = null; dirty = false; preview = null; creatingTemplate = false; foodOpen = false; mode = 'new';
    saveView(); render();
    focusOn(editing === null ? '.add-food' : `[data-edit="${editing}"]`);
    if (kept) offerUndo('Changes discarded.', () => restoreDraft(kept));
  }
  async function restoreDraft(kept) {
    await inFlight;
    if (!active) return;
    if (date !== kept.date) { saveView(); date = kept.date; loadView(); render(); }
    if (dirty || preview || creatingTemplate) { say('Save or cancel the food you are editing first.'); offerUndo('Changes discarded.', () => restoreDraft(kept)); return; }
    Object.assign(draft().forms, structuredClone(kept.forms));
    draft().templateFoodIds = kept.templateFoodIds;
    ({dirty, creatingTemplate, mode} = kept);
    const restoredIndex = kept.editFoodId === null ? -1 : foodIds().indexOf(kept.editFoodId);
    editIndex = restoredIndex < 0 ? null : restoredIndex;
    const missingEdit = kept.editFoodId !== null && restoredIndex < 0;
    preview = structuredClone(kept.preview); foodOpen = editIndex === null;
    saveView(); render();
    if (missingEdit) say('The original food is no longer present. You can save this draft as a new food.');
    focusPanel();
  }
  async function save(change, success, {region = 'food', draftKey = null, onSuccess = null, focus = null, busy = null, forDate = date} = {}) {
    if (pending) return false;
    let next, indices, nextIds;
    try {
      const previousIds = foodIds(forDate);
      ({state: next, indices} = prepareChange(state, forDate, batches.get(forDate) || [], s => {
        const before = dayOf(s, forDate).foods;
        const identity = new Map(before.map((food, i) => [food, previousIds[i]]));
        const result = change(s);
        nextIds = dayOf(s, forDate).foods.map(food => identity.get(food) ?? ++lastId);
        return result;
      }));
    }
    catch (error) { say(error.message || 'Please check the entered values.', region); return false; }
    pending = true;
    let finishSave;
    inFlightRegion = region;
    inFlight = new Promise(resolve => { finishSave = resolve; });
    let saved = false;
    const locked = [...host.querySelectorAll('button, input, select')].filter(node => !node.disabled);
    locked.forEach(node => { node.disabled = true; });
    busy?.setAttribute('aria-busy', 'true');
    say('Saving…', region);
    try {
      await ctx.save('nutrition', next);
      state = next;
      const view = drafts.get(forDate);
      view.foodIds = nextIds; view.foodSnapshot = JSON.stringify(dayOf(state, forDate).foods);
      saved = true;
      batches.set(forDate, indices);
      if (draftKey) delete drafts.get(forDate)?.forms[draftKey];
      if (draftKey === 'food') { dirty = false; editIndex = null; foodOpen = false; }
      if (onSuccess) onSuccess();
      saveView();
      if (active) {
        render();
        if (success) toast(success);
        if (focus) focusOn(focus);
      }
      return true;
    } catch {
      say('Could not save. Your entry is still here. Please try again.', region);
      return false;
    } finally {
      pending = false;
      if (active) locked.forEach(node => { node.disabled = false; });
      busy?.removeAttribute('aria-busy');
      if (!saved && busy?.isConnected) busy.focus({preventScroll: true});
      inFlight = null;
      finishSave(saved);
    }
  }
  function removeFood(index) {
    if (!abandonDraft()) return;
    const day = current();
    const removed = {at: date, index, food: structuredClone(day.foods[index]), wasComplete: day.complete, wasInBatch: (batches.get(date) || []).includes(index), batchVersion: batchVersions.get(date)};
    save((s) => { s.days[date].foods.splice(index, 1); s.days[date].complete = false; }, null, {focus: '.add-food'}).then(ok => {
      if (!ok || !active) return;
      removed.after = JSON.stringify(dayOf(state, removed.at).foods);
      offerUndo('Food deleted.', () => restoreFood(removed));
    });
  }
  async function restoreFood(removed) {
    await inFlight;
    if (!active) return;
    const {at, index, food, wasComplete, wasInBatch, batchVersion, after} = removed;
    const again = () => offerUndo('Food deleted.', () => restoreFood(removed));
    saveView();
    const view = drafts.get(at);
    // Putting a food back shifts the rows after it, which an open edit depends on.
    if (view && view.editIndex !== null && view.editIndex !== undefined) {
      if (view.dirty) { say('Save or cancel the food you are editing, then choose Undo.'); again(); return; }
      view.editIndex = null;
      if (at === date) editIndex = null;
    }
    const ok = await save((s) => {
      const d = s.days[at] ||= { foods: [], complete: false };
      const batch = (batches.get(at) || []).map(i => d.foods[i]);
      const back = structuredClone(food);
      // Completion returns only if the day is otherwise as the deletion left it.
      d.complete = wasComplete && JSON.stringify(d.foods) === after;
      d.foods.splice(Math.min(index, d.foods.length), 0, back);
      return wasInBatch && batchVersions.get(at) === batchVersion ? [...batch, back] : batch;
    }, 'Food restored.', {forDate: at});
    if (!ok && active) again();
  }
  function removeFavourite(index) {
    if (!abandonDraft()) return;
    const food = structuredClone(state.favourites[index]);
    const restore = async () => {
      await inFlight;
      if (!active) return;
      const ok = await save((s) => { s.favourites.splice(Math.min(index, s.favourites.length), 0, structuredClone(food)); }, 'Favourite restored.');
      if (!ok && active) offerUndo('Favourite removed.', restore);
    };
    save((s) => { s.favourites.splice(index, 1); }, null).then(ok => { if (ok && active) offerUndo('Favourite removed.', restore); });
  }
  function validNumber(input, name, positive = false, optional = false) {
    if (!input.value.trim()) {
      if (optional) return undefined;
      throw new Error(`Enter ${name}.`);
    }
    const n = Number(input.value);
    if (!Number.isFinite(n) || (positive ? n <= 0 : n < 0)) throw new Error(`Enter a valid ${name}.`);
    return n;
  }
  function renderFoodForm(panel, chosen, status) {
    const form = el('form', undefined, 'food-form'); form.dataset.draft = 'food';
    const grid = el('div', undefined, 'fields');
    const name = field(grid, 'Food name', 'text', chosen?.name || '', { required: true, name: 'food-name' }, 'Enter a food name.');
    const unit = field(grid, 'Portion unit', 'text', chosen?.unit || '', { required: true, placeholder: 'e.g. cup' }, 'Enter a portion unit.');
    const quantity = field(grid, 'Quantity', 'number', chosen?.quantity ?? '', { required: true, min: '0', step: 'any' }, 'Enter a quantity above zero.');
    const kcal = field(grid, 'Calories per portion', 'number', chosen?.kcal ?? '', { required: true, min: '0', step: 'any' }, 'Enter 0 or more.');
    const protein = field(grid, 'Protein per portion (g)', 'number', chosen?.proteinG ?? '', { required: true, min: '0', step: 'any' }, 'Enter 0 or more.');
    form.addEventListener('input', () => { dirty = true; });
    form.append(grid, status);
    const actions = footer(form);
    button(actions, 'Cancel', () => closePanel(panel), 'quiet');
    submitButton(actions, 'Save food');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      try {
        if (!name.value.trim() || !unit.value.trim()) throw new Error('Enter a food name and portion unit.');
        const food = { name: name.value.trim(), unit: unit.value.trim(), quantity: validNumber(quantity, 'quantity', true), kcal: validNumber(kcal, 'calories'), proteinG: validNumber(protein, 'protein') };
        if (chosen?.repeated) food.repeated = true;
        const index = editIndex;
        save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; if (index === null) d.foods.push(food); else Object.assign(d.foods[index], food); d.complete = false; }, 'Food saved.',
          {draftKey: 'food', busy: event.submitter, focus: index === null ? '.add-food' : `[data-edit="${index}"]`});
      } catch (error) { say(error.message); }
    });
    panel.append(form);
  }
  function showPreview(label, foods) {
    preview = {label, foods}; mode = 'quick'; saveView(); render(); focusOn('.preview input');
  }
  function renderPreview(panel, status) {
    const form = el('form', undefined, 'preview'); form.dataset.draft = 'preview';
    form.append(el('h4', `Preview ${preview.label}`), el('p', `Adding to ${formatDay(date)}`, 'muted'));
    const values = preview.foods.map((food) => {
      const row = el('div', undefined, 'preview-row');
      const quantity = field(row, `${food.name} (${food.unit})`, 'number', food.quantity, {required: true, min: '0', step: 'any'}, 'Enter a quantity above zero.');
      row.append(el('p', `Per ${food.unit}: ${number(food.kcal)} kcal, ${number(food.proteinG)} g protein`, 'muted'));
      form.append(row);
      return quantity;
    });
    const summary = el('p', '', 'preview-total'); form.append(summary, status);
    function updateTotal() {
      const quantities = values.map((input) => Number(input.value));
      if (values.some((input, i) => !input.value.trim() || !Number.isFinite(quantities[i]) || quantities[i] <= 0)) { summary.textContent = 'Enter a positive quantity for each food.'; return; }
      try {
        const sum = totals(preview.foods.map((food, i) => ({...food, quantity: quantities[i]})));
        summary.textContent = `${number(sum.kcal)} kcal and ${number(sum.proteinG)} g protein in total`;
      } catch { summary.textContent = 'Check the quantities and serving values.'; }
    }
    form.addEventListener('input', updateTotal); updateTotal();
    const actions = footer(form);
    button(actions, 'Cancel preview', () => { preview = null; delete draft().forms.preview; saveView(); render(); focusOn('[name=quick-command]'); }, 'quiet');
    submitButton(actions, 'Apply to this day');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      try {
        const foods = preview.foods.map((food, i) => ({...food, quantity: validNumber(values[i], 'quantity', true)}));
        save((s) => appendBatch(s, date, foods), 'Foods added.', {draftKey: 'preview', busy: event.submitter, onSuccess: () => { preview = null; batchVersions.set(date, (batchVersions.get(date) || 0) + 1); }, focus: '[name=quick-command]'});
      } catch (error) { say(error.message); }
    });
    panel.append(form);
  }
  function renderTemplateForm(panel, day, status) {
    const form = el('form', undefined, 'template-form'); form.dataset.draft = 'template';
    form.append(el('h4', 'Save foods as a template'));
    const templateName = field(form, 'Template name', 'text', '', {required: true, name: 'template-name'}, 'Enter a template name.');
    const group = el('fieldset', undefined, 'pf-checklist'); group.append(el('legend', 'Foods to include'));
    const options = el('div', undefined, 'pf-checklist__options'); group.append(options);
    const checks = day.foods.map((food) => {
      const label = el('label', undefined, 'pf-checklist__option'); const input = el('input'); input.type = 'checkbox'; input.checked = true;
      label.append(input, el('span', `${food.name}, ${food.quantity} ${food.unit}`)); options.append(label); return input;
    });
    form.append(group, status);
    const actions = footer(form);
    button(actions, 'Cancel template', () => { creatingTemplate = false; delete draft().forms.template; saveView(); render(); focusOn('[name=quick-command]'); }, 'quiet');
    submitButton(actions, 'Save template');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const selected = day.foods.filter((_, i) => checks[i].checked);
      save((s) => { saveTemplate(s, templateName.value, selected); }, 'Template saved.', {draftKey: 'template', busy: event.submitter, onSuccess: () => { creatingTemplate = false; }, focus: '[name=quick-command]'});
    });
    panel.append(form);
  }
  function renderQuickAdd(panel, day, status) {
    if (preview) return renderPreview(panel, status);
    if (creatingTemplate) return renderTemplateForm(panel, day, status);
    const form = el('form', undefined, 'shortcut-form'); form.dataset.draft = 'shortcut';
    const command = field(form, 'Food and portion', 'text', '', {placeholder: 'e.g. 1.5 cup Oats', name: 'quick-command'});
    submitButton(form, 'Preview food', 'secondary');
    form.addEventListener('submit', (event) => {
      event.preventDefault(); if (!abandonDraft()) return;
      try { showPreview('Food', [shortcut(state, command.value, ctx.today())]); }
      catch (error) { say(error.message); }
    });
    panel.append(form);
    const recent = [];
    for (const dayKey of Object.keys(state.days).filter(key => key <= date).sort().reverse()) {
      for (const food of [...(state.days[dayKey].foods || [])].reverse()) {
        if (!recent.some(item => item.name === food.name && item.unit === food.unit)) recent.push(food);
        if (recent.length >= 3) break;
      }
      if (recent.length >= 3) break;
    }
    if (recent.length) {
      const list = el('div', undefined, 'template-list'); list.append(el('h4', 'Recent foods'));
      const choices = el('div', undefined, 'actions');
      for (const food of recent) button(choices, `Add ${food.name}`, () => {
        if (!abandonDraft()) return;
        save(s => { const target = s.days[date] ||= {foods:[], complete:false}; const {repeated, ...copy} = food; target.foods.push(copy); target.complete = false; }, 'Food added.', {focus: '[name=quick-command]'});
      });
      list.append(choices); panel.append(list);
    }
    if (state.templates.length) {
      const templates = el('div', undefined, 'template-list');
      templates.append(el('h4', 'Saved templates'));
      state.templates.forEach((template) => {
        const row = el('div', undefined, 'favourite'); row.append(el('span', `${template.name}, ${template.foods.length} ${template.foods.length === 1 ? 'food' : 'foods'}`));
        button(row, `Preview ${template.name}`, () => { if (abandonDraft()) showPreview(template.name, template.foods.map((food) => ({...food}))); }, 'quiet');
        templates.append(row);
      });
      panel.append(templates);
    }
    if (day.foods.length) button(panel, 'Save foods as a template', () => { if (!abandonDraft()) return; creatingTemplate = true; mode = 'quick'; saveView(); render(); focusOn('[name=template-name]'); }, 'quiet');
    panel.append(status);
    button(footer(panel), 'Cancel', () => closePanel(panel), 'quiet');
  }
  function renderAddPanel(panel, day, status) {
    panel.append(el('h3', 'Add food', 'pf-panel__title'));
    const locked = !!preview || creatingTemplate;
    const shown = locked ? 'quick' : mode;
    const modes = el('div', undefined, 'pf-segmented'); modes.setAttribute('role', 'group'); modes.setAttribute('aria-label', 'How to add');
    for (const [value, label] of [['new', 'New food'], ['quick', 'Quick add']]) {
      const choice = el('button', label); choice.type = 'button'; choice.dataset.mode = value;
      choice.setAttribute('aria-pressed', String(shown === value));
      choice.disabled = locked && value === 'new';
      choice.addEventListener('click', () => { mode = value; saveView(); render(); focusOn(`.food-add [data-mode="${value}"]`); });
      modes.append(choice);
    }
    panel.append(modes);
    if (shown === 'new') renderFoodForm(panel, null, status);
    else renderQuickAdd(panel, day, status);
  }
  function foodPanel(className, trigger) {
    const panel = el('div', undefined, `pf-panel ${className}`);
    panel.hidden = true; panel.id = `nf-${++lastId}`;
    trigger.setAttribute('aria-controls', panel.id); trigger.setAttribute('aria-expanded', 'false');
    panel.addEventListener('close', () => onPanelClose(trigger, panel));
    return panel;
  }
  function renderFoodCard(day) {
    const card = el('section', undefined, 'nutrition-card food-card'); card.dataset.panelGroup = '';
    const head = el('div', undefined, 'card-head'); head.append(el('h2', 'Food'));
    button(head, 'Repeat yesterday', () => {
      if (!abandonDraft()) return;
      const previous = dayOf(state, shift(date, -1)).foods;
      if (!previous.length) { say('There are no foods recorded yesterday.'); return; }
      if (current().foods.some((f) => f.repeated)) { say('Yesterday’s foods are already in this day.'); return; }
      save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; d.foods.push(...previous.map((f) => ({ ...f, repeated: true }))); d.complete = false; }, 'Yesterday’s foods added.');
    }, 'quiet');
    card.append(head);
    const status = statusFor('food');
    const add = button(card, 'Add food', null, 'primary'); add.classList.add('add-food');
    const addPanel = foodPanel('food-add', add);
    add.addEventListener('click', () => {
      if (editIndex !== null) {
        if (dirty) { say('Save or cancel the food you are editing first.'); return; }
        editIndex = null; foodOpen = false;
      } else if (foodOpen) { closePanel(host.querySelector('.food-add')); return; }
      foodOpen = true; saveView(); render(); focusPanel();
    });
    card.append(addPanel);
    if (editIndex === null) renderAddPanel(addPanel, day, foodOpen ? status : el('p'));
    if (foodOpen) openPanel(add, addPanel);
    else if (editIndex === null) card.append(status);
    if (day.foods.some((f) => f.repeated)) button(card, 'Undo repeated foods', () => {
      if (!abandonDraft()) return;
      save((s) => { s.days[date].foods = s.days[date].foods.filter((f) => !f.repeated); s.days[date].complete = false; }, 'Repeated foods removed.');
    }, 'quiet');
    if ((batches.get(date) || []).length) {
      card.append(el('p', 'You can undo the last applied batch during this visit.', 'muted'));
      button(card, 'Undo last applied batch', () => {
        if (!abandonDraft()) return;
        const indices = batches.get(date);
        save((s) => { undoBatch(s, date, indices); }, 'Applied foods removed.');
      }, 'quiet');
    }
    const list = el('ul', undefined, 'food-list');
    if (!day.foods.length) list.append(el('li', 'No foods recorded for this day.', 'pf-empty'));
    day.foods.forEach((food, index) => {
      const li = el('li', undefined, 'food-item');
      const row = el('div', undefined, 'food-row');
      const detail = el('div', undefined, 'food-detail'); detail.append(el('strong', food.name), el('p', `${food.quantity} ${food.unit}, ${number(food.kcal * food.quantity)} kcal, ${number(food.proteinG * food.quantity)} g protein`, 'muted'));
      if (food.repeated) detail.append(el('small', 'Repeated from yesterday'));
      const actions = el('div', undefined, 'actions');
      const edit = button(actions, 'Edit', null, 'quiet'); edit.dataset.edit = index; edit.setAttribute('aria-expanded', 'false');
      edit.addEventListener('click', () => {
        if (editIndex === index) { closePanel(host.querySelector('.food-edit')); return; }
        if (!abandonDraft()) return;
        editIndex = index; foodOpen = false; delete draft().forms.food; saveView(); render(); focusPanel();
      });
      button(actions, 'Delete', () => removeFood(index), 'danger');
      button(actions, 'Save favourite', () => { if (!abandonDraft()) return; save((s) => { const { repeated, ...f } = food; s.favourites.push(f); }, 'Favourite saved.'); }, 'quiet');
      row.append(detail, actions); li.append(row);
      if (editIndex === index) {
        const panel = foodPanel('food-edit', edit);
        panel.append(el('h3', 'Edit food', 'pf-panel__title'));
        renderFoodForm(panel, food, status);
        li.append(panel); openPanel(edit, panel);
      }
      list.append(li);
    });
    card.append(list);
    button(card, day.complete ? 'Reopen day' : 'Mark day complete', () => {
      if (!abandonDraft()) return;
      if (!current().foods.length) { say('Add a food before marking the day complete.'); return; }
      save((s) => { s.days[date].complete = !s.days[date].complete; }, day.complete ? 'Day reopened.' : 'Day marked complete.');
    });
    return card;
  }
  function renderWeight(day) {
    const card = el('section', undefined, 'nutrition-card weight-card');
    const form = el('form', undefined, 'weight-form'); form.dataset.draft = 'weight';
    form.append(el('h2', 'Weight'));
    const row = el('div', undefined, 'settings-row');
    const kg = field(row, 'Weight (kg)', 'number', day.kg ?? '', { min: '0', step: 'any', inputMode: 'decimal' }, 'Enter a weight above zero.');
    submitButton(row, 'Save weight', 'secondary');
    form.append(row, el('p', `For ${formatDay(date)}. Leave blank to clear it.`, 'muted'), statusFor('weight'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      try {
        const value = validNumber(kg, 'weight', true, true);
        save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; if (value === undefined) delete d.kg; else d.kg = value; }, 'Weight saved.', {region: 'weight', draftKey: 'weight', busy: event.submitter});
      } catch (e) { say(e.message, 'weight'); }
    });
    card.append(form);
    return card;
  }
  function renderGoals() {
    const card = el('section', undefined, 'nutrition-card nutrition-settings'); card.dataset.panelGroup = '';
    card.append(el('h2', 'Daily goals'));
    const form = el('form', undefined, 'goals-form'); form.dataset.draft = 'goals';
    form.append(el('p', 'Goals apply to every day. Review a suggestion or enter your own. Leave a goal blank to clear it.', 'muted'));
    const grid = el('div', undefined, 'fields');
    const energyGoal = field(grid, 'Energy goal (kcal)', 'number', state.goals.kcal ?? '', { min: '0', step: 'any', inputMode: 'decimal' }, 'Enter 0 or more.');
    const proteinGoal = field(grid, 'Protein goal (g)', 'number', state.goals.proteinG ?? '', { min: '0', step: 'any', inputMode: 'decimal' }, 'Enter 0 or more.');
    const actions = el('div', undefined, 'actions');
    submitButton(actions, 'Save goals', 'secondary');
    form.append(grid, actions, statusFor('goals'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      try {
        const energy = validNumber(energyGoal, 'energy goal', false, true), proteinValue = validNumber(proteinGoal, 'protein goal', false, true);
        save((s) => { s.goals = {}; if (energy !== undefined) s.goals.kcal = energy; if (proteinValue !== undefined) s.goals.proteinG = proteinValue; }, 'Goals saved.', {region: 'goals', draftKey: 'goals', busy: event.submitter});
      } catch (e) { say(e.message, 'goals'); }
    });
    const suggestions = el('div', undefined, 'goal-suggestions');
    card.append(form, suggestions);
    cleanupSuggestions = mountSuggestions(suggestions, {ctx, state, launchHost: actions, onUse: ({kcal, proteinG}) => {
      energyGoal.value = String(kcal); proteinGoal.value = String(proteinG);
      energyGoal.dispatchEvent(new Event('input', {bubbles:true}));
      proteinGoal.dispatchEvent(new Event('input', {bubbles:true}));
      say('Review these goals and choose Save goals to keep them.', 'goals'); energyGoal.focus({preventScroll:true});
    }});
    return card;
  }
  function disclosure(title, className, ...children) {
    const node = el('details', undefined, `pf-disclosure ${className}`);
    node.append(el('summary', title), ...children);
    return node;
  }
  function renderGuidance(total) {
    const reference = proteinReference(state, history, date);
    const guidance = el('section', undefined, 'disclosure-body');
    const recordedProtein = total ? `${number(total.proteinG)} g recorded for ${formatDay(date)}.` : `No protein recorded for ${formatDay(date)}.`;
    guidance.append(el('p', state.goals.proteinG !== undefined
      ? `Your protein goal is ${number(state.goals.proteinG)} g/day. ${recordedProtein}`
      : `No personal protein goal yet. ${recordedProtein}`));
    guidance.append(el('h3', 'General adult reference'));
    if (reference) guidance.append(el('p', `${number(reference.grams)} g/day at 0.83 g/kg/day.`),
      el('p', `Based on ${number(reference.kg)} kg from ${formatDay(reference.date)} (${reference.source}, recorded in ${reference.units}).`, 'muted'));
    else guidance.append(el('p', 'No eligible weight in the seven days ending on this date. Record a weight to see a reference.', 'muted'));
    const source = el('a', 'EFSA adult population reference'); source.href = 'https://www.efsa.europa.eu/en/press/news/120209';
    const note = el('p', undefined, 'note'); note.append(source, document.createTextNode('. Individual needs vary. This is not a personal goal and does not cover pregnancy or lactation.')); guidance.append(note);
    return disclosure('Protein reference and guidance', 'reference-details', guidance);
  }
  function renderFavourites() {
    const list = el('div', undefined, 'disclosure-body');
    state.favourites.forEach((food, index) => {
      const item = el('div', undefined, 'favourite'); item.append(el('span', `${food.name}, ${food.quantity} ${food.unit}`));
      const actions = el('div', undefined, 'actions');
      button(actions, 'Add favourite', () => { if (!abandonDraft()) return; save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; d.foods.push({ ...food }); d.complete = false; }, 'Favourite added.'); }, 'quiet');
      button(actions, 'Remove favourite', () => removeFavourite(index), 'danger');
      item.append(actions); list.append(item);
    });
    return disclosure('Favourites', 'favourite-details', list);
  }
  function renderHistory() {
    const result = estimate(state, history, ctx.today());
    const estimates = el('section', undefined, 'estimate'); estimates.append(el('h2', 'Maintenance estimate'));
    if (result.maintenanceKcal !== null) estimates.append(el('p', `${number(result.maintenanceKcal)} kcal / day`, 'pf-num'), el('p', `Illustrative range ${number(result.low)}–${number(result.high)} kcal / day`, 'muted'));
    else estimates.append(el('p', 'Not enough reliable information for an estimate yet.', 'muted'),
      el('p', 'For each of four weeks, record seven complete days with positive energy and weight on three dates. Weight needs to be stable across the weeks.', 'muted'));
    const importantReasons = result.reasons.filter((reason) => reason.includes('span more than') || reason.includes('too small'));
    if (importantReasons.length) { const list = el('ul'); importantReasons.forEach((reason) => list.append(el('li', humanDates(reason)))); estimates.append(list); }
    estimates.append(el('p', `${result.completeDays} of 28 days marked complete. An estimate requires positive energy on all 28 days. ${result.excluded} Apple observations excluded or overridden.`, 'muted'));
    if (result.coarse) estimates.append(el('p', 'Repeated or rounded weights may hide changes.', 'note'));
    const methodology = el('details', undefined, 'pf-explain'); methodology.append(el('summary', 'See coverage and limitations'));
    const explanation = el('div', undefined, 'pf-explain__body');
    if (result.reasons.length) { const list = el('ul'); result.reasons.forEach((reason) => list.append(el('li', humanDates(reason)))); explanation.append(list); }
    explanation.append(el('p', 'Four weeks end yesterday. Apple weights in kg or lb are converted to kg. Duplicate readings count once per date and the median of distinct readings is used. Manual weight takes priority. Apple readings on a date spanning more than 2 kg are excluded unless a manual weight overrides them. The estimate is withheld when weights within a week span more than 2 kg or weekly medians span more than 0.5 kg.'), el('p', 'The mean recorded energy is rounded to the nearest 50 kcal. The illustrative range covers at least 15% either side of the mean and the weekly mean extremes, rounded outward to 50 kcal. It is not a validated confidence interval or a prescription. Logging bias, rounded weights and other factors can hide change. Watch calories are not added back.'));
    methodology.append(explanation);
    estimates.append(methodology);
    const trends = el('section', undefined, 'trends');
    trends.append(el('h2', 'Weight and intake over four weeks'), el('p', 'Recorded observations for the four weeks ending yesterday.', 'muted'));
    const weeks = el('ol', undefined, 'trend-weeks');
    result.weeks.forEach((week) => {
      const item = el('li');
      item.append(el('strong', formatRange(week.start, week.end)));
      const weight = week.medianKg === null ? 'Weight unavailable' : `Median ${number(week.medianKg)} kg`;
      const intake = week.meanKcal === null ? 'Intake unavailable' : `${number(week.meanKcal)} kcal/day average${week.completeDays < 7 ? ' (partial)' : ''}`;
      item.append(el('p', `${weight}, ${week.weightDays} weight dates${week.unstable ? ', inconsistent weights' : ''}`, 'muted'));
      item.append(el('p', `${intake}, ${week.completeDays}/7 days marked complete`, 'muted'));
      const weeklyProtein = week.meanProteinG === null ? 'Protein unavailable' : `${number(week.meanProteinG)} g protein/day average${week.completeDays < 7 ? ' (partial)' : ''}`;
      item.append(el('p', `${weeklyProtein}, ${week.completeDays}/7 completed days`, 'muted'));
      weeks.append(item);
    });
    trends.append(weeks);
    if (result.trend) {
      const from = result.weeks[result.trend.fromIndex], to = result.weeks[result.trend.toIndex];
      const signed = (value, places) => `${value > 0 ? '+' : ''}${value.toFixed(places)}`;
      trends.append(el('p', `Weight change between ${formatRange(from.start, from.end)} and ${formatRange(to.start, to.end)}: ${signed(result.trend.kgPerWeek, 2)} kg/week.`, 'trend-result'));
      if (result.trend.kcalPerDayChange !== null) trends.append(el('p', `Recorded intake change between these weeks: ${signed(result.trend.kcalPerDayChange, 0)} kcal/day.`, 'muted'));
      else trends.append(el('p', 'Complete all seven positive-energy days in both comparison weeks to compare intake.', 'muted'));
      trends.append(el('p', 'These observations do not establish a cause.', 'muted'));
    } else trends.append(el('p', 'Record weight on at least three distinct dates in two weeks with consistent readings to see a rate of change.', 'muted'));
    trends.append(el('p', 'The recorded history alone does not estimate calories during weight change. You can provide additional information for a goal suggestion.', 'muted'));
    return disclosure('Maintenance and four-week observations', 'history-details', estimates, trends);
  }
  function render() {
    if (!active) return;
    cleanupSuggestions?.(); cleanupSuggestions = null;
    statuses = {};
    // Built off the page, so restoring an open panel moves neither focus nor scroll.
    const page = document.createDocumentFragment();
    const head = el('header', undefined, 'nutrition-head');
    const titles = el('div'); titles.append(el('h1', 'Nutrition'), el('p', 'Record food and weight by date, and track optional goals.', 'muted'));
    const picker = el('div', undefined, 'date-row');
    const dateInput = field(picker, 'Date', 'date', date, { max: ctx.today(), required: true });
    dateInput.addEventListener('change', () => {
      if (!dateInput.value || dateInput.value > ctx.today() || !dateInput.checkValidity()) { dateInput.value = date; toast('Choose a valid date up to today.'); return; }
      saveView(); date = dateInput.value; loadView(); render();
    });
    const changeDate = next => { if (next > ctx.today()) return; saveView(); date = next; loadView(); render(); };
    button(picker, 'Yesterday', () => { changeDate(shift(ctx.today(), -1)); focusOn('[data-day=yesterday]'); }).dataset.day = 'yesterday';
    button(picker, 'Today', () => { changeDate(ctx.today()); focusOn('[data-day=today]'); }).dataset.day = 'today';
    head.append(titles, picker);
    const day = current(), total = totals(day.foods);
    const overview = el('section', undefined, 'overview');
    const title = el('div'); title.append(el('h2', 'Daily record'), el('p', `${formatDay(date)}, ${day.complete ? 'marked complete' : 'in progress'}`, day.complete ? 'muted completed' : 'muted'));
    const numbers = el('div', undefined, 'numbers');
    const metric = (value, label, goal) => {
      const node = el('div', undefined, 'metric');
      node.append(value === null ? el('div', 'No data', 'pf-missing') : el('strong', number(value), 'pf-num'), el('span', label));
      if (goal !== undefined) node.append(el('small', `Goal ${number(goal)}`));
      return node;
    };
    numbers.append(metric(total ? total.kcal : null, 'kcal', state.goals.kcal), metric(total ? total.proteinG : null, 'g protein', state.goals.proteinG));
    overview.append(title, numbers);
    page.append(head, overview, renderWeight(day), renderFoodCard(day));
    if (state.favourites.length) page.append(renderFavourites());
    page.append(renderGoals(), renderGuidance(total), renderHistory());
    host.replaceChildren(page);
    for (const form of host.querySelectorAll('form[data-draft]')) {
      const values = draft().forms[form.dataset.draft];
      if (values) form.querySelectorAll('input:not([type=search])').forEach((input, i) => {
        let value = values[i];
        if (form.dataset.draft === 'template' && i > 0) {
          const original = (draft().templateFoodIds || []).indexOf(foodIds()[i - 1]);
          value = original < 0 ? {checked:false} : values[original + 1];
        }
        if (value) { if (value.value !== undefined) input.value = value.value; input.checked = value.checked; }
      });
      if (values && form.dataset.draft === 'preview') form.dispatchEvent(new Event('input', {bubbles:true}));
    }
    const checklist = host.querySelector('.food-card .pf-checklist');
    if (checklist) initChecklist(checklist);
    saveView();
  }
  render();
  return () => { saveView(); active = false; dismissUndo?.(true); cleanupSuggestions?.(); host.removeEventListener('input', capture); host.removeEventListener('change', capture); host.replaceChildren(); };
}
