// Descriptive comparisons. Matching uses observation dates and the question's inputs,
// never the magnitude or direction of the following reading.
import {dayIndex, isoDay, spread} from './signals.js';

export const MIN_PAIRS = 8;
export const QUESTIONS = {
  training: {label:'Workout days', first:'Strong log', second:'No Strong log'},
  sets: {label:'Set count', first:'More sets', second:'Fewer sets'},
  evening: {label:'Workout time', first:'Evening start', second:'Earlier start'},
  steps: {label:'Daily steps', first:'More steps', second:'Fewer steps'},
  sleep: {label:'Sleep duration', first:'More sleep', second:'Less sleep'}
};
const outcomes = ['restingHR','hrvSDNN','sleep','respiratoryRate','steps'];
const numericDays = values => new Map([...values].map(([date,value]) => [dayIndex(date),value]));
const direction = (first,second,min) => Math.abs(first-second) >= min ? Math.sign(first-second) : 0;

function questions(rows,training,signals) {
  const inputs = new Map();
  if (training.size) {
    const observed = new Set();
    for (const row of signals.values()) {
      for (const date of row.values.keys()) observed.add(dayIndex(date));
    }
    const logs = new Map(), sets = new Map(), evening = new Map();
    for (const [day,workout] of training) {
      if (observed.has(day)) logs.set(day,1);
      if (workout.sets !== null) sets.set(day,workout.sets);
      if (workout.first !== null) evening.set(day,Number(workout.first >= 18*60));
    }
    // A silent stretch beyond or between logs cannot supply a run of comparison days.
    for (const day of observed) {
      if (training.has(day)) continue;
      let before = false, after = false;
      for (let gap=1; gap<=7; gap++) {
        before ||= training.has(day-gap);
        after ||= training.has(day+gap);
      }
      if (before && after) logs.set(day,0);
    }
    inputs.set('training',{values:logs,min:1});
    if (sets.size) inputs.set('sets',{values:sets,min:4});
    if (evening.size) inputs.set('evening',{values:evening,min:1});
  }
  if (rows.has('steps')) inputs.set('steps',{values:rows.get('steps'),min:3000});
  if (rows.has('sleep')) inputs.set('sleep',{values:rows.get('sleep'),min:60});
  return inputs;
}

function match(inputs, readings, sleep, similarSleep) {
  const dates = [...inputs.values.keys()].filter(day => readings.has(day+1)).sort((a,b)=>a-b);
  const eligible = new Set(dates), used = new Set(), pairs = [];
  for (const gap of [7,14,21,28]) for (const day of dates) {
    const other = day + gap;
    if (used.has(day) || used.has(other) || !eligible.has(other)) continue;
    const sign = direction(inputs.values.get(day),inputs.values.get(other),inputs.min);
    if (!sign) continue;
    const [a,b] = sign > 0 ? [day,other] : [other,day];
    const sleepGap = sleep?.has(a-1) && sleep.has(b-1) ? sleep.get(a-1)-sleep.get(b-1) : null;
    if (similarSleep && (sleepGap === null || Math.abs(sleepGap) > 45)) continue;
    used.add(a); used.add(b);
    pairs.push({first:isoDay(a),second:isoDay(b),sleepGap,firstInput:inputs.values.get(a),secondInput:inputs.values.get(b),
      firstValue:readings.get(a+1),secondValue:readings.get(b+1)});
  }
  pairs.sort((a,b) => a.first < b.first ? -1 : a.first > b.first ? 1 : 0);
  return {pairs, eligible:dates.length, observed:inputs.values.size};
}

export function findPatterns(series,{factor,outcome,similarSleep=false} = {}) {
  const items = [];
  const rows = new Map();
  for (const key of outcomes) {
    const row = series?.rows.get(key);
    if (row) rows.set(key,numericDays(row.values));
  }
  for (const [name,inputs] of questions(rows,numericDays(series?.training || []),series?.rows)) {
    const group = [];
    for (const [key,readings] of rows) {
      if (key === name) continue;
      const matched = match(inputs,readings,rows.get('sleep'),similarSleep);
      group.push({factor:name,outcome:key,readings,similarSleep,...matched});
    }
    // Prefer eligible physiological readings, then steps. Rank by coverage, never by gap.
    const priority = item => item.pairs.length < MIN_PAIRS ? 2 : Number(item.outcome==='steps');
    group.sort((a,b) => priority(a)-priority(b) || b.pairs.length-a.pairs.length);
    items.push(...group);
  }
  const lead = items.find(item=>item.pairs.length>=MIN_PAIRS) || null;
  return choosePattern({items,lead},factor,outcome);
}

// Changing the question or the displayed reading does not change any pair memberships.
export function choosePattern({items,lead},factor,outcome) {
  const fallback = items.reduce((best,item)=> !best || item.pairs.length>best.pairs.length ? item : best,null);
  const topic = factor || (lead || fallback)?.factor;
  const options = items.filter(item=>item.factor===topic);
  const current = options.find(item=>item.outcome===outcome) || options[0] || lead || fallback;
  return {items,lead,current};
}

function summary(gaps, minimum = MIN_PAIRS) {
  const stats = spread(gaps,minimum);
  if (stats.median === null) return {...stats,higher:null,lower:null,tied:null};
  const higher = gaps.filter(x => x>0).length, lower = gaps.filter(x => x<0).length;
  return {...stats,higher,lower,tied:gaps.length-higher-lower};
}

export function inspectPattern({current}) {
  if (!current) return null;
  const {pairs,readings} = current;
  const gaps = pairs.map(pair=>pair.firstValue-pair.secondValue);
  const beforeGaps = [], withPriorGaps = [], dayGaps = [], laterGaps = [];
  let from = null, to = null;
  for (const [index,pair] of pairs.entries()) {
    const a = dayIndex(pair.first), b = dayIndex(pair.second);
    const start = a < b ? pair.first : pair.second, end = a < b ? pair.second : pair.first;
    if (!from || start<from) from=start;
    if (!to || end>to) to=end;
    if (readings.has(a-1) && readings.has(b-1)) {
      beforeGaps.push(readings.get(a-1)-readings.get(b-1));
      withPriorGaps.push(gaps[index]);
    }
    if (readings.has(a) && readings.has(b)) dayGaps.push(readings.get(a)-readings.get(b));
    if (readings.has(a+2) && readings.has(b+2)) laterGaps.push(readings.get(a+2)-readings.get(b+2));
  }
  const before = summary(beforeGaps), withPrior = summary(withPriorGaps), after = summary(gaps);
  const alreadyPresent = before.median !== null && before.median !== 0 &&
    Math.sign(before.median) === Math.sign(after.median) && Math.sign(before.median) === Math.sign(withPrior.median) &&
    Math.abs(before.median) >= Math.abs(withPrior.median)/2;
  const half = Math.floor(gaps.length/2);
  const early = summary(gaps.slice(0,half),4), late = summary(gaps.slice(gaps.length-half),4);
  const reversed = early.median !== null && late.median !== null && early.median*late.median<0;
  const swings = [];
  for (const [date,value] of readings) {
    if (readings.has(date-7)) swings.push(Math.abs(value-readings.get(date-7)));
  }
  return {...current, from, to:to && isoDay(dayIndex(to)+1), n:pairs.length, weekly:spread(swings,MIN_PAIRS),
    before,day:summary(dayGaps),after,
    later:summary(laterGaps),withPrior,alreadyPresent,early,late,reversed};
}

// Do not re-match for the second reading. Both signals must refer to these exact dates.
export function jointPattern(result,series) {
  if (!result || result.n<MIN_PAIRS) return null;
  const directions = ['higher','tied','lower'];
  const index = gap=>1-Math.sign(gap);
  for (const key of outcomes) {
    const row = series.rows.get(key);
    if (!row || key===result.outcome || key===result.factor) continue;
    const cells = directions.map(first=>directions.map(second=>({first,second,n:0})));
    let n=0;
    for (const pair of result.pairs) {
      const a = row.values.get(isoDay(dayIndex(pair.first)+1));
      const b = row.values.get(isoDay(dayIndex(pair.second)+1));
      if (a===undefined || b===undefined) continue;
      cells[index(pair.firstValue-pair.secondValue)][index(a-b)].n++;
      n++;
    }
    if (n < MIN_PAIRS) continue;
    const sorted = cells.flat().sort((a,b)=>b.n-a.n);
    return {key,source:row.source,n,cells,common:sorted[0],sharedLead:sorted[0].n===sorted[1].n};
  }
  return null;
}
