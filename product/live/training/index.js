import { analyze, isDate, readTraining, windows } from './analysis.js';
export { summarize } from './analysis.js';

const DAY = 86400000;
const shiftDate = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const sameRanges = (a, b) => a[0].from === b[0].from && a[0].to === b[0].to && a[1].from === b[1].from && a[1].to === b[1].to;

export function comparisonWindows(end, length = 28) {
  if (!isDate(end)) throw Error('Invalid date');
  if (length === 28) return windows(end);
  if (length !== 7) throw Error('Invalid window length');
  return [{ from: shiftDate(end, -13), to: shiftDate(end, -7) }, { from: shiftDate(end, -6), to: end }];
}

export function describeRanges(ranges, today, lastWorkout = null) {
  if (isDate(today)) {
    for (const preset of [28, 7]) {
      if (sameRanges(ranges, comparisonWindows(today, preset))) return { preset, endpoint: 'today', end: today };
    }
  }
  if (lastWorkout && isDate(lastWorkout) && (!isDate(today) || lastWorkout <= today)) {
    for (const preset of [28, 7]) {
      if (sameRanges(ranges, comparisonWindows(lastWorkout, preset))) return { preset, endpoint: 'lastWorkout', end: lastWorkout };
    }
  }
  return { preset: 'custom', endpoint: 'custom', end: ranges[1].to };
}

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const fmt = n => Number.isFinite(n) ? String(Math.round(n * 10) / 10) : '—';
const signed = n => Number.isFinite(n) ? `${n > 0 ? '+' : ''}${fmt(n)}` : 'Unavailable';
const copy = value => structuredClone(value);
const LIFT_PREVIEW_LIMIT = 6;
const LIFT_REASONS = {
  unknown: 'The load unit is missing.',
  mixed: 'Load units conflict in these records.',
  unsupported: 'A load unit is unsupported.',
  reps: 'No matching repetitions were recorded in both periods.',
  sparse: 'Fewer than two matching days were recorded in a period.',
};
const unitText = item => item.unit
  || (item.issue === 'unknown' ? 'unit unconfirmed'
    : item.issue === 'mixed' ? 'mixed units'
    : item.issue === 'unsupported' ? 'unsupported unit'
    : '—');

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
  } else if (edit.type === 'bulkUnits') {
    if (!['kg','lb'].includes(edit.unit) || !Array.isArray(edit.exercises)) throw Error('Invalid unit confirmation');
    const existing = new Set(next.preferences.units.map(item => item.exercise));
    for (const name of new Set(edit.exercises)) {
      if (typeof name !== 'string' || !name.trim()) throw Error('Invalid exercise');
      if (!existing.has(name)) next.preferences.units.push({exercise:name, unit:edit.unit, ranges:copy(edit.ranges)});
    }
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
  const unitDrafts = new Map();
  let restoreFocus = '', statusArea = 'periods', manualOpen = false, compareMoreOpen = false, detailsOpen = false, bulkOpen = false, bulkUnit = '';
  let inspectOpen = false, inspectedOpener = '';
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
      .find(node => node.dataset.trainingControl === name)?.focus({preventScroll:true});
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
    head.append(el('h1', 'Training')); root.append(head);
    function renderPeriods(parent) {
      const today = ctx.today();
      const view = describeRanges(ranges, today, result.lastWorkout);
      const windowPanel = el('section', undefined, 'pf-training-panel'); windowPanel.dataset.trainingArea = 'periods';
      const bar = el('div', undefined, 'pf-training-switch-bar');
      const group = el('div', undefined, 'pf-training-switch');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', 'Comparison length');
      for (const length of [7, 28]) {
        const label = `${length} days`;
        const isActive = view.preset === length;
        const switchBtn = button(group, label, () => {
          const end = view.endpoint === 'lastWorkout' && result.lastWorkout ? result.lastWorkout : today;
          const nextRanges = comparisonWindows(end, length);
          if (!sameRanges(ranges, nextRanges)) { unitDrafts.clear(); bulkUnit = ''; }
          ranges = nextRanges;
          draftRanges = copy(ranges);
          reps = '';
          render();
          say(`Showing ${length}-day windows ending ${end === today ? `today (${end})` : `at last workout (${end})`}.`);
        }, isActive ? 'pf-training-switch-btn is-active' : 'pf-training-switch-btn');
        switchBtn.setAttribute('aria-pressed', String(isActive));
      }
      bar.append(group);
      const formattedEnd = new Date(`${view.end}T12:00:00Z`).toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
      const endpointText = view.preset === 'custom'
        ? `Custom range · ending ${formattedEnd}`
        : view.endpoint === 'lastWorkout'
          ? `Ending at last workout · ${formattedEnd}`
          : `Ending today · ${formattedEnd}`;
      bar.append(el('p', endpointText, view.preset === 'custom' ? 'pf-training-endpoint is-custom' : 'pf-training-endpoint'));
      const shortcuts = el('div', undefined, 'pf-training-shortcuts');
      if (view.endpoint !== 'today') button(shortcuts, 'End today', () => {
        const nextRanges = comparisonWindows(today, view.preset === 7 ? 7 : 28);
        if (!sameRanges(ranges, nextRanges)) { unitDrafts.clear(); bulkUnit = ''; }
        ranges = nextRanges; draftRanges = copy(ranges); reps = ''; render(); say('Showing periods ending today.');
      });
      if (result.lastWorkout) {
        button(shortcuts, 'End at last workout', () => {
          const length = view.preset === 7 ? 7 : 28;
          const nextRanges = comparisonWindows(result.lastWorkout, length);
          if (!sameRanges(ranges, nextRanges)) { unitDrafts.clear(); bulkUnit = ''; }
          ranges = nextRanges;
          draftRanges = copy(ranges);
          reps = '';
          render();
          say(`Showing ${length}-day windows ending at last workout (${result.lastWorkout}).`);
        });
      }
      bar.append(shortcuts);
      windowPanel.append(bar);
      const manual = el('details', undefined, 'pf-training-manual');
      manual.open = manualOpen || view.preset === 'custom';
      manual.addEventListener('toggle', () => { manualOpen = manual.open; });
      manual.append(el('summary', 'Custom dates'));
      const fields = el('div', undefined, 'pf-training-dates');
      draftRanges.forEach((r, i) => ['from','to'].forEach(key => {
        const input = field(fields, `${i ? 'Later' : 'Earlier'} period ${key === 'from' ? 'from' : 'to'}`, 'date', r[key], v => { draftRanges[i][key] = v; }); input.max = today;
      }));
      manual.append(fields);
      const actions = el('div', undefined, 'pf-training-actions');
      button(actions, 'Apply periods', () => {
        const [a,b] = draftRanges;
        if (![a.from,a.to,b.from,b.to].every(isDate) || a.from > a.to || a.to >= b.from || b.from > b.to || b.to > today) { say('Choose valid, ordered, non-overlapping dates up to today. The previous comparison remains shown.'); return; }
        if (!sameRanges(ranges, draftRanges)) { unitDrafts.clear(); bulkUnit = ''; }
        ranges = copy(draftRanges); reps = ''; render(); say('Comparison updated.');
      }, 'pf-training-primary');
      button(actions, 'Reset periods', () => {
        const nextRanges = windows(today);
        if (!sameRanges(ranges, nextRanges)) { unitDrafts.clear(); bulkUnit = ''; }
        ranges = nextRanges;
        draftRanges = copy(ranges);
        reps = '';
        manualOpen = false;
        render();
        say(`Periods reset to 28 days ending today (${today}).`);
      });
      manual.append(actions);
      windowPanel.append(manual);
      addStatus(windowPanel, 'periods');
      parent.append(windowPanel);
    }
    function renderOverview() {
      const overview = el('section', undefined, 'pf-training-panel'); overview.append(el('h2', 'Your comparison'));
      const selected = result.lifts.filter(l => !state.preferences.keyLifts.length || state.preferences.keyLifts.includes(l.exercise));
      const comparable = selected.filter(l => l.delta !== null);
      overview.append(el('p', `${state.preferences.keyLifts.length ? 'Key lifts' : 'All lifts'} · ${comparable.length} comparable of ${selected.length} · ${comparable.filter(l => l.delta > 0).length} higher, ${comparable.filter(l => l.delta < 0).length} lower, ${comparable.filter(l => l.delta === 0).length} unchanged.`, 'pf-training-summary-line'));
      const outcomes = el('div', undefined, 'pf-training-outcomes');
      const addOutcome = (label, value, detail, isUnavailable) => {
        const item = el('div', undefined, 'pf-training-outcome');
        item.append(
          el('p', label, 'pf-training-outcome-label'),
          el('p', value, isUnavailable ? 'pf-training-outcome-value is-unavailable' : 'pf-training-outcome-value'),
          el('p', detail, 'pf-training-outcome-detail')
        );
        outcomes.append(item);
      };
      const [p0, p1] = result.periods;
      const liftLabel = lift ? `${lift.exercise} · ${lift.reps === null ? 'reps unavailable' : `${lift.reps} reps`}` : 'Selected lift';
      const liftValue = lift && lift.delta !== null ? `${signed(lift.delta)} ${lift.unit}` : 'Unavailable';
      const liftDetail = lift && lift.delta !== null
        ? `${fmt(lift.periods[0].median)} → ${fmt(lift.periods[1].median)} ${lift.unit} · ${lift.periods[0].days}/${p0.days} vs ${lift.periods[1].days}/${p1.days} days`
        : lift ? 'Inspect recorded sets below' : 'No recorded lifts';
      addOutcome(liftLabel, liftValue, liftDetail, !(lift && lift.delta !== null));
      const weightSparse = (p0.weightDays && p0.weightDays < 3) || (p1.weightDays && p1.weightDays < 3) ? ' (sparse)' : '';
      const weightValue = result.weightDeltaKg !== null ? `${signed(result.weightDeltaKg)} kg` : 'Unavailable';
      const weightDetail = p0.kg !== null || p1.kg !== null
        ? `${fmt(p0.kg)} → ${fmt(p1.kg)} kg · ${p0.weightDays}/${p0.days} vs ${p1.weightDays}/${p1.days} days${weightSparse}`
        : `${p0.weightDays}/${p0.days} vs ${p1.weightDays}/${p1.days} recorded days`;
      addOutcome('Weight', weightValue, weightDetail, result.weightDeltaKg === null);
      const waistSparse = (p0.waistDays && p0.waistDays < 3) || (p1.waistDays && p1.waistDays < 3) ? ' (sparse)' : '';
      const waistValue = result.waistDeltaCm !== null ? `${signed(result.waistDeltaCm)} cm` : 'Unavailable';
      const waistDetail = p0.cm !== null || p1.cm !== null
        ? `${fmt(p0.cm)} → ${fmt(p1.cm)} cm · ${p0.waistDays}/${p0.days} vs ${p1.waistDays}/${p1.days} days${waistSparse}`
        : `${p0.waistDays}/${p0.days} vs ${p1.waistDays}/${p1.days} recorded days`;
      addOutcome('Waist', waistValue, waistDetail, result.waistDeltaCm === null);
      if ((!lift || lift.delta === null) && result.weightDeltaKg === null && result.waistDeltaCm === null) {
        overview.append(el('p', 'A change is not available yet. Compare matching lifts with at least two recorded days in each period, and add weight or waist measurements to compare those values.', 'pf-training-empty'));
        const coverage = el('details');
        coverage.append(el('summary', 'View measurement coverage'), outcomes);
        overview.append(coverage);
      } else overview.append(outcomes);
      if (selected.length) {
        const compare = el('div', undefined, 'pf-training-compare');
        compare.setAttribute('role', 'region');
        compare.setAttribute('aria-label', 'Cross-lift comparison');
        const compareHead = el('div', undefined, 'pf-training-compare-head');
        compareHead.append(el('h3', 'Cross-lift comparison'));
        if (comparable.length) {
          const legend = el('div', undefined, 'pf-training-compare-legend');
          const addSwatch = (label, cls) => {
            const item = el('span', undefined, 'pf-training-compare-key');
            const swatch = el('span', undefined, cls);
            swatch.setAttribute('aria-hidden', 'true');
            item.append(swatch, document.createTextNode(label));
            legend.append(item);
          };
          addSwatch('Earlier', 'pf-training-compare-swatch is-earlier');
          addSwatch('Later', 'pf-training-compare-swatch is-later');
          legend.append(el('span', 'Bars start at 0, scaled per lift', 'pf-training-compare-scale'));
          compareHead.append(legend);
        }
        compare.append(compareHead);
        const colHead = el('div', undefined, 'pf-training-compare-cols');
        colHead.setAttribute('aria-hidden', 'true');
        ['Lift', 'Earlier vs later median', 'Matching days', 'Change', ''].forEach(label => colHead.append(el('span', label)));
        compare.append(colHead);
        const buildRow = item => {
          const isInspected = item.exercise === exercise;
          const isComparable = item.delta !== null;
          const row = el('li', undefined, `pf-training-compare-row ${isComparable ? 'is-comparable' : 'is-unavailable'}${isInspected ? ' is-inspected' : ''}`);
          row.dataset.exercise = item.exercise;
          const liftCell = el('div', undefined, 'pf-training-compare-lift');
          const nameLine = el('div', undefined, 'pf-training-compare-name-line');
          nameLine.append(el('strong', item.exercise, 'pf-training-compare-name'));
          if (isInspected) nameLine.append(el('span', 'Selected', 'pf-training-compare-badge'));
          liftCell.append(
            nameLine,
            el('span', `${item.reps === null ? 'reps unavailable' : `${item.reps} reps`} · ${unitText(item)}`, 'pf-training-compare-meta')
          );
          const evidenceCell = el('div', undefined, 'pf-training-compare-evidence');
          const earlier = item.periods[0].median;
          const later = item.periods[1].median;
          const rowMax = isComparable && Number.isFinite(earlier) && Number.isFinite(later) ? Math.max(earlier, later) : 0;
          if (isComparable && rowMax > 0) {
            const bars = el('div', undefined, 'pf-training-compare-bars');
            bars.setAttribute('aria-hidden', 'true');
            const addBar = (value, cls) => {
              const track = el('span', undefined, 'pf-training-compare-track');
              const fill = el('span', undefined, `pf-training-compare-bar ${cls}`);
              fill.style.width = `${Math.min(100, Math.max(0, (value / rowMax) * 100))}%`;
              track.append(fill);
              bars.append(track);
            };
            addBar(earlier, 'is-earlier');
            addBar(later, 'is-later');
            evidenceCell.append(bars, el('p', `Earlier ${fmt(earlier)} → Later ${fmt(later)} ${item.unit}`, 'pf-training-compare-values'));
          } else {
            evidenceCell.append(el('p', LIFT_REASONS[item.issue] || 'More comparable records are needed.', 'pf-training-compare-reason'));
          }
          const daysCell = el('div', undefined, 'pf-training-compare-days');
          daysCell.append(
            el('span', 'Matching days', 'pf-training-compare-cell-label'),
            el('span', `${item.periods[0].days}/${p0.days} vs ${item.periods[1].days}/${p1.days} days`)
          );
          const deltaCell = el('div', undefined, isComparable ? 'pf-training-compare-delta' : 'pf-training-compare-delta is-unavailable');
          deltaCell.append(
            el('span', 'Change', 'pf-training-compare-cell-label'),
            el('span', isComparable ? `${signed(item.delta)} ${item.unit}` : 'Unavailable')
          );
          const actCell = el('div', undefined, 'pf-training-compare-act');
          const inspectBtn = el('button', 'Inspect', 'pf-training-compare-action');
          inspectBtn.type = 'button';
          inspectBtn.dataset.trainingControl = `Inspect ${item.exercise}`;
          inspectBtn.setAttribute('aria-label', `Inspect ${item.exercise}`);
          if (isInspected) inspectBtn.setAttribute('aria-current', 'true');
          inspectBtn.addEventListener('click', () => {
            if (item.exercise !== exercise) {
              exercise = item.exercise;
              reps = '';
            }
            inspectOpen = true;
            inspectedOpener = `Inspect ${item.exercise}`;
            restoreFocus = 'Inspect lift';
            statusArea = 'lifts';
            render();
          });
          actCell.append(inspectBtn);
          row.append(liftCell, evidenceCell, daysCell, deltaCell, actCell);
          return row;
        };
        const primaryList = el('ul', undefined, 'pf-training-compare-list');
        selected.slice(0, LIFT_PREVIEW_LIMIT).forEach(item => primaryList.append(buildRow(item)));
        compare.append(primaryList);
        if (selected.length > LIFT_PREVIEW_LIMIT) {
          const rest = selected.slice(LIFT_PREVIEW_LIMIT);
          const more = el('details', undefined, 'pf-training-compare-more');
          more.open = compareMoreOpen;
          more.addEventListener('toggle', () => { compareMoreOpen = more.open; });
          more.append(el('summary', `Show ${rest.length} more ${rest.length === 1 ? 'lift' : 'lifts'}`));
          const moreList = el('ul', undefined, 'pf-training-compare-list');
          rest.forEach(item => moreList.append(buildRow(item)));
          more.append(moreList);
          compare.append(more);
        }
        overview.append(compare);
      }
      const periods = el('div', undefined, 'pf-training-periods');
      result.periods.forEach((p,i) => {
        const col = el('div', undefined, 'pf-training-period');
        col.append(el('h3', i ? 'Later period' : 'Earlier period'), el('p', `${ranges[i].from} to ${ranges[i].to}`, 'pf-training-date-range'));
        const dl = el('dl', undefined, 'pf-training-metrics');
        const row = (term, desc) => { dl.append(el('dt', term), el('dd', desc)); };
        row('Sessions', `${p.sessions}`);
        row('Training days', `${p.trainingDays} / ${p.days}`);
        row('Weekly rate', p.weekly === null ? 'Unavailable' : `${fmt(p.weekly)} days/wk`);
        row('Weight median', `${p.kg === null ? 'Unavailable' : `${fmt(p.kg)} kg`} (${p.weightDays} / ${p.days} days${p.weightDays && p.weightDays < 3 ? ', sparse' : ''})`);
        row('Waist median', `${p.cm === null ? 'Unavailable' : `${fmt(p.cm)} cm`} (${p.waistDays} / ${p.days} days${p.waistDays && p.waistDays < 3 ? ', sparse' : ''})`);
        col.append(dl);
        periods.append(col);
      });
      overview.append(periods);
      const latest = predicate => result.days.filter(predicate).at(-1)?.date || 'unavailable';
      const liftDates = lift?.periods.flatMap(period => period.sessions.map(session => session.start.slice(0, 10))).sort() || [];
      overview.append(el('p', `Latest in these periods · weight ${latest(day => day.kg !== null)} · waist ${latest(day => day.cm !== null)} · selected lift ${liftDates.at(-1) || 'unavailable'}. Dated observations may be stale.`, 'pf-training-muted'));
      overview.append(el('p', !result.periods.some(p => p.sessions) && result.lastWorkout ? `Next step: use End at last workout to compare around ${result.lastWorkout}.` : !result.lifts.length ? 'Next step: record a workout when it suits you.' : lift?.issue === 'unknown' ? 'Next step: check the original unit for this lift and confirm it if you know it.' : lift?.delta === null ? 'Next step: record another comparable session when it suits you.' : result.weightDeltaKg === null ? 'Next step: add a dated weight measurement when it suits you.' : 'Next step: inspect the recorded sessions for a lift.', 'pf-training-callout'));
      overview.append(el('p', 'Weight and waist describe measurements. They do not establish changes in muscle or fat or their cause.', 'pf-training-muted'));
      root.append(overview);
    }
    function renderLifts() {
      const training = el('section', undefined, 'pf-training-panel'); training.dataset.trainingArea = 'lifts'; training.append(el('h2', 'Recorded lifts'));
      if (!result.lifts.length) training.append(el('p', 'No recorded lifts in the available history. Add a workout to build a comparison.'));
      else {
        const choices = result.lifts.map(l => [l.exercise, l.exercise]);
        select(training, 'Inspect lift', choices, exercise, value => { exercise = value; reps = ''; render(); });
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
          training.append(el('p', lift.delta === null ? `${lift.reps === null ? 'No repetition group selected.' : `Selected group: ${lift.reps} repetitions.`} Direction unavailable. ${LIFT_REASONS[lift.issue] || 'More comparable records are needed.'}` : `At ${lift.reps} repetitions, median session load changed ${signed(lift.delta)} ${lift.unit}.`));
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
          select(training, 'Unit for unlabelled loads in these periods', [['','Choose a unit'],['kg','kg'],['lb','lb']], unitDrafts.get(exercise) || '', value => {
            if (value) unitDrafts.set(exercise, value); else unitDrafts.delete(exercise);
          });
          const unitActions = el('div', undefined, 'pf-training-actions'); unitActions.dataset.trainingArea = 'unit';
          button(unitActions, 'Save unit confirmation', () => {
            const unit = unitDrafts.get(exercise);
            if (!unit) { say('Choose kg or lb before saving.'); return; }
            const confirmedExercise = exercise;
            save({type:'unit', exercise, unit, ranges}, () => { unitDrafts.delete(confirmedExercise); }, 'Unit confirmation saved for the displayed dates.');
          });
          if (savedUnit) button(unitActions, 'Clear unit confirmation', () => {
            const clearedExercise = exercise;
            save({type:'clearUnit', exercise}, () => { unitDrafts.delete(clearedExercise); }, 'Unit confirmation cleared.');
          });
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
    function renderWorkoutOverview() {
      const panel = el('section', undefined, 'pf-training-panel pf-workout-overview');
      const dateText = d => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
      const rangeText = i => `${dateText(ranges[i].from)} – ${dateText(ranges[i].to)}`;
      const [previous, latest] = result.periods;
      const hero = el('div', undefined, 'pf-workout-hero');
      hero.append(el('h2', 'Workout frequency'), el('p', rangeText(1), 'pf-workout-date'));
      hero.append(el('p', latest.sessions ? `${fmt(latest.sessionsPerWeek)} workouts / week` : 'No workouts recorded', 'pf-workout-rate'));
      hero.append(el('p', `${latest.sessions} ${latest.sessions === 1 ? 'workout' : 'workouts'} · ${latest.trainingDays} of ${latest.days} days · ${latest.sets} ${latest.sets === 1 ? 'set' : 'sets'}`, 'pf-workout-count'));
      hero.append(el('p', `Previous (${rangeText(0)}): ${previous.sessions ? `${fmt(previous.sessionsPerWeek)} workouts/week` : 'no workouts recorded'} · ${previous.sessions} ${previous.sessions === 1 ? 'workout' : 'workouts'} · ${previous.trainingDays} of ${previous.days} days`, 'pf-workout-previous'));
      if (latest.days === 28 && latest.sessions) {
        const chart = el('div', undefined, 'pf-workout-calendar'); chart.setAttribute('aria-hidden', 'true');
        chart.append(el('p', 'Recorded workout days'));
        const dots = el('div', undefined, 'pf-workout-dots');
        const trainedDates = new Set(result.days.filter(day => day.period === 1 && day.sessions > 0).map(day => day.date));
        for (let i = 0; i < 28; i++) {
          const date = shiftDate(ranges[1].from, i);
          dots.append(el('span', '', trainedDates.has(date) ? 'is-recorded' : ''));
        }
        chart.append(dots, el('p', 'Filled = recorded · empty = unknown'));
        hero.append(chart);
      }
      panel.append(hero);
      renderPeriods(panel);
      if (!result.periods.some(p => p.sessions)) {
        panel.append(el('p', result.lastWorkout ? 'No workouts in these periods. Try ending at your latest workout.' : 'Import workout history to see frequency and progress.', 'pf-training-muted'));
        if (!result.lastWorkout) { const open = el('button', 'Add workout history'); open.type = 'button'; open.dataset.openHistory = ''; panel.append(open); }
      } else if (result.groups?.length) {
        const groupSection = el('section', undefined, 'pf-workout-movements');
        groupSection.append(el('h3', 'Movement progress'));
        const header = el('div', undefined, 'pf-workout-row pf-workout-labels');
        header.setAttribute('aria-hidden', 'true');
        header.append(el('span', 'Movement'), el('span', 'Load change'), el('span', 'Days / week'), el('span', 'Sets'));
        groupSection.append(header);
        for (const group of result.groups) {
          const row = el('div', undefined, 'pf-workout-row');
          const [before, after] = group.periods;
          const rate = item => item.days ? fmt(item.daysPerWeek) : '—';
          const change = group.changePct == null ? '—' : `${signed(group.changePct)}%`;
          const name = el('strong', group.name);
          const progress = el('span', change, 'pf-workout-change');
          progress.setAttribute('aria-label', group.changePct == null ? `${group.name} load change unavailable` : `${group.name} load change ${change}`);
          const frequency = el('span', `${rate(before)} → ${rate(after)}`, 'pf-workout-frequency');
          frequency.setAttribute('aria-label', `${group.name} days per week, previous ${before.days ? rate(before) : 'unavailable'}, latest ${after.days ? rate(after) : 'unavailable'}`);
          const sets = el('span', after.days ? String(after.sets) : '—', 'pf-workout-sets');
          sets.setAttribute('aria-label', `${group.name} latest period recorded sets ${after.days ? after.sets : 'unavailable'}`);
          row.append(name, progress, frequency, sets); groupSection.append(row);
        }
        groupSection.append(el('p', 'Sets are for the latest period. A dash means there are no comparable loads or recorded group days.', 'pf-workout-caption'));
        const breakdown = el('details', undefined, 'pf-workout-method');
        breakdown.append(el('summary', 'How these compare'), el('p', 'Load change is the equally weighted average percentage change of comparable lifts. Movement groups are approximate; a workout can include more than one group.'));
        for (const group of result.groups) {
          const describe = p => p.days ? `${p.days} recorded ${p.days === 1 ? 'day' : 'days'}, ${fmt(p.setsPerDay)} ${p.setsPerDay === 1 ? 'set' : 'sets'} per day` : 'no recorded group days';
          breakdown.append(el('p', `${group.name}: ${group.comparable} comparable ${group.comparable === 1 ? 'lift' : 'lifts'}${group.exercises.length ? ` (${group.exercises.join(', ')})` : ''}. Previous ${describe(group.periods[0])}. Latest ${describe(group.periods[1])}.`));
        }
        groupSection.append(breakdown); panel.append(groupSection);
      }
      if (result.unitCandidates?.length) {
        const review = el('details', undefined, 'pf-workout-unit-review'); review.dataset.trainingArea = 'bulk'; review.open = bulkOpen;
        review.addEventListener('toggle', () => { bulkOpen = review.open; });
        review.append(el('summary', 'Review missing load units'), el('p', 'Confirm a unit only if it applies to all listed exercises in both displayed periods. Existing confirmations are kept.'), el('p', result.unitCandidates.join(', ')), el('p', `Applies to ${ranges.map(r => `${r.from} to ${r.to}`).join(' and ')} only.`, 'pf-training-muted'));
        select(review, 'Unit for listed exercises', [['','Choose a unit'],['kg','kg'],['lb','lb']], bulkUnit, value => { bulkUnit = value; });
        button(review, 'Confirm listed units', () => {
          if (!bulkUnit) { say('Choose kg or lb before saving.'); return; }
          save({type:'bulkUnits', exercises:result.unitCandidates, unit:bulkUnit, ranges}, () => { bulkUnit = ''; bulkOpen = false; }, 'Units saved for the displayed periods.');
        });
        panel.append(review);
      }
      if (result.unclassified?.length) {
        const other = el('details'); other.append(el('summary', `${result.unclassified.length} unclassified ${result.unclassified.length === 1 ? 'exercise' : 'exercises'}`), el('p', result.unclassified.join(', '))); panel.append(other);
      }
      addStatus(panel, 'bulk');
      panel.append(el('p', 'Missing workout records do not establish inactivity.', 'pf-training-muted'));
      root.append(panel);
    }
    renderWorkoutOverview();
    const details = el('details', undefined, 'pf-training-deep-dive'); details.open = detailsOpen;
    details.addEventListener('toggle', () => { detailsOpen = details.open; });
    details.append(el('summary', 'Explore lifts, weight and measurements'));
    root.append(details);
    // Existing detail sections retain their controls and state inside one disclosure.
    renderOverview(); renderLifts(); renderTimeline(); renderWaist();
    while (details.nextSibling) details.append(details.nextSibling);
    if (inspectOpen) {
      const training = details.querySelector('[data-training-area="lifts"]');
      if (training) {
        const slot = document.createComment('Recorded lifts');
        training.replaceWith(slot);
        const dialog = el('dialog', undefined, 'pf-training-inspect-dialog');
        training.querySelector('h2').id = 'training-inspect-title';
        dialog.setAttribute('aria-labelledby', 'training-inspect-title');
        const close = el('button', 'Close', 'pf-training-inspect-close'); close.type = 'button';
        close.addEventListener('click', () => dialog.close());
        dialog.append(close, training); root.append(dialog);
        dialog.addEventListener('close', () => {
          inspectOpen = false;
          slot.replaceWith(training);
          dialog.remove();
          focusControl(inspectedOpener);
        });
        dialog.showModal();
      }
    }
    if (restoreFocus) {
      focusControl(restoreFocus);
      restoreFocus = '';
    }
  }
  render();
  return () => { active = false; };
}
