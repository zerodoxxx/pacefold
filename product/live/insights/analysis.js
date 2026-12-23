import {analyze as analyzeTraining} from '../training/analysis.js';
import {predict} from './model.js';
import {journalEvidence, discover} from './discovery.js';

const DAY = 86400000;
const parse = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
};
export function shift(date, days) {
  const time = parse(date);
  if (time === null || !Number.isInteger(days)) return null;
  const next = new Date(time + days * DAY);
  if (!Number.isFinite(next.valueOf())) return null;
  const iso = next.toISOString();
  return /^\d{4}-/.test(iso) && !iso.startsWith('0000') ? iso.slice(0, 10) : null;
}
const median = values => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const array = value => Array.isArray(value) ? value : [];
const validNumber = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const dateOfSession = session => typeof session?.start === 'string' ? session.start.slice(0, 10) : null;

export function prepare(history, today, phoneDays = []) {
  const yesterday = shift(today, -1);
  const rawSteps = array(history?.apple?.steps).filter(x => x && parse(x.date) !== null && typeof x.source === 'string' && x.source.length && validNumber(x.count));
  // Duplicate source-days are ambiguous and are excluded rather than added together.
  const uniqueSteps = new Map();
  for (const step of rawSteps) {
    if (!uniqueSteps.has(step.source)) uniqueSteps.set(step.source, new Map());
    const source = uniqueSteps.get(step.source);
    source.set(step.date, source.has(step.date) ? null : step.count);
  }
  const steps = new Map([...uniqueSteps].map(([source, days]) => [source, new Map([...days].filter(([, count]) => count !== null))]));
  const sleep = array(history?.apple?.sleep).filter(x => x && parse(x.date) !== null && validNumber(x.minutes));
  const sessions = array(history?.strong?.sessions).filter(x => parse(dateOfSession(x)) !== null);
  const eligible = date => yesterday !== null && date <= yesterday;
  const phoneByDate = new Map();
  for (const day of array(phoneDays)) {
    if (!day || parse(day.date) === null || !eligible(day.date)) continue;
    phoneByDate.set(day.date, phoneByDate.has(day.date) ? null : day);
  }
  const phoneSteps = new Map(), phoneSleep = [];
  for (const [date, day] of phoneByDate) {
    if (!day) continue;
    if (Number.isSafeInteger(day.steps) && day.steps >= 0) phoneSteps.set(date, day.steps);
    if (Number.isSafeInteger(day.sleepMinutes) && day.sleepMinutes >= 0 && day.sleepMinutes <= 1440) {
      phoneSleep.push({date, minutes: day.sleepMinutes});
    }
  }
  let phoneStepSource = 'iPhone transfer';
  if (steps.has(phoneStepSource)) phoneStepSource = 'iPhone transfer (HealthKit)';
  let suffix = 2;
  while (steps.has(phoneStepSource)) phoneStepSource = `iPhone transfer (HealthKit ${suffix++})`;
  if (phoneSteps.size) steps.set(phoneStepSource, phoneSteps);
  const sleepBySource = new Map([['Apple XML', sleep], ['iPhone transfer', phoneSleep]]);
  const sleepSources = [...sleepBySource].filter(([, rows]) => rows.some(row => eligible(row.date))).map(([name]) => name);
  const dates = [...steps.values()].flatMap(days => [...days.keys()].filter(eligible))
    .concat(sleep.map(x => x.date).filter(eligible), phoneSleep.map(x => x.date), sessions.map(dateOfSession).filter(eligible)).sort();
  const sources = [...steps].map(([source, days]) => [source, [...days.keys()].filter(eligible).length])
    .filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([source]) => source);
  const exercises = new Map();
  for (const session of sessions.filter(x => eligible(dateOfSession(x)))) for (const set of array(session.sets)) {
    if (!set || typeof set.exercise !== 'string' || !set.exercise || !Number.isInteger(set.reps) || set.reps <= 0 || !validNumber(set.load) || set.load <= 0) continue;
    if (!exercises.has(set.exercise)) exercises.set(set.exercise, new Set());
    exercises.get(set.exercise).add(set.reps);
  }
  return {from: dates[0] ?? null, to: dates.at(-1) ?? null, sources,
    exercises: new Map([...exercises].sort((a,b) => a[0].localeCompare(b[0])).map(([name, reps]) => [name, [...reps].sort((a,b) => a-b)])),
    yesterday, steps, sleep, sleepBySource, sleepSources, phoneStepSource, sessions};
}

export function prepareContext(ctx) {
  const transfer = ctx?.get?.('transfer') || {};
  const data = prepare(ctx?.history, ctx?.today?.(), transfer.days);
  data.training = ctx?.get?.('training') || {};
  data.journal = journalEvidence(ctx?.get?.('today'), ctx?.get?.('quit'), transfer, data.yesterday, shift);
  const dates = [...data.journal.days.keys(), ...data.journal.smoking.keys(), data.from, data.to].filter(Boolean).sort();
  data.from = dates[0] ?? null;
  data.to = dates.at(-1) ?? null;
  return data;
}

export function analyze(data, filters = {}) {
  const {from, to, source, exercise, reps} = filters;
  const start = parse(from), end = parse(to);
  if (start === null || end === null || start > end || !data?.yesterday || to > data.yesterday) return null;
  const within = date => date >= from && date <= to;
  const stepMap = new Map([...(data.steps.get(source) || new Map())].filter(([date]) => within(date)));
  const sleepSource = filters.sleepSource ?? data.sleepSources[0];
  const sleep = (data.sleepBySource.get(sleepSource) || []).filter(x => within(x.date));
  const sessions = data.sessions.filter(x => within(dateOfSession(x)));
  const trainingDates = new Set(sessions.map(dateOfSession));
  const group = observations => ({n: observations.length, median: median(observations.map(x => x.count)), logged: observations.filter(x => x.logged).length});
  const trained = group([...stepMap].filter(([date]) => trainingDates.has(date)).map(([, count]) => ({count, logged:true})));
  const other = group([...stepMap].filter(([date]) => !trainingDates.has(date)).map(([, count]) => ({count, logged:false})));
  const eligibleRoutine = trained.n >= 3 && other.n >= 3;
  const routineDifference = eligibleRoutine ? trained.median - other.median : null;
  if (!eligibleRoutine) { trained.median = null; other.median = null; }
  const paired = sleep.map(x => ({...x, next:shift(x.date,1)})).filter(x => x.next && within(x.next) && stepMap.has(x.next));
  const sleepMedian = median(paired.map(x => x.minutes));
  const sleepGroup = predicate => group(paired.filter(predicate).map(x => ({count:stepMap.get(x.next), logged:trainingDates.has(x.next)})));
  const lower = sleepGroup(x => x.minutes < sleepMedian), upper = sleepGroup(x => x.minutes >= sleepMedian);
  const eligibleSleep = lower.n >= 3 && upper.n >= 3;
  const sleepDifference = eligibleSleep ? upper.median - lower.median : null;
  if (!eligibleSleep) { lower.median = null; upper.median = null; }
  const days = (end - start) / DAY + 1, length = Math.floor(days / 2);
  const half = (halfFrom, halfTo) => {
    const selected = length ? sessions.filter(s => dateOfSession(s) >= halfFrom && dateOfSession(s) <= halfTo) : [];
    const dates = new Set(selected.map(dateOfSession));
    return {from:halfFrom, to:halfTo, days:length, trainingDays:dates.size, sessions:selected.length,
      perWeek:null, liftDays:0, median:null};
  };
  const early = half(from, length ? shift(from,length-1) : null), late = half(length ? shift(to,1-length) : null, to);
  if (length >= 7 && early.sessions && late.sessions) { early.perWeek = early.trainingDays * 7 / length; late.perWeek = late.trainingDays * 7 / length; }
  let retention = null, lift = null;
  if (length && exercise && Number.isInteger(reps) && reps > 0) {
    try {
      const ctx = {today:()=>data.yesterday, history:{strong:{sessions:data.sessions}},
        get:key=>key === 'training' ? (data.training || {}) : {}};
      const comparison = analyzeTraining(ctx, [{from:early.from,to:early.to},{from:late.from,to:late.to}], {exercise,reps});
      const item = comparison.lifts.find(x=>x.exercise === exercise && x.reps === reps);
      if (item) {
        lift = item;
        early.liftDays = item.periods[0].days; late.liftDays = item.periods[1].days;
        early.median = item.periods[0].median; late.median = item.periods[1].median;
        if (item.delta !== null && early.median > 0) retention = late.median / early.median;
      }
    } catch { /* Invalid saved preferences cannot establish a load comparison. */ }
  }
  const sets = sessions.reduce((sum, session) => sum + array(session.sets).filter(set=>set && typeof set === 'object').length, 0);
  return {days, stepDays:stepMap.size, medianSteps:median([...stepMap.values()]), sleepDays:new Set(sleep.map(x => x.date)).size,
    medianSleepMinutes:median(sleep.map(x => x.minutes)),
    trainingDays:trainingDates.size, sessions:sessions.length, sets, lift, routine:{trained,other,difference:routineDifference},
    sleep:{medianMinutes:sleepMedian,lower,upper,difference:sleepDifference}, early,late,retention,model:predict(stepMap),
    discovery:discover(data, filters, shift)};
}

export function compareExperiment(data, source, {from,to,habit} = {}, sleepSource = data.sleepSources[0]) {
  const start = parse(from), end = parse(to);
  if (start === null || end === null || start > end) return null;
  const days = (end - start) / DAY + 1, beforeFrom = shift(from, -days), beforeTo = shift(from,-1);
  if (!beforeFrom || !beforeTo) return null;
  const all = data.steps.get(source) || new Map();
  const window = (first,last) => {
    const values = [...all].filter(([date]) => date >= first && date <= last && date <= data.yesterday)
      .map(([, count]) => count);
    return {from:first,to:last,days,n:values.length,median:median(values)};
  };
  const before = window(beforeFrom,beforeTo), during = window(from,to);
  const difference = before.n >= 3 && during.n >= 3 ? during.median - before.median : null;
  if (difference === null) { before.median = null; during.median = null; }
  const result = {before,during,difference};
  if (habit === 'bedtime') {
    const rows = data.sleepBySource.get(sleepSource) || [];
    const distinct = new Map();
    for (const row of rows) distinct.set(row.date, distinct.has(row.date) ? null : row.minutes);
    const sleepWindow = (first,last) => {
      const values = [...distinct].filter(([date,value]) => date >= first && date <= last && date <= data.yesterday && value !== null && value <= 1440).map(([,value])=>value);
      return {n:values.length,median:median(values)};
    };
    const earlier = sleepWindow(beforeFrom,beforeTo), later = sleepWindow(from,to);
    const delta = earlier.n >= 3 && later.n >= 3 ? later.median - earlier.median : null;
    if (delta === null) { earlier.median = null; later.median = null; }
    result.sleep = {before:earlier,during:later,difference:delta};
  }
  if (habit === 'training') {
    const count = (first,last) => new Set(data.sessions.map(dateOfSession).filter(date => date >= first && date <= last && date <= data.yesterday)).size;
    result.training = {before:count(beforeFrom,beforeTo),during:count(from,to)};
  }
  return result;
}

export function summarize(ctx) {
  const data = prepareContext(ctx);
  if (!data.from || !data.to) return null;
  const result = analyze(data, {from:data.from,to:data.to,source:data.sources[0]});
  const summary = {from:data.from,to:data.to,calendarDays:result.days,recordedStepDays:result.stepDays,
    recordedSleepDays:result.sleepDays,loggedTrainingDays:result.trainingDays,
    energyDays:result.discovery.energyDays,supportedPatterns:result.discovery.supportedPatterns};
  if (result.medianSteps !== null) summary.medianSteps = result.medianSteps;
  if (result.medianSleepMinutes !== null) summary.medianSleepMinutes = result.medianSleepMinutes;
  if (result.routine.difference !== null) summary.trainingStepDifference = result.routine.difference;
  if (result.sleep.difference !== null) summary.sleepStepDifference = result.sleep.difference;
  if (result.model.useful) { summary.modelTrials = result.model.trials; summary.modelImprovement = result.model.gain; }
  return summary;
}
