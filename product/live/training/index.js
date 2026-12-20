import { analyze, isDate, readTraining, windows } from './analysis.js';
export { summarize } from './analysis.js';

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const fmt = n => Number.isFinite(n) ? String(Math.round(n * 10) / 10) : '—';
const signed = n => Number.isFinite(n) ? `${n > 0 ? '+' : ''}${fmt(n)}` : 'Unavailable';
const copy = value => structuredClone(value);

export async function saveTrainingEdit(ctx, state, edit) {
  let next = copy(state);
  if (edit.type === 'waist') next.waist[edit.date] = edit.value;
  else if (edit.type === 'undo') {
    if (edit.previous === undefined) delete next.waist[edit.date];
    else next.waist[edit.date] = edit.previous;
  } else if (edit.type === 'keys') next.preferences.keyLifts = [...edit.lifts];
  else if (edit.type === 'unit') {
    next.preferences.units = [...next.preferences.units.filter(u => u.exercise !== edit.exercise),
      {exercise:edit.exercise, unit:edit.unit, ranges:copy(edit.ranges)}];
  } else if (edit.type === 'clearUnit') {
    next.preferences.units = next.preferences.units.filter(u => u.exercise !== edit.exercise);
  } else throw new Error('Unknown training edit');
  next = readTraining(next);
  await ctx.save('training', next);
  return next;
}

export function mount(host, ctx) {
  let state;
  try { state = readTraining(ctx.get('training')); }
  catch {
    host.replaceChildren(el('p', 'Training data could not be read. Your saved data has not been changed.'));
    return;
  }
  let ranges = windows(ctx.today()), draftRanges = copy(ranges), exercise = '', reps = '', keyDraft = [...state.preferences.keyLifts];
  let waistDate = ctx.today(), waistValue = '', undo = null, active = true, pending = false;
  let unitDraft = '', restoreFocus = '', statusArea = 'periods';
  const say = message => {
    if (!active) return;
    host.querySelectorAll('[data-training-status]').forEach(node => {
      node.textContent = node.dataset.trainingStatus === statusArea ? message : '';
    });
  };
  const addStatus = (parent, area) => {
    const node = el('p', '', 'pf-training-status');
    node.dataset.trainingStatus = area;
    node.setAttribute('role', 'status');
    parent.append(node);
  };
  const focusControl = name => {
    [...host.querySelectorAll('[data-training-control]')]
      .find(node => node.dataset.trainingControl === name)?.focus();
  };
  const button = (parent, label, fn, cls) => {
    const b = el('button', label, cls);
    b.type = 'button';
    b.dataset.trainingControl = label;
    b.addEventListener('click', () => {
      restoreFocus = label;
      statusArea = b.closest('[data-training-area]')?.dataset.trainingArea || 'periods';
      fn();
    });
    parent.append(b);
    return b;
  };
  const field = (parent, label, type, value, change) => {
    const wrap = el('label', undefined, 'pf-training-field');
    wrap.append(el('span', label));
    const input = el('input'); input.type = type; input.value = value;
    input.addEventListener('input', () => change(input.value)); wrap.append(input); parent.append(wrap); return input;
  };
  const select = (parent, label, choices, value, change) => {
    const wrap = el('label', undefined, 'pf-training-field'); wrap.append(el('span', label));
    const input = el('select');
    for (const [v, name] of choices) { const option = el('option', name); option.value = v; input.append(option); }
    input.value = value; input.dataset.trainingControl = label; input.addEventListener('change', () => { restoreFocus = label; change(input.value); }); wrap.append(input); parent.append(wrap); return input;
  };
  async function save(edit, done, message) {
    if (pending) return;
    pending = true;
    host.querySelectorAll('button,input,select').forEach(n => { n.disabled = true; });
    say('Saving…');
    try {
      state = await saveTrainingEdit(ctx, state, edit);
      done?.();
      if (edit.type === 'undo') restoreFocus = 'Save waist measurement';
      if (edit.type === 'clearUnit') restoreFocus = 'Save unit confirmation';
      if (active) { render(); say(message); }
    } catch { say('Could not save. Your draft is still here. Copy it before reloading if another tab changed the journal.'); }
    finally {
      pending = false;
      if (active) {
        host.querySelectorAll('button,input,select').forEach(n => { n.disabled = false; });
        if (restoreFocus) { focusControl(restoreFocus); restoreFocus = ''; }
      }
    }
  }
  function render() {
    if (!active) return;
    let result;
    try { result = analyze(ctx, ranges, {exercise, ...(reps ? {reps:Number(reps)} : {})}); }
    catch { host.replaceChildren(el('p', 'Training history could not be read. Saved entries have not been changed.')); return; }
    if (!result.lifts.some(l => l.exercise === exercise)) {
      const ordered = [...result.lifts].sort((a,b) =>
        Number(keyDraft.includes(b.exercise)) - Number(keyDraft.includes(a.exercise)) ||
        (b.periods[0].days + b.periods[1].days) - (a.periods[0].days + a.periods[1].days));
      exercise = ordered[0]?.exercise || ''; reps = '';
    }
    const lift = result.lifts.find(l => l.exercise === exercise);
    host.replaceChildren();
    const root = el('div', undefined, 'pf-training'); host.append(root);
    const head = el('header', undefined, 'pf-training-head');
    head.append(el('p', 'YOUR TRAINING', 'pf-training-kicker'), el('h1', 'Strength alongside weight'), el('p', 'Compare recorded lifts, weight and optional waist measurements over two periods.')); root.append(head);
    function renderPeriods() {
      const windowPanel = el('section', undefined, 'pf-training-panel'); windowPanel.dataset.trainingArea = 'periods'; windowPanel.append(el('h2', 'Compare periods'));
      const fields = el('div', undefined, 'pf-training-dates');
      draftRanges.forEach((r, i) => ['from','to'].forEach(key => {
        const input = field(fields, `${i ? 'Later' : 'Earlier'} period ${key === 'from' ? 'from' : 'to'}`, 'date', r[key], v => { draftRanges[i][key] = v; }); input.max = ctx.today();
      })); windowPanel.append(fields);
      const actions = el('div', undefined, 'pf-training-actions');
      button(actions, 'Apply periods', () => {
        const [a,b] = draftRanges;
        if (![a.from,a.to,b.from,b.to].every(isDate) || a.from > a.to || a.to >= b.from || b.from > b.to || b.to > ctx.today()) { say('Choose valid, ordered, non-overlapping dates up to today. The previous comparison remains shown.'); return; }
        ranges = copy(draftRanges); reps = ''; unitDraft = ''; render(); say('Comparison updated.');
      }, 'pf-training-primary');
      button(actions, 'Reset periods', () => { ranges = windows(ctx.today()); draftRanges = copy(ranges); reps = ''; unitDraft = ''; render(); say('Periods reset.'); });
      if (result.lastWorkout) button(actions, 'End at last workout', () => { ranges = windows(result.lastWorkout); draftRanges = copy(ranges); reps = ''; unitDraft = ''; render(); say('Periods end at the last recorded workout.'); });
      windowPanel.append(actions); addStatus(windowPanel, 'periods'); root.append(windowPanel);
    }
    function renderOverview() {
      const overview = el('section', undefined, 'pf-training-panel'); overview.append(el('h2', 'Your comparison'));
      const periods = el('div', undefined, 'pf-training-periods');
      result.periods.forEach((p,i) => {
        const card = el('div', undefined, 'pf-training-period');
        card.append(el('h3', i ? 'Later period' : 'Earlier period'), el('p', `${ranges[i].from} to ${ranges[i].to}`, 'pf-training-muted'),
          el('p', `${p.sessions} recorded sessions · ${p.trainingDays} training days / ${p.days} days · ${p.weekly === null ? 'weekly rate unavailable' : `${fmt(p.weekly)} days per week`}`),
          el('p', `Weight median ${fmt(p.kg)} kg from ${p.weightDays} recorded days${p.weightDays && p.weightDays < 3 ? ' (sparse)' : ''}`),
          el('p', `Waist median ${fmt(p.cm)} cm from ${p.waistDays} recorded days${p.waistDays && p.waistDays < 3 ? ' (sparse)' : ''}`)); periods.append(card);
      });
      const selected = result.lifts.filter(l => !state.preferences.keyLifts.length || state.preferences.keyLifts.includes(l.exercise));
      const comparable = selected.filter(l => l.delta !== null);
      overview.append(el('p', `${state.preferences.keyLifts.length ? 'Key lifts' : 'All lifts'} · ${comparable.length} comparable of ${selected.length} · ${comparable.filter(l => l.delta > 0).length} higher, ${comparable.filter(l => l.delta < 0).length} lower, ${comparable.filter(l => l.delta === 0).length} unchanged.`));
      if (lift && lift.delta !== null) overview.append(el('p', `${lift.exercise}, ${lift.reps} repetitions · ${fmt(lift.periods[0].median)} to ${fmt(lift.periods[1].median)} ${lift.unit} (${signed(lift.delta)} ${lift.unit}).`));
      else if (lift) overview.append(el('p', `${lift.exercise}${lift.reps === null ? '' : ` · ${lift.reps} repetitions`} · comparison unavailable. Inspect the recorded sets below.`));
      overview.append(periods, el('p', `Weight change ${signed(result.weightDeltaKg)}${result.weightDeltaKg !== null ? ' kg' : ''} · Waist change ${signed(result.waistDeltaCm)}${result.waistDeltaCm !== null ? ' cm' : ''}`));
      const latest = predicate => result.days.filter(predicate).at(-1)?.date || 'unavailable';
      const liftDates = lift?.periods.flatMap(period => period.sessions.map(session => session.start.slice(0, 10))).sort() || [];
      overview.append(el('p', `Latest in these periods · weight ${latest(day => day.kg !== null)} · waist ${latest(day => day.cm !== null)} · selected lift ${liftDates.at(-1) || 'unavailable'}. Dated observations may be stale.`, 'pf-training-muted'));
      overview.append(el('p', !result.periods.some(p => p.sessions) && result.lastWorkout ? `Next step: use End at last workout to compare around ${result.lastWorkout}.` : !result.lifts.length ? 'Next step: record a workout when it suits you.' : lift?.issue === 'unknown' ? 'Next step: check the original unit for this lift and confirm it if you know it.' : lift?.delta === null ? 'Next step: record another comparable session when it suits you.' : result.weightDeltaKg === null ? 'Next step: add a dated weight measurement when it suits you.' : 'Next step: inspect the recorded sessions for a lift.'));
      overview.append(el('p', 'Weight and waist describe measurements. They do not establish changes in muscle or fat or their cause.', 'pf-training-muted')); root.append(overview);
    }
    function renderLifts() {
      const training = el('section', undefined, 'pf-training-panel'); training.dataset.trainingArea = 'lifts'; training.append(el('h2', 'Recorded lifts'));
      if (!result.lifts.length) training.append(el('p', 'No recorded lifts in the available history. Add a workout to build a comparison.'));
      else {
        const choices = result.lifts.map(l => [l.exercise, l.exercise]);
        select(training, 'Inspect lift', choices, exercise, value => { exercise = value; reps = ''; unitDraft = ''; render(); });
        if (lift) {
          const favourites = el('details'); favourites.dataset.trainingArea = 'keys'; favourites.open = restoreFocus === 'Save key lifts'; favourites.append(el('summary', 'Choose key lifts'));
          const fav = el('fieldset', undefined, 'pf-training-favourites'); fav.append(el('legend', 'Key lifts'));
          for (const item of result.lifts) {
            const label = el('label'); const check = el('input'); check.type = 'checkbox'; check.checked = keyDraft.includes(item.exercise);
            check.addEventListener('change', () => { keyDraft = check.checked ? [...new Set([...keyDraft, item.exercise])] : keyDraft.filter(x => x !== item.exercise); });
            label.append(check, document.createTextNode(` ${item.exercise}`)); fav.append(label);
          }
          favourites.append(fav); training.append(favourites); button(favourites, 'Save key lifts', () => save({type:'keys', lifts:keyDraft}, null, 'Key lifts saved.'));
          addStatus(favourites, 'keys');
          training.append(el('p', 'Key lifts choose the summary. With none selected, all lifts are included. You can inspect every lift here.', 'pf-training-muted'));
          if (lift.repOptions.length) select(training, 'Repetitions', [['', `Most comparable${lift.reps === null ? '' : ` (${lift.reps} repetitions)`}`], ...lift.repOptions.map(n => [String(n), String(n)])], reps, value => { reps = value; render(); });
          const reason = {unknown:'The load unit is missing.', mixed:'Load units conflict in these records.', unsupported:'A load unit is unsupported.', reps:'No matching repetitions were recorded in both periods.', sparse:'Fewer than two matching days were recorded in a period.'};
          training.append(el('p', lift.delta === null ? `${lift.reps === null ? 'No repetition group selected.' : `Selected group: ${lift.reps} repetitions.`} Direction unavailable. ${reason[lift.issue] || 'More comparable records are needed.'}` : `At ${lift.reps} repetitions, median session load changed ${signed(lift.delta)} ${lift.unit}.`));
          training.append(el('p', 'The median of matching sets represents each session. The median of those sessions represents each period. Equal medians alone do not establish a plateau.', 'pf-training-muted'));
          const details = el('details'); details.append(el('summary', 'View session evidence'));
          details.append(el('p', 'Comparison needs at least two distinct matching days in each period. The default repetition group has the most days in the less represented period, then the most combined days, then the lower repetition count.'));
          lift.periods.forEach((p,i) => {
            details.append(el('h3', `${i ? 'Later' : 'Earlier'} period · ${p.days} matching days · median ${fmt(p.median)}${lift.unit ? ` ${lift.unit}` : ''}`));
            if (!p.sessions.length) details.append(el('p', 'No matching sets recorded.'));
            const list = el('ul');
            p.sessions.forEach(s => list.append(el('li', `${s.start} · recorded loads ${s.loads.map(fmt).join(', ')}${lift.unit ? ` ${lift.unit}` : ' (unit unconfirmed)'} · session median ${fmt(s.median)}`)));
            details.append(list);
          }); training.append(details);
          const savedUnit = state.preferences.units.find(u => u.exercise === exercise);
          training.append(el('h3', 'Confirm load unit'));
          training.append(el('p', savedUnit ? `Saved ${savedUnit.unit} for ${savedUnit.ranges.map(r => `${r.from} to ${r.to}`).join(' and ')}.` : 'Imported loads have no unit. Confirm a consistent unit only if you know it applies to this lift in both displayed periods.', 'pf-training-muted'));
          training.append(el('p', `Confirmation will cover ${ranges.map(r => `${r.from} to ${r.to}`).join(' and ')} only.`));
          select(training, 'Unit for unlabelled loads in these periods', [['','Choose a unit'],['kg','kg'],['lb','lb']], unitDraft, value => { unitDraft = value; });
          const unitActions = el('div', undefined, 'pf-training-actions'); unitActions.dataset.trainingArea = 'unit';
          button(unitActions, 'Save unit confirmation', () => {
            if (!unitDraft) { say('Choose kg or lb before saving.'); return; }
            save({type:'unit', exercise, unit:unitDraft, ranges}, () => { unitDraft = ''; }, 'Unit confirmation saved for the displayed dates.');
          });
          if (savedUnit) button(unitActions, 'Clear unit confirmation', () => save({type:'clearUnit', exercise}, () => { unitDraft = ''; }, 'Unit confirmation cleared.'));
          training.append(unitActions); addStatus(training, 'unit');
        }
      }
      root.append(training);
    }
    function renderTimeline() {
      const timeline = el('section', undefined, 'pf-training-panel'); timeline.append(el('h2', 'Shared timeline'));
      const timelineDetails = el('details'); timelineDetails.append(el('summary', `View ${result.days.length} recorded dates`));
      if (!result.days.length) timelineDetails.append(el('p', 'No observations in these periods.'));
      const list = el('ul', undefined, 'pf-training-timeline');
      result.days.forEach(d => {
        const sessions = lift?.periods[d.period].sessions.filter(session => session.start.slice(0, 10) === d.date) || [];
        const liftEvidence = sessions.map(session =>
          `${lift.exercise}, ${lift.reps} repetitions: loads ${session.loads.map(fmt).join(', ')} ${lift.unit || '(unit unconfirmed)'}, session median ${fmt(session.median)}`
        ).join(' · ');
        list.append(el('li', `${d.date} · ${d.period ? 'Later' : 'Earlier'} · ${d.sessions} sessions · weight ${d.kg === null ? 'unavailable' : `${fmt(d.kg)} kg (${d.source})`} · waist ${d.cm === null ? 'unavailable' : `${fmt(d.cm)} cm`}${liftEvidence ? ` · ${liftEvidence}` : ''}`));
      });
      timelineDetails.append(list); timeline.append(timelineDetails);
      if (result.gaps.length) {
        const gaps = el('details'); gaps.append(el('summary', 'Gaps and returns in recorded workouts'));
        for (const g of result.gaps) gaps.append(el('p', `${g.before} to ${g.after} · ${g.days} intervening days between recorded workouts. The return is ${g.after}. This gap does not establish inactivity.`));
        timeline.append(gaps);
      }
      result.warnings.forEach(w => timeline.append(el('p', w, 'pf-training-muted')));
      timeline.append(el('p', 'Nutrition weight takes priority on the same date. Apple weights use the median of distinct values when the daily spread is no more than 2 kg.', 'pf-training-muted'));
      root.append(timeline);
    }
    function renderWaist() {
      const waist = el('section', undefined, 'pf-training-panel'); waist.dataset.trainingArea = 'waist'; waist.append(el('h2', 'Measured waist'), el('p', 'Optional. Enter a measured waist in centimetres for a date.'));
      const wf = el('div', undefined, 'pf-training-dates');
      const dateInput = field(wf, 'Measurement date', 'date', waistDate, value => { waistDate = value; existing.textContent = state.waist[value] === undefined ? 'No saved waist measurement for this date.' : `Saved for this date: ${fmt(state.waist[value])} cm. Saving will replace it.`; }); dateInput.max = ctx.today();
      const valueInput = field(wf, 'Waist in cm', 'number', waistValue, value => { waistValue = value; }); valueInput.min = '0.01'; valueInput.step = 'any'; waist.append(wf);
      const existing = el('p', state.waist[waistDate] === undefined ? 'No saved waist measurement for this date.' : `Saved for this date: ${fmt(state.waist[waistDate])} cm. Saving will replace it.`, 'pf-training-muted'); waist.append(existing);
      addStatus(waist, 'waist');
      const waistActions = el('div', undefined, 'pf-training-actions');
      button(waistActions, 'Save waist measurement', () => {
        const n = Number(waistValue);
        if (!isDate(waistDate) || waistDate > ctx.today() || !waistValue.trim() || !Number.isFinite(n) || n <= 0) { say('Enter a valid date up to today and a positive waist measurement.'); return; }
        const previous = state.waist[waistDate], date = waistDate;
        save({type:'waist', date, value:n}, () => { undo = {date, previous}; waistValue = ''; }, 'Waist measurement saved.');
      }, 'pf-training-primary');
      if (undo) button(waistActions, 'Undo latest waist edit', () => save({type:'undo', ...undo}, () => { undo = null; }, 'Latest waist edit undone.'));
      waist.append(waistActions); root.append(waist);
    }
    renderPeriods();
    renderOverview();
    renderLifts();
    renderTimeline();
    renderWaist();
    if (restoreFocus) {
      focusControl(restoreFocus);
      restoreFocus = '';
    }
  }
  render();
  return () => { active = false; };
}
