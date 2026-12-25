import {prepareContext, analyze, compareExperiment, shift} from './analysis.js';
export {summarize} from './analysis.js';

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
};
const number = value => Number.isFinite(value) ? new Intl.NumberFormat(undefined, {maximumFractionDigits: 1}).format(value) : '—';
const signed = value => `${value > 0 ? '+' : ''}${number(value)}`;
const habits = [['walk', 'Take a walk'], ['bedtime', 'Keep a consistent bedtime'], ['training', 'Plan a training session']];

export function mount(host, ctx) {
  const data = prepareContext(ctx);
  let saved = ctx.get('insights')?.experiment || null;
  let alive = true, saving = false;
  const section = (title, intro) => {
    const node = el('section', null, 'ins-section');
    node.append(el('h2', title));
    if (intro) node.append(el('p', intro, 'ins-note'));
    host.append(node);
    return node;
  };
  const field = (parent, label, input) => {
    const wrapper = el('label', null, 'ins-field');
    wrapper.append(el('span', label), input);
    parent.append(wrapper);
    return input;
  };
  const dateField = (parent, label, value) => {
    const input = el('input'); input.type = 'date'; input.value = value || '';
    return field(parent, label, input);
  };
  const select = (parent, label, choices) => {
    const input = el('select');
    for (const [value, name] of choices) { const option = el('option', name); option.value = value; input.append(option); }
    return field(parent, label, input);
  };
  const button = (text, cls) => { const node = el('button', text, cls); node.type = 'button'; return node; };
  const resetNode = node => node.replaceChildren();
  const compare = (node, aName, a, bName, b, unit) => {
    const scale = Math.max(a.median || 0, b.median || 0, 1);
    const chart = el('div', null, 'ins-chart');
    for (const [name, group] of [[aName, a], [bName, b]]) {
      const row = el('div', null, 'ins-chart-row');
      row.append(el('div', name, 'ins-chart-label'));
      const track = el('div', null, 'ins-track');
      const bar = el('div', null, 'ins-bar'); bar.style.width = `${Math.max(0, Math.min(100, group.median / scale * 100))}%`;
      track.setAttribute('aria-hidden', 'true'); track.append(bar); row.append(track);
      row.append(el('div', `${number(group.median)} ${unit} · ${group.n} days`, 'ins-chart-value'));
      chart.append(row);
    }
    node.append(chart);
  };

  host.replaceChildren();
  const heading = el('div', null, 'ins-heading');
  heading.append(el('h1', 'Insights'));
  host.append(heading);
  const controls = section('Time period');
  controls.firstChild.remove();
  controls.classList.add('ins-periods');
  const presets = el('div', null, 'ins-presets');
  controls.append(presets);
  const rangeSummary = el('p', '', 'ins-note');
  controls.append(rangeSummary);
  const adjustments = el('details', null, 'ins-adjustments');
  adjustments.append(el('summary', 'Change dates or sources'));
  controls.append(adjustments);
  const controlsGrid = el('div', null, 'ins-controls'); controls.append(controlsGrid);
  adjustments.append(controlsGrid);
  const from = dateField(controlsGrid, 'From', data.from);
  const to = dateField(controlsGrid, 'To', data.to);
  const source = select(controlsGrid, 'Step source', data.sources.length ? data.sources.map(x => [x, x]) : [['', 'No step source']]);
  const sleepSource = select(controlsGrid, 'Sleep source', data.sleepSources.length ? data.sleepSources.map(x => [x, x]) : [['', 'No sleep source']]);
  const reset = button('Reset view', 'ins-secondary'); adjustments.append(reset);
  const notice = el('p', '', 'ins-status'); notice.setAttribute('role', 'status'); controls.append(notice);

  const discovery = section('A pattern to explore');
  discovery.classList.add('ins-discovery');
  const discoveryTopic = el('h3', '', 'ins-finding-title');
  discovery.append(discoveryTopic);
  const discoveryControls = el('details', null, 'ins-comparison-options');
  discoveryControls.append(el('summary', 'Choose another pattern'));
  const comparison = select(discoveryControls, 'Comparison', []);
  discovery.append(discoveryControls);
  const discoveryResult = el('div'); discoveryResult.setAttribute('aria-live', 'polite'); discovery.append(discoveryResult);
  const todayButton = button('Open Today', 'ins-secondary');
  todayButton.addEventListener('click', () => ctx.go('today')); discovery.append(todayButton);
  const experimentButton = button('Explore an experiment', 'ins-secondary');
  discovery.append(experimentButton);
  let selection = '';

  const overview = section('Your recorded days');
  host.insertBefore(adjustments, overview);
  overview.classList.add('ins-overview');
  const routine = section('Training and movement');
  const sleep = section('Sleep and the following day');
  const consistency = section('Training consistency');
  const lift = section('Strength over time');
  const liftControls = el('div', null, 'ins-controls'); lift.append(liftControls);
  const exerciseChoices = [...data.exercises.keys()];
  const exercise = select(liftControls, 'Exercise', exerciseChoices.length ? exerciseChoices.map(x => [x, x]) : [['', 'No exercises']]);
  const reps = select(liftControls, 'Repetitions', []);
  const liftResult = el('div'); lift.append(liftResult);
  const model = section('Next-day steps');
  const experiment = section('A personal experiment', 'Choose one small routine and a date window. Compare your recorded steps with the equally long window before it.');
  const trainingLink = button('Explore training progress', 'ins-secondary');
  trainingLink.addEventListener('click', () => ctx.go('training'));
  consistency.append(trainingLink);
  const advanced = el('details', null, 'ins-more');
  advanced.append(el('summary', 'Explore more comparisons'));
  host.insertBefore(advanced, routine);
  for (const item of [routine, sleep, lift, model]) advanced.append(item);
  const experimentDetails = el('details', null, 'ins-more');
  experimentDetails.append(el('summary', 'Try a personal experiment'));
  host.insertBefore(experimentDetails, experiment);
  experimentDetails.append(experiment);
  const expForm = el('form', null, 'ins-experiment'); experiment.append(expForm);
  const expFields = el('div', null, 'ins-controls'); expForm.append(expFields);
  const habit = select(expFields, 'Habit to try', habits);
  const experimentDialog = el('dialog', null, 'ins-experiment-dialog');
  experimentDialog.setAttribute('aria-labelledby', 'ins-experiment-dialog-title');
  const dialogClose = button('Close', 'ins-secondary');
  const dialogHeader = el('div', null, 'ins-dialog-header');
  const dialogTitle = el('h2', 'Personal experiment'); dialogTitle.id = 'ins-experiment-dialog-title';
  dialogHeader.append(dialogTitle, dialogClose);
  host.append(experimentDialog);
  dialogClose.addEventListener('click', () => experimentDialog.close());
  experimentDialog.addEventListener('close', () => {
    experimentDetails.append(experiment);
    experimentButton.focus({preventScroll:true});
  });
  experimentButton.addEventListener('click', () => {
    experimentDialog.append(dialogHeader, experiment);
    experimentDialog.showModal();
    habit.focus({preventScroll:true});
  });
  const expFrom = dateField(expFields, 'Experiment start', saved?.from);
  const expTo = dateField(expFields, 'Experiment end', saved?.to);
  if (habits.some(([value]) => value === saved?.habit)) habit.value = saved.habit;
  const save = el('button', 'Save experiment', 'ins-primary'); save.type = 'submit'; expForm.append(save);
  const expStatus = el('p', '', 'ins-status'); expStatus.setAttribute('role', 'status'); expForm.append(expStatus);
  const expResult = el('div'); experiment.append(expResult);

  function updateReps(preserve = true) {
    const previous = preserve ? reps.value : '';
    const values = data.exercises.get(exercise.value) || [];
    reps.replaceChildren();
    if (!values.length) { const opt = el('option', 'No repetitions'); opt.value = ''; reps.append(opt); }
    else for (const value of values) { const opt = el('option', number(value)); opt.value = String(value); reps.append(opt); }
    if (values.some(x => String(x) === previous)) reps.value = previous;
  }
  function renderExperiment() {
    resetNode(expResult);
    if (!saved) { expResult.append(el('p', 'Save an experiment to see its comparison.', 'ins-note')); return; }
    const habitName = habits.find(([id]) => id === saved.habit)?.[1] || 'Your routine';
    expResult.append(el('h3', `Saved experiment · ${habitName}`), el('p', `${saved.from} to ${saved.to}`, 'ins-note'));
    const result = compareExperiment(data, source.value, saved, sleepSource.value);
    if (!result) { expResult.append(el('p', 'The saved dates cannot be compared.')); return; }
    const {before, during, difference} = result;
    expResult.append(el('p', `Before ${before.from} to ${before.to} · ${before.n} of ${before.days} days recorded. During ${during.from} to ${during.to} · ${during.n} of ${during.days} days recorded.`, 'ins-note'));
    if (difference === null) expResult.append(el('p', 'At least three recorded step days are needed in each window.'));
    else { compare(expResult, 'Before', before, 'During', during, 'steps'); expResult.append(el('p', `The during-window median is ${signed(difference)} steps compared with before.`)); }
    if (result.sleep) {
      const comparison = result.sleep;
      expResult.append(el('p', `Sleep from ${sleepSource.value || 'the selected source'} · before ${comparison.before.n} of ${before.days} days, during ${comparison.during.n} of ${during.days} days recorded.`, 'ins-note'));
      if (comparison.difference === null) expResult.append(el('p', 'At least three recorded sleep days are needed in each window.'));
      else {
        compare(expResult, 'Before', comparison.before, 'During', comparison.during, 'minutes');
        expResult.append(el('p', `The during-window median is ${signed(comparison.difference)} minutes compared with before.`));
      }
    }
    if (result.training) expResult.append(el('p', `Logged training · before ${result.training.before} of ${before.days} calendar days, during ${result.training.during} of ${during.days} calendar days. No logged session does not establish a rest day.`, 'ins-note'));
    expResult.append(el('p', 'This comparison does not show whether the habit happened or caused a change.', 'ins-note'));
  }
  const factorNames = {morningCaffeine:'Morning caffeine', eveningWalk:'Evening walk', lateMeal:'Late meal', mood:'Mood', plan:'Plan completion', smoking:'Smoking status', training:'Logged training', steps:'Recorded steps', sleep:'Recorded sleep'};
  const outcomeNames = {energy:'energy', sleep:'sleep', steps:'steps'};
  const groupNames = {
    morningCaffeine:['Yes', 'No'], eveningWalk:['Yes', 'No'], lateMeal:['Yes', 'No'],
    mood:['Good mood', 'Okay or Low mood'], plan:['Plan marked done', 'Plan not marked done'],
    smoking:['Smoking recorded', 'Confirmed smoke-free'], training:['Logged Strong session', 'No logged Strong session on a recorded step day']
  };
  const duration = value => {
    const hours = Math.floor(value / 60), minutes = value - hours * 60;
    return hours ? `${hours}h ${number(minutes)}m` : `${number(minutes)}m`;
  };
  const displayDate = value => new Date(`${value}T12:00:00Z`).toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
  const groupContext = (item, split) => ({
    morningCaffeine:['after days with morning caffeine recorded', 'after days marked no morning caffeine'],
    eveningWalk:['after days with an evening walk recorded', 'after days marked no evening walk'],
    lateMeal:['after days with a late meal recorded', 'after days marked no late meal'],
    mood:['after days with good mood recorded', 'after days with okay or low mood recorded'],
    plan:['after days with a plan marked done', 'after days with a plan not marked done'],
    smoking:['after days with smoking recorded', 'after days confirmed smoke-free'],
    training:['after days with a logged Strong session', 'after recorded step days without a logged Strong session'],
    steps:[`after days with at least ${split}`, `after days with less than ${split}`],
    sleep:[`on days with at least ${split} of sleep`, `on days with less than ${split} of sleep`]
  })[item.factor];
  function renderDiscovery(discovered, invalid = false) {
    const choices = discovered?.comparisons || [];
    const previous = selection;
    comparison.replaceChildren();
    for (const item of choices) {
      const key = `${item.factor}|${item.outcome}`;
      const option = el('option', `${factorNames[item.factor]} & ${outcomeNames[item.outcome]}${item.difference === null ? ' (too few days)' : ''}`);
      option.value = key; comparison.append(option);
    }
    if (choices.some(item => `${item.factor}|${item.outcome}` === previous)) comparison.value = previous;
    if (choices.length) selection = comparison.value;
    discoveryControls.hidden = choices.length < 2;
    discoveryTopic.hidden = !choices.length;
    resetNode(discoveryResult);
    if (!choices.length) {
      discoveryResult.append(el('p', invalid ? 'Choose valid dates ending no later than yesterday.' : 'More recorded days are needed to find a pattern.'));
      experimentButton.hidden = true;
      return;
    }
    experimentButton.hidden = false;
    const item = choices.find(row => `${row.factor}|${row.outcome}` === selection);
    if (!item) return;
    const unit = item.outcome === 'energy' ? 'percentage points' : item.outcome === 'sleep' ? 'minutes' : 'steps';
    const split = item.threshold === null ? 'the paired median' : item.factor === 'sleep' ? duration(item.threshold) : `${number(item.threshold)} steps`;
    const labels = groupNames[item.factor] || [`At least ${split}${item.factor === 'sleep' ? ' sleep' : ''}`, `Less than ${split}${item.factor === 'sleep' ? ' sleep' : ''}`];
    const context = groupContext(item, split);
    const panel = el('div', null, 'ins-finding'); discoveryResult.append(panel);
    discoveryTopic.textContent = `${factorNames[item.factor]} and ${item.factor === 'sleep' ? 'same-day' : 'next-day'} ${outcomeNames[item.outcome]}`;
    let contrast = '';
    if (item.difference === null) {
      panel.append(el('p', `${labels[0]} · ${item.first.n} paired days. ${labels[1]} · ${item.second.n} paired days.`));
      panel.append(el('p', 'At least five paired days in each group are needed to show a comparison.'));
    }
    else {
      const formatValue = value => item.outcome === 'energy' ? `${number(value)}% High` : item.outcome === 'sleep' ? duration(value) : `${number(value)} steps`;
      const summary = item.outcome === 'energy'
        ? `High energy was reported in ${item.first.high} of ${item.first.n} check-ins ${context[0]}, compared with ${item.second.high} of ${item.second.n} ${context[1]}.`
        : `Median next-day ${item.outcome} was ${formatValue(item.first.value)} ${context[0]}, and ${formatValue(item.second.value)} ${context[1]}.`;
      panel.append(el('p', summary, 'ins-finding-summary'));
      panel.append(el('p', `${item.first.n} paired days in the first group, ${item.second.n} in the second.`, 'ins-note'));
      const groups = el('div', null, 'ins-discovery-groups');
      const scale = Math.max(item.first.value, item.second.value, 1);
      for (const [label, group] of [[labels[0], item.first], [labels[1], item.second]]) {
        const card = el('div', null, 'ins-discovery-group');
        const track = el('div', null, 'ins-discovery-track');
        const bar = el('div', null, 'ins-discovery-bar');
        track.setAttribute('aria-hidden', 'true');
        bar.style.width = `${Math.max(0, Math.min(100, group.value / scale * 100))}%`;
        track.append(bar);
        const barLabel = item.outcome === 'energy' ? `${label} · ${formatValue(group.value)}` : label;
        card.append(el('strong', barLabel), track);
        groups.append(card);
      }
      panel.append(groups);
      const delta = Math.abs(item.difference);
      const amount = item.outcome === 'sleep' ? duration(delta) : `${number(delta)} ${unit}`;
      const smallUnit = {energy: 'percentage point', sleep: 'minute', steps: 'step'}[item.outcome];
      contrast = delta === 0 ? 'The two groups have the same value.'
        : delta < 0.05 ? `The groups differ by less than 0.1 ${smallUnit}.`
        : `The first group is ${amount} ${item.difference > 0 ? 'higher' : 'lower'} than the second.`;
    }
    panel.append(el('p', 'This pattern does not establish cause.', 'ins-note'));
    const details = el('details', null, 'ins-finding-details');
    details.append(el('summary', 'How this comparison works'));
    if (contrast) details.append(el('p', contrast));
    if (item.from && item.to) details.append(el('p', `Matched outcome dates ${displayDate(item.from)} to ${displayDate(item.to)}.`));
    if (item.factor === 'steps' || item.factor === 'sleep') details.append(el('p', `Groups use the median of paired ${item.factor} values.`));
    details.append(el('p', item.factor === 'sleep' ? 'Recorded sleep and energy are matched on the same date.' : `Compare ${factorNames[item.factor].toLowerCase()} with ${outcomeNames[item.outcome]} recorded on the next calendar day.`));
    if (item.difference !== null) details.append(el('p', `Bars start at zero and share a scale up to ${item.outcome === 'energy' ? `${number(Math.max(item.first.value, item.second.value, 1))}% High` : item.outcome === 'sleep' ? duration(Math.max(item.first.value, item.second.value, 1)) : `${number(Math.max(item.first.value, item.second.value, 1))} steps`}.`));
    if (item.outcome === 'energy' && item.difference !== null) for (const [label, group] of [[labels[0], item.first], [labels[1], item.second]]) details.append(el('p', `${label}: Low ${group.low}, Steady ${group.steady}, High ${group.high}.`));
    details.append(el('p', 'Comparisons with a difference appear first, ranked by the smaller group count and then total pairs. Missing answers stay unknown.'));
    if (item.factor === 'training') details.append(el('p', 'A day without a log may still include training.'));
    if (item.factor === 'plan') details.append(el('p', 'Not marked done does not establish that a plan was missed.'));
    panel.append(details);
  }
  function render() {
    const hasHistory = Boolean(data.from && data.to);
    controlsGrid.hidden = !hasHistory;
    reset.hidden = !hasHistory;
    for (const node of [overview, routine, sleep, consistency, liftResult, model]) {
      if (node === liftResult) resetNode(node); else while (node.children.length > 1) node.lastChild.remove();
    }
    const result = analyze(data, {from: from.value, to: to.value, source: source.value, sleepSource: sleepSource.value, exercise: exercise.value, reps: reps.value === '' ? null : Number(reps.value)});
    for (const node of [overview, routine, sleep, consistency, lift, model]) node.hidden = !hasHistory || !result;
    renderDiscovery(result?.discovery, hasHistory && !result);
    if (!data.from || !data.to) {
      notice.textContent = 'No recorded history is available yet. Import history to explore patterns.';
      if (!controls.querySelector('[data-open-history]')) {
        const importButton = button('Add your history', 'ins-secondary');
        importButton.dataset.openHistory = '';
        controls.append(importButton);
      }
      presets.hidden = true; adjustments.hidden = true; advanced.hidden = true;
      renderExperiment(); return;
    }
    if (!result) { rangeSummary.textContent = ''; presets.querySelectorAll('button').forEach(preset => preset.setAttribute('aria-pressed', 'false')); notice.textContent = 'Choose valid dates in order, ending no later than yesterday.'; renderExperiment(); return; }
    notice.textContent = '';
    rangeSummary.textContent = `${displayDate(from.value)} – ${displayDate(to.value)} · Steps: ${source.value || 'no source'} · Sleep: ${sleepSource.value || 'no source'}`;
    for (const preset of presets.querySelectorAll('button[data-days]')) {
      const days = preset.dataset.days;
      const selected = days === 'all'
        ? from.value === data.from && to.value === data.to
        : from.value === shift(data.yesterday, 1 - Number(days)) && to.value === data.yesterday;
      preset.setAttribute('aria-pressed', String(selected));
    }
    overview.append(el('p', `${result.sessions} recorded workouts on ${result.trainingDays} days · ${number(result.sessions * 7 / result.days)} workouts per week · ${result.sets} recorded sets.`, 'ins-lead'));
    const coverage = el('details', null, 'ins-coverage');
    coverage.append(el('summary', 'View recording coverage'),
      el('p', `${result.stepDays} of ${result.days} days have steps; ${result.sleepDays} have sleep records. A day without a logged workout may still include training.`, 'ins-note'),
      el('p', `${result.medianSteps === null ? 'No median steps are available.' : `Median recorded steps ${number(result.medianSteps)}.`} Sources may overlap and recording habits can change. Missing days remain unknown.`, 'ins-note'),
      el('p', result.medianSleepMinutes === null ? 'No median sleep is available for this source.' : `Median recorded sleep ${duration(result.medianSleepMinutes)}.`, 'ins-note'));
    overview.append(coverage);
    const {trained, other, difference} = result.routine;
    if (difference === null) routine.append(el('p', `Need at least three recorded step days in each group. Logged training ${trained.n} days, other recorded days ${other.n}.`));
    else {
      compare(routine, 'Logged training', trained, 'Other recorded days', other, 'steps');
      const idea = difference === 0 ? 'The groups have the same median. Try a short walk on either kind of day and compare equal periods.' : `The lower median was on ${difference < 0 ? 'logged training days' : 'other recorded days'}. If you like, try a short walk on those days and compare equal periods.`;
      routine.append(el('p', `The median on logged training days is ${signed(difference)} steps compared with other recorded days. ${idea}`));
    }
    routine.append(el('p', 'A day without a logged session is not necessarily a rest day.', 'ins-note'));
    const s = result.sleep;
    sleep.append(el('p', s.medianMinutes === null ? 'No sleep records are paired with following-day steps in this range.' : `Sleep is paired with the following day. The median among paired sleep records is ${duration(s.medianMinutes)}.`, 'ins-note'));
    if (s.difference === null) sleep.append(el('p', `Need at least three pairs in each group. Below median ${s.lower.n}, at or above median ${s.upper.n}.`));
    else {
      compare(sleep, 'Below median sleep', s.lower, 'At or above median sleep', s.upper, 'steps');
      const idea = s.difference === 0 ? 'Both groups have the same median. Try a short walk on either kind of following day and compare equal periods.' : `The lower median was after ${s.difference < 0 ? 'at-or-above-median' : 'below-median'} sleep. If you like, try a short walk on those following days and compare equal periods.`;
      sleep.append(el('p', `The next-day step median after at-or-above-median sleep is ${signed(s.difference)} steps compared with below-median sleep. Logged training followed ${s.lower.logged} of ${s.lower.n} below-median sleep days and ${s.upper.logged} of ${s.upper.n} at-or-above-median sleep days. ${idea}`));
    }
    consistency.append(trainingLink);
    sleep.append(el('p', 'Sleep uses windows ending at 18:00 and includes naps. Unusual schedules can cross the cutoff.', 'ins-note'));
    const {early, late} = result;
    if (!early || !late || early.perWeek === null || late.perWeek === null) consistency.append(el('p', 'Two comparable periods need at least seven days and logged sessions on each side.'));
    else {
      consistency.append(el('p', `${early.from} to ${early.to} · ${number(early.perWeek)} training days per week, ${early.sessions} sessions.`, 'ins-lead'));
      consistency.append(el('p', `${late.from} to ${late.to} · ${number(late.perWeek)} training days per week, ${late.sessions} sessions.`, 'ins-lead'));
      consistency.append(el('p', 'The middle day is excluded when the selected range has an odd number of days.', 'ins-note'));
    }
    if (early?.days && late?.days) liftResult.append(el('p', `Earlier period ${early.from} to ${early.to}. Later period ${late.from} to ${late.to}. The middle day is excluded when the selected range has an odd number of days.`, 'ins-note'));
    if (result.retention === null) {
      liftResult.append(el('p', 'Load progress needs matching repetitions on at least two days in each period and consistent known or confirmed units. Review missing units in Training.'));
      const reviewUnits = button('Review units in Training', 'ins-secondary');
      reviewUnits.addEventListener('click', () => ctx.go('training')); liftResult.append(reviewUnits);
    } else liftResult.append(el('p', `Median session loads were ${number(early.median)} and ${number(late.median)} ${result.lift.unit} across ${early.liftDays} and ${late.liftDays} recorded lift days. The later median is ${number(result.retention * 100)}% of the earlier median.`));
    const m = result.model;
    if (!m?.useful) {
      model.append(el('p', `The model needs at least 20 earlier consecutive-day pairs, 10 scored trials, and 10% lower average error than the baseline. ${m?.pairs ?? 0} pairs and ${m?.trials ?? 0} trials are available.`));
      if (m?.trials) model.append(el('p', `The model's average error was ${number(m.mae)} steps and the baseline error was ${number(m.baselineMae)} steps.`, 'ins-note'));
    }
    else {
      model.append(el('p', `${m.date < ctx.today() ? 'Historical estimate' : 'Estimated recorded steps'} for ${m.date}`, 'ins-note'), el('p', number(m.forecast), 'ins-forecast'));
      model.append(el('p', `Across ${m.trials} past-only trials, average error was ${number(m.mae)} steps. The baseline had an average error of ${number(m.baselineMae)} steps.`, 'ins-note'));
    }
    model.append(el('p', 'The model fits a straight line from the previous day’s recorded steps to the next day’s steps. Each trial uses only earlier pairs. The baseline predicts the average next-day steps from those earlier pairs.', 'ins-note'));
    model.append(el('p', 'Patterns are observations, not evidence of cause. Estimates are of recorded steps, not health outcomes.', 'ins-note'));
    renderExperiment();
  }
  updateReps();
  let automaticSteps = true, automaticSleep = true;
  function chooseSources() {
    if (!from.value || !to.value || from.value > to.value || to.value > data.yesterday) return;
    const within = date => date >= from.value && date <= to.value;
    if (automaticSteps) {
      const ranked = data.sources.map(name => [name, [...(data.steps.get(name) || new Map()).keys()].filter(within).length])
        .sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      source.value = ranked[0]?.[1] ? ranked[0][0] : '';
    }
    if (automaticSleep) {
      const eligible = name => (data.sleepBySource.get(name) || []).some(row => within(row.date));
      sleepSource.value = (eligible('Apple XML') ? 'Apple XML' : data.sleepSources.find(eligible)) || '';
    }
  }
  source.parentElement.hidden = data.sources.length < 2;
  sleepSource.parentElement.hidden = data.sleepSources.length < 2;
  for (const [label, days] of [['28 days', 28], ['90 days', 90], ['All history', null]]) {
    const preset = button(label, 'ins-secondary');
    preset.dataset.days = days === null ? 'all' : String(days);
    preset.addEventListener('click', () => {
      from.value = days ? shift(data.yesterday, 1 - days) : data.from || '';
      to.value = days ? data.yesterday : data.to || '';
      adjustments.open = false; chooseSources(); render();
    });
    presets.append(preset);
  }
  comparison.addEventListener('change', () => { selection = comparison.value; render(); });
  for (const input of [from, to]) input.addEventListener('change', () => { chooseSources(); render(); });
  source.addEventListener('change', () => { automaticSteps = false; render(); });
  sleepSource.addEventListener('change', () => { automaticSleep = false; render(); });
  reps.addEventListener('change', render);
  exercise.addEventListener('change', () => { updateReps(); render(); });
  reset.addEventListener('click', () => { selection = ''; from.value = data.from || ''; to.value = data.to || ''; automaticSteps = automaticSleep = true; chooseSources(); exercise.value = exerciseChoices[0] || ''; updateReps(false); adjustments.open = false; render(); });
  expForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const draft = {...(saved || {}), habit: habit.value, from: expFrom.value, to: expTo.value};
    if (!habits.some(([id]) => id === draft.habit) || !compareExperiment(data, source.value, draft)) {
      expStatus.textContent = 'Choose a habit and valid start and end dates in order.'; return;
    }
    saving = true; save.disabled = true; expStatus.textContent = 'Saving…';
    try {
      await ctx.save('insights', {...ctx.get('insights'), version: 1, experiment: draft});
      if (!alive) return;
      saved = draft; expStatus.textContent = 'Experiment saved.'; renderExperiment();
    } catch {
      if (alive) expStatus.textContent = 'Could not save. Your entered values are still here and the previous saved experiment is unchanged.';
    } finally { if (alive) { saving = false; save.disabled = false; } }
  });
  chooseSources();
  render();
  return () => { alive = false; host.replaceChildren(); };
}
