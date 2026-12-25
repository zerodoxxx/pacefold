import { analyze, isDate, readTraining, windows } from './analysis.js';
import { formatDay, formatRange, initChecklist, toast } from '../ui.js';
import { icon } from '../icons.js';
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
const fmt = n => Number.isFinite(n) ? String(Math.round(n * 10) / 10) : 'no data';
const signed = n => Number.isFinite(n) ? `${n > 0 ? '+' : ''}${fmt(n)}` : 'Unavailable';
const copy = value => structuredClone(value);
const LIFT_PREVIEW_LIMIT = 6;
const TIMELINE_PREVIEW_LIMIT = 7;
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
    : 'no unit');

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
  } else if (edit.type === 'restoreUnit') {
    next.preferences.units.splice(edit.index, 0, copy(edit.entry));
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
  let pendingFinished = Promise.resolve();
  const unitDrafts = new Map();
  let restoreFocus = '', statusArea = 'periods', manualOpen = false, compareMoreOpen = false, keysOpen = false, earlierOpen = false, bulkUnit = '';
  let openRow = '';
  // Problems stay beside their controls. Confirmations use the shared toast.
  const say = message => {
    if (!active) return;
    let shown = false;
    host.querySelectorAll('[data-training-status]').forEach(node => {
      const here = node.dataset.trainingStatus === statusArea;
      node.textContent = here ? message : '';
      shown ||= here;
    });
    if (message && !shown) toast(message);
  };
  const notify = message => { if (active) { say(''); toast(message); } };
  const addStatus = (parent, area) => {
    const node = el('p', '', 'pf-training-message');
    node.dataset.trainingStatus = area;
    node.setAttribute('role', 'status');
    parent.append(node);
  };
  const focusControl = name => {
    [...host.querySelectorAll('[data-training-control]')]
      .find(node => node.dataset.trainingControl === name)?.focus({preventScroll:true});
  };
  const button = (parent, label, fn, variant = 'secondary') => {
    const b = el('button', label, `pf-btn pf-btn--${variant}`);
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
    const wrap = el('label', undefined, 'pf-field');
    wrap.append(el('span', label, 'pf-field__label'));
    const input = el('input'); input.type = type; input.value = value;
    input.addEventListener('input', () => change(input.value)); wrap.append(input); parent.append(wrap); return input;
  };
  const select = (parent, label, choices, value, change) => {
    const wrap = el('label', undefined, 'pf-field pf-training-select'); wrap.append(el('span', label, 'pf-field__label'));
    const input = el('select');
    for (const [v, name] of choices) { const option = el('option', name); option.value = v; input.append(option); }
    input.value = value; input.dataset.trainingControl = label; input.addEventListener('change', () => { restoreFocus = label; change(input.value); }); wrap.append(input); parent.append(wrap); return input;
  };
  const offerUnitUndo = (entry, index, message = 'Unit confirmation removed.') => {
    toast(message, {actionLabel:'Undo', onAction: async () => {
      if (pending) await pendingFinished;
      if (!active) return;
      if (state.preferences.units.some(item => item.exercise === entry.exercise)) {
        offerUnitUndo(entry, index, 'A newer confirmation exists. Undo cannot replace it.');
        return;
      }
      statusArea = 'unit';
      restoreFocus = 'Clear unit confirmation';
      const restored = await save({type:'restoreUnit', entry, index}, null, 'Unit confirmation restored.');
      if (!restored && active) offerUnitUndo(entry, index, 'Could not restore the confirmation. Try Undo again.');
    }});
  };
  async function save(edit, done, message) {
    if (pending) return false;
    pending = true;
    let finishPending;
    pendingFinished = new Promise(resolve => { finishPending = resolve; });
    host.querySelectorAll('button,input,select').forEach(n => {
      n.disabled = true;
      if (n.tagName === 'BUTTON' && n.dataset.trainingControl === restoreFocus) n.setAttribute('aria-busy', 'true');
    });
    say('');
    try {
      const at = state.preferences.units.findIndex(u => u.exercise === edit.exercise);
      const removed = edit.type === 'clearUnit' ? state.preferences.units[at] : null;
      state = await saveTrainingEdit(ctx, state, edit);
      done?.();
      if (edit.type === 'undo') restoreFocus = 'Save waist measurement';
      if (edit.type === 'clearUnit') restoreFocus = 'Save unit confirmation';
      if (!active) return true;
      render();
      if (removed) offerUnitUndo(removed, at);
      else notify(message);
      return true;
    } catch {
      say('Could not save. Your draft is still here. Copy it before reloading if another tab changed the journal.');
      return false;
    }
    finally {
      pending = false;
      if (active) {
        host.querySelectorAll('button,input,select').forEach(n => { n.disabled = false; n.removeAttribute('aria-busy'); });
        if (restoreFocus) { focusControl(restoreFocus); restoreFocus = ''; }
      }
      finishPending();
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
    const selected = result.lifts.filter(l => !state.preferences.keyLifts.length || state.preferences.keyLifts.includes(l.exercise));
    if (openRow !== exercise || !selected.some(l => l.exercise === openRow)) openRow = '';
    const today = ctx.today();
    const dates = range => formatRange(range.from, range.to);
    const bothRanges = () => ranges.map(dates).join(' and ');
    const missing = (text, tag = 'span') => el(tag, text, 'pf-missing');
    host.replaceChildren();
    const root = el('div', undefined, 'pf-training'); host.append(root);
    const head = el('header', undefined, 'pf-page-header');
    head.append(el('h1', 'Training'), el('p', 'Compare recorded training with weight and optional measured waist.')); root.append(head);
    function renderPeriods(parent) {
      const view = describeRanges(ranges, today, result.lastWorkout);
      const windowPanel = el('section', undefined, 'pf-training-panel'); windowPanel.dataset.trainingArea = 'periods';
      const bar = el('div', undefined, 'pf-training-switch-bar');
      const group = el('div', undefined, 'pf-segmented');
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
          notify(`Showing ${length}-day windows ending ${end === today ? 'today' : 'at your last workout'}, ${formatDay(end)}.`);
        });
        switchBtn.className = '';
        switchBtn.setAttribute('aria-pressed', String(isActive));
      }
      bar.append(group);
      const endpointText = view.preset === 'custom'
        ? `Custom range ending ${formatDay(view.end)}`
        : view.endpoint === 'lastWorkout'
          ? `Ending at last workout, ${formatDay(view.end)}`
          : `Ending today, ${formatDay(view.end)}`;
      bar.append(el('p', endpointText, view.preset === 'custom' ? 'pf-training-endpoint is-custom' : 'pf-training-endpoint'));
      const shortcuts = el('div', undefined, 'pf-training-shortcuts');
      if (view.endpoint !== 'today') button(shortcuts, 'End today', () => {
        const nextRanges = comparisonWindows(today, view.preset === 7 ? 7 : 28);
        if (!sameRanges(ranges, nextRanges)) { unitDrafts.clear(); bulkUnit = ''; }
        ranges = nextRanges; draftRanges = copy(ranges); reps = ''; render(); notify('Showing periods ending today.');
      }, 'quiet');
      if (result.lastWorkout) {
        button(shortcuts, 'End at last workout', () => {
          const length = view.preset === 7 ? 7 : 28;
          const nextRanges = comparisonWindows(result.lastWorkout, length);
          if (!sameRanges(ranges, nextRanges)) { unitDrafts.clear(); bulkUnit = ''; }
          ranges = nextRanges;
          draftRanges = copy(ranges);
          reps = '';
          render();
          notify(`Showing ${length}-day windows ending at your last workout, ${formatDay(result.lastWorkout)}.`);
        }, 'quiet');
      }
      bar.append(shortcuts);
      windowPanel.append(bar);
      const manual = el('details', undefined, 'pf-disclosure pf-training-manual');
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
        ranges = copy(draftRanges); reps = ''; render(); notify('Comparison updated.');
      }, 'primary');
      button(actions, 'Reset periods', () => {
        const nextRanges = windows(today);
        if (!sameRanges(ranges, nextRanges)) { unitDrafts.clear(); bulkUnit = ''; }
        ranges = nextRanges;
        draftRanges = copy(ranges);
        reps = '';
        manualOpen = false;
        render();
        notify(`Periods reset to 28 days ending today, ${formatDay(today)}.`);
      }, 'quiet');
      manual.append(actions);
      windowPanel.append(manual);
      addStatus(windowPanel, 'periods');
      parent.append(windowPanel);
    }
    function renderOverview() {
      const overview = el('section', undefined, 'pf-training-panel'); overview.append(el('h2', 'Your comparison'));
      const comparable = selected.filter(l => l.delta !== null);
      const outcomesLine = comparable.length ? ` ${comparable.filter(l => l.delta > 0).length} higher, ${comparable.filter(l => l.delta < 0).length} lower, ${comparable.filter(l => l.delta === 0).length} unchanged.` : '';
      overview.append(el('p', `${state.preferences.keyLifts.length ? 'Key lifts' : 'All lifts'}: ${comparable.length} of ${selected.length} comparable.${outcomesLine}`, 'pf-training-muted'));
      const outcomes = el('div', undefined, 'pf-training-outcomes');
      const addOutcome = (label, value, detail, isUnavailable) => {
        const item = el('div', undefined, 'pf-training-outcome');
        item.append(
          el('p', label, 'pf-training-outcome-label'),
          el('p', value, isUnavailable ? 'pf-training-outcome-value pf-missing' : 'pf-training-outcome-value pf-num'),
          el('p', detail, 'pf-training-outcome-detail')
        );
        outcomes.append(item);
      };
      const [p0, p1] = result.periods;
      const liftLabel = lift ? `${lift.exercise}, ${lift.reps === null ? 'reps unavailable' : `${lift.reps} reps`}` : 'Selected lift';
      const liftValue = lift && lift.delta !== null ? `${signed(lift.delta)} ${lift.unit}` : 'Unavailable';
      const liftNote = lift && lift.delta !== null
        ? `${fmt(lift.periods[0].median)} to ${fmt(lift.periods[1].median)} ${lift.unit}. Matching days: ${lift.periods[0].days} of ${p0.days}, then ${lift.periods[1].days} of ${p1.days}.`
        : lift ? 'See the recorded sets under Recorded lifts.' : 'No recorded lifts';
      addOutcome(liftLabel, liftValue, liftNote, !(lift && lift.delta !== null));
      const measure = (label, delta, unit, medians, counts) => {
        const none = medians.every(value => value === null);
        const sparse = counts.some(count => count && count < 3) ? ' These records are sparse.' : '';
        const coverage = `Recorded days: ${counts[0]} of ${p0.days}, then ${counts[1]} of ${p1.days}.`;
        const value = delta !== null ? `${signed(delta)} ${unit}` : none ? 'No data' : 'Unavailable';
        addOutcome(label, value, none ? coverage : `${fmt(medians[0])} to ${fmt(medians[1])} ${unit}. ${coverage}${sparse}`, delta === null);
      };
      measure('Weight', result.weightDeltaKg, 'kg', [p0.kg, p1.kg], [p0.weightDays, p1.weightDays]);
      measure('Waist', result.waistDeltaCm, 'cm', [p0.cm, p1.cm], [p0.waistDays, p1.waistDays]);
      if ((!lift || lift.delta === null) && result.weightDeltaKg === null && result.waistDeltaCm === null) {
        overview.append(el('p', 'A change is not available yet. Compare matching lifts with at least two recorded days in each period, and add weight or waist measurements to compare those values.', 'pf-training-empty'));
        const coverage = el('details', undefined, 'pf-disclosure');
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
          const isOpen = item.exercise === openRow;
          const isComparable = item.delta !== null;
          const row = el('li', undefined, `pf-training-compare-row ${isComparable ? 'is-comparable' : 'is-unavailable'}${isOpen ? ' is-open' : ''}`);
          row.dataset.exercise = item.exercise;
          const liftCell = el('div', undefined, 'pf-training-compare-lift');
          const nameLine = el('div', undefined, 'pf-training-compare-name-line');
          nameLine.append(el('strong', item.exercise, 'pf-training-compare-name'));
          if (isInspected) nameLine.append(el('span', 'Selected', 'pf-training-compare-badge'));
          liftCell.append(
            nameLine,
            el('span', `${item.reps === null ? 'reps unavailable' : `${item.reps} reps`}, ${unitText(item)}`, 'pf-training-compare-meta')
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
            el('span', `${item.periods[0].days}/${p0.days} vs ${item.periods[1].days}/${p1.days} days`, 'pf-training-compare-count')
          );
          const deltaCell = el('div', undefined, 'pf-training-compare-delta');
          deltaCell.append(
            el('span', 'Change', 'pf-training-compare-cell-label'),
            isComparable ? el('span', `${signed(item.delta)} ${item.unit}`) : missing('Unavailable')
          );
          const actCell = el('div', undefined, 'pf-training-compare-act');
          const inspectBtn = el('button', 'Inspect', 'pf-btn pf-btn--secondary pf-btn--sm pf-training-inspect');
          inspectBtn.type = 'button';
          inspectBtn.append(icon('chevron'));
          const control = `Inspect ${item.exercise}`;
          inspectBtn.dataset.trainingControl = control;
          inspectBtn.setAttribute('aria-label', control);
          inspectBtn.setAttribute('aria-expanded', String(isOpen));
          const toggle = () => {
            openRow = isOpen ? '' : item.exercise;
            if (item.exercise !== exercise) {
              exercise = item.exercise;
              reps = '';
            }
            restoreFocus = control;
            render();
            // Closing the row above can move this one out of view.
            document.activeElement?.scrollIntoView({ block:'nearest' });
          };
          inspectBtn.addEventListener('click', toggle);
          actCell.append(inspectBtn);
          row.append(liftCell, evidenceCell, daysCell, deltaCell, actCell);
          if (isOpen) {
            row.append(liftDetail('h4'));
            row.addEventListener('keydown', event => {
              if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
              event.preventDefault();
              toggle();
            });
          }
          return row;
        };
        const primaryList = el('ul', undefined, 'pf-training-compare-list');
        selected.slice(0, LIFT_PREVIEW_LIMIT).forEach(item => primaryList.append(buildRow(item)));
        compare.append(primaryList);
        if (selected.length > LIFT_PREVIEW_LIMIT) {
          const rest = selected.slice(LIFT_PREVIEW_LIMIT);
          const more = el('details', undefined, 'pf-disclosure pf-training-compare-more');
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
        col.append(el('h3', i ? 'Later period' : 'Earlier period'), el('p', dates(ranges[i]), 'pf-training-date-range'));
        const dl = el('dl', undefined, 'pf-training-metrics');
        const row = (term, desc) => { dl.append(el('dt', term), el('dd', desc)); };
        const coverage = count => `(${count} of ${p.days} days${count && count < 3 ? ', sparse' : ''})`;
        row('Sessions', p.sessions ? `${p.sessions}` : 'None recorded');
        row('Training days', p.trainingDays ? `${p.trainingDays} of ${p.days}` : `None recorded in ${p.days} days`);
        row('Weekly rate', p.weekly === null ? 'Unavailable' : `${fmt(p.weekly)} days a week`);
        row('Weight median', `${p.kg === null ? 'No data' : `${fmt(p.kg)} kg`} ${coverage(p.weightDays)}`);
        row('Waist median', `${p.cm === null ? 'No data' : `${fmt(p.cm)} cm`} ${coverage(p.waistDays)}`);
        col.append(dl);
        periods.append(col);
      });
      overview.append(periods);
      const shown = date => date ? formatDay(date) : 'no data';
      const latest = predicate => shown(result.days.filter(predicate).at(-1)?.date);
      const liftDates = lift?.periods.flatMap(period => period.sessions.map(session => session.start.slice(0, 10))).sort() || [];
      overview.append(el('p', `Latest in these periods: weight ${latest(day => day.kg !== null)}; waist ${latest(day => day.cm !== null)}; selected lift ${shown(liftDates.at(-1))}. Dated observations may be stale.`, 'pf-training-muted'));
      overview.append(el('p', !result.periods.some(p => p.sessions) && result.lastWorkout ? `Next step: use End at last workout to compare around ${formatDay(result.lastWorkout)}.` : !result.lifts.length ? 'Next step: record a workout when it suits you.' : lift?.issue === 'unknown' ? 'Next step: check the original unit for this lift and confirm it if you know it.' : lift?.delta === null ? 'Next step: record another comparable session when it suits you.' : result.weightDeltaKg === null ? 'Next step: add a dated weight measurement when it suits you.' : 'Next step: inspect the recorded sessions for a lift.', 'pf-training-callout'));
      overview.append(el('p', 'Weight and waist describe measurements. They do not establish changes in muscle or fat or their cause.', 'pf-training-muted'));
      root.append(overview);
    }
    // The evidence for the selected lift. It sits in the open comparison row, otherwise under the lift selector.
    function liftDetail(heading) {
      const detail = el('div', undefined, 'pf-training-detail'); detail.dataset.trainingArea = 'lifts';
      if (lift.repOptions.length) select(detail, 'Repetitions', [['', `Most comparable${lift.reps === null ? '' : ` (${lift.reps} repetitions)`}`], ...lift.repOptions.map(n => [String(n), String(n)])], reps, value => { reps = value; render(); });
      detail.append(el('p', lift.delta === null ? `${lift.reps === null ? 'No repetition group selected.' : `Selected group: ${lift.reps} repetitions.`} Direction unavailable. ${LIFT_REASONS[lift.issue] || 'More comparable records are needed.'}` : `At ${lift.reps} repetitions, median session load changed ${signed(lift.delta)} ${lift.unit}.`));
      const method = el('details', undefined, 'pf-explain');
      const methodBody = el('div', undefined, 'pf-explain__body');
      methodBody.append(
        el('p', 'The median of matching sets represents each session. The median of those sessions represents each period. Equal medians alone do not establish a plateau.'),
        el('p', 'Comparison needs at least two distinct matching days in each period. The default repetition group has the most days in the less represented period, then the most combined days, then the lower repetition count.'));
      method.append(el('summary', 'How is this calculated?'), methodBody);
      detail.append(method);
      const sessions = el('div', undefined, 'pf-training-sessions');
      lift.periods.forEach((p,i) => {
        const column = el('div');
        column.append(el(heading, `${i ? 'Later' : 'Earlier'} period`), el('p', `${p.days} matching ${p.days === 1 ? 'day' : 'days'}, median ${p.median === null ? 'unavailable' : `${fmt(p.median)}${lift.unit ? ` ${lift.unit}` : ''}`}`, 'pf-training-muted'));
        if (!p.sessions.length) column.append(el('p', 'No matching sets recorded.'));
        const list = el('ul');
        p.sessions.forEach(s => list.append(el('li', `${formatDay(s.start.slice(0, 10))}: loads ${s.loads.map(fmt).join(', ')}${lift.unit ? ` ${lift.unit}` : ' (unit unconfirmed)'}, session median ${s.median === null ? 'unavailable' : fmt(s.median)}`)));
        column.append(list);
        sessions.append(column);
      });
      detail.append(sessions);
      const savedUnit = state.preferences.units.find(u => u.exercise === exercise);
      detail.append(el(heading, 'Confirm load unit'));
      detail.append(el('p', savedUnit ? `Saved ${savedUnit.unit} for ${savedUnit.ranges.map(dates).join(' and ')}.` : 'Imported loads have no unit. Confirm a consistent unit only if you know it applies to this lift in both displayed periods.', 'pf-training-muted'));
      detail.append(el('p', `Confirmation will cover ${bothRanges()} only.`, 'pf-training-muted'));
      select(detail, 'Unit for unlabelled loads in these periods', [['','Choose a unit'],['kg','kg'],['lb','lb']], unitDrafts.get(exercise) || '', value => {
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
        save({type:'clearUnit', exercise}, () => { unitDrafts.delete(clearedExercise); });
      }, 'danger');
      detail.append(unitActions); addStatus(detail, 'unit');
      return detail;
    }
    function renderLifts() {
      const training = el('section', undefined, 'pf-training-panel'); training.dataset.trainingArea = 'lifts'; training.append(el('h2', 'Recorded lifts'));
      if (!result.lifts.length) training.append(el('p', 'No recorded lifts in the available history. Add a workout to build a comparison.'));
      else {
        const choices = result.lifts.map(l => [l.exercise, l.exercise]);
        select(training, 'Inspect lift', choices, exercise, value => { exercise = value; reps = ''; openRow = ''; render(); });
        const favourites = el('details', undefined, 'pf-disclosure'); favourites.dataset.trainingArea = 'keys';
        favourites.open = keysOpen;
        favourites.addEventListener('toggle', () => { keysOpen = favourites.open; });
        favourites.append(el('summary', 'Choose key lifts'));
        const fav = el('fieldset', undefined, 'pf-checklist'); fav.append(el('legend', 'Key lifts'));
        const options = el('div', undefined, 'pf-checklist__options');
        for (const item of result.lifts) {
          const label = el('label', undefined, 'pf-checklist__option'); const check = el('input'); check.type = 'checkbox'; check.value = item.exercise; check.checked = keyDraft.includes(item.exercise);
          label.append(check, document.createTextNode(item.exercise)); options.append(label);
        }
        fav.append(options);
        fav.addEventListener('change', () => {
          const boxes = [...options.querySelectorAll('input')];
          const unchecked = new Set(boxes.filter(box => !box.checked).map(box => box.value));
          keyDraft = [...new Set([...keyDraft.filter(name => !unchecked.has(name)), ...boxes.filter(box => box.checked).map(box => box.value)])];
        });
        initChecklist(fav);
        favourites.append(fav, el('p', 'Key lifts choose the summary. With none selected, all lifts are included. You can inspect every lift here.', 'pf-training-muted'));
        const actions = el('div', undefined, 'pf-training-actions');
        button(actions, 'Save key lifts', () => save({type:'keys', lifts:keyDraft}, null, 'Key lifts saved.'));
        favourites.append(actions);
        addStatus(favourites, 'keys');
        training.append(favourites);
        if (lift) {
          if (openRow) training.append(el('p', `${openRow} is open in the comparison above.`, 'pf-training-muted'));
          else training.append(el('h3', lift.exercise), liftDetail('h4'));
        }
      }
      root.append(training);
    }
    function renderTimeline() {
      const timeline = el('section', undefined, 'pf-training-panel'); timeline.append(el('h2', 'Shared timeline'));
      if (!result.days.length) timeline.append(el('p', 'No observations in these periods.'));
      const entry = d => {
        const sessions = lift?.periods[d.period].sessions.filter(session => session.start.slice(0, 10) === d.date) || [];
        const item = el('li');
        item.append(
          el('strong', formatDay(d.date)),
          el('span', d.period ? 'Later period' : 'Earlier period', 'pf-training-muted'),
          el('span', d.sessions ? `${d.sessions} ${d.sessions === 1 ? 'session' : 'sessions'}` : 'No workout recorded'),
          el('span', d.kg === null ? 'Weight: no data' : `Weight ${fmt(d.kg)} kg (${d.source})`),
          el('span', d.cm === null ? 'Waist: no data' : `Waist ${fmt(d.cm)} cm`));
        sessions.forEach(session => item.append(el('span', `${lift.exercise}, ${lift.reps} repetitions: loads ${session.loads.map(fmt).join(', ')} ${lift.unit || '(unit unconfirmed)'}, session median ${session.median === null ? 'unavailable' : fmt(session.median)}`, 'pf-training-timeline-lift')));
        return item;
      };
      const newest = [...result.days].reverse();
      const addList = (parent, days) => {
        const list = el('ul', undefined, 'pf-training-timeline');
        list.append(...days.map(entry));
        parent.append(list);
      };
      if (newest.length) addList(timeline, newest.slice(0, TIMELINE_PREVIEW_LIMIT));
      if (newest.length > TIMELINE_PREVIEW_LIMIT) {
        const rest = newest.slice(TIMELINE_PREVIEW_LIMIT);
        const earlier = el('details', undefined, 'pf-disclosure');
        earlier.open = earlierOpen;
        earlier.addEventListener('toggle', () => { earlierOpen = earlier.open; });
        earlier.append(el('summary', `Show ${rest.length} earlier ${rest.length === 1 ? 'date' : 'dates'}`));
        addList(earlier, rest);
        timeline.append(earlier);
      }
      if (result.gaps.length) {
        timeline.append(el('h3', 'Gaps and returns in recorded workouts'));
        for (const g of result.gaps) timeline.append(el('p', `No workouts are recorded for ${g.days} days, ${formatRange(shiftDate(g.before, 1), shiftDate(g.after, -1))}, between ${formatDay(g.before)} and ${formatDay(g.after)}. The return is ${formatDay(g.after)}. This gap does not establish inactivity.`));
      }
      result.warnings.forEach(w => timeline.append(el('p', w, 'pf-training-muted')));
      timeline.append(el('p', 'Nutrition weight takes priority on the same date. Apple weights use the median of distinct values when the daily spread is no more than 2 kg.', 'pf-training-muted'));
      root.append(timeline);
    }
    function renderWaist() {
      const waist = el('section', undefined, 'pf-training-panel'); waist.dataset.trainingArea = 'waist'; waist.append(el('h2', 'Measured waist'), el('p', 'Optional. Enter a measured waist in centimetres for a date.'));
      const wf = el('div', undefined, 'pf-training-dates');
      const savedText = date => state.waist[date] === undefined ? 'No saved waist measurement for this date.' : `Saved for this date: ${fmt(state.waist[date])} cm. Saving will replace it.`;
      const dateInput = field(wf, 'Measurement date', 'date', waistDate, value => { waistDate = value; existing.textContent = savedText(value); }); dateInput.max = today;
      const valueInput = field(wf, 'Waist in cm', 'number', waistValue, value => { waistValue = value; }); valueInput.min = '0.01'; valueInput.step = 'any'; waist.append(wf);
      const existing = el('p', savedText(waistDate), 'pf-training-muted'); waist.append(existing);
      addStatus(waist, 'waist');
      const waistActions = el('div', undefined, 'pf-training-actions');
      button(waistActions, 'Save waist measurement', () => {
        const n = Number(waistValue);
        if (!isDate(waistDate) || waistDate > ctx.today() || !waistValue.trim() || !Number.isFinite(n) || n <= 0) { say('Enter a valid date up to today and a positive waist measurement.'); return; }
        const previous = state.waist[waistDate], date = waistDate;
        save({type:'waist', date, value:n}, () => { undo = {date, previous}; waistValue = ''; }, 'Waist measurement saved.');
      }, 'primary');
      if (undo) button(waistActions, 'Undo latest waist edit', () => save({type:'undo', ...undo}, () => { undo = null; }, 'Latest waist edit undone.'), 'quiet');
      waist.append(waistActions); root.append(waist);
    }
    function renderWorkoutOverview() {
      const panel = el('section', undefined, 'pf-training-panel pf-workout-overview');
      const [previous, latest] = result.periods;
      const counted = p => `${p.sessions} ${p.sessions === 1 ? 'workout' : 'workouts'} on ${p.trainingDays} of ${p.days} days`;
      const hero = el('div', undefined, 'pf-workout-hero');
      hero.append(el('h2', 'Workout frequency'), el('p', dates(ranges[1]), 'pf-workout-date'));
      hero.append(latest.sessions ? el('p', `${fmt(latest.sessionsPerWeek)} workouts / week`, 'pf-workout-rate pf-num') : missing('No workouts recorded', 'p'));
      if (latest.sessions) hero.append(el('p', `${counted(latest)}, ${latest.sets} ${latest.sets === 1 ? 'set' : 'sets'}`, 'pf-workout-count'));
      hero.append(el('p', `Previous, ${dates(ranges[0])}: ${previous.sessions ? `${fmt(previous.sessionsPerWeek)} workouts a week, ${counted(previous)}` : 'no workouts recorded'}.`, 'pf-workout-previous'));
      if (latest.days === 28 && latest.sessions) {
        const chart = el('div', undefined, 'pf-workout-calendar'); chart.setAttribute('aria-hidden', 'true');
        chart.append(el('p', 'Recorded workout days'));
        const dots = el('div', undefined, 'pf-workout-dots');
        const trainedDates = new Set(result.days.filter(day => day.period === 1 && day.sessions > 0).map(day => day.date));
        for (let i = 0; i < 28; i++) {
          const date = shiftDate(ranges[1].from, i);
          dots.append(el('span', '', trainedDates.has(date) ? 'is-recorded' : ''));
        }
        chart.append(dots, el('p', 'Filled: recorded. Dashed: unknown.'));
        hero.append(chart);
      }
      panel.append(hero);
      renderPeriods(panel);
      if (!result.periods.some(p => p.sessions)) {
        panel.append(el('p', result.lastWorkout ? 'No workouts in these periods. Try ending at your latest workout.' : 'Import workout history to see frequency and progress.', 'pf-training-muted'));
        if (!result.lastWorkout) { const open = el('button', 'Add workout history', 'pf-btn pf-btn--secondary'); open.type = 'button'; open.dataset.openHistory = ''; panel.append(open); }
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
          const rate = item => item.days ? fmt(item.daysPerWeek) : 'No data';
          const change = group.changePct == null ? 'Unavailable' : `${signed(group.changePct)}%`;
          const name = el('strong', group.name);
          const progress = el('span', change, group.changePct == null ? 'pf-workout-change pf-missing' : 'pf-workout-change');
          progress.setAttribute('aria-label', group.changePct == null ? `${group.name} load change unavailable` : `${group.name} load change ${change}`);
          const frequency = el('span', `${rate(before)} → ${rate(after)}`, 'pf-workout-frequency');
          frequency.setAttribute('aria-label', `${group.name} days per week, previous ${before.days ? rate(before) : 'unavailable'}, latest ${after.days ? rate(after) : 'unavailable'}`);
          const sets = el('span', after.days ? String(after.sets) : 'No data', 'pf-workout-sets');
          sets.setAttribute('aria-label', `${group.name} latest period recorded sets ${after.days ? after.sets : 'unavailable'}`);
          row.append(name, progress, frequency, sets); groupSection.append(row);
        }
        groupSection.append(el('p', 'Sets are for the latest period. Unavailable means no loads can be compared. No data means no recorded group days.', 'pf-training-muted'));
        const breakdown = el('details', undefined, 'pf-explain');
        const body = el('div', undefined, 'pf-explain__body');
        body.append(el('p', 'Load change is the equally weighted average percentage change of comparable lifts. Movement groups are approximate; a workout can include more than one group.'));
        breakdown.append(el('summary', 'How these compare'), body);
        for (const group of result.groups) {
          const describe = p => p.days ? `${p.days} recorded ${p.days === 1 ? 'day' : 'days'}, ${fmt(p.setsPerDay)} ${p.setsPerDay === 1 ? 'set' : 'sets'} per day` : 'no recorded group days';
          body.append(el('p', `${group.name}: ${group.comparable} comparable ${group.comparable === 1 ? 'lift' : 'lifts'}${group.exercises.length ? ` (${group.exercises.join(', ')})` : ''}. Previous ${describe(group.periods[0])}. Latest ${describe(group.periods[1])}.`));
        }
        groupSection.append(breakdown); panel.append(groupSection);
      }
      if (result.unitCandidates?.length) {
        const review = el('section', undefined, 'pf-workout-unit-review'); review.dataset.trainingArea = 'bulk';
        review.append(el('h3', 'Missing load units'), el('p', 'Confirm a unit only if it applies to all listed exercises in both displayed periods. Existing confirmations are kept.'), el('p', result.unitCandidates.join(', ')), el('p', `Applies to ${bothRanges()} only.`, 'pf-training-muted'));
        select(review, 'Unit for listed exercises', [['','Choose a unit'],['kg','kg'],['lb','lb']], bulkUnit, value => { bulkUnit = value; });
        const actions = el('div', undefined, 'pf-training-actions');
        button(actions, 'Confirm listed units', () => {
          if (!bulkUnit) { say('Choose kg or lb before saving.'); return; }
          save({type:'bulkUnits', exercises:result.unitCandidates, unit:bulkUnit, ranges}, () => { bulkUnit = ''; }, 'Units saved for the displayed periods.');
        }, 'primary');
        review.append(actions);
        panel.append(review);
      }
      if (result.unclassified?.length) {
        panel.append(el('p', `Unclassified ${result.unclassified.length === 1 ? 'exercise' : 'exercises'}: ${result.unclassified.join(', ')}. Movement groups are approximate.`, 'pf-training-muted'));
      }
      addStatus(panel, 'bulk');
      panel.append(el('p', 'Missing workout records do not establish inactivity.', 'pf-training-muted'));
      root.append(panel);
    }
    renderWorkoutOverview();
    // Kept as one wrapper around the detail sections; nothing here is collapsed.
    const deepDive = el('div', undefined, 'pf-training-deep-dive'); root.append(deepDive);
    renderOverview(); renderLifts(); renderTimeline(); renderWaist();
    while (deepDive.nextSibling) deepDive.append(deepDive.nextSibling);
    if (restoreFocus) {
      focusControl(restoreFocus);
      restoreFocus = '';
    }
  }
  render();
  return () => { active = false; };
}
