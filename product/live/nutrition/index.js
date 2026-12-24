import { read, shift, totals, estimate, saveTemplate, shortcut, prepareChange, appendBatch, undoBatch, proteinReference } from './model.js';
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
  let status, preview = null, creatingTemplate = false;
  const draft = () => { if (!drafts.has(date)) drafts.set(date, {forms:{}}); return drafts.get(date); };
  function saveView() { Object.assign(draft(), {editIndex, dirty, preview: structuredClone(preview), creatingTemplate}); lastDate = date; }
  function loadView() { const d = draft(); editIndex = d.editIndex ?? null; dirty = !!d.dirty; preview = structuredClone(d.preview ?? null); creatingTemplate = !!d.creatingTemplate; }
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
  function say(message) { if (active && status) status.textContent = message; }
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
      if (draftKey === 'food') { dirty = false; editIndex = null; }
      if (onSuccess) onSuccess();
      saveView();
      if (active) { render(); say(success || 'Saved.'); if (onSuccess) host.querySelector('[name=quick-command]')?.focus(); }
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
    panel.append(el('h2', 'Quick add'));
    const feedback = el('p', '', 'status'); feedback.setAttribute('role', 'status');
    const report = (message) => { feedback.textContent = message; };
    const shortcutForm = el('form'); shortcutForm.dataset.draft = 'shortcut';
    const command = inputField(shortcutForm, 'Food and portion', 'text', '', {placeholder: 'e.g. 1.5 cup Oats', name: 'quick-command'});
    const find = el('button', 'Preview food', 'secondary'); find.type = 'submit'; shortcutForm.append(find);
    shortcutForm.addEventListener('submit', (event) => {
      event.preventDefault(); if (!abandonDraft()) return;
      try { preview = {label: 'Food', foods: [shortcut(state, command.value, ctx.today())]}; render(); host.querySelector('.preview input')?.focus(); }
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
        button(row, `Preview ${template.name}`, () => { if (!abandonDraft()) return; preview = {label: template.name, foods: template.foods.map((food) => ({...food}))}; render(); host.querySelector('.preview input')?.focus(); }, 'link-button');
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
      button(actions, 'Cancel preview', () => { preview = null; delete draft().forms.preview; saveView(); render(); host.querySelector('[name=quick-command]')?.focus(); }, 'secondary'); form.append(actions);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        try {
          const foods = preview.foods.map((food, i) => ({...food, quantity: validNumber(values[i], 'quantity', true)}));
          save((s) => appendBatch(s, date, foods), 'Foods added.', () => { preview = null; }, report, 'preview');
        } catch (error) { feedback.textContent = error.message; }
      }); panel.append(form);
    }
    if (day.foods.length && !preview && !creatingTemplate) button(panel, 'Save foods as a template', () => { if (!abandonDraft()) return; creatingTemplate = true; render(); host.querySelector('[name=template-name]')?.focus(); }, 'secondary');
    if (creatingTemplate) {
      const create = el('div'); create.append(el('h3', 'Save foods as a template'));
      const form = el('form'); form.dataset.draft = 'template'; const templateName = inputField(form, 'Template name', 'text', '', {required: true, name: 'template-name'});
      const group = el('fieldset'); group.append(el('legend', 'Foods to include'));
      const checks = day.foods.map((food) => {
        const label = el('label', undefined, 'template-choice'); const input = el('input'); input.type = 'checkbox'; input.checked = true;
        label.append(input, document.createTextNode(`${food.name} · ${food.quantity} ${food.unit}`)); group.append(label); return input;
      }); form.append(group);
      const submit = el('button', 'Save template', 'secondary'); submit.type = 'submit'; form.append(submit);
      button(form, 'Cancel template', () => { creatingTemplate = false; delete draft().forms.template; saveView(); render(); host.querySelector('[name=quick-command]')?.focus(); }, 'secondary');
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
    host.replaceChildren();
    const head = el('header', undefined, 'nutrition-head');
    head.append(el('h1', 'Nutrition'), el('p', 'Food, weight and goals for the day.', 'muted'));
    host.append(head);
    const shortcuts = el('div', undefined, 'nutrition-shortcuts');
    button(shortcuts, 'Add food', () => {
      if (preview || creatingTemplate) {
        say('Apply or cancel the quick add draft before adding a food.');
        host.querySelector('.preview input, [name=template-name]')?.focus();
        return;
      }
      host.querySelector('[name=food-name]')?.focus();
    }, 'primary');
    button(shortcuts, 'Quick add', () => host.querySelector('.preview input, [name=template-name], [name=quick-command]')?.focus(), 'secondary');
    button(shortcuts, 'Record weight', () => { settings.open = true; kg.focus(); }, 'secondary');
    host.append(shortcuts);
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
    const reference = proteinReference(state, history, date);
    const guidance = el('section', undefined, 'panel');
    guidance.append(el('h2', 'Protein reference'));
    if (reference) guidance.append(el('p', `General adult reference: ${number(reference.grams)} g/day, based on ${number(reference.kg)} kg from ${reference.date} (${reference.source}, recorded in ${reference.units}) at 0.83 g/kg/day.`));
    else guidance.append(el('p', 'No eligible weight in the seven days ending on this date. Record a weight to see a reference.', 'muted'));
    const source = el('a', 'EFSA adult population reference'); source.href = 'https://www.efsa.europa.eu/en/press/news/120209';
    const note = el('p', undefined, 'note'); note.append(source, document.createTextNode('. Individual needs vary. This is not a personal goal and does not cover pregnancy or lactation.')); guidance.append(note);
    const nextAction = !day.foods.length ? 'Add one food to start this day.' : !day.complete ? 'Mark this day complete when you have finished recording.' : !reference ? 'Record a recent weight if you want a protein reference.' : 'Review your food record when you next eat.';
    guidance.append(el('p', `Next action: ${nextAction}`, 'muted'));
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
      button(actions, 'Edit', () => { if (!abandonDraft()) return; editIndex = index; render(); host.querySelector('[name="food-name"]')?.focus(); }, 'link-button');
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
    const form = el('form', undefined, 'panel food-form'); form.dataset.draft = 'food';
    const chosen = editIndex === null ? null : day.foods[editIndex];
    form.append(el('h2', chosen ? 'Edit food' : 'Add food'));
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
    button(formActions, 'Cancel', () => { dirty = false; editIndex = null; delete draft().forms.food; saveView(); render(); }, 'secondary');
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
    host.insertBefore(form, section);
    renderQuickAdd(day);
    host.insertBefore(host.querySelector('.quick-add'), form);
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
      }); host.insertBefore(fav, form);
    }
    const settings = el('details', undefined, 'panel'); settings.append(el('summary', 'Weight and goals'));
    const weight = el('form'); weight.dataset.draft = 'weight'; weight.append(el('h3', 'Weight for this date'));
    const kg = inputField(weight, 'Weight (kg)', 'number', day.kg ?? '', { min: '0', step: 'any' });
    const weightButton = el('button', 'Save weight', 'secondary'); weightButton.type = 'submit'; weight.append(weightButton);
    weight.addEventListener('submit', (event) => { event.preventDefault(); if (!abandonDraft()) return; try { const value = validNumber(kg, 'weight', true, true); save((s) => { const d = s.days[date] ||= { foods: [], complete: false }; if (value === undefined) delete d.kg; else d.kg = value; }, 'Weight saved.', null, say, 'weight'); } catch (e) { say(e.message); } });
    settings.append(weight);
    const goals = el('form'); goals.dataset.draft = 'goals'; goals.append(el('h3', 'Optional daily goals'));
    const goalGrid = el('div', undefined, 'fields');
    const energyGoal = inputField(goalGrid, 'Energy goal (kcal)', 'number', state.goals.kcal ?? '', { min: '0', step: 'any' });
    const proteinGoal = inputField(goalGrid, 'Protein goal (g)', 'number', state.goals.proteinG ?? '', { min: '0', step: 'any' });
    goals.append(goalGrid, el('p', 'Leave a goal blank to clear it.', 'muted'));
    const goalButton = el('button', 'Save goals', 'secondary'); goalButton.type = 'submit'; goals.append(goalButton);
    goals.addEventListener('submit', (event) => { event.preventDefault(); if (!abandonDraft()) return; try { const energy = validNumber(energyGoal, 'energy goal', false, true), proteinValue = validNumber(proteinGoal, 'protein goal', false, true); save((s) => { s.goals = {}; if (energy !== undefined) s.goals.kcal = energy; if (proteinValue !== undefined) s.goals.proteinG = proteinValue; }, 'Goals saved.', null, say, 'goals'); } catch (e) { say(e.message); } });
    settings.append(goals);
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
    estimates.append(methodology); host.append(estimates);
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
    trends.append(el('p', 'A calorie estimate during weight change is unavailable. The NIDDK Body Weight Planner also uses age, sex, height and physical activity, which are not recorded here.', 'muted'));
    host.append(trends);
    for (const form of host.querySelectorAll('form[data-draft]')) {
      const values = draft().forms[form.dataset.draft];
      if (values) [...form.querySelectorAll('input')].forEach((input, i) => { if (values[i]) { input.value = values[i].value; input.checked = values[i].checked; } });
      if (values && form.dataset.draft === 'preview') form.dispatchEvent(new Event('input', {bubbles:true}));
    }
    if (draft().forms.weight || draft().forms.goals) settings.open = true;
    saveView();
  }
  render();
  return () => { saveView(); active = false; host.removeEventListener('input', capture); host.removeEventListener('change', capture); host.replaceChildren(); };
}
