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
const duration = value => {
  const minutes = Math.round(value);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

function briefing(evidence) {
  const candidates = [
    evidence.sleep && {label: 'Sleep', item: evidence.sleep, format: duration},
    evidence.steps && {label: 'Steps', item: evidence.steps, format: value => value.toLocaleString()}
  ].filter(Boolean).sort((a, b) => b.item.date.localeCompare(a.item.date));
  const phone = evidence.phone[0];
  if (phone && (!candidates.length || phone.date > candidates[0].item.date)) {
    const parts = [];
    if ('sleepMinutes' in phone) parts.push(`sleep ${duration(phone.sleepMinutes)}`);
    if ('steps' in phone) parts.push(`steps ${phone.steps.toLocaleString()}`);
    if ('workouts' in phone) parts.push(`workouts ${phone.workouts}`);
    return `iPhone data for ${phone.date}: ${parts.join(', ')}. This is separate from export data.`;
  }
  if (candidates.length) {
    const {label, item, format} = candidates[0];
    const baseline = item.median === null ? 'No earlier readings in the previous 28 days.' :
      `Previous 28-day median ${format(item.median)} from ${item.days} of 28 days.`;
    const source = item.source ? ` Source ${item.source}.` : '';
    return `${label} on ${item.date}: ${format(item.value)}.${source} ${baseline}`;
  }
  return 'No recent sleep or step observations. Add iPhone data when you are ready.';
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
  let draft = {...(journal.days[date] || {})};
  let profileDraft = structuredClone(journal.profile);
  let setupVisible = !Object.keys(journal.profile).length;
  let busy = false;
  let disposed = false;
  let profileOpen = false;
  let personalOpen = false;
  let moreIdeasOpen = false;
  let historyOpen = false;
  let status = '';
  let problem = false;
  let focusAfterSave = '';
  const safeSummary = id => { try { return ctx.summary(id); } catch { return null; } };
  const summaryIds = ['training', 'nutrition', 'quit', 'insights', 'trends'];
  let summaries = Object.fromEntries(summaryIds.map(id => [id, safeSummary(id)]));
  const evidence = readings(ctx);

  function ideas() { return priorities({date, profile: journal.profile, day: draft, summaries, evidence}); }

  async function persist(work, message, onSuccess = () => {}) {
    if (busy) return;
    const active = document.activeElement;
    focusAfterSave = host.contains(active) ? (active.dataset.focus || active.name || '') : '';
    busy = true;
    status = 'Saving…'; problem = false;
    updateControls();
    try {
      journal = await work();
      onSuccess();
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
  function saveEntry(message = 'Saved for today.') {
    const current = structuredClone(draft);
    return persist(() => saveDay(ctx, journal, date, current), message);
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
  function choice(labelText, name, values, selected) {
    const label = el('label'); label.append(el('span', labelText));
    const control = el('select'); control.name = name;
    for (const value of ['', ...values]) {
      const opt = el('option', value || 'Prefer not to say'); opt.value = value; control.append(opt);
    }
    control.value = values.includes(selected) ? selected : '';
    control.addEventListener('change', () => {
      draft[name] = control.value;
      render();
    });
    label.append(control); return label;
  }
  function render() {
    const active = document.activeElement;
    const focusKey = focusAfterSave || (host.contains(active) ? (active.dataset.focus || active.name || '') : '');
    focusAfterSave = '';
    host.replaceChildren();
    const top = el('header', null, 'today-header');
    const heading = el('div', null, 'heading-row');
    heading.append(el('h1', text(journal.profile.name).trim() ? `Good day, ${text(journal.profile.name).trim()}` : 'Make space for today'));
    heading.append(button('Edit profile', () => { personalOpen = true; profileOpen = true; render(); host.querySelector('.profile summary')?.focus(); }, 'text-button'));
    top.append(el('p', date, 'today-date'), heading, el('p', briefing(evidence), 'briefing'));
    host.append(top);
    if (setupVisible) {
      const setup = el('section', null, 'setup');
      setup.append(el('h2', 'Make this fit your day'), el('p', 'Setup is optional. Add a focus, timing and other details whenever you like.'));
      const actions = el('div', null, 'actions');
      actions.append(button('Set preferences', () => { setupVisible = false; personalOpen = false; profileOpen = true; render(); host.querySelector('.profile summary')?.focus(); }),
        button('Skip setup', () => { setupVisible = false; focusAfterSave = 'Edit profile'; render(); }));
      setup.append(actions); host.append(setup);
    }

    if (profileOpen) {
    const profile = el('details', null, 'profile'); profile.open = profileOpen;
    profile.addEventListener('toggle', () => { profileOpen = profile.open; });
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
    profileActions.append(saveProfile, button('Cancel changes', () => { profileDraft = structuredClone(journal.profile); profileOpen = false; focusAfterSave = 'Edit profile'; render(); }));
    profileForm.append(profileActions);
    if (problem) { const feedback = el('p', status, 'status error'); feedback.setAttribute('role', 'status'); profileForm.append(feedback); }
    profileForm.addEventListener('submit', event => {
      event.preventDefault();
      const cleaned = structuredClone(profileDraft);
      for (const [key] of fields) if (typeof cleaned[key] === 'string' && !cleaned[key].trim()) delete cleaned[key];
      const next = {...journal, profile: cleaned};
      persist(async () => { await ctx.save('today', next); return next; }, 'Profile saved.', () => { profileDraft = structuredClone(journal.profile); profileOpen = false; setupVisible = false; focusAfterSave = 'Edit profile'; });
    });
    profile.append(profileForm); host.append(profile);

    }

    const plan = el('section', null, 'daily-plan');
    plan.append(el('h2', 'Your plan for today'));
    const preference = text(journal.profile.training).trim() || text(journal.profile.food).trim() || text(journal.profile.goals).trim();
    if (preference) {
      const label = text(journal.profile.training).trim() ? 'Training preference' : text(journal.profile.food).trim() ? 'Food preference' : 'Goal';
      plan.append(el('p', `${label}: ${preference}`, 'saved-preference'));
    }
    const proposals = ideas();
    if (text(journal.days[date]?.plan).trim()) plan.append(el('p', `Saved action: ${journal.days[date].plan}`, 'saved-action'));
    const proposalItem = (proposal, index) => {
      const item = el('article', null, 'proposal');
      if (index === 0) item.append(el('p', 'A starting idea', 'suggestion'));
      item.append(el('h3', proposal.action), el('p', proposal.reason));
      const actions = el('div', null, 'actions');
      const apply = button('Apply plan', () => {
        if (draft.plan !== proposal.action) draft.done = false;
        draft.plan = proposal.action;
        saveEntry('Plan saved.');
      });
      apply.setAttribute('aria-label', `Apply plan: ${proposal.action}`);
      apply.dataset.focus = `apply-plan-${index}`;
      actions.append(apply);
      if (proposal.view) {
        const open = button(`Open ${proposal.view}`, () => ctx.go(proposal.view), 'text-button');
        open.dataset.focus = `open-view-${index}`; actions.append(open);
      }
      item.append(actions); return item;
    };
    plan.append(proposalItem(proposals[0], 0));
    if (proposals.length > 1) {
      const more = el('details', null, 'more-ideas'); more.open = moreIdeasOpen;
      more.addEventListener('toggle', () => { moreIdeasOpen = more.open; });
      more.append(el('summary', 'More ideas'));
      const list = el('div', null, 'proposals');
      proposals.slice(1).forEach((proposal, index) => list.append(proposalItem(proposal, index + 1)));
      more.append(list); plan.append(more);
    }
    const pickerLabel = el('label'); pickerLabel.append(el('span', 'Choose a plan'));
    const picker = el('select'); picker.name = 'planChoice';
    const suggested = proposals[0].action;
    const options = [...new Set([suggested, ...(text(journal.profile.training).trim() ? ['Make time for your preferred training'] : []), ...(text(journal.profile.food).trim() ? ['Plan a meal around your food preferences'] : []), 'Take a short walk', 'Plan a meal', 'Make time for a routine', 'Spend five minutes on a chosen task'])];
    const placeholder = el('option', 'Choose an idea or write your own'); placeholder.value = ''; picker.append(placeholder);
    for (const value of options) { const opt = el('option', value); opt.value = value; picker.append(opt); }
    picker.value = options.includes(draft.plan) ? draft.plan : '';
    picker.addEventListener('change', () => { if (picker.value) { draft.plan = picker.value; draft.done = false; status = ''; problem = false; render(); } });
    pickerLabel.append(picker); plan.append(pickerLabel);
    plan.append(input('Your action', 'plan', text(draft.plan), value => {
      draft.plan = value; draft.done = false;
      picker.value = options.includes(value) ? value : '';
      status = ''; problem = false;
      const indicator = host.querySelector('[data-status]');
      if (indicator) indicator.textContent = '';
      const done = host.querySelector('[data-completion]');
      if (done) { done.textContent = 'Mark done'; done.disabled = !value.trim() || busy; }
      const hint = host.querySelector('[data-plan-hint]');
      if (hint) hint.textContent = 'Your plan can be as small as you need.';
    }));
    const controls = el('div', null, 'actions');
    controls.append(button('Save plan', () => {
      if (!text(draft.plan).trim()) {
        status = 'Choose or enter an action first.'; problem = true; render(); return;
      }
      saveEntry();
    }, 'primary'));
    const doneButton = button(draft.done ? 'Undo done' : 'Mark done', () => {
      if (!text(draft.plan).trim()) return;
      const completed = !draft.done;
      const current = {...structuredClone(draft), done: completed};
      persist(() => saveDay(ctx, journal, date, current), completed ? 'Marked done.' : 'Marked as not done.', () => { draft.done = completed; });
    });
    doneButton.dataset.focus = 'completion';
    doneButton.dataset.completion = ''; controls.append(doneButton);
    controls.append(button('Use fallback', () => {
      draft.plan = text(journal.profile.fallback).trim() || 'Spend five minutes on a chosen task';
      draft.done = false; status = ''; problem = false; render();
    }));
    const planHint = el('p', draft.done ? 'Done for today' : 'Your plan can be as small as you need.', 'hint');
    planHint.dataset.planHint = '';
    plan.append(controls, planHint);
    const indicator = el('p', status, problem ? 'status error' : 'status');
    indicator.dataset.status = ''; indicator.setAttribute('role', 'status'); indicator.setAttribute('aria-live', 'polite');
    plan.append(indicator);
    host.append(plan);

    const checkin = el('section', null, 'checkin');
    checkin.append(el('h2', 'Morning check-in'), el('p', 'All answers are optional.'));
    const choices = el('div', null, 'choice-grid');
    choices.append(choice('Energy', 'energy', ['Low', 'Steady', 'High'], draft.energy), choice('Mood', 'mood', ['Low', 'Okay', 'Good'], draft.mood));
    for (const [key, title] of [['morningCaffeine', 'Morning caffeine'], ['eveningWalk', 'Evening walk'], ['lateMeal', 'Late meal']]) {
      const label = el('label'); label.append(el('span', title));
      const control = el('select'); control.name = key;
      for (const [value, title] of [['unknown', 'Unknown'], ['yes', 'Yes'], ['no', 'No']]) {
        const option = el('option', title); option.value = value; control.append(option);
      }
      control.value = draft.habits?.[key] === true ? 'yes' : draft.habits?.[key] === false ? 'no' : 'unknown';
      control.addEventListener('change', () => setHabit(draft, key, control.value));
      label.append(control); choices.append(label);
    }
    checkin.append(choices, button('Save check-in', () => saveEntry('Check-in saved.')));
    host.append(checkin);

    const review = weekReview(journal.days, date);
    const weekly = el('section', null, 'week-review');
    weekly.append(el('h2', 'Week in review'),
      el('p', `${review.from} to ${review.through} · ${review.planned ? `${review.completed} of ${review.planned} recorded plans marked done` : 'No plans recorded'} · ${review.checkins} of 7 days with a check-in.`),
      el('p', review.next));
    host.append(weekly);

    const links = el('section', null, 'next-steps');
    links.append(el('h2', 'Explore a next step'));
    const protein = summaries.nutrition?.todayProteinG;
    if (Number.isFinite(protein) && protein >= 0 && (proposals[0].view !== 'nutrition' || summaries.nutrition.templateCount > 0)) {
      links.append(el('p', `Nutrition records ${protein} g protein for ${date}. Open Nutrition to review today's meals.`));
    }
    const nav = el('div', null, 'links');
    for (const [id, name] of [['training', 'Training'], ['nutrition', 'Nutrition'], ['quit', 'Quit'], ['insights', 'Insights'], ['trends', 'Trends'], ['coach', 'Coach'], ['transfer', 'iPhone data']]) nav.append(button(name, () => ctx.go(id), 'text-button'));
    links.append(nav); host.append(links);

    host.append(renderEvidence(ctx));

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
    host.append(history);
    updateControls();
    const done = host.querySelector('[data-completion]');
    if (done) done.disabled = busy || !text(draft.plan).trim();
    if (focusKey) { const target = [...host.querySelectorAll('[data-focus], [name]')].find(node => (node.dataset.focus || node.name) === focusKey); target?.focus(); }
  }
  render();
  return () => { disposed = true; host.replaceChildren(); };
}
