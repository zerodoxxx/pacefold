import {renderEvidence, readings} from './evidence.js';
import {saveDay, setHabit} from './daily.js';
import {priorities, weekReview} from './priorities.js';
export {summarize} from './evidence.js';

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const button = (text, action, cls) => {
  const node = el('button', text, cls);
  node.type = 'button';
  node.dataset.focus = text;
  node.addEventListener('click', action);
  return node;
};
const fields = [
  ['name', 'Name'], ['goals', 'Goals'], ['routine', 'Prior routine'],
  ['fallback', 'A fallback for disrupted days'], ['targetWeight', 'Target weight in kg'],
  ['training', 'Training preferences'], ['food', 'Food preferences'], ['wellbeing', 'Wellbeing notes']
];
const text = value => typeof value === 'string' ? value : '';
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
  let profileDraft = structuredClone(recovered?.profile ?? journal.profile);
  let setupVisible = !Object.keys(journal.profile).length;
  let busy = false;
  let disposed = false;
  let profileOpen = false;
  let personalOpen = false;
  let customOpen = text(draft.plan) !== text(journal.days[date]?.plan);
  let explanationOpen = false;
  let statusArea = 'plan';
  let historyOpen = false;
  let checkinOpen = Boolean(recovered && ['energy', 'mood', 'habits'].some(key => JSON.stringify(draft[key]) !== JSON.stringify(journal.days[date]?.[key])));
  let readingsOpen = false;
  let selectedDay = date;
  let daySelected = false;
  let dayDetailOpen = false;
  let status = '';
  let problem = false;
  let focusAfterSave = '';
  let animatePlan = false;
  const safeSummary = id => { try { return ctx.summary(id); } catch { return null; } };
  const summaryIds = ['training', 'nutrition', 'quit', 'insights', 'trends'];
  let summaries = Object.fromEntries(summaryIds.map(id => [id, safeSummary(id)]));
  const evidence = readings(ctx);

  function dayChanged() {
    const saved = journal.days[date] || {};
    return ['plan', 'done', 'energy', 'mood', 'habits'].some(key =>
      JSON.stringify(draft[key]) !== JSON.stringify(saved[key]));
  }

  function ideas() { return priorities({date, profile: journal.profile, day: draft, summaries, evidence}); }

  async function persist(work, message, onSuccess = () => {}) {
    if (busy) return;
    statusArea = message === 'Check-in saved.' ? 'checkin' : message === 'Profile saved.' ? 'profile' : 'plan';
    const active = document.activeElement;
    focusAfterSave = host.contains(active) ? (active.dataset.focus || active.name || '') : '';
    busy = true;
    status = 'Saving…'; problem = false;
    updateControls();
    try {
      journal = await work();
      onSuccess();
      if (!dayChanged() && JSON.stringify(profileDraft) === JSON.stringify(journal.profile)) { pendingDraft = null; recovered = null; }
      summaries = Object.fromEntries(summaryIds.map(id => [id, safeSummary(id)]));
      status = message;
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
    const indicator = host.querySelector('[data-status]');
    if (indicator) indicator.textContent = status;
  }
  function saveAction(action, completed, message) {
    const saved = journal.days[date] || {};
    const completionChange = Boolean(text(saved.plan).trim() && saved.done) !== Boolean(text(action).trim() && completed);
    const current = {...journal.days[date], plan: action, done: completed};
    return persist(() => saveDay(ctx, journal, date, current), message, () => {
      draft.plan = action;
      draft.done = completed;
      customOpen = false;
      focusAfterSave = 'completion';
      animatePlan = completionChange;
    });
  }
  function saveCheckin() {
    const current = {...journal.days[date]};
    for (const key of ['energy', 'mood', 'habits']) {
      if (Object.hasOwn(draft, key)) current[key] = structuredClone(draft[key]);
      else delete current[key];
    }
    return persist(() => saveDay(ctx, journal, date, current), 'Check-in saved.');
  }
  function input(labelText, name, value, onInput, type = 'text') {
    const label = el('label');
    label.append(el('span', labelText));
    const control = el('input'); control.type = type; control.name = name; control.value = value;
    if (type === 'number') { control.min = '0.1'; control.step = 'any'; control.inputMode = 'decimal'; }
    control.addEventListener('input', () => onInput(control.value));
    label.append(control);
    return label;
  }
  function choice(labelText, name, values, selected, onChange = value => { draft[name] = value; }) {
    const group = el('fieldset', null, 'choice-row');
    group.append(el('legend', labelText));
    const options = el('div', null, 'choice-options');
    for (const [value, title] of values) {
      const label = el('label');
      const control = el('input'); control.type = 'radio'; control.name = name; control.value = value;
      control.checked = value === selected;
      control.addEventListener('change', () => {
        onChange(value);
        if (statusArea === 'checkin') {
          status = ''; problem = false;
          host.querySelector('[data-status]').textContent = '';
        }
      });
      label.append(control, el('span', title)); options.append(label);
    }
    group.append(options); return group;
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
    const dialogs = [];
    const top = el('header', null, 'today-header');
    const heading = el('div', null, 'heading-row');
    heading.append(el('h1', text(journal.profile.name).trim() ? `Good day, ${text(journal.profile.name).trim()}` : 'Today'));
    const openProfile = button('Profile', () => { personalOpen = true; profileOpen = true; render(); }, 'text-button');
    openProfile.dataset.openProfile = '';
    heading.append(openProfile);
    const friendlyDate = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {weekday: 'long', day: 'numeric', month: 'long'});
    top.append(el('p', friendlyDate, 'today-date'), heading);
    if (recovered || staleDraft) {
      const recovery = el('div', null, 'draft-recovery');
      recovery.append(el('p', staleDraft ? 'An unsaved draft belongs to an earlier date. It cannot be saved as today.' : 'Your unsaved changes are still here.'));
      recovery.append(button('Discard draft', () => { pendingDraft = null; recovered = null; staleDraft = false; customOpen = false; draft = structuredClone(journal.days[date] || {}); profileDraft = structuredClone(journal.profile); render(); }));
      top.append(recovery);
    }
    host.append(top);
    if (setupVisible) {
      const setup = el('details', null, 'setup');
      setup.append(el('summary', 'Make this fit your day'), el('p', 'Setup is optional. Add a focus, timing and other details whenever you like.'));
      const actions = el('div', null, 'actions');
      actions.append(button('Open profile', () => { setupVisible = false; personalOpen = false; profileOpen = true; render(); }),
        button('Skip setup', () => { setupVisible = false; focusAfterSave = 'Profile'; render(); }));
      setup.append(actions); host.append(setup);
    }

    if (profileOpen) {
    const profileDialog = el('dialog', null, 'today-dialog profile-dialog');
    profileDialog.setAttribute('aria-label', 'Your profile');
    profileDialog.addEventListener('cancel', event => { event.preventDefault(); profileOpen = false; focusAfterSave = 'Profile'; render(); });
    const profile = el('details', null, 'profile'); profile.open = true;
    profile.addEventListener('toggle', () => {
      if (profile.isConnected && !profile.open) { profileOpen = false; focusAfterSave = 'Profile'; render(); }
    });
    profile.append(el('summary', 'Your profile'));
    profile.append(el('p', 'All fields are optional and saved locally on this Mac. Clear a field or choose Not set, then save to remove it.'));
    const profileForm = el('form');
    for (const [key, title, options] of [
      ['timing', 'Preferred time', ['Morning', 'Afternoon', 'Evening', 'Flexible']],
      ['availability', 'Time available', ['5 minutes', '15 minutes', '30+ minutes', 'Varies']],
      ['focus', 'Focus', ['Training', 'Nutrition', 'Quit', 'Patterns', 'Routine']],
      ['coaching', 'Coaching style', ['Brief', 'Explained']]
    ]) {
      const label = el('label'); label.append(el('span', title));
      const control = el('select'); control.name = key;
      for (const value of ['', ...options]) { const opt = el('option', value || 'Not set'); opt.value = value; control.append(opt); }
      control.value = options.includes(profileDraft.preferences?.[key]) ? profileDraft.preferences[key] : '';
      control.addEventListener('change', () => {
        const preferences = {...(profileDraft.preferences && typeof profileDraft.preferences === 'object' ? profileDraft.preferences : {})};
        if (control.value) preferences[key] = control.value; else delete preferences[key];
        if (Object.keys(preferences).length) profileDraft.preferences = preferences; else delete profileDraft.preferences;
      });
      label.append(control); profileForm.append(label);
    }
    const personal = el('details', null, 'personal-details'); personal.open = personalOpen;
    personal.addEventListener('toggle', () => { personalOpen = personal.open; });
    personal.append(el('summary', 'Optional personal details'));
    const personalFields = el('div', null, 'personal-fields');
    for (const [key, title] of fields) personalFields.append(input(title, key, text(profileDraft[key]), value => { profileDraft[key] = value; }, key === 'targetWeight' ? 'number' : 'text'));
    personal.append(personalFields); profileForm.append(personal);
    const profileActions = el('div', null, 'actions');
    const saveProfile = el('button', 'Save profile', 'primary'); saveProfile.type = 'submit'; saveProfile.dataset.focus = 'Save profile';
    profileActions.append(saveProfile, button('Cancel changes', () => { profileDraft = structuredClone(journal.profile); profileOpen = false; focusAfterSave = 'Profile'; render(); }));
    profileForm.append(profileActions);
    if (problem && statusArea === 'profile') { const feedback = el('p', status, 'status error'); feedback.setAttribute('role', 'status'); profileForm.append(feedback); }
    profileForm.addEventListener('submit', event => {
      event.preventDefault();
      const cleaned = structuredClone(profileDraft);
      for (const [key] of fields) if (typeof cleaned[key] === 'string' && !cleaned[key].trim()) delete cleaned[key];
      const next = {...journal, profile: cleaned};
      persist(async () => { await ctx.save('today', next); return next; }, 'Profile saved.', () => { profileDraft = structuredClone(journal.profile); profileOpen = false; setupVisible = false; focusAfterSave = 'Profile'; });
    });
    profile.append(profileForm); profileDialog.append(profile); dialogs.push(profileDialog);

    }

    const plan = el('section', null, 'daily-plan');
    const proposals = ideas();
    const saved = journal.days[date] || {};
    const chosen = Boolean(text(saved.plan).trim());
    if (chosen && saved.done) plan.dataset.state = 'done';
    if (animatePlan) { plan.dataset.completionChange = ''; animatePlan = false; }
    const lead = proposals[0];
    const controls = el('div', null, 'actions');
    const apply = (proposal, index) => {
      const action = button('Apply plan', () => saveAction(proposal.action,
        saved.plan === proposal.action && saved.done === true, 'Plan saved.'), index === 0 && !chosen ? 'primary' : '');
      action.dataset.focus = 'apply-plan-' + index;
      action.setAttribute('aria-label', 'Apply plan: ' + proposal.action);
      return action;
    };
    const related = proposal => button('Open ' + proposal.view, () => ctx.go(proposal.view), 'text-button');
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
      controls.append(apply(lead, 0));
    }
    const preference = [['training', 'Training preference'], ['food', 'Food preference'], ['goals', 'Goal']]
      .find(([key]) => text(journal.profile[key]).trim());
    if (preference) plan.append(el('p', preference[1] + ': ' + journal.profile[preference[0]], 'saved-preference'));
    const edit = button(customOpen ? 'Close editor' : chosen ? 'Change plan' : 'Other ideas', () => {
      customOpen = !customOpen;
      focusAfterSave = customOpen ? 'plan' : 'edit-plan';
      render();
    }, 'text-button');
    edit.dataset.focus = 'edit-plan';
    edit.setAttribute('aria-expanded', String(customOpen));
    controls.append(edit);
    plan.append(controls);
    if (!chosen && lead.view) {
      const explain = button('Why this idea?', () => { explanationOpen = true; render(); }, 'text-button plan-explanation');
      explain.dataset.focus = 'explain-plan';
      plan.append(explain);
      if (explanationOpen) {
        const explanation = el('dialog', null, 'today-dialog plan-explanation-dialog');
        explanation.setAttribute('aria-label', 'Why this idea?');
        const closeExplanation = () => { explanationOpen = false; focusAfterSave = 'explain-plan'; render(); };
        explanation.addEventListener('cancel', event => { event.preventDefault(); closeExplanation(); });
        explanation.append(el('h2', 'Why this idea?'), el('p', lead.reason), related(lead),
          button('Close explanation', closeExplanation, 'text-button'));
        dialogs.push(explanation);
      }
    }
    if (customOpen) {
      const editor = el('dialog', null, 'today-dialog plan-editor');
      editor.setAttribute('aria-label', chosen ? 'Change plan' : 'Other ideas');
      editor.addEventListener('cancel', event => { event.preventDefault(); customOpen = false; focusAfterSave = 'edit-plan'; render(); });
      editor.append(el('h2', chosen ? 'Change plan' : 'Other ideas'));
      const own = input('Your action', 'plan', text(draft.plan), value => {
        draft.plan = value;
        draft.done = value === saved.plan && saved.done === true;
        status = ''; problem = false;
        const indicator = host.querySelector('[data-status]');
        if (indicator) indicator.textContent = '';
      });
      const buttons = el('div', null, 'actions');
      function submit(completed) {
        if (!text(draft.plan).trim()) {
          statusArea = 'plan'; status = 'Choose or enter an action first.';
          problem = true; focusAfterSave = 'plan'; render(); return;
        }
        saveAction(draft.plan, completed, completed ? 'Marked done.' : 'Saved for today.');
      }
      buttons.append(button('Save plan', () => submit(draft.done === true), 'primary'),
        button(chosen ? 'Save as done' : 'Mark done', () => submit(true)),
        button('Use fallback', () => {
          draft.plan = text(journal.profile.fallback).trim() || 'Spend five minutes on a chosen task';
          draft.done = false; status = ''; problem = false; focusAfterSave = 'plan'; render();
        }, 'text-button'),
        button('Close editor', () => { customOpen = false; focusAfterSave = 'edit-plan'; render(); }, 'text-button'));
      editor.append(own, buttons);
      for (const [index, proposal] of proposals.entries()) {
        if (!chosen && !index) continue;
        const item = el('article', null, 'proposal');
        const actions = el('div', null, 'actions');
        actions.append(apply(proposal, index));
        if (proposal.view) actions.append(related(proposal));
        item.append(el('h3', proposal.action), el('p', proposal.reason), actions);
        editor.append(item);
      }
      dialogs.push(editor);
    }
    const indicator = el('p', status, problem ? 'status error' : 'status');
    indicator.dataset.status = ''; indicator.setAttribute('role', 'status');
    if (statusArea === 'plan' && customOpen) dialogs.find(dialog => dialog.classList.contains('plan-editor')).append(indicator);

    const checkinSection = el('section', null, 'checkin-section');
    const checkin = el('details', null, 'checkin');
    checkin.open = checkinOpen || (problem && statusArea === 'checkin');
    checkin.addEventListener('toggle', () => { if (checkin.isConnected) checkinOpen = checkin.open; });
    checkin.append(el('summary', 'Today’s check-in'));
    const savedAnswers = [text(saved.energy) && `Energy ${saved.energy}`, text(saved.mood) && `Mood ${saved.mood}`].filter(Boolean);
    for (const [key, title] of [['morningCaffeine', 'Morning caffeine'], ['eveningWalk', 'Evening walk'], ['lateMeal', 'Late meal']]) {
      if (typeof saved.habits?.[key] === 'boolean') savedAnswers.push(`${title} ${saved.habits[key] ? 'Yes' : 'No'}`);
    }
    const checkinSummary = el('p', savedAnswers.length ? savedAnswers.join(' · ') : 'Optional. Add an answer whenever you like.', 'checkin-summary');
    checkin.append(el('p', 'All answers are optional.'));
    const choices = el('div', null, 'choice-grid');
    choices.append(choice('Energy', 'energy', [['', 'Unknown'], ['Low', 'Low'], ['Steady', 'Steady'], ['High', 'High']], draft.energy || ''), choice('Mood', 'mood', [['', 'Unknown'], ['Low', 'Low'], ['Okay', 'Okay'], ['Good', 'Good']], draft.mood || ''));
    for (const [key, title] of [['morningCaffeine', 'Morning caffeine'], ['eveningWalk', 'Evening walk'], ['lateMeal', 'Late meal']]) {
      const current = draft.habits?.[key] === true ? 'yes' : draft.habits?.[key] === false ? 'no' : 'unknown';
      choices.append(choice(title, key, [['unknown', 'Unknown'], ['yes', 'Yes'], ['no', 'No']], current, value => setHabit(draft, key, value)));
    }
    checkin.append(choices, button('Save check-in', saveCheckin, 'primary'));
    checkinSection.append(checkin, checkinSummary);

    const review = weekReview(journal.days, date);
    const weekly = el('section', null, 'week-review');
    weekly.append(el('h2', 'Last seven days'),
      el('p', (review.planned ? `${review.completed} of ${review.planned} recorded plans marked done` : 'No plans recorded') +
        ` · ${review.checkins} of 7 days with a check-in`));
    const strip = el('div', null, 'week-strip');
    strip.setAttribute('aria-label', 'Seven days');
    for (let offset = 6; offset >= 0; offset--) {
      const dayDate = new Date(`${date}T12:00:00Z`);
      dayDate.setUTCDate(dayDate.getUTCDate() - offset);
      const key = dayDate.toISOString().slice(0, 10);
      const entry = journal.days[key] || {};
      const check = Boolean(text(entry.energy) || text(entry.mood) || Object.values(entry.habits || {}).some(value => typeof value === 'boolean'));
      const hasPlan = Boolean(text(entry.plan).trim());
      const state = hasPlan ? (entry.done ? 'Plan done' : 'Plan recorded') : 'No plan';
      const dayButton = button('', () => { selectedDay = key; daySelected = true; dayDetailOpen = true; focusAfterSave = `day-${key}`; render(); }, 'week-day');
      dayButton.dataset.focus = `day-${key}`;
      dayButton.dataset.state = hasPlan ? (entry.done ? 'done' : 'plan') : (check ? 'checkin' : 'blank');
      dayButton.setAttribute('aria-pressed', String(daySelected && selectedDay === key));
      dayButton.setAttribute('aria-label', `${key}${key === date ? ', today' : ''}, ${state}, ${check ? 'check-in recorded' : 'no check-in'}`);
      dayButton.append(el('span', dayDate.toLocaleDateString(undefined, {weekday:'short', timeZone:'UTC'})), el('strong', String(dayDate.getUTCDate())), el('span', hasPlan ? entry.done ? '✓' : '○' : check ? '•' : '–', 'week-mark'));
      strip.append(dayButton);
    }
    weekly.append(strip);
    const selected = journal.days[selectedDay] || {};
    const detail = el('dialog', null, 'today-dialog day-detail');
    detail.setAttribute('aria-label', 'Saved day details');
    detail.addEventListener('cancel', event => { event.preventDefault(); dayDetailOpen = false; focusAfterSave = `day-${selectedDay}`; render(); });
    detail.append(el('strong', selectedDay === date ? 'Today' : new Date(selectedDay + 'T12:00:00').toLocaleDateString(undefined, {weekday:'long', day:'numeric', month:'short'})));
    detail.append(el('p', 'Saved details · read-only'));
    detail.append(el('p', text(selected.plan).trim() ? `${selected.plan} · ${selected.done ? 'Done' : 'Not marked done'}` : 'No plan recorded.'));
    const answers = [text(selected.energy) && `Energy ${selected.energy}`, text(selected.mood) && `Mood ${selected.mood}`].filter(Boolean);
    for (const [key, title] of [['morningCaffeine', 'Morning caffeine'], ['eveningWalk', 'Evening walk'], ['lateMeal', 'Late meal']]) if (typeof selected.habits?.[key] === 'boolean') answers.push(`${title} ${selected.habits[key] ? 'Yes' : 'No'}`);
    detail.append(el('p', answers.length ? answers.join(' · ') : 'No check-in recorded.'));
    if (dayDetailOpen) {
      detail.append(button('Close day details', () => { dayDetailOpen = false; focusAfterSave = `day-${selectedDay}`; render(); }));
      dialogs.push(detail);
    }
    weekly.append(el('p', review.next, 'next-idea'));
    const weekActions = el('div', null, 'week-actions');
    if (hasRecordedDay(journal.days, date)) weekActions.append(button('Explore patterns', () => ctx.go('insights'), 'text-button'));
    weekly.append(weekActions);

    const links = el('section', null, 'next-steps');
    links.setAttribute('aria-label', 'Quick entries');
    const protein = summaries.nutrition?.todayProteinG;
    if (Number.isFinite(protein) && protein >= 0 && (proposals[0].view !== 'nutrition' || summaries.nutrition.templateCount > 0)) {
      links.append(el('p', `${protein} g protein for ${date}`));
    }
    const nav = el('div', null, 'links');
    for (const [id, name] of [['nutrition', 'Log food or weight'], ['quit', 'Get support']]) nav.append(button(name, () => ctx.go(id), 'text-button'));
    links.prepend(nav);

    const history = el('details', null, 'history'); history.open = historyOpen;
    history.addEventListener('toggle', () => { historyOpen = history.open; });
    history.append(el('summary', 'Recent check-ins'));
    const days = Object.keys(journal.days).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= date).sort().reverse().slice(0, 14);
    if (!days.length) history.append(el('p', 'No saved check-ins yet.'));
    else {
      const list = el('ul');
      for (const day of days) {
        const entry = journal.days[day];
        if (!entry || typeof entry !== 'object') continue;
        const item = el('li'); item.append(el('strong', day), el('p', text(entry.plan) || 'No plan recorded'));
        const parts = [text(entry.plan).trim() && (entry.done ? 'Done' : 'Not marked done'), text(entry.energy) && `Energy ${entry.energy}`, text(entry.mood) && `Mood ${entry.mood}`].filter(Boolean);
        for (const [key, title] of [['morningCaffeine', 'Morning caffeine'], ['eveningWalk', 'Evening walk'], ['lateMeal', 'Late meal']]) {
          if (typeof entry.habits?.[key] === 'boolean') parts.push(`${title} ${entry.habits[key] ? 'Yes' : 'No'}`);
        }
        item.append(el('small', parts.join(' · '))); list.append(item);
      }
      history.append(list);
    }
    const layout = el('div', null, 'today-layout');
    const primary = el('div', null, 'today-primary');
    const secondary = el('div', null, 'today-secondary');
    primary.append(plan, links, checkinSection);
    const setup = host.querySelector('.setup');

    const evidenceSection = makeEvidence();
    const readingsDetails = el('details', null, 'readings-details'); readingsDetails.open = readingsOpen;
    readingsDetails.addEventListener('toggle', () => { if (readingsDetails.isConnected) readingsOpen = readingsDetails.open; });
    readingsDetails.append(el('summary', 'Latest readings'), evidenceSection);
    secondary.append(weekly, readingsDetails, history);
    if (setup) secondary.append(setup);
    layout.append(primary, secondary);
    host.append(layout);
    if (!indicator.parentNode) host.append(indicator);
    host.append(...dialogs);
    for (const dialog of host.querySelectorAll('.today-dialog')) dialog.showModal();
    updateControls();
    if (focusKey) { const target = [...host.querySelectorAll('[data-focus], [name]')].find(node => (node.dataset.focus || node.name) === focusKey && (node.type !== 'radio' || node.checked)); target?.focus({preventScroll:true}); }
  }
  function makeEvidence() {
    const section = renderEvidence(ctx);
    section.querySelector('h2')?.remove();
    if (evidence.sleep || evidence.steps || evidence.sessions.length || evidence.mass.length) {
      section.append(button('Compare periods', () => ctx.go('journey'), 'text-button'));
    }
    return section;
  }
  function refreshEvidence() {
    const current = host.querySelector('.today-secondary .evidence');
    if (current) {
      const compareFocused = current.contains(document.activeElement) && document.activeElement.textContent === 'Compare periods';
      const replacement = makeEvidence();
      current.replaceWith(replacement);
      if (compareFocused) [...replacement.querySelectorAll('button')].find(node => node.textContent === 'Compare periods')?.focus();
    }
  }
  window.addEventListener('pacefold-transfer-updated', refreshEvidence);
  render();
  return () => {
    window.removeEventListener('pacefold-transfer-updated', refreshEvidence);
    const profileChanged = JSON.stringify(profileDraft) !== JSON.stringify(journal.profile);
    if (dayChanged() || profileChanged) pendingDraft = {date, day: structuredClone(draft), profile: structuredClone(profileDraft)};
    else if (pendingDraft?.date === date) pendingDraft = null;
    disposed = true;
    host.replaceChildren();
  };
}
