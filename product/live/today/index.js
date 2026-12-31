import {renderEvidence, readings} from './evidence.js';
import {saveDay, setHabit} from './daily.js';
import {priorities, weekReview} from './priorities.js';
import {describeValue, foldStrip, weekData} from './fold-strip.js';
import {closePanel, formatDay, openPanel, patternRecovery, toast} from '../ui.js';
import {icon} from '../icons.js';
export {summarize} from './evidence.js';

const rhythm = await import('./rhythm.js').catch(()=>null);

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const button = (text, action, variant = 'secondary', extra = '') => {
  const node = el('button', text, `pf-btn pf-btn--${variant}${extra ? ` ${extra}` : ''}`);
  node.type = 'button';
  node.dataset.focus = text;
  node.addEventListener('click', action);
  return node;
};
const text = value => typeof value === 'string' ? value : '';
const habitTitles = [['morningCaffeine', 'Morning caffeine'], ['eveningWalk', 'Evening walk'], ['lateMeal', 'Late meal']];
let pendingDraft = null;

function hasRecordedDay(days, today) {
  return Object.entries(days).some(([date, entry]) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000-') || date > today) return false;
    const parsed = Date.parse(`${date}T00:00:00Z`);
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) return false;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    return Boolean(text(entry.plan).trim()) ||
      ['Low', 'Steady', 'High'].includes(entry.energy) ||
      ['Low', 'Okay', 'Good'].includes(entry.mood) ||
      ['morningCaffeine', 'eveningWalk', 'lateMeal'].some(key => typeof entry.habits?.[key] === 'boolean');
  });
}

// The one rewarding moment: base.css blooms the pools while <html> carries data-moment.
let momentTimer;
function moment(on) {
  clearTimeout(momentTimer);
  const root = document.documentElement;
  delete root.dataset.moment;
  if (!on) return;
  root.dataset.moment = 'done';
  momentTimer = setTimeout(() => delete root.dataset.moment, 1200);
}

export function mount(host, ctx) {
  const source = ctx.get('today');
  if (Number.isInteger(source.version) && source.version > 1) {
    host.append(el('p', 'This journal was created by a newer version. Update Pacefold to open it.'));
    return;
  }
  let journal = {
    ...source,
    version: 1,
    profile: source.profile && typeof source.profile === 'object' ? source.profile : {},
    days: source.days && typeof source.days === 'object' ? source.days : {}
  };
  const date = ctx.today();
  let recovered = pendingDraft?.date === date ? pendingDraft : null;
  let staleDraft = Boolean(pendingDraft && !recovered);
  let draft = structuredClone(recovered?.day ?? journal.days[date] ?? {});
  let busy = false;
  let disposed = false;
  let customOpen = text(draft.plan) !== text(journal.days[date]?.plan);
  let explanationOpen = false;
  let statusArea = 'plan';
  let historyOpen = false;
  let checkinOpen = Boolean(recovered && ['energy', 'mood', 'habits'].some(key => JSON.stringify(draft[key]) !== JSON.stringify(journal.days[date]?.[key])));
  let readingsOpen = false;
  let selectedDay = date;
  let rovingDay = date;
  let strip;
  let dayDetailOpen = false;
  let status = '';
  let problem = false;
  let focusAfterSave = '';
  let animatePlan = false;
  let lift = false;
  const safeSummary = id => { try { return ctx.summary(id); } catch { return null; } };
  const summaryIds = ['training', 'nutrition', 'quit', 'insights', 'trends'];
  let summaries = Object.fromEntries(summaryIds.map(id => [id, safeSummary(id)]));
  let evidence = readings(ctx);
  const calendarState = {page:0, index:27, more:false};
  const comparisons = () => rhythm?.personalView(ctx,calendarState) ?? {};
  let personal = comparisons();

  function dayChanged() {
    const saved = journal.days[date] || {};
    return ['plan', 'done', 'energy', 'mood', 'habits'].some(key =>
      JSON.stringify(draft[key]) !== JSON.stringify(saved[key]));
  }

  function ideas() {
    return priorities({date, profile:journal.profile, day:draft, summaries,
      evidence:{...evidence,matchedTraining:personal.matchedTraining}});
  }

  async function persist(work, message, onSuccess = () => {}) {
    if (busy) return;
    statusArea = message === 'Check-in saved.' ? 'checkin' : 'plan';
    const active = document.activeElement;
    focusAfterSave = host.contains(active) ? (active.dataset.focus || active.name || '') : '';
    busy = true;
    status = ''; problem = false;
    if (host.contains(active) && active.matches('.pf-btn')) active.setAttribute('aria-busy', 'true');
    updateControls();
    try {
      journal = await work();
      onSuccess();
      if (!dayChanged()) { pendingDraft = null; recovered = null; }
      summaries = Object.fromEntries(summaryIds.map(id => [id, safeSummary(id)]));
      toast(message);
    } catch (error) {
      status = error?.message?.includes('date has changed') ? error.message : 'Could not save. Your changes are still here. Try again.';
      problem = true;
    } finally {
      busy = false;
      if (!disposed) render();
    }
  }
  function updateControls() {
    host.querySelectorAll('button, input, select, textarea').forEach(control => { control.disabled = busy; });
  }
  function currentJournal() {
    const latest = ctx.get('today');
    return {...latest, version: 1,
      profile: latest.profile && typeof latest.profile === 'object' ? latest.profile : {},
      days: latest.days && typeof latest.days === 'object' ? latest.days : {}};
  }
  function saveAction(action, completed, message) {
    const saved = journal.days[date] || {};
    const completionChange = Boolean(text(saved.plan).trim() && saved.done) !== Boolean(text(action).trim() && completed);
    const current = {...journal.days[date], plan: action, done: completed};
    return persist(() => saveDay(ctx, currentJournal(), date, current), message, () => {
      draft.plan = action;
      draft.done = completed;
      customOpen = false;
      focusAfterSave = 'completion';
      animatePlan = completionChange;
      lift = completionChange && completed;
      if (completionChange && !completed) moment(false);
    });
  }
  function saveCheckin() {
    const current = {...journal.days[date]};
    for (const key of ['energy', 'mood', 'habits']) {
      if (Object.hasOwn(draft, key)) current[key] = structuredClone(draft[key]);
      else delete current[key];
    }
    return persist(() => saveDay(ctx, currentJournal(), date, current), 'Check-in saved.');
  }
  function input(labelText, name, value, onInput) {
    const field = el('div', null, 'pf-field');
    const label = el('label', labelText);
    const control = el('input'); control.type = 'text'; control.name = name; control.value = value; control.id = `today-${name}`;
    label.htmlFor = control.id;
    control.addEventListener('input', () => onInput(control.value));
    field.append(label, control);
    return field;
  }
  function clearError() {
    status = ''; problem = false;
    host.querySelector('[data-status]')?.remove();
  }
  function errorLine() {
    const line = el('p', status, 'today-error error');
    line.dataset.status = ''; line.setAttribute('role', 'alert');
    return line;
  }
  function choice(labelText, name, values, selected, onChange = value => { draft[name] = value; }) {
    const group = el('fieldset', null, 'choice-row');
    group.append(el('legend', labelText));
    const options = el('div', null, 'pf-segmented');
    for (const [value, title] of values) {
      const label = el('label');
      const control = el('input'); control.type = 'radio'; control.name = name; control.value = value;
      control.checked = value === selected;
      control.addEventListener('change', () => {
        onChange(value);
        if (statusArea === 'checkin') clearError();
      });
      label.append(control, el('span', title)); options.append(label);
    }
    group.append(options); return group;
  }
  function savedAnswers(entry) {
    const answers = [text(entry.energy) && `Energy ${entry.energy}`, text(entry.mood) && `Mood ${entry.mood}`].filter(Boolean);
    for (const [key, title] of habitTitles) if (typeof entry.habits?.[key] === 'boolean') answers.push(`${title} ${entry.habits[key] ? 'Yes' : 'No'}`);
    return answers;
  }
  const dayLabel = value => formatDay(value, {now: new Date(`${date}T12:00:00`)});
  function currentWeek() {
    let nutrition = {};
    try { nutrition = ctx.get('nutrition') || {}; } catch { /* Unavailable food records are missing data. */ }
    return weekData({today: date, days: journal.days, readings: readings(ctx), nutrition});
  }
  function fillDetail(detail) {
    const entry = journal.days[selectedDay] || {};
    const {cells} = currentWeek().find(day => day.date === selectedDay);
    const header = el('div', null, 'pf-panel__header');
    const title = el('h3', selectedDay === date ? `Today, ${dayLabel(selectedDay)}` : dayLabel(selectedDay), 'pf-panel__title');
    const close = button('', () => closePanel(detail), 'quiet', 'pf-btn--sm pf-btn--icon');
    close.dataset.focus = 'close-day';
    close.title = 'Close day details';
    close.setAttribute('aria-label', 'Close day details');
    close.append(icon('close'));
    header.append(title, close);
    const list = el('dl');
    const row = (name, value) => list.append(el('dt', name), el('dd', value));
    for (const [id, name] of [['sleep', 'Sleep'], ['move', 'Movement'], ['food', 'Food']]) {
      const {value, source} = cells[id];
      row(name, describeValue(id, value) + (source ? `, from ${source}` : ''));
    }
    row('Plan', text(entry.plan).trim() ? `${entry.plan}, ${entry.done ? 'done' : 'not marked done'}` : 'No plan recorded.');
    const answers = savedAnswers(entry);
    row('Check-in', answers.length ? answers.join(', ') : 'No check-in recorded.');
    detail.setAttribute('aria-label', `Saved details for ${title.textContent}`);
    detail.replaceChildren(header, el('p', 'Saved details, read-only', 'hint'), list);
  }
  function render() {
    const active = document.activeElement;
    const existingCheckin = host.querySelector('.checkin');
    if (existingCheckin) checkinOpen = existingCheckin.open;
    const existingReadings = host.querySelector('.readings-details');
    if (existingReadings) readingsOpen = existingReadings.open;
    const focusKey = focusAfterSave || (host.contains(active) ? (active.dataset.focus || active.name || '') : '');
    focusAfterSave = '';
    host.replaceChildren();
    const top = el('header', null, 'pf-page-header today-header');
    const titles = el('div');
    const friendlyDate = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {weekday: 'long', day: 'numeric', month: 'long'});
    titles.append(el('h1', text(journal.profile.name).trim() ? `Good day, ${text(journal.profile.name).trim()}` : 'Today'), el('p', friendlyDate, 'today-date'));
    top.append(titles);
    if (!Object.keys(journal.profile).length) {
      const setup = el('a', 'Set up profile', 'pf-btn pf-btn--quiet');
      setup.href = '#profile'; setup.dataset.focus = 'setup-profile';
      top.append(setup);
    }
    host.append(top);
    if (recovered || staleDraft) {
      const recovery = el('div', null, 'draft-recovery');
      recovery.append(el('p', staleDraft ? 'An unsaved draft belongs to an earlier date. It cannot be saved as today.' : 'Your unsaved changes are still here.'));
      recovery.append(button('Discard draft', () => { pendingDraft = null; recovered = null; staleDraft = false; customOpen = false; draft = structuredClone(journal.days[date] || {}); render(); }, 'quiet'));
      host.append(recovery);
    }

    const review = weekReview(journal.days, date);
    const weekly = el('section', null, 'week-review');
    const detail = el('section', null, 'pf-panel day-detail');
    detail.hidden = true;
    detail.addEventListener('close', () => { dayDetailOpen = false; });
    strip = foldStrip(currentWeek(), {
      selected: selectedDay, roving: rovingDay,
      onRove: day => { rovingDay = day; },
      onEscape: () => { if (detail.hidden) return false; closePanel(detail); return true; },
      onSelect: (day, trigger) => {
        if (!detail.hidden && selectedDay === day) { closePanel(detail); return; }
        selectedDay = day; rovingDay = day; dayDetailOpen = true;
        strip.select(day);
        fillDetail(detail);
        openPanel(trigger, detail);
      }
    });
    weekly.append(el('h2', 'Last seven days'), strip.element,
      el('p', (review.planned ? `${review.completed} of ${review.planned} recorded ${review.planned === 1 ? 'plan' : 'plans'} done.` : 'No plans recorded.') +
        ` Check-ins on ${review.checkins} of 7 days. ${review.next}`, 'week-summary'));
    if (hasRecordedDay(journal.days, date)) weekly.append(button('Explore patterns', () => ctx.go('insights'), 'quiet', 'week-link'));
    weekly.append(detail);

    const plan = el('section', null, 'daily-plan');
    const proposals = ideas();
    const saved = journal.days[date] || {};
    const chosen = Boolean(text(saved.plan).trim());
    if (chosen && saved.done) plan.dataset.state = 'done';
    if (animatePlan) { plan.dataset.completionChange = ''; animatePlan = false; }
    const lead = proposals[0];
    const controls = el('div', null, 'actions');
    const apply = (proposal, key, variant, size) => {
      const action = button('Apply plan', () => saveAction(proposal.action,
        saved.plan === proposal.action && saved.done === true, 'Plan saved.'), variant, size);
      action.dataset.focus = key;
      action.setAttribute('aria-label', 'Apply plan: ' + proposal.action);
      return action;
    };
    const related = proposal => button('Open ' + proposal.view, () => ctx.go(proposal.view), 'quiet', 'pf-btn--sm');
    plan.append(el('p', chosen ? saved.done ? '✓ Done for today' : 'Your plan' : 'A starting idea', 'plan-label'),
      el('h2', chosen ? saved.plan : lead.action, 'plan-title'));
    if (chosen) {
      const done = button(saved.done ? 'Undo' : 'Mark done',
        () => saveAction(saved.plan, !saved.done, saved.done ? 'Marked as not done.' : 'Marked done.'),
        saved.done ? 'quiet' : 'primary');
      done.dataset.focus = 'completion';
      controls.append(done);
    } else {
      if (!lead.view) plan.append(el('p', lead.reason, 'plan-reason'));
      controls.append(apply(lead, 'apply-plan', 'primary'));
    }
    const preference = [['training', 'Training preference'], ['food', 'Food preference'], ['goals', 'Goal']]
      .find(([key]) => text(journal.profile[key]).trim());
    if (preference) plan.append(el('p', preference[1] + ': ' + journal.profile[preference[0]], 'saved-preference'));
    const edit = button(chosen ? 'Change plan' : 'Other ideas', () => { customOpen = true; focusAfterSave = 'plan'; render(); }, 'quiet');
    edit.dataset.focus = 'edit-plan';
    edit.setAttribute('aria-expanded', String(customOpen));
    controls.append(edit);
    plan.append(controls);
    if (!chosen && lead.view) {
      const explain = el('details', null, 'pf-explain plan-explanation'); explain.open = explanationOpen;
      const summary = el('summary', 'Why this plan?'); summary.dataset.focus = 'explain-plan';
      const content = el('div', null, 'pf-explain__body');
      content.append(el('p', lead.reason), related(lead));
      explain.append(summary, content);
      explain.addEventListener('toggle', () => { if (explain.isConnected) explanationOpen = explain.open; });
      explain.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !explain.open) return;
        event.preventDefault(); explain.open = false; explanationOpen = false; summary.focus();
      });
      plan.append(explain);
    }

    if (lift) {
      lift = false;
      plan.dataset.lift = '';
      strip.button(date).dataset.lift = '';
      moment(true);
    }

    let editor;
    if (customOpen) {
      editor = el('section', null, 'pf-panel plan-editor');
      editor.hidden = true;
      editor.setAttribute('aria-label', chosen ? 'Change plan' : 'Other ideas');
      editor.addEventListener('close', () => closeEditor(plan));
      const own = input('Your action', 'plan', text(draft.plan), value => {
        draft.plan = value;
        draft.done = value === saved.plan && saved.done === true;
        clearError();
      });
      const extras = el('div', null, 'actions');
      function submit(completed) {
        if (!text(draft.plan).trim()) {
          statusArea = 'plan'; status = 'Choose or enter an action first.';
          problem = true; focusAfterSave = 'plan'; render(); return;
        }
        saveAction(draft.plan, completed, completed ? 'Marked done.' : 'Saved for today.');
      }
      extras.append(button(chosen ? 'Save as done' : 'Mark done', () => submit(true), 'secondary', 'pf-btn--sm'),
        button('Use fallback', () => {
          draft.plan = text(journal.profile.fallback).trim() || 'Spend five minutes on a chosen task';
          draft.done = false; status = ''; problem = false; focusAfterSave = 'plan'; render();
        }, 'quiet', 'pf-btn--sm'));
      editor.append(el('h2', chosen ? 'Change plan' : 'Other ideas', 'pf-panel__title'), own, extras);
      for (const [index, proposal] of proposals.entries()) {
        const item = el('article', null, 'proposal');
        const actions = el('div', null, 'actions');
        actions.append(apply(proposal, 'idea-' + index, 'secondary', 'pf-btn--sm'));
        if (proposal.view) actions.append(related(proposal));
        item.append(el('h3', proposal.action), el('p', proposal.reason), actions);
        editor.append(item);
      }
      if (problem && statusArea === 'plan') editor.append(errorLine());
      const footer = el('div', null, 'pf-panel__footer');
      footer.append(button('Cancel', () => closePanel(editor), 'quiet'),
        button('Save plan', () => submit(draft.done === true), 'primary'));
      editor.append(footer);
    } else if (problem && statusArea === 'plan') plan.append(errorLine());

    const checkinSection = el('section', null, 'checkin-section');
    const checkin = el('details', null, 'pf-disclosure checkin');
    checkin.open = checkinOpen || (problem && statusArea === 'checkin');
    checkin.addEventListener('toggle', () => { if (checkin.isConnected) checkinOpen = checkin.open; });
    checkin.append(el('summary', 'Today’s check-in'));
    const answered = savedAnswers(saved);
    const checkinSummary = el('p', answered.length ? answered.join(', ') : 'Optional. Add an answer whenever you like.', 'checkin-summary');
    checkin.append(el('p', 'All answers are optional.', 'hint'));
    const choices = el('div', null, 'choice-grid');
    choices.append(choice('Energy', 'energy', [['', 'Unknown'], ['Low', 'Low'], ['Steady', 'Steady'], ['High', 'High']], draft.energy || ''), choice('Mood', 'mood', [['', 'Unknown'], ['Low', 'Low'], ['Okay', 'Okay'], ['Good', 'Good']], draft.mood || ''));
    for (const [key, title] of habitTitles) {
      const current = draft.habits?.[key] === true ? 'yes' : draft.habits?.[key] === false ? 'no' : 'unknown';
      choices.append(choice(title, key, [['unknown', 'Unknown'], ['yes', 'Yes'], ['no', 'No']], current, value => setHabit(draft, key, value)));
    }
    checkin.append(choices, button('Save check-in', saveCheckin, 'primary'));
    if (problem && statusArea === 'checkin') checkin.append(errorLine());
    checkinSection.append(checkin, checkinSummary);

    const links = el('section', null, 'next-steps');
    links.setAttribute('aria-label', 'Quick entries');
    const nav = el('div', null, 'actions');
    for (const [id, name] of [['nutrition', 'Log food or weight'], ['quit', 'Get support']]) nav.append(button(name, () => ctx.go(id), 'secondary'));
    links.append(nav);
    const protein = summaries.nutrition?.todayProteinG;
    if (Number.isFinite(protein) && protein >= 0 && (proposals[0].view !== 'nutrition' || summaries.nutrition.templateCount > 0)) {
      links.append(el('p', `${protein} g protein today`, 'hint'));
    }

    const history = el('details', null, 'pf-disclosure history'); history.open = historyOpen;
    history.addEventListener('toggle', () => { historyOpen = history.open; });
    history.append(el('summary', 'Recent check-ins'));
    const days = Object.keys(journal.days).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= date).sort().reverse().slice(0, 14);
    if (!days.length) history.append(el('p', 'No saved check-ins yet.', 'hint'));
    else {
      const list = el('ul');
      for (const day of days) {
        const entry = journal.days[day];
        if (!entry || typeof entry !== 'object') continue;
        const item = el('li'); item.append(el('strong', dayLabel(day)), el('p', text(entry.plan) || 'No plan recorded'));
        const parts = [text(entry.plan).trim() && (entry.done ? 'Done' : 'Not marked done'), ...savedAnswers(entry)].filter(Boolean);
        item.append(el('small', parts.join(', '))); list.append(item);
      }
      history.append(el('p', 'Read-only', 'hint'), list);
    }

    const readingsDetails = el('details', null, 'pf-disclosure readings-details'); readingsDetails.open = readingsOpen;
    readingsDetails.addEventListener('toggle', () => { if (readingsDetails.isConnected) readingsOpen = readingsDetails.open; });
    readingsDetails.append(el('summary', 'Latest readings'), makeEvidence());
    const leadArea = el('div',null,'today-lead');
    leadArea.append(plan);
    if (editor) leadArea.append(editor);
    if (personal.story) leadArea.append(personal.story);
    host.append(leadArea,links);
    if (personal.summary) host.append(personal.summary);
    if (!rhythm) host.append(patternRecovery());
    if (personal.calendar) host.append(personal.calendar);
    host.append(weekly, checkinSection, readingsDetails, history);

    // Reopen the surfaces that were open before this render, without taking focus or scrolling.
    const outside = document.activeElement;
    const scroll = window.scrollY;
    if (editor) { plan.hidden = true; openPanel(edit, editor); }
    if (dayDetailOpen) { fillDetail(detail); openPanel(strip.button(selectedDay), detail); }
    updateControls();
    const target = focusKey && [...host.querySelectorAll('[data-focus], [name]')].find(node =>
      (node.dataset.focus || node.name) === focusKey && (node.type !== 'radio' || node.checked) && !node.closest('[hidden]'));
    if (target) target.focus({preventScroll:true});
    else if (editor || dayDetailOpen) {
      window.scrollTo(0, scroll);
      if (outside === document.body) document.activeElement.blur();
      else outside.focus({preventScroll:true});
    }
  }
  // Cancel and Escape keep the saved plan. An edited draft can be brought back.
  function closeEditor(card) {
    customOpen = false;
    card.hidden = false;
    clearError();
    const saved = journal.days[date] || {};
    const edited = text(draft.plan) !== text(saved.plan) || Boolean(draft.done) !== Boolean(saved.done);
    const discarded = {plan: draft.plan, done: draft.done};
    const restore = (from) => {
      for (const key of ['plan', 'done']) {
        if (from[key] === undefined) delete draft[key];
        else draft[key] = from[key];
      }
    };
    restore(saved);
    if (!dayChanged()) {
      pendingDraft = null; recovered = null;
      host.querySelector('.draft-recovery')?.remove();
    }
    if (edited) toast('Changes discarded.', {actionLabel: 'Undo', onAction: () => {
      if (disposed) return;
      restore(discarded);
      customOpen = true; focusAfterSave = 'plan'; render();
    }});
  }
  function makeEvidence() {
    const section = renderEvidence(ctx);
    section.querySelector('h2')?.remove();
    if (evidence.sleep || evidence.steps || evidence.sessions.length || evidence.mass.length) {
      section.append(button('Compare periods', () => ctx.go('journey'), 'quiet'));
    }
    return section;
  }
  function refreshEvidence() {
    // Only the mounted day owns this host during a navigation or a remount.
    if (!strip || !host.contains(strip.element)) return;
    const previous = personal;
    const previousIdeas = ideas();
    evidence = readings(ctx);
    summaries = Object.fromEntries(summaryIds.map(id => [id, safeSummary(id)]));
    personal = comparisons();
    // Apply plan must save the suggestion that goes with the refreshed evidence.
    // Rebuild a changed proposal from the in-memory draft, keeping the text selection.
    if (!busy && (customOpen || !text(journal.days[date]?.plan).trim()) &&
        JSON.stringify(previousIdeas)!==JSON.stringify(ideas())) {
      const active = document.activeElement;
      const selection = active?.name==='plan' && host.contains(active)
        ? [active.selectionStart,active.selectionEnd,active.selectionDirection] : null;
      render();
      if (selection) host.querySelector('[name=plan]')?.setSelectionRange(...selection);
      return;
    }
    const lead = host.querySelector('.today-lead');
    const focus = document.activeElement?.dataset.focus;
    const restore = previous.calendar?.contains(document.activeElement) || previous.story?.contains(document.activeElement);
    previous.summary?.remove();
    previous.story?.remove();
    previous.calendar?.remove();
    if (personal.story) lead.append(personal.story);
    host.querySelector('.next-steps').after(...[personal.summary,personal.calendar].filter(Boolean));
    if (restore) {
      const target = [...host.querySelectorAll('[data-focus]')].find(node=>node.dataset.focus===focus && !node.hidden);
      (target || personal.calendar?.querySelector('[role=slider]') || host.querySelector('.daily-plan button'))?.focus({preventScroll:true});
    }
    const current = host.querySelector('.readings-details .evidence');
    if (current) {
      const compareFocused = current.contains(document.activeElement) && document.activeElement.textContent === 'Compare periods';
      const replacement = makeEvidence();
      current.replaceWith(replacement);
      if (compareFocused) [...replacement.querySelectorAll('button')].find(node => node.textContent === 'Compare periods')?.focus();
    }
    // The strip is updated in place, so focus and an open day stay where they are.
    strip?.update(currentWeek());
    const detail = host.querySelector('.day-detail:not([hidden])');
    if (detail) {
      const closeFocused = document.activeElement?.dataset.focus === 'close-day';
      fillDetail(detail);
      if (closeFocused) detail.querySelector('[data-focus=close-day]').focus();
    }
  }
  window.addEventListener('pacefold-transfer-updated', refreshEvidence);
  render();
  return () => {
    window.removeEventListener('pacefold-transfer-updated', refreshEvidence);
    if (dayChanged()) pendingDraft = {date, day: structuredClone(draft)};
    else if (pendingDraft?.date === date) pendingDraft = null;
    disposed = true;
    host.replaceChildren();
  };
}
