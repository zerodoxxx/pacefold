import {readQuit, localInput, parseLocal, validDay, updateEvent, analyze, interventions, outcomes} from './model.js';
export {summarize} from './model.js';

const titles = {craving: 'Craving', resisted: 'Resisted', smoked: 'Smoked'};
const displayDay = day => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {dateStyle: 'medium', timeZone: 'UTC'});
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const button = (text, action, className = '') => {
  const node = el('button', text, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
};
const field = (label, input) => {
  const wrapper = el('label', undefined, 'field');
  wrapper.append(el('span', label), input);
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

export function mount(host, ctx) {
  let editing = null;
  let busy = false;
  let timer = null;
  let deadline = 0;
  let seconds = 120;
  let choice = '';
  let timerTarget = null;
  let followUp = null;
  let followUpEditing = false;
  let disposed = false;
  let notice = '';
  let noticeQuiet = false;
  const openDetails = new Set();
  let goalDraft = null;
  let checkDraft = null;
  let editDraft = null;

  function disclosure(label, key) {
    const details = el('details', undefined, 'disclosure');
    details.dataset.disclosure = key;
    details.open = openDetails.has(key);
    details.append(el('summary', label));
    return details;
  }

  function say(message, quiet = false) {
    notice = message;
    noticeQuiet = quiet;
    const status = host.querySelector('[role="status"]');
    if (status) {
      status.classList.toggle('status-quiet', quiet);
      status.textContent = message;
    }
  }
  async function save(change, success, focus, afterSave) {
    if (busy) return;
    const focusKey = host.contains(document.activeElement) ? document.activeElement.dataset.stableFocus : '';
    busy = true;
    host.setAttribute('aria-busy', 'true');
    host.querySelectorAll('.quick-buttons button').forEach(button => { button.disabled = true; });
    say('Saving…');
    try {
      const current = ctx.get('quit');
      const data = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
      change(data);
      await ctx.save('quit', data);
      if (disposed) return;
      notice = success;
      noticeQuiet = false;
      if (afterSave) afterSave();
      render();
      const original = focusKey && [...host.querySelectorAll('[data-stable-focus]')].find(node => node.dataset.stableFocus === focusKey);
      if (original) original.focus({preventScroll:true});
      else if (typeof focus === 'function') focus();
      else if (focus) host.querySelector(focus)?.focus({preventScroll:true});
    } catch {
      if (!disposed) say('Could not save. Your previous entries are unchanged. Please try again.');
    } finally {
      busy = false;
      if (!disposed) {
        host.removeAttribute('aria-busy');
        host.querySelectorAll('.quick-buttons button').forEach(button => { button.disabled = false; });
      }
    }
  }
  function log(kind) {
    const event = {id: crypto.randomUUID(), at: new Date().toISOString(), kind, count: 1};
    save(data => { data.events = [...(Array.isArray(data.events) ? data.events : []), event]; }, `${titles[kind]} logged. You can edit or undo it below.`, () => {
      const row = [...host.querySelectorAll('[data-event-id]')].find(item => item.dataset.eventId === event.id);
      const earlier = row?.closest('details');
      if (earlier) earlier.open = true;
      row?.focus({preventScroll:true});
    });
  }
  function undoEvent(id) {
    save(data => { data.events = (Array.isArray(data.events) ? data.events : []).filter(event => event?.id !== id); }, 'Entry undone. A matching phone entry may still appear.', '[data-history]');
  }
  function closeEditor() {
    const id = editing, fromFollowUp = followUpEditing;
    editing = null; editDraft = null; followUpEditing = false; notice = ''; noticeQuiet = false; render();
    const row = [...host.querySelectorAll('.history-item')].find(item => item.dataset.eventId === id);
    const target = fromFollowUp
      ? [...host.querySelectorAll('[data-follow-up] button')].find(item => item.textContent === 'Add follow-up')
      : row?.querySelector('button[aria-label^="Edit "]');
    (target || host.querySelector('[data-history]'))?.focus({preventScroll:true});
  }
  function editForm(event, suggested = '') {
    const form = el('form', undefined, 'edit-form');
    form.dataset.eventId = event.id;
    const date = input('datetime-local', localInput(new Date(event.at)));
    date.required = true;
    const count = input('number', String(event.count));
    count.min = '1'; count.step = '1'; count.required = true;
    const trigger = input('text', event.trigger || '');
    trigger.placeholder = 'Optional, for example Unsure';
    const intensity = document.createElement('select');
    for (const [value, label] of [['', 'Not specified'], ['1','1'], ['2','2'], ['3','3'], ['4','4'], ['5','5'], ['6','6'], ['7','7'], ['8','8'], ['9','9'], ['10','10']]) {
      const option = el('option', label); option.value = value; intensity.append(option);
    }
    intensity.value = event.intensity == null ? '' : String(event.intensity);
    function optionalSelect(values, current, proposed) {
      const select = document.createElement('select');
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
    const intervention = optionalSelect(interventions, event.intervention, suggested);
    const outcome = optionalSelect(outcomes, event.outcome, '');
    if (editDraft?.id === event.id) {
      date.value = editDraft.date; count.value = editDraft.count; trigger.value = editDraft.trigger;
      intensity.value = editDraft.intensity; intervention.value = editDraft.intervention; outcome.value = editDraft.outcome;
    }
    intervention.name = 'intervention'; outcome.name = 'outcome';
    const triggerField = field('Trigger', trigger);
    const unsure = button('Unsure', () => { trigger.value = 'Unsure'; trigger.focus(); }, 'text-button');
    triggerField.append(unsure);
    form.append(field('Date and time', date), field('Count', count), triggerField, field('Intensity', intensity), field('What did you try?', intervention), field('Did this help you resist?', outcome));
    const actions = el('div', undefined, 'actions');
    const submit = el('button', 'Save changes', 'primary'); submit.type = 'submit';
    actions.append(submit, button('Cancel', closeEditor, 'quiet'));
    form.append(actions);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const at = date.value === localInput(new Date(event.at)) ? event.at : parseLocal(date.value);
      const quantity = Number(count.value);
      if (!at || !Number.isSafeInteger(quantity) || quantity < 1 || date.value.slice(0, 10) > ctx.today()) {
        say('Enter a valid date and time through today and a positive whole count.'); return;
      }
      const label = trigger.value.trim();
      await save(data => {
        updateEvent(data, event, {at, count: quantity, trigger: label,
          intensity: intensity.value ? Number(intensity.value) : '',
          intervention: intervention.value === '__unchanged' ? undefined : intervention.value,
          outcome: outcome.value === '__unchanged' ? undefined : outcome.value});
      }, 'Entry updated.', '[data-history]', () => { editing = null; editDraft = null; if (followUpEditing) followUp = null; followUpEditing = false; });
    });
    return form;
  }
  function patterns(events) {
    const container = el('section', undefined, 'section');
    container.append(el('p', 'Each entry counts once, regardless of quantity. These observations cannot show what caused an outcome.', 'muted'));
    if (!events.length) return container;
    const data = analyze(events, ctx.today());
    const coverage = `${events.length} ${events.length === 1 ? 'entry' : 'entries'} across ${data.days} ${data.days === 1 ? 'date' : 'dates'} · ${displayDay(data.first)} to ${displayDay(data.last)}`;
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
      comparison.append(el('p', `${interventions[action.code]} · ${known} · ${action.attempts} ${action.attempts === 1 ? 'attempt' : 'attempts'} · ${action.unsure} unsure · ${action.missing} missing`, 'muted'));
    }
    const missingActions = [['without an action', data.unlabeled], ['none', data.none], ['unsure', data.unsure], ['unsupported', data.unsupported]].filter(([, count]) => count);
    if (missingActions.length) comparison.append(el('p', `Local entries · ${missingActions.map(([label, count]) => `${label} ${count}`).join(' · ')}`, 'muted small'));
    container.append(comparison);
    const highlights = el('div', undefined, 'pattern-highlights');
    highlights.append(el('h3', 'Most frequently logged contexts'));
    highlights.append(el('p', 'These are frequencies in your entries, not a measure of risk.', 'muted small'));
    for (const [name, values] of [['Hour', data.hours], ['Weekday', data.weekdays], ['Trigger', data.triggers]]) {
      const leaders = values.filter(item => item.count === values[0]?.count);
      highlights.append(el('p', `${name}${leaders.length > 1 ? ' (tie)' : ''} · ${leaders.slice(0, 2).map(item => item.label).join(', ')}${leaders.length > 2 ? ` and ${leaders.length - 2} more` : ''} · ${leaders[0].count}${leaders.length > 1 ? ' each' : ''} of ${events.length} ${events.length === 1 ? 'entry' : 'entries'}${name === 'Trigger' && !leaders.slice(0, 2).some(item => item.label === 'Not specified') ? ` · ${data.triggers.find(item => item.label === 'Not specified')?.count || 0} without a trigger` : ''}`, 'muted'));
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
  function showFollowUp() {
    const area = host.querySelector('[data-follow-up]');
    if (!area) return;
    area.replaceChildren();
    if (!followUp || followUpEditing) return;
    const target = readQuit(ctx).events.find(event => event.local && event.id === followUp.id && event.localIndex === followUp.localIndex && event.at === followUp.at);
    if (!target) { followUp = null; return; }
    area.append(el('p', `Would you like to add what you tried and whether it helped for your craving on ${new Date(target.at).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})}?`, 'muted'));
    const actions = el('div', undefined, 'actions');
    actions.append(button('Add follow-up', () => { editing = target.id; followUpEditing = true; render(); host.querySelector('.edit-form select[name="intervention"]')?.focus({preventScroll:true}); }, 'secondary'), button('Skip', () => { followUp = null; followUpEditing = false; showFollowUp(); }, 'quiet'));
    area.append(actions);
  }
  function updateTimer() {
    if (timer) seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const display = host.querySelector('[data-timer]');
    if (display) display.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    if (timer && seconds === 0) { clearInterval(timer); timer = null; followUp = timerTarget ? {...timerTarget, choice} : null; timerTarget = null; showFollowUp(); say(followUp ? 'Timer finished. Follow-up is available below.' : 'Timer finished.', true); const control = host.querySelector('[data-timer-button]'); if (control) control.textContent = 'Start timer'; }
  }
  function render() {
    if (disposed) return;
    const existingForm = host.querySelector('.edit-form');
    if (existingForm?.dataset.eventId === editing) {
      const [date, count, trigger] = existingForm.querySelectorAll('input');
      const [intensity, intervention, outcome] = existingForm.querySelectorAll('select');
      editDraft = {id: editing, date: date.value, count: count.value, trigger: trigger.value,
        intensity: intensity.value, intervention: intervention.value, outcome: outcome.value};
    }
    for (const details of host.querySelectorAll('details[data-disclosure]')) {
      if (details.open) openDetails.add(details.dataset.disclosure);
      else openDetails.delete(details.dataset.disclosure);
    }
    const {events, checkIns, confirmed, invalid, future, summary} = readQuit(ctx);
    const current = ctx.get('quit') || {};
    host.replaceChildren();
    const header = el('header', undefined, 'intro');
    header.append(el('h1', 'Quit'));
    host.append(header);
    const status = el('p', notice, noticeQuiet ? 'status status-quiet' : 'status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const dismiss = button('Dismiss', () => say(''), 'status-dismiss');
    host.append(status, dismiss);
    const dailyWorkspace = el('div', undefined, 'daily-workspace');
    host.append(dailyWorkspace);
    const quick = section('Log a moment', 'Each tap saves an entry you can edit or undo.');
    quick.classList.add('quick');
    const quickButtons = el('div', undefined, 'quick-buttons');
    for (const kind of ['craving', 'resisted', 'smoked']) {
      const control = button(titles[kind], () => log(kind), kind === 'craving' ? 'primary' : 'secondary');
      control.dataset.stableFocus = kind;
      quickButtons.append(control);
    }
    quick.append(quickButtons);
    const daily = el('p', undefined, 'muted daily');
    daily.textContent = `Today · Cravings ${summary?.todayCravings ?? '—'} · Resisted ${summary?.todayResisted ?? '—'} · Smoked ${summary?.todaySmoked ?? '—'}`;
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
      ? `Last 7 days · ${weekDays.size} of 7 days recorded${counts.length ? ` · ${counts.join(' · ')}` : ''}. Unrecorded days are unknown.`
      : 'No moments or check-ins recorded in the last 7 days. Unrecorded days are unknown.';
    quick.append(weekly); dailyWorkspace.append(quick);
    const support = section('Take a pause');
    support.classList.add('support');
    const timerRow = el('div', undefined, 'timer-row');
    const display = el('strong', '', 'timer'); display.dataset.timer = ''; display.setAttribute('aria-label', 'Time remaining');
    timerRow.append(display, button(timer ? 'Stop timer' : 'Start timer', () => {
      if (timer) { clearInterval(timer); timer = null; timerTarget = null; seconds = 120; say('Timer stopped.', true); }
      else { followUp = null; showFollowUp(); const target = readQuit(ctx).events.find(event => event.local && event.kind === 'craving' && event.day === ctx.today()); timerTarget = target ? {id: target.id, at: target.at, localIndex: target.localIndex} : null; seconds = 120; deadline = Date.now() + 120000; timer = setInterval(updateTimer, 250); say('Timer started.', true); }
      const control = host.querySelector('[data-timer-button]'); if (control) control.textContent = timer ? 'Stop timer' : 'Start timer'; updateTimer();
    }, 'secondary'));
    timerRow.lastElementChild.dataset.timerButton = '';
    support.append(timerRow);
    const choices = el('div', undefined, 'choices');
    for (const [code, value] of [['walk', 'Take a walk'], ['water', 'Drink water'], ['change', 'Change your surroundings'], ['pause', 'Take a quiet moment']]) {
      const b = button(value, () => { choice = code; choices.querySelectorAll('button').forEach(control => control.setAttribute('aria-pressed', String(control === b))); }, 'choice'); b.setAttribute('aria-pressed', String(choice === code)); choices.append(b);
    }
    const followArea = el('div', undefined, 'follow-up'); followArea.dataset.followUp = '';
    support.append(choices); dailyWorkspace.append(support);
    if (events.length) {
      const recordedDetails = disclosure('What you have recorded', 'recorded');
      recordedDetails.append(patterns(events));
      host.append(recordedDetails);
    }
    const goal = el('section', undefined, 'section');
    goal.append(el('h2', 'Your goal'));
    goal.append(el('p', 'A date is optional and can be changed at any time.', 'muted'));
    const goalForm = el('form', undefined, 'inline-form');
    const goalDate = input('date', goalDraft ?? (validDay(current.quitDate) ? current.quitDate : ''));
    goalDate.addEventListener('input', () => { goalDraft = goalDate.value; });
    const goalButton = el('button', 'Save goal', 'secondary'); goalButton.type = 'submit';
    goalButton.dataset.stableFocus = 'goal';
    goalForm.append(field('Quit date', goalDate), goalButton);
    goalForm.addEventListener('submit', e => { e.preventDefault(); if (goalDate.value && !validDay(goalDate.value)) { say('Enter a valid quit date.'); return; } save(data => { if (goalDate.value) data.quitDate = goalDate.value; else delete data.quitDate; }, 'Goal saved.', null, () => { goalDraft = null; }); });
    goal.append(goalForm);
    host.append(goal);
    const check = el('section', undefined, 'check-in');
    check.append(el('h3', 'Smoke-free check-in'));
    check.append(el('p', 'Optional. A day without a check-in stays unknown.', 'muted'));
    const checkForm = el('form', undefined, 'inline-form');
    const checkDate = input('date', checkDraft ?? ctx.today()); checkDate.max = ctx.today(); checkDate.required = true;
    checkDate.addEventListener('input', () => { checkDraft = checkDate.value; });
    const checkButton = el('button', 'Add check-in', 'secondary'); checkButton.type = 'submit';
    checkButton.dataset.stableFocus = 'checkin';
    checkForm.append(field('Check-in date', checkDate), checkButton);
    checkForm.addEventListener('submit', e => { e.preventDefault(); if (!validDay(checkDate.value) || checkDate.value > ctx.today()) { say('Choose a valid date through today.'); return; } save(data => { const days = Array.isArray(data.smokeFreeDates) ? data.smokeFreeDates : []; data.smokeFreeDates = [...new Set([...days, checkDate.value])]; }, 'Check-in saved.', null, () => { checkDraft = null; }); });
    check.append(checkForm);
    let savedCheckIns = null;
    if (checkIns.length) {
      savedCheckIns = section('Saved check-ins');
      const list = el('ul', undefined, 'check-list');
      for (const day of [...checkIns].reverse()) {
        const row = el('li'); row.append(el('span', `${displayDay(day)} · ${confirmed.includes(day) ? 'Smoke-free check-in' : 'Check-in and smoking recorded'}`));
        const undo = button('Undo check-in', () => save(data => { data.smokeFreeDates = (Array.isArray(data.smokeFreeDates) ? data.smokeFreeDates : []).filter(item => item !== day); }, 'Check-in undone.'), 'text-button'); undo.setAttribute('aria-label', `Undo check-in for ${day}`); row.append(undo); list.append(row);
      }
      savedCheckIns.append(list);
    }
    quick.append(check);
    const history = section('Recent moments');
    history.dataset.history = ''; history.tabIndex = -1;
    if (future) history.append(el('p', `${future} future ${future === 1 ? 'entry is' : 'entries are'} excluded until ${future === 1 ? 'its date' : 'their dates'}.`, 'warning'));
    if (invalid) history.append(el('p', `${invalid} ${invalid === 1 ? 'entry could' : 'entries could'} not be shown because the data is invalid.`, 'warning'));
    if (!events.length) history.append(el('p', 'No recorded moments yet.', 'empty'));
    else {
      const list = el('ol', undefined, 'history-list');
      const earlier = disclosure(`Earlier entries (${events.length - 3})`, 'earlier');
      const olderList = el('ol', undefined, 'history-list');
      earlier.append(olderList);
      for (const event of events) {
        const row = el('li', undefined, 'history-item'); row.dataset.eventId = event.id; row.tabIndex = -1;
        const top = el('div', undefined, 'history-top');
        top.append(el('strong', titles[event.kind]), el('span', event.local ? 'On this Mac' : 'From phone', 'source'));
        const metadata = [new Date(event.at).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'}), `Count ${event.count}`];
        if (event.trigger) metadata.push(`Trigger ${event.trigger}`);
        if (event.local && event.intervention != null && event.intervention !== '') {
          metadata.push(typeof event.intervention === 'string' && Object.hasOwn(interventions, event.intervention) ? `Tried ${interventions[event.intervention]}` : 'Unsupported action answer');
        }
        if (event.local && event.outcome != null && event.outcome !== '') {
          metadata.push(typeof event.outcome === 'string' && Object.hasOwn(outcomes, event.outcome) ? `Answer ${outcomes[event.outcome]}` : 'Unsupported outcome answer');
        }
        if (event.intensity != null) metadata.push(`Intensity ${event.intensity}/10`);
        row.append(top, el('p', metadata.join(' · '), 'muted'));
        if (event.local) {
          if (editing === event.id) {
            const dialog = el('dialog', undefined, 'quit-editor');
            dialog.setAttribute('aria-label', `Edit ${titles[event.kind]}`);
            dialog.addEventListener('cancel', e => { e.preventDefault(); closeEditor(); });
            dialog.append(editForm(event, followUpEditing && followUp?.id === event.id ? (followUp.choice || 'timer') : ''));
            dialog.append(status, dismiss);
            row.append(dialog);
          }
          else {
            const actions = el('div', undefined, 'actions');
            const edit = button('Edit', () => { editing = event.id; followUpEditing = false; render(); host.querySelector('.edit-form input')?.focus({preventScroll:true}); }, 'text-button'); edit.setAttribute('aria-label', `Edit ${titles[event.kind]} from ${metadata[0]}`);
            const undo = button('Undo', () => undoEvent(event.id), 'text-button'); undo.setAttribute('aria-label', `Undo ${titles[event.kind]} from ${metadata[0]}`);
            actions.append(edit, undo); row.append(actions);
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
    dailyWorkspace.append(history);
    if (savedCheckIns) host.append(savedCheckIns);
    host.append(followArea);
    showFollowUp();
    host.querySelector('.quit-editor')?.showModal();
    updateTimer();
  }
  render();
  return () => { disposed = true; if (timer) clearInterval(timer); host.replaceChildren(); };
}
