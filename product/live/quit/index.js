import {readQuit, localInput, parseLocal, validDay, updateEvent, analyze, interventions, outcomes} from './model.js';
import {closePanel, formatDay, formatRange, openPanel, toast} from '../ui.js';
import {icon} from '../icons.js';
export {summarize} from './model.js';

const titles = {craving: 'Craving', resisted: 'Resisted', smoked: 'Smoked'};
const saveFailed = 'Could not save. Your previous entries are unchanged. Please try again.';
const isUnsure = value => typeof value === 'string' && value.trim().toLowerCase() === 'unsure';
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const button = (text, action, variant = 'secondary') => {
  const node = el('button', text, `pf-btn pf-btn--${variant}`);
  node.type = 'button';
  if (action) node.addEventListener('click', action);
  return node;
};
let fieldCount = 0;
const field = (label, control, error) => {
  const wrapper = el('div', undefined, 'pf-field');
  control.id = `quit-field-${++fieldCount}`;
  const name = el('label', label); name.htmlFor = control.id;
  wrapper.append(name, control);
  if (error) {
    const message = el('span', error, 'pf-field__error'); message.id = `${control.id}-error`;
    wrapper.append(message);
  }
  return wrapper;
};
const input = (type, value = '') => {
  const node = document.createElement('input');
  node.type = type;
  node.value = value;
  return node;
};
const section = (heading, description) => {
  const node = el('section', undefined, 'section');
  node.append(el('h2', heading));
  if (description) node.append(el('p', description, 'muted'));
  return node;
};
const formValues = form => ({
  ...Object.fromEntries(['date', 'count', 'trigger', 'intensity', 'intervention', 'outcome'].map(name => [name, form.elements[name].value])),
  unsure: form.querySelector('[data-unsure]').getAttribute('aria-pressed') === 'true'
});
// "Unsure" is stored in the trigger itself, so the chip only drives the field.
const setUnsure = (form, on) => {
  const trigger = form.elements.trigger;
  form.querySelector('[data-unsure]').setAttribute('aria-pressed', String(on));
  if (on) trigger.value = '';
  trigger.disabled = on;
};

export function mount(host, ctx) {
  let editing = null;
  let panel = null;
  let busy = false;
  let inFlight = Promise.resolve();
  let timer = null;
  let deadline = 0;
  let seconds = 120;
  let choice = '';
  let timerTarget = null;
  let followUp = null;
  let followUpEditing = false;
  let disposed = false;
  let error = null;
  const openDetails = new Set();
  let goalDraft = null;
  let checkDraft = null;
  // Kept across renders so screen readers hear changes to it. Successes show as messages, errors beside their control.
  const live = el('p', '', 'pf-visually-hidden');
  live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const announce = message => { live.textContent = message; };

  function disclosure(label, key) {
    const details = el('details', undefined, 'pf-disclosure');
    details.dataset.disclosure = key;
    details.open = openDetails.has(key);
    details.append(el('summary', label));
    return details;
  }

  function errorLine(area) {
    const node = el('p', error?.area === area ? error.text : '', 'pf-quit-error');
    node.dataset.error = area; node.setAttribute('role', 'alert');
    return node;
  }
  function fail(area, text) {
    error = area ? {area, text} : null;
    announce('');
    // The edit panel is not in the host until it has been placed in its row.
    for (const root of [host, panel]) root?.querySelectorAll('[data-error]').forEach(node => { node.textContent = node.dataset.error === area ? text : ''; });
  }
  function save(change, success, area, {focus, afterSave} = {}) {
    if (busy) return Promise.resolve(false);
    const run = async () => {
      const focusKey = host.contains(document.activeElement) ? document.activeElement.dataset.stableFocus : '';
      busy = true;
      host.setAttribute('aria-busy', 'true');
      host.querySelectorAll('.quick-buttons button').forEach(control => { control.disabled = true; });
      fail();
      announce('Saving…');
      try {
        const current = ctx.get('quit');
        const data = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
        change(data);
        await ctx.save('quit', data);
        if (disposed) return true;
        announce('');
        afterSave?.();
        render();
        const original = focusKey && [...host.querySelectorAll('[data-stable-focus]')].find(node => node.dataset.stableFocus === focusKey);
        if (original) original.focus({preventScroll:true});
        else focus?.();
        if (success) toast(success);
        return true;
      } catch {
        if (!disposed) fail(area, saveFailed);
        return false;
      } finally {
        busy = false;
        if (!disposed) {
          host.removeAttribute('aria-busy');
          host.querySelectorAll('.quick-buttons button').forEach(control => { control.disabled = false; });
        }
      }
    };
    inFlight = run();
    return inFlight;
  }
  function log(kind) {
    const event = {id: crypto.randomUUID(), at: new Date().toISOString(), kind, count: 1};
    save(data => { data.events = [...(Array.isArray(data.events) ? data.events : []), event]; }, `${titles[kind]} logged.`, 'log',
      {focus: () => host.querySelector(`[data-stable-focus="${kind}"]`)?.focus({preventScroll:true})});
  }
  // A removal happens at once. The message stays until Undo has put the saved rows back.
  function offerUndo(message, restore) {
    toast(message, {actionLabel: 'Undo', onAction: async () => {
      await inFlight;
      if (!disposed && !await restore() && !disposed) offerUndo(message, restore);
    }});
  }
  async function removeSaved(key, matches, message, area, {restored, focus, next}) {
    let removed = [];
    const rows = data => Array.isArray(data[key]) ? data[key] : [];
    const ok = await save(data => {
      removed = rows(data).flatMap((row, index) => matches(row) ? [{row, index}] : []);
      data[key] = rows(data).filter(row => !matches(row));
    }, '', area, {focus: next});
    if (!ok || disposed) return;
    offerUndo(message(), () => save(data => {
      const next = [...rows(data)];
      // Ascending order puts each row back where it was.
      if (!next.some(matches)) for (const {row, index} of removed) next.splice(index, 0, row);
      data[key] = next;
    }, restored, area, {focus}));
  }
  const historyRow = id => [...host.querySelectorAll('.history-item')].find(item => item.dataset.eventId === id);
  function removeEvent(id) {
    removeSaved('events', row => row?.id === id,
      () => readQuit(ctx).events.some(event => event.id === id) ? 'Moment removed. A matching phone entry may still appear.' : 'Moment removed.',
      'history', {restored: 'Moment restored.', next: () => host.querySelector('[data-history]')?.focus({preventScroll:true}), focus: () => {
        const row = historyRow(id), earlier = row?.closest('details');
        if (earlier) earlier.open = true;
        row?.querySelector('[data-remove]')?.focus({preventScroll:true});
      }});
  }
  function removeCheckIn(day) {
    const listed = () => [...host.querySelectorAll('[data-check-in]')];
    const position = listed().findIndex(item => item.dataset.checkIn === day);
    removeSaved('smokeFreeDates', item => item === day, () => 'Check-in removed.', 'checkins', {restored: 'Check-in restored.',
      // Keyboard focus stays in the list, or moves to the date field once the list is empty.
      next: () => (listed()[position] || listed().at(-1) || host.querySelector('.check-in input'))?.focus({preventScroll:true}),
      focus: () => host.querySelector(`[data-check-in="${day}"]`)?.focus({preventScroll:true})});
  }

  function openEditor(event, {fromFollowUp = false, draft = null, stay = false} = {}) {
    if (busy) return;
    // Edit opens where it was chosen, so the page stays put. The other ways in travel to the row.
    const y = window.scrollY;
    if (panel) closePanel(panel, {restoreFocus: false});
    editing = event.id; followUpEditing = fromFollowUp; fail();
    panel = editPanel(event, fromFollowUp && followUp?.id === event.id ? (followUp.choice || 'timer') : '');
    if (draft) {
      const form = panel.querySelector('form');
      const {unsure, ...values} = draft;
      for (const [name, value] of Object.entries(values)) form.elements[name].value = value;
      setUnsure(form, unsure);
    }
    render();
    openPanel(null, panel);
    if (stay) window.scrollTo(window.scrollX, y);
    if (fromFollowUp) panel.querySelector('[name="intervention"]').focus();
  }
  // Cancel and Escape keep the saved entry. An edited draft can be brought back.
  function onEditorClose(closed) {
    const form = closed.querySelector('form');
    const id = editing, fromFollowUp = followUpEditing, draft = formValues(form);
    const edited = JSON.stringify(draft) !== form.dataset.initial;
    editing = null; panel = null; followUpEditing = false; fail(); render();
    const target = fromFollowUp
      ? host.querySelector('[data-follow-up] button')
      : historyRow(id)?.querySelector('[data-edit]');
    (target || host.querySelector('[data-history]'))?.focus({preventScroll:true});
    if (edited) toast('Changes discarded.', {actionLabel: 'Undo', onAction: () => {
      const event = !disposed && readQuit(ctx).events.find(item => item.local && item.id === id);
      if (event) openEditor(event, {fromFollowUp, draft});
    }});
  }
  function editPanel(event, suggested) {
    const node = el('div', undefined, 'pf-panel quit-edit');
    const title = el('h3', `Edit ${titles[event.kind].toLowerCase()}`, 'pf-panel__title');
    title.id = `quit-field-${++fieldCount}`;
    node.setAttribute('role', 'group'); node.setAttribute('aria-labelledby', title.id);
    const header = el('div', undefined, 'pf-panel__header'); header.append(title);
    const form = el('form', undefined, 'edit-form');
    form.dataset.editId = event.id;
    const date = input('datetime-local', localInput(new Date(event.at)));
    date.name = 'date'; date.required = true;
    const count = input('number', String(event.count));
    count.name = 'count'; count.min = '1'; count.step = '1'; count.required = true;
    const trigger = input('text', event.trigger || '');
    trigger.name = 'trigger'; trigger.placeholder = 'Optional';
    const intensity = document.createElement('select');
    intensity.name = 'intensity';
    for (const [value, label] of [['', 'Not specified'], ['1','1'], ['2','2'], ['3','3'], ['4','4'], ['5','5'], ['6','6'], ['7','7'], ['8','8'], ['9','9'], ['10','10']]) {
      const option = el('option', label); option.value = value; intensity.append(option);
    }
    intensity.value = event.intensity == null ? '' : String(event.intensity);
    function optionalSelect(name, values, current, proposed) {
      const select = document.createElement('select');
      select.name = name;
      const blank = el('option', 'Not specified'); blank.value = ''; select.append(blank);
      const missing = current == null || current === '';
      const known = typeof current === 'string' && Object.hasOwn(values, current);
      if (!missing && !known) {
        const unsupported = el('option', 'Keep existing unsupported answer'); unsupported.value = '__unchanged'; select.append(unsupported);
      }
      for (const [value, label] of Object.entries(values)) {
        const option = el('option', label); option.value = value; select.append(option);
      }
      select.value = !missing && !known ? '__unchanged' : (current || proposed || '');
      return select;
    }
    const intervention = optionalSelect('intervention', interventions, event.intervention, suggested);
    const outcome = optionalSelect('outcome', outcomes, event.outcome, '');
    const unsure = button('Unsure', () => setUnsure(form, unsure.getAttribute('aria-pressed') !== 'true'));
    unsure.classList.add('pf-quit-chip'); unsure.dataset.unsure = ''; unsure.prepend(icon('check'));
    const triggerRow = el('div', undefined, 'pf-quit-trigger');
    triggerRow.append(field('Trigger', trigger), unsure);
    form.append(field('Date and time', date, 'Enter a date and time.'), field('Count', count, 'Enter a positive whole number.'), triggerRow,
      field('Intensity', intensity), field('What did you try?', intervention), field('Did this help you resist?', outcome));
    setUnsure(form, isUnsure(event.trigger));
    const footer = el('div', undefined, 'pf-panel__footer');
    const submit = button('Save changes', null, 'primary'); submit.type = 'submit';
    footer.append(button('Cancel', () => { if (!busy) closePanel(node); }, 'quiet'), submit);
    form.append(errorLine('edit'), footer);
    form.dataset.initial = JSON.stringify(formValues(form));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const at = date.value === localInput(new Date(event.at)) ? event.at : parseLocal(date.value);
      const quantity = Number(count.value);
      if (!at || !Number.isSafeInteger(quantity) || quantity < 1 || date.value.slice(0, 10) > ctx.today()) {
        fail('edit', 'Enter a valid date and time through today and a positive whole count.'); return;
      }
      const label = unsure.getAttribute('aria-pressed') !== 'true' ? trigger.value.trim()
        : isUnsure(event.trigger) ? event.trigger.trim() : 'Unsure';
      submit.setAttribute('aria-busy', 'true');
      await save(data => {
        // Read again: removing another entry can move this one.
        const current = readQuit(ctx).events.find(item => item.local && item.id === event.id && item.at === event.at);
        updateEvent(data, current || event, {at, count: quantity, trigger: label,
          intensity: intensity.value ? Number(intensity.value) : '',
          intervention: intervention.value === '__unchanged' ? undefined : intervention.value,
          outcome: outcome.value === '__unchanged' ? undefined : outcome.value});
      }, 'Entry updated.', 'edit', {
        afterSave: () => { editing = null; panel = null; if (followUpEditing) followUp = null; followUpEditing = false; },
        focus: () => (historyRow(event.id)?.querySelector('[data-edit]') || host.querySelector('[data-history]'))?.focus({preventScroll:true})
      });
      submit.removeAttribute('aria-busy');
    });
    node.append(header, form);
    // Registered before openPanel's own Escape handler, so a save in progress keeps the panel open.
    node.addEventListener('keydown', e => { if (busy && e.key === 'Escape') e.preventDefault(); });
    node.addEventListener('close', () => onEditorClose(node));
    return node;
  }
  function patterns(events) {
    const container = el('section', undefined, 'section');
    container.append(el('p', 'Each entry counts once, regardless of quantity. These observations cannot show what caused an outcome.', 'muted'));
    if (!events.length) return container;
    const data = analyze(events, ctx.today());
    const coverage = `${events.length} ${events.length === 1 ? 'entry' : 'entries'} across ${data.days} ${data.days === 1 ? 'date' : 'dates'}, ${formatRange(data.first, data.last)}.`;
    container.append(el('p', coverage, 'muted'));
    if (data.sparse) container.append(el('p', 'A few recorded dates so far. Patterns may change as you add more.', 'muted small'));
    if (data.stale) container.append(el('p', 'The latest entry is over 30 days old, so it may not reflect today.', 'muted small'));
    if (data.plan) {
      const plan = el('div', undefined, 'plan');
      plan.append(el('h3', 'One idea for next time'));
      const context = data.plan.trigger ? `when ${data.plan.trigger} comes up` : `around ${data.plan.hour}`;
      const action = data.plan.code === 'other' ? 'repeat the step you marked helpful' : (interventions[data.plan.code] || 'Take a quiet moment').toLowerCase();
      plan.append(el('p', `${context.charAt(0).toUpperCase() + context.slice(1)}, ${action}. ${data.plan.matched ? 'You previously marked this helpful in a similar recorded context.' : 'This is a small starting point, and you can choose something else.'}`, 'muted'));
      container.append(plan);
    }
    const comparison = el('div', undefined, 'comparison');
    comparison.append(el('h3', 'Actions and answers'));
    if (!data.actions.length) comparison.append(el('p', 'No named actions recorded yet.', 'muted'));
    for (const action of data.actions) {
      const known = action.known ? `${action.helped} helpful of ${action.known} known ${action.known === 1 ? 'answer' : 'answers'}` : 'No known answers';
      comparison.append(el('p', `${interventions[action.code]}: ${known}. ${action.attempts} ${action.attempts === 1 ? 'attempt' : 'attempts'}, ${action.unsure} unsure, ${action.missing} missing.`, 'muted'));
    }
    const missingActions = [['without an action', data.unlabeled], ['none', data.none], ['unsure', data.unsure], ['unsupported', data.unsupported]].filter(([, count]) => count);
    if (missingActions.length) comparison.append(el('p', `Local entries: ${missingActions.map(([label, count]) => `${label} ${count}`).join(', ')}.`, 'muted small'));
    container.append(comparison);
    const highlights = el('div', undefined, 'pattern-highlights');
    highlights.append(el('h3', 'Most frequently logged contexts'));
    highlights.append(el('p', 'These are frequencies in your entries, not a measure of risk.', 'muted small'));
    for (const [name, values] of [['Hour', data.hours], ['Weekday', data.weekdays], ['Trigger', data.triggers]]) {
      const leaders = values.filter(item => item.count === values[0]?.count);
      const unlabeled = data.triggers.find(item => item.label === 'Not specified')?.count || 0;
      const rest = leaders.length > 2 ? ` and ${leaders.length - 2} more` : '';
      const without = name === 'Trigger' && !leaders.slice(0, 2).some(item => item.label === 'Not specified') ? ` ${unlabeled} without a trigger.` : '';
      highlights.append(el('p', `${name}${leaders.length > 1 ? ' (tie)' : ''}: ${leaders.slice(0, 2).map(item => item.label).join(', ')}${rest}. ${leaders[0].count}${leaders.length > 1 ? ' each' : ''} of ${events.length} ${events.length === 1 ? 'entry' : 'entries'}.${without}`, 'muted'));
    }
    container.append(highlights);
    const details = disclosure('Explore recorded times and triggers', 'pattern-details'); details.classList.add('pattern-details');
    const columns = el('div', undefined, 'pattern-grid');
    for (const [name, values] of [['Hour', data.hours], ['Weekday', data.weekdays], ['Time of day', data.bands], ['Trigger', data.triggers]]) {
      const block = el('div'); block.append(el('h3', name));
      const list = el('ul', undefined, 'pattern-list');
      for (const {label, count} of values) {
        const item = el('li'); const line = el('div', undefined, 'pattern-line');
        line.append(el('span', label), el('strong', `${count} of ${events.length}`));
        const bar = document.createElement('progress'); bar.className = 'bar'; bar.max = events.length; bar.value = count; bar.setAttribute('aria-label', `${label}: ${count} of ${events.length} entries`);
        item.append(line, bar); list.append(item);
      }
      block.append(list); columns.append(block);
    }
    details.append(columns); container.append(details); return container;
  }
  const when = event => `${formatDay(event.day)}, ${new Date(event.at).toLocaleTimeString(undefined, {timeStyle: 'short'})}`;
  function showFollowUp() {
    const area = host.querySelector('[data-follow-up]');
    if (!area) return;
    area.replaceChildren();
    if (!followUp || followUpEditing) return;
    const target = readQuit(ctx).events.find(event => event.local && event.id === followUp.id && event.localIndex === followUp.localIndex && event.at === followUp.at);
    if (!target) { followUp = null; return; }
    area.append(el('p', `Would you like to add what you tried and whether it helped for your craving on ${when(target)}?`, 'muted'));
    const actions = el('div', undefined, 'actions');
    actions.append(button('Add follow-up', () => openEditor(target, {fromFollowUp: true})), button('Skip', () => { followUp = null; followUpEditing = false; showFollowUp(); }, 'quiet'));
    area.append(actions);
  }
  function updateTimer() {
    if (timer) seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const display = host.querySelector('[data-timer]');
    if (display) display.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    if (timer && seconds === 0) { clearInterval(timer); timer = null; followUp = timerTarget ? {...timerTarget, choice} : null; timerTarget = null; showFollowUp(); announce(followUp ? 'Timer finished. Follow-up is available below.' : 'Timer finished.'); const control = host.querySelector('[data-timer-button]'); if (control) control.textContent = 'Start timer'; }
  }
  function render() {
    if (disposed) return;
    for (const details of host.querySelectorAll('details[data-disclosure]')) {
      if (details.open) openDetails.add(details.dataset.disclosure);
      else openDetails.delete(details.dataset.disclosure);
    }
    const {events, checkIns, confirmed, invalid, future, summary} = readQuit(ctx);
    const current = ctx.get('quit') || {};
    const header = el('header', undefined, 'pf-page-header');
    header.append(el('h1', 'Quit'), el('p', 'Log a moment, take a pause and look back when it helps.'));
    const dailyWorkspace = el('div', undefined, 'daily-workspace');
    host.replaceChildren(header, live, dailyWorkspace);
    const quick = section('Log a moment', 'Each tap saves an entry you can edit or remove.');
    quick.classList.add('quick');
    const quickButtons = el('div', undefined, 'quick-buttons');
    for (const kind of ['craving', 'resisted', 'smoked']) {
      const control = button(titles[kind], () => log(kind), kind === 'craving' ? 'primary' : 'secondary');
      control.dataset.stableFocus = kind;
      quickButtons.append(control);
    }
    quick.append(quickButtons, errorLine('log'));
    const daily = el('dl', undefined, 'daily');
    for (const [label, value] of [['Cravings today', summary?.todayCravings], ['Resisted today', summary?.todayResisted], ['Smoked today', summary?.todaySmoked]]) {
      const item = el('div'), amount = el('dd');
      amount.append(value === undefined ? el('span', 'No data', 'pf-missing') : el('span', String(value), 'pf-num'));
      item.append(el('dt', label), amount); daily.append(item);
    }
    quick.append(daily);
    const today = ctx.today();
    const weekStart = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
    const weekEvents = events.filter(event => event.day >= weekStart && event.day <= today);
    const weekCheckIns = checkIns.filter(day => day >= weekStart && day <= today);
    const weekDays = new Set([...weekEvents.map(event => event.day), ...weekCheckIns]);
    const weekly = el('p', undefined, 'muted weekly'); weekly.dataset.weekSummary = '';
    const counts = ['craving', 'resisted', 'smoked'].map(kind => {
      const count = weekEvents.filter(event => event.kind === kind).reduce((total, event) => total + event.count, 0);
      const label = kind === 'craving' ? `craving${count === 1 ? '' : 's'}` : kind === 'resisted' ? 'resisted' : 'smoked';
      return count ? `${count} ${label}` : '';
    }).filter(Boolean);
    const smokeFree = confirmed.filter(day => day >= weekStart && day <= today).length;
    if (smokeFree) counts.push(`${smokeFree} smoke-free check-in${smokeFree === 1 ? '' : 's'}`);
    weekly.textContent = weekDays.size
      ? `Last 7 days: ${weekDays.size} of 7 days recorded${counts.length ? `, with ${counts.join(', ')}` : ''}. Unrecorded days are unknown.`
      : 'No moments or check-ins recorded in the last 7 days. Unrecorded days are unknown.';
    quick.append(weekly);

    const check = section('Smoke-free check-in', 'Optional. A day without a check-in stays unknown.');
    check.classList.add('check-in');
    const checkForm = el('form', undefined, 'inline-form');
    const checkDate = input('date', checkDraft ?? ctx.today()); checkDate.max = ctx.today(); checkDate.required = true;
    checkDate.addEventListener('input', () => { checkDraft = checkDate.value; });
    const checkButton = button('Add check-in'); checkButton.type = 'submit';
    checkButton.dataset.stableFocus = 'checkin';
    checkForm.append(field('Check-in date', checkDate, 'Choose a date through today.'), checkButton);
    checkForm.addEventListener('submit', e => { e.preventDefault(); if (!validDay(checkDate.value) || checkDate.value > ctx.today()) { fail('check', 'Choose a valid date through today.'); return; } save(data => { const days = Array.isArray(data.smokeFreeDates) ? data.smokeFreeDates : []; data.smokeFreeDates = [...new Set([...days, checkDate.value])]; }, 'Check-in saved.', 'check', {afterSave: () => { checkDraft = null; }}); });
    check.append(checkForm, errorLine('check'));

    const support = section('Take a pause');
    support.classList.add('support');
    const timerRow = el('div', undefined, 'timer-row');
    const display = el('strong', '', 'timer'); display.dataset.timer = ''; display.setAttribute('aria-label', 'Time remaining');
    timerRow.append(display, button(timer ? 'Stop timer' : 'Start timer', () => {
      if (timer) { clearInterval(timer); timer = null; timerTarget = null; seconds = 120; announce('Timer stopped.'); }
      else { followUp = null; showFollowUp(); const target = readQuit(ctx).events.find(event => event.local && event.kind === 'craving' && event.day === ctx.today()); timerTarget = target ? {id: target.id, at: target.at, localIndex: target.localIndex} : null; seconds = 120; deadline = Date.now() + 120000; timer = setInterval(updateTimer, 250); announce('Timer started.'); }
      const control = host.querySelector('[data-timer-button]'); if (control) control.textContent = timer ? 'Stop timer' : 'Start timer'; updateTimer();
    }));
    timerRow.lastElementChild.dataset.timerButton = '';
    support.append(timerRow);
    const choices = el('div', undefined, 'choices');
    for (const [code, value] of [['walk', 'Take a walk'], ['water', 'Drink water'], ['change', 'Change your surroundings'], ['pause', 'Take a quiet moment']]) {
      const b = button(value, () => { choice = code; choices.querySelectorAll('button').forEach(control => control.setAttribute('aria-pressed', String(control === b))); }); b.classList.add('choice'); b.setAttribute('aria-pressed', String(choice === code)); choices.append(b);
    }
    support.append(choices);

    const history = section('Recent moments');
    history.dataset.history = ''; history.tabIndex = -1;
    history.append(errorLine('history'));
    if (future) history.append(el('p', `${future} future ${future === 1 ? 'entry is' : 'entries are'} excluded until ${future === 1 ? 'its date' : 'their dates'}.`, 'warning'));
    if (invalid) history.append(el('p', `${invalid} ${invalid === 1 ? 'entry could' : 'entries could'} not be shown because the data is invalid.`, 'warning'));
    if (!events.length) history.append(el('p', 'No recorded moments yet.', 'muted'));
    else {
      const list = el('ol', undefined, 'history-list');
      const earlier = disclosure(`Earlier entries (${events.length - 3})`, 'earlier');
      const olderList = el('ol', undefined, 'history-list');
      earlier.append(olderList);
      for (const event of events) {
        const row = el('li', undefined, 'history-item'); row.dataset.eventId = event.id; row.tabIndex = -1;
        const top = el('div', undefined, 'history-top');
        top.append(el('strong', titles[event.kind]), el('span', event.local ? 'On this Mac' : 'From phone', 'source'));
        const time = when(event);
        const metadata = [`Count ${event.count}`];
        if (event.trigger) metadata.push(`Trigger: ${event.trigger}`);
        if (event.local && event.intervention != null && event.intervention !== '') {
          metadata.push(typeof event.intervention === 'string' && Object.hasOwn(interventions, event.intervention) ? `Tried: ${interventions[event.intervention]}` : 'Unsupported action answer');
        }
        if (event.local && event.outcome != null && event.outcome !== '') {
          metadata.push(typeof event.outcome === 'string' && Object.hasOwn(outcomes, event.outcome) ? `Answer: ${outcomes[event.outcome]}` : 'Unsupported outcome answer');
        }
        if (event.intensity != null) metadata.push(`Intensity ${event.intensity}/10`);
        const details = el('ul', undefined, 'history-meta');
        for (const text of metadata) details.append(el('li', text));
        row.append(top, el('p', time, 'history-time'), details);
        if (event.local) {
          if (editing === event.id && panel) row.append(panel);
          else {
            const actions = el('div', undefined, 'actions');
            const edit = button('Edit', () => openEditor(event, {stay: true}), 'quiet'); edit.dataset.edit = ''; edit.setAttribute('aria-label', `Edit ${titles[event.kind]} from ${time}`);
            const remove = button('Remove', () => removeEvent(event.id), 'quiet'); remove.dataset.remove = ''; remove.setAttribute('aria-label', `Remove ${titles[event.kind]} from ${time}`);
            edit.classList.add('pf-btn--sm'); remove.classList.add('pf-btn--sm');
            actions.append(edit, remove); row.append(actions);
          }
        }
        if (list.childElementCount < 3) list.append(row);
        else {
          olderList.append(row);
          if (editing === event.id) earlier.open = true;
        }
      }
      history.append(list);
      if (olderList.childElementCount) history.append(earlier);
    }
    // Narrow screens follow this order, which keeps the timer ahead of the history.
    dailyWorkspace.append(quick, check, support, history);

    if (events.length) {
      const recordedDetails = disclosure('What you have recorded', 'recorded');
      recordedDetails.classList.add('recorded');
      recordedDetails.append(patterns(events));
      host.append(recordedDetails);
    }
    const goal = section('Your goal', 'A date is optional and can be changed at any time.');
    const goalForm = el('form', undefined, 'inline-form');
    const goalDate = input('date', goalDraft ?? (validDay(current.quitDate) ? current.quitDate : ''));
    goalDate.addEventListener('input', () => { goalDraft = goalDate.value; });
    const goalButton = button('Save goal'); goalButton.type = 'submit';
    goalButton.dataset.stableFocus = 'goal';
    goalForm.append(field('Quit date', goalDate, 'Enter a valid date.'), goalButton);
    goalForm.addEventListener('submit', e => { e.preventDefault(); if (goalDate.value && !validDay(goalDate.value)) { fail('goal', 'Enter a valid quit date.'); return; } save(data => { if (goalDate.value) data.quitDate = goalDate.value; else delete data.quitDate; }, 'Goal saved.', 'goal', {afterSave: () => { goalDraft = null; }}); });
    goal.append(goalForm, errorLine('goal'));
    host.append(goal);
    if (checkIns.length) {
      const saved = section('Saved check-ins');
      const list = el('ul', undefined, 'check-list');
      for (const day of [...checkIns].reverse()) {
        const row = el('li'); row.append(el('span', `${formatDay(day)}, ${confirmed.includes(day) ? 'smoke-free check-in' : 'check-in and smoking recorded'}`));
        const remove = button('Remove check-in', () => removeCheckIn(day), 'quiet'); remove.classList.add('pf-btn--sm'); remove.dataset.checkIn = day; remove.setAttribute('aria-label', `Remove check-in for ${formatDay(day)}`); row.append(remove); list.append(row);
      }
      saved.append(errorLine('checkins'), list);
      host.append(saved);
    } else host.append(errorLine('checkins'));
    const followArea = el('div', undefined, 'follow-up'); followArea.dataset.followUp = '';
    host.append(followArea);
    showFollowUp();
    updateTimer();
  }
  render();
  return () => { disposed = true; if (timer) clearInterval(timer); host.replaceChildren(); };
}
