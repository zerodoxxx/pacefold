import { read, shift, totals, estimate, saveTemplate, shortcut, prepareChange, appendBatch, undoBatch, proteinReference } from './model.js';
import { mountSuggestions } from './suggestions.js';
export { summarize } from './model.js';

const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const number = (value) => Number.isFinite(value) ? String(Math.round(value * 10) / 10) : '—';

// Drafts live only for the lifetime of this page and are separated by date.
const drafts = new Map();
let lastDate = null;
let inFlight = null;

export function mount(host, ctx) {
  if (inFlight) {
    let active = true, cleanup = null;
    host.replaceChildren(el('p', 'Saving your previous entry…'));
    inFlight.then(ok => {
      if (!active) return;
      cleanup = mount(host, ctx);
      if (!ok) {
        const status = host.querySelector('.status');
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
  let status, preview = null, creatingTemplate = false, foodOpen = false, cleanupSuggestions = null;
  let activeDialog = null, dialogOpener = null, dialog = null, dialogTarget = null, placeholder = null;
  const draft = () => { if (!drafts.has(date)) drafts.set(date, {forms:{}}); return drafts.get(date); };
  function saveView() { Object.assign(draft(), {editIndex, dirty, preview: structuredClone(preview), creatingTemplate, foodOpen}); lastDate = date; }
  function loadView() { const d = draft(); editIndex = d.editIndex ?? null; dirty = !!d.dirty; preview = structuredClone(d.preview ?? null); creatingTemplate = !!d.creatingTemplate; foodOpen = !!d.foodOpen || dirty || editIndex !== null; }
  loadView();
  function capture(event) {
    const form = event.target.closest('form[data-draft]');
    if (!form) return;
    draft().forms[form.dataset.draft] = [...form.querySelectorAll('input')].map(input => ({value:input.value, checked:input.checked}));
    saveView();
  }
  host.addEventListener('input', capture);
  host.addEventListener('change', capture);
  const batches = new Map();
  const history = ctx.history?.apple?.mass || [];
  const dayOf = (s, d) => s.days[d] || { foods: [], complete: false };
  const current = () => dayOf(state, date);
  function say(message) {
    if (!active) return;
    if (status) status.textContent = message;
    const local = dialog?.querySelector('.nutrition-dialog-status');
    if (local) local.textContent = message;
  }
  function closeEditor(restoreFocus = true) {
    if (!dialog) return;
    if (restoreFocus && activeDialog === 'food' && dialogTarget) dialogTarget.open = false;
    if (placeholder?.isConnected && dialogTarget) placeholder.replaceWith(dialogTarget);
    dialog.close(); dialog.remove(); dialog = dialogTarget = placeholder = null;
    if (restoreFocus && dialogOpener?.isConnected) dialogOpener.focus({preventScroll:true});
    if (restoreFocus) { activeDialog = null; dialogOpener = null; }
  }
  function openEditor(kind, opener, focusSelector) {
    closeEditor(false);
    const target = kind === 'food' ? host.querySelector('.food-details')
      : kind === 'quick' ? host.querySelector('.quick-add')
      : host.querySelector('.nutrition-settings');
    if (!target) return;
    activeDialog = kind; dialogOpener = opener;
    placeholder = el('div');
    placeholder.style.height = `${target.getBoundingClientRect().height}px`;
    target.before(placeholder); dialogTarget = target;
    dialog = el('dialog', undefined, 'nutrition-dialog');
    dialog.setAttribute('aria-label', kind === 'food' ? 'Add food' : kind === 'quick' ? 'Quick add' : 'Weight and goals');
    const close = el('button', 'Close', 'secondary nutrition-dialog-close');
    close.type = 'button'; close.addEventListener('click', () => closeEditor());
    const local = el('p', '', 'nutrition-dialog-status'); local.setAttribute('role', 'status');
    dialog.append(close, local, target); host.append(dialog);
    dialog.addEventListener('cancel', event => { event.preventDefault(); closeEditor(); });
    dialog.showModal();
    if (kind === 'food') { foodOpen = true; target.open = true; }
    target.querySelector(focusSelector)?.focus({preventScroll:true});
  }
  function inputField(container, label, type, value = '', options = {}) {
    const wrap = el('label', undefined, 'field');
    wrap.append(el('span', label));
    const input = el('input'); input.type = type; input.value = value;
    for (const [key, val] of Object.entries(options)) input[key] = val;
    wrap.append(input); container.append(wrap);
    return input;
  }
  function button(parent, label, action, variant = '') {
    const node = el('button', label, variant); node.type = 'button';
    node.addEventListener('click', action); parent.append(node); return node;
  }
  function abandonDraft() {
    if (preview || creatingTemplate) { say('Apply or cancel the quick add draft before changing the page.'); return false; }
    if (!dirty) return true;
    say('Save or cancel the food you are editing before changing the page.');
    return false;
  }
  async function save(change, success, onSuccess = null, report = say, draftKey = null) {
    if (pending) return false;
    let next, indices;
    const saveDate = date;
    try { ({state: next, indices} = prepareChange(state, saveDate, batches.get(saveDate) || [], change)); }
    catch (error) { report(error.message || 'Please check the entered values.'); return false; }
    pending = true;
    let finishSave;
    inFlight = new Promise(resolve => { finishSave = resolve; });
    let saved = false;
    host.querySelectorAll('button, input, select').forEach((node) => { node.disabled = true; });
    report('Saving…');
    try {
      await ctx.save('nutrition', next);
      state = next;
      saved = true;
      batches.set(saveDate, indices);
      if (draftKey) delete draft().forms[draftKey];
      if (draftKey === 'food') { dirty = false; editIndex = null; foodOpen = false; }
      if (onSuccess) onSuccess();
      saveView();
      if (active) { render(); say(success || 'Saved.'); if (onSuccess) host.querySelector('[name=quick-command]')?.focus({preventScroll:true}); }
      return true;
    } catch {
      report('Could not save. Your entry is still here. Please try again.');
      return false;
    } finally {
      pending = false;
      if (active) host.querySelectorAll('button, input, select').forEach((node) => { node.disabled = false; });
      inFlight = null;
      finishSave(saved);
    }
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
  function renderQuickAdd(day) {
    const panel = el('section', undefined, 'panel quick-add');
    panel.append(el('h2', 'Quick add'), el('p', 'Use a food you have recorded before.', 'muted'));
    const feedback = el('p', '', 'status'); feedback.setAttribute('role', 'status');
    const report = (message) => { feedback.textContent = message; };
    const shortcutForm = el('form'); shortcutForm.dataset.draft = 'shortcut';
    const command = inputField(shortcutForm, 'Food and portion', 'text', '', {placeholder: 'e.g. 1.5 cup Oats', name: 'quick-command'});
    const find = el('button', 'Preview food', 'secondary'); find.type = 'submit'; shortcutForm.append(find);
    shortcutForm.addEventListener('submit', (event) => {
      event.preventDefault(); if (!abandonDraft()) return;
      if (!dialog) openEditor('quick', find, '[name=quick-command]');
      try {
        const match = shortcut(state, command.value, ctx.today());
        preview = {label: 'Food', foods: [match]}; render(); host.querySelector('.preview input')?.focus({preventScroll:true});
      }
      catch (error) { feedback.textContent = error.message; }
    });
    if (!preview && !creatingTemplate) panel.append(shortcutForm);
    if (!preview && !creatingTemplate) {
      const recent = [];
      for (const dayKey of Object.keys(state.days).filter(key => key <= date).sort().reverse()) {
        for (const food of [...(state.days[dayKey].foods || [])].reverse()) {
          if (!recent.some(item => item.name === food.name && item.unit === food.unit)) recent.push(food);
          if (recent.length >= 3) break;
        }
        if (recent.length >= 3) break;
      }
      if (recent.length) {
        const list = el('div', undefined, 'template-list'); list.append(el('h3', 'Recent foods'));
        for (const food of recent) button(list, `Add ${food.name}`, () => {
          if (!abandonDraft()) return;
          save(s => { const target = s.days[date] ||= {foods:[], complete:false}; const {repeated, ...copy} = food; target.foods.push(copy); target.complete = false; }, 'Food added.');
        }, 'secondary');
        panel.append(list);
      }
    }
    if (!preview && !creatingTemplate && state.templates.length) {
      const templates = el('div', undefined, 'template-list');
      templates.append(el('h3', 'Saved templates'));
      state.templates.forEach((template) => {
        const row = el('div', undefined, 'favourite'); row.append(el('span', `${template.foods.length} foods`));
        button(row, `Preview ${template.name}`, event => { if (!abandonDraft()) return; if (!dialog) openEditor('quick', event.currentTarget, '[name=quick-command]'); preview = {label: template.name, foods: template.foods.map((food) => ({...food}))}; render(); host.querySelector('.preview input')?.focus({preventScroll:true}); }, 'link-button');
        templates.append(row);
      }); panel.append(templates);
    }
    if (preview) {
      const form = el('form', undefined, 'preview'); form.dataset.draft = 'preview'; form.append(el('h3', `Preview ${preview.label}`), el('p', `Adding to ${date}`, 'muted'));
      const values = [];
      preview.foods.forEach((food) => {
        const row = el('div', undefined, 'preview-row');
        const quantity = inputField(row, `${food.name} (${food.unit})`, 'number', food.quantity, {required: true, min: '0', step: 'any'});
        row.append(el('p', `Per ${food.unit}: ${number(food.kcal)} kcal · ${number(food.proteinG)} g protein`, 'muted'));
        values.push(quantity); form.append(row);
      });
      const summary = el('p', '', 'muted'); form.append(summary);
      function updateTotal() {
        const quantities = values.map((input) => Number(input.value));
        if (values.some((input, i) => !input.value.trim() || !Number.isFinite(quantities[i]) || quantities[i] <= 0)) { summary.textContent = 'Enter a positive quantity for each food.'; return; }
        try {
          const sum = totals(preview.foods.map((food, i) => ({...food, quantity: quantities[i]})));
          summary.textContent = `${number(sum.kcal)} kcal · ${number(sum.proteinG)} g protein`;
        } catch { summary.textContent = 'Check the quantities and serving values.'; }
      }
      form.addEventListener('input', updateTotal); updateTotal();
      const actions = el('div', undefined, 'actions');
      const apply = el('button', 'Apply to this day', 'primary'); apply.type = 'submit'; actions.append(apply);
      button(actions, 'Cancel preview', () => { preview = null; delete draft().forms.preview; saveView(); render(); host.querySelector('[name=quick-command]')?.focus({preventScroll:true}); }, 'secondary'); form.append(actions);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        try {
          const foods = preview.foods.map((food, i) => ({...food, quantity: validNumber(values[i], 'quantity', true)}));
          save((s) => appendBatch(s, date, foods), 'Foods added.', () => { preview = null; }, report, 'preview');
        } catch (error) { feedback.textContent = error.message; }
      }); panel.append(form);
    }
    if (day.foods.length && !preview && !creatingTemplate) button(panel, 'Save foods as a template', event => { if (!abandonDraft()) return; if (!dialog) openEditor('quick', event.currentTarget, '[name=quick-command]'); creatingTemplate = true; render(); host.querySelector('[name=template-name]')?.focus({preventScroll:true}); }, 'secondary');
    if (creatingTemplate) {
      const create = el('div'); create.append(el('h3', 'Save foods as a template'));
      const form = el('form'); form.dataset.draft = 'template'; const templateName = inputField(form, 'Template name', 'text', '', {required: true, name: 'template-name'});
      const group = el('fieldset'); group.append(el('legend', 'Foods to include'));
      const checks = day.foods.map((food) => {
        const label = el('label', undefined, 'template-choice'); const input = el('input'); input.type = 'checkbox'; input.checked = true;
        label.append(input, document.createTextNode(`${food.name} · ${food.quantity} ${food.unit}`)); group.append(label); return input;
      }); form.append(group);
      const submit = el('button', 'Save template', 'secondary'); submit.type = 'submit'; form.append(submit);
      button(form, 'Cancel template', () => { creatingTemplate = false; delete draft().forms.template; saveView(); render(); host.querySelector('[name=quick-command]')?.focus({preventScroll:true}); }, 'secondary');
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const selected = day.foods.filter((_, i) => checks[i].checked);
        save((s) => { saveTemplate(s, templateName.value, selected); }, 'Template saved.', () => { creatingTemplate = false; }, report, 'template');
      }); create.append(form); panel.append(create);
    }
    panel.append(feedback); host.append(panel);
  }
  function render() {
    if (!active) return;
    const restoreDialog = activeDialog, opener = dialogOpener;
    closeEditor(false);
    cleanupSuggestions?.(); cleanupSuggestions = null;
    host.replaceChildren();
    const head = el('header', undefined, 'nutrition-head');
    head.append(el('h1', 'Nutrition'));
    host.append(head);
    status = el('p', '', 'status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); host.append(status);
    const picker = el('div', undefined, 'date-row');
    const dateInput = inputField(picker, 'Date', 'date', date, { max: ctx.today(), required: true });
    dateInput.addEventListener('change', () => {
      if (!dateInput.value || dateInput.value > ctx.today() || !dateInput.checkValidity()) { dateInput.value = date; say('Choose a valid date up to today.'); return; }
      saveView(); date = dateInput.value; loadView(); render();
    });
    const changeDate = next => { if (next > ctx.today()) return; saveView(); date = next; loadView(); render(); };
    button(picker, 'Yesterday', () => changeDate(shift(ctx.today(), -1)), 'secondary');
    button(picker, 'Today', () => changeDate(ctx.today()), 'secondary');
    host.append(picker);
    const day = current(), total = totals(day.foods);
    const overview = el('section', undefined, 'overview');
    const title = el('div'); title.append(el('h2', 'Daily record'), el('p', day.complete ? 'Marked complete' : 'In progress', day.complete ? 'muted completed' : 'muted'));
    overview.append(title);
    const numbers = el('div', undefined, 'numbers');
    const card = (value, label, goal) => {
      const node = el('div', undefined, 'metric');
      node.append(el('strong', value), el('span', label));
      if (goal !== undefined) node.append(el('small', `Goal ${number(goal)}`));
      return node;
    };
    numbers.append(card(total ? number(total.kcal) : '—', 'kcal', state.goals.kcal), card(total ? number(total.proteinG) : '—', 'g protein', state.goals.proteinG));
    overview.append(numbers); host.append(overview);
    const shortcuts = el('div', undefined, 'nutrition-shortcuts');
    button(shortcuts, 'Add food', event => {
      if (preview || creatingTemplate) {
        say('Apply or cancel the quick add draft before adding a food.');
        openEditor('quick', event.currentTarget, '.preview input, [name=template-name]');
        return;
      }
      openEditor('food', event.currentTarget, '[name=food-name]');
    }, 'link-button');
    button(shortcuts, 'Quick add', event => openEditor('quick', event.currentTarget, '.preview input, [name=template-name], [name=quick-command]'), 'link-button');
    button(shortcuts, 'Record weight', event => openEditor('settings', event.currentTarget, 'form[data-draft=weight] input'), 'link-button');
    const openSuggestions = event => {
      if (!dialog || dialogTarget !== settings) openEditor('settings', event.currentTarget, 'form[data-draft=weight] input');
      const entry = host.querySelector('[data-suggest-entry]');
      if (entry?.getAttribute('aria-expanded') === 'true') host.querySelector('.suggestion-form [name=ageYears]')?.focus();
      else entry?.click();
    };
    button(shortcuts, 'Suggest goals', openSuggestions, 'link-button');
    host.append(shortcuts);
    const reference = proteinReference(state, history, date);
    const guidance = el('section', undefined, 'panel');
    const recordedProtein = total ? `${number(total.proteinG)} g recorded for ${date}.` : `No protein recorded for ${date}.`;
    if (state.goals.proteinG !== undefined) guidance.append(el('p', `Your protein goal is ${number(state.goals.proteinG)} g/day. ${recordedProtein}`));
    else {
      guidance.append(el('p', `No personal protein goal yet. ${recordedProtein}`));
      button(guidance, 'Suggest goals', openSuggestions, 'link-button');
    }
    guidance.append(el('h3', 'General adult reference'));
    if (reference) guidance.append(el('p', `${number(reference.grams)} g/day at 0.83 g/kg/day.`),
      el('p', `Based on ${number(reference.kg)} kg from ${reference.date} (${reference.source}, recorded in ${reference.units}).`, 'muted'));
    else guidance.append(el('p', 'No eligible weight in the seven days ending on this date. Record a weight to see a reference.', 'muted'));
    const source = el('a', 'EFSA adult population reference'); source.href = 'https://www.efsa.europa.eu/en/press/news/120209';
    const note = el('p', undefined, 'note'); note.append(source, document.createTextNode('. Individual needs vary. This is not a personal goal and does not cover pregnancy or lactation.')); guidance.append(note);
    const section = el('section', undefined, 'panel');
    const row = el('div', undefined, 'section-title'); row.append(el('h2', 'Food'));
    button(row, 'Repeat yesterday', () => {
      if (!abandonDraft()) return;
      const previous = dayOf(state, shift(date, -1)).foods;
      if (!previous.length) { say('There are no foods recorded yesterday.'); return; }
      if (current().foods.some((f) => f.repeated)) { say('Yesterday’s foods are already in this day.'); return; }
      save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; d.foods.push(...previous.map((f) => ({ ...f, repeated: true }))); d.complete = false; }, 'Yesterday’s foods added.');
    }, 'secondary');
    section.append(row);
    if (day.foods.some((f) => f.repeated)) button(section, 'Undo repeated foods', () => {
      if (!abandonDraft()) return;
      save((s) => { s.days[date].foods = s.days[date].foods.filter((f) => !f.repeated); s.days[date].complete = false; }, 'Repeated foods removed.');
    }, 'link-button');
    if ((batches.get(date) || []).length) section.append(el('p', 'You can undo the last applied batch during this visit.', 'muted'));
    if ((batches.get(date) || []).length) button(section, 'Undo last applied batch', () => {
      if (!abandonDraft()) return;
      const indices = batches.get(date);
      save((s) => { undoBatch(s, date, indices); }, 'Applied foods removed.');
    }, 'link-button');
    const list = el('ul', undefined, 'food-list');
    if (!day.foods.length) list.append(el('li', 'No foods recorded for this day.', 'empty'));
    day.foods.forEach((food, index) => {
      const li = el('li', undefined, 'food-item');
      const detail = el('div'); detail.append(el('strong', food.name), el('p', `${food.quantity} ${food.unit} · ${number(food.kcal * food.quantity)} kcal · ${number(food.proteinG * food.quantity)} g protein`, 'muted'));
      if (food.repeated) detail.append(el('small', 'Repeated from yesterday'));
      const actions = el('div', undefined, 'actions');
      button(actions, 'Edit', event => { if (!abandonDraft()) return; editIndex = index; openEditor('food', event.currentTarget, '[name=food-name]'); render(); host.querySelector('[name="food-name"]')?.focus({preventScroll:true}); }, 'link-button');
      button(actions, 'Remove', () => { if (!abandonDraft()) return; save((s) => { s.days[date].foods.splice(index, 1); s.days[date].complete = false; }, 'Food removed.'); }, 'link-button');
      button(actions, 'Save favourite', () => { if (!abandonDraft()) return; save((s) => { const { repeated, ...f } = food; s.favourites.push(f); }, 'Favourite saved.'); }, 'link-button');
      li.append(detail, actions); list.append(li);
    });
    section.append(list);
    button(section, day.complete ? 'Reopen day' : 'Mark day complete', () => {
      if (!abandonDraft()) return;
      if (!current().foods.length) { say('Add a food before marking the day complete.'); return; }
      save((s) => { s.days[date].complete = !s.days[date].complete; }, day.complete ? 'Day reopened.' : 'Day marked complete.');
    }, 'secondary');
    host.append(section);
    const foodDetails = el('details', undefined, 'panel food-details');
    foodDetails.open = foodOpen || dirty || editIndex !== null;
    foodDetails.addEventListener('toggle', () => { if (foodDetails.isConnected) { foodOpen = foodDetails.open; saveView(); } });
    const foodSummary = el('summary', editIndex === null ? 'Add food' : 'Edit food');
    foodSummary.addEventListener('click', event => {
      if (dialog) return;
      event.preventDefault(); openEditor('food', foodSummary, '[name=food-name]');
    });
    foodDetails.append(foodSummary);
    const form = el('form', undefined, 'food-form'); form.dataset.draft = 'food';
    const chosen = editIndex === null ? null : day.foods[editIndex];
    const grid = el('div', undefined, 'fields');
    const name = inputField(grid, 'Food name', 'text', chosen?.name || '', { required: true, name: 'food-name' });
    const unit = inputField(grid, 'Portion unit', 'text', chosen?.unit || '', { required: true, placeholder: 'e.g. cup' });
    const quantity = inputField(grid, 'Quantity', 'number', chosen?.quantity ?? '', { required: true, min: '0', step: 'any' });
    const kcal = inputField(grid, 'Calories per portion', 'number', chosen?.kcal ?? '', { required: true, min: '0', step: 'any' });
    const protein = inputField(grid, 'Protein per portion (g)', 'number', chosen?.proteinG ?? '', { required: true, min: '0', step: 'any' });
    form.append(grid);
    form.addEventListener('input', () => { dirty = true; });
    const formActions = el('div', undefined, 'actions');
    const submit = el('button', 'Save food', 'primary'); submit.type = 'submit'; formActions.append(submit);
    button(formActions, 'Cancel', () => { dirty = false; editIndex = null; foodOpen = false; delete draft().forms.food; saveView(); render(); }, 'secondary');
    form.append(formActions);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      try {
        if (!name.value.trim() || !unit.value.trim()) throw new Error('Enter a food name and portion unit.');
        const food = { name: name.value.trim(), unit: unit.value.trim(), quantity: validNumber(quantity, 'quantity', true), kcal: validNumber(kcal, 'calories'), proteinG: validNumber(protein, 'protein') };
        if (chosen?.repeated) food.repeated = true;
        save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; if (editIndex === null) d.foods.push(food); else Object.assign(d.foods[editIndex], food); d.complete = false; }, 'Food saved.', null, say, 'food').then((ok) => { if (ok) editIndex = null; });
      } catch (error) { say(error.message); }
    });
    if (preview || creatingTemplate) { const disabled = el('fieldset'); disabled.disabled = true; while (form.firstChild) disabled.append(form.firstChild); form.append(disabled); }
    foodDetails.append(form);
    host.insertBefore(foodDetails, section);
    renderQuickAdd(day);
    host.insertBefore(host.querySelector('.quick-add'), foodDetails);
    const referenceDetails = el('details', undefined, 'panel');
    referenceDetails.append(el('summary', 'Protein reference and guidance'), guidance);
    host.append(referenceDetails);
    if (state.favourites.length) {
      const fav = el('details', undefined, 'panel'); fav.append(el('summary', 'Favourites'));
      state.favourites.forEach((food, index) => {
        const item = el('div', undefined, 'favourite'); item.append(el('span', `${food.name} · ${food.quantity} ${food.unit}`));
        const actions = el('div', undefined, 'actions');
        button(actions, 'Add favourite', () => { if (!abandonDraft()) return; save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; d.foods.push({ ...food }); d.complete = false; }, 'Favourite added.'); }, 'link-button');
        button(actions, 'Remove favourite', () => { if (!abandonDraft()) return; save((s) => { s.favourites.splice(index, 1); }, 'Favourite removed.'); }, 'link-button');
        item.append(actions); fav.append(item);
      }); host.insertBefore(fav, foodDetails);
    }
    const settings = el('section', undefined, 'panel nutrition-settings'); settings.append(el('h2', 'Weight and goals'));
    const weight = el('form', undefined, 'weight-form'); weight.dataset.draft = 'weight'; weight.append(el('h3', 'Weight for this date'));
    const weightRow = el('div', undefined, 'settings-row');
    const kg = inputField(weightRow, 'Weight (kg)', 'number', day.kg ?? '', { min: '0', step: 'any', inputMode: 'decimal' });
    const weightButton = el('button', 'Save weight', 'secondary'); weightButton.type = 'submit'; weightRow.append(weightButton); weight.append(weightRow);
    weight.addEventListener('submit', (event) => { event.preventDefault(); if (!abandonDraft()) return; try { const value = validNumber(kg, 'weight', true, true); save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; if (value === undefined) delete d.kg; else d.kg = value; }, 'Weight saved.', null, say, 'weight'); } catch (e) { say(e.message); } });
    settings.append(weight);
    const goals = el('form', undefined, 'goals-form'); goals.dataset.draft = 'goals'; goals.append(el('h3', 'Optional daily goals'));
    goals.append(el('p', 'Goals apply to every day. Review a suggestion or enter your own.', 'muted'));
    const goalGrid = el('div', undefined, 'fields');
    const energyGoal = inputField(goalGrid, 'Energy goal (kcal)', 'number', state.goals.kcal ?? '', { min: '0', step: 'any', inputMode: 'decimal' });
    const proteinGoal = inputField(goalGrid, 'Protein goal (g)', 'number', state.goals.proteinG ?? '', { min: '0', step: 'any', inputMode: 'decimal' });
    goals.append(goalGrid, el('p', 'Leave a goal blank to clear it.', 'muted'));
    const goalActions = el('div', undefined, 'goal-actions');
    const goalButton = el('button', 'Save goals', 'secondary'); goalButton.type = 'submit'; goalActions.append(goalButton); goals.append(goalActions);
    goals.addEventListener('submit', (event) => { event.preventDefault(); if (!abandonDraft()) return; try { const energy = validNumber(energyGoal, 'energy goal', false, true), proteinValue = validNumber(proteinGoal, 'protein goal', false, true); save((s) => { s.goals = {}; if (energy !== undefined) s.goals.kcal = energy; if (proteinValue !== undefined) s.goals.proteinG = proteinValue; }, 'Goals saved.', null, say, 'goals'); } catch (e) { say(e.message); } });
    settings.append(goals);
    const suggestions = el('div', undefined, 'goal-suggestions'); settings.append(suggestions);
    cleanupSuggestions = mountSuggestions(suggestions, {ctx, state, launchHost: goalActions, onUse: ({kcal, proteinG}) => {
      energyGoal.value = String(kcal); proteinGoal.value = String(proteinG);
      energyGoal.dispatchEvent(new Event('input', {bubbles:true}));
      proteinGoal.dispatchEvent(new Event('input', {bubbles:true}));
      say('Review these goals and choose Save goals to keep them.'); energyGoal.focus({preventScroll:true});
    }});
    host.append(settings);
    const result = estimate(state, history, ctx.today());
    const estimates = el('section', undefined, 'panel estimate'); estimates.append(el('h2', 'Maintenance estimate'));
    if (result.maintenanceKcal !== null) estimates.append(el('p', `${number(result.maintenanceKcal)} kcal / day`, 'estimate-value'), el('p', `Illustrative range ${number(result.low)}–${number(result.high)} kcal / day`, 'muted'));
    else estimates.append(el('p', 'Not enough reliable information for an estimate yet.', 'muted'));
    if (result.maintenanceKcal === null) estimates.append(el('p', 'For each of four weeks, record seven complete days with positive energy and weight on three dates. Weight needs to be stable across the weeks.', 'muted'));
    const importantReasons = result.reasons.filter((reason) => reason.includes('span more than') || reason.includes('too small'));
    if (importantReasons.length) { const list = el('ul'); importantReasons.forEach((reason) => list.append(el('li', reason))); estimates.append(list); }
    estimates.append(el('p', `${result.completeDays} of 28 days marked complete. An estimate requires positive energy on all 28 days. ${result.excluded} Apple observations excluded or overridden.`, 'muted'));
    if (result.coarse) estimates.append(el('p', 'Repeated or rounded weights may hide changes.', 'note'));
    const methodology = el('details'); methodology.append(el('summary', 'See coverage and limitations'));
    if (result.reasons.length) { const list = el('ul'); result.reasons.forEach((reason) => list.append(el('li', reason))); methodology.append(list); }
    methodology.append(el('p', 'Four weeks end yesterday. Apple weights in kg or lb are converted to kg. Duplicate readings count once per date and the median of distinct readings is used. Manual weight takes priority. Apple readings on a date spanning more than 2 kg are excluded unless a manual weight overrides them. The estimate is withheld when weights within a week span more than 2 kg or weekly medians span more than 0.5 kg.', 'muted'), el('p', 'The mean recorded energy is rounded to the nearest 50 kcal. The illustrative range covers at least 15% either side of the mean and the weekly mean extremes, rounded outward to 50 kcal. It is not a validated confidence interval or a prescription. Logging bias, rounded weights and other factors can hide change. Watch calories are not added back.', 'muted'));
    estimates.append(methodology);
    const trends = el('section', undefined, 'panel trends');
    trends.append(el('h2', 'Weight and intake over four weeks'), el('p', 'Recorded observations for the four weeks ending yesterday.', 'muted'));
    const weeks = el('ol', undefined, 'trend-weeks');
    result.weeks.forEach((week) => {
      const item = el('li');
      item.append(el('strong', `${week.start} to ${week.end}`));
      const weight = week.medianKg === null ? 'Weight unavailable' : `Median ${number(week.medianKg)} kg`;
      const intake = week.meanKcal === null ? 'Intake unavailable' : `${number(week.meanKcal)} kcal/day average${week.completeDays < 7 ? ' (partial)' : ''}`;
      item.append(el('p', `${weight} · ${week.weightDays} weight dates${week.unstable ? ' · inconsistent weights' : ''}`, 'muted'));
      item.append(el('p', `${intake} · ${week.completeDays}/7 days marked complete`, 'muted'));
      const weeklyProtein = week.meanProteinG === null ? 'Protein unavailable' : `${number(week.meanProteinG)} g protein/day average${week.completeDays < 7 ? ' (partial)' : ''}`;
      item.append(el('p', `${weeklyProtein} · ${week.completeDays}/7 completed days`, 'muted'));
      weeks.append(item);
    });
    trends.append(weeks);
    if (result.trend) {
      const from = result.weeks[result.trend.fromIndex], to = result.weeks[result.trend.toIndex];
      const signed = (value, places) => `${value > 0 ? '+' : ''}${value.toFixed(places)}`;
      trends.append(el('p', `Weight change from ${from.start}–${from.end} to ${to.start}–${to.end}: ${signed(result.trend.kgPerWeek, 2)} kg/week.`, 'trend-result'));
      if (result.trend.kcalPerDayChange !== null) trends.append(el('p', `Recorded intake change between these weeks: ${signed(result.trend.kcalPerDayChange, 0)} kcal/day.`, 'muted'));
      else trends.append(el('p', 'Complete all seven positive-energy days in both comparison weeks to compare intake.', 'muted'));
      trends.append(el('p', 'These observations do not establish a cause.', 'muted'));
    } else trends.append(el('p', 'Record weight on at least three distinct dates in two weeks with consistent readings to see a rate of change.', 'muted'));
    trends.append(el('p', 'The recorded history alone does not estimate calories during weight change. You can provide additional information for a goal suggestion.', 'muted'));
    const historyDetails = el('details', undefined, 'panel history-details');
    historyDetails.append(el('summary', 'Maintenance and four-week observations'), estimates, trends);
    host.append(historyDetails);
    for (const form of host.querySelectorAll('form[data-draft]')) {
      const values = draft().forms[form.dataset.draft];
      if (values) [...form.querySelectorAll('input')].forEach((input, i) => { if (values[i]) { input.value = values[i].value; input.checked = values[i].checked; } });
      if (values && form.dataset.draft === 'preview') form.dispatchEvent(new Event('input', {bubbles:true}));
    }
    if (restoreDialog) {
      const shortcutName = restoreDialog === 'food' ? 'Add food' : restoreDialog === 'quick' ? 'Quick add' : 'Record weight';
      const nextOpener = [...host.querySelectorAll('.nutrition-shortcuts button')].find(node => node.textContent === shortcutName) || opener;
      openEditor(restoreDialog, nextOpener, restoreDialog === 'food' ? '[name=food-name]' : restoreDialog === 'quick' ? '.preview input, [name=template-name], [name=quick-command]' : 'form[data-draft=weight] input');
    }
    saveView();
  }
  render();
  return () => { closeEditor(false); activeDialog = null; saveView(); active = false; cleanupSuggestions?.(); host.removeEventListener('input', capture); host.removeEventListener('change', capture); host.replaceChildren(); };
}
