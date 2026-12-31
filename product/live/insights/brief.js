import {formatRange} from '../ui.js';
import {read, totals} from '../nutrition/model.js';
import {shift} from './analysis.js';
import {spread} from './signals.js';
import {readingText} from './pattern-display.js';

// Keep food names and partial logs out of comparisons and Coach summaries.
function completedProtein(ctx, yesterday) {
  const values = new Map();
  try {
    const {days} = read(ctx.get?.('nutrition') || {});
    for (const [date, day] of Object.entries(days)) {
      if (day.complete && date <= yesterday && shift(date,0) === date) values.set(date,totals(day.foods).proteinG);
    }
  } catch { return new Map(); }
  return values;
}

export function briefHistory(ctx,data,record) {
  const protein = completedProtein(ctx,data.yesterday);
  const dates = [data.from,data.to,record.from,record.to,...protein.keys()].filter(Boolean).sort();
  return {protein,from:dates[0] ?? null,to:dates.at(-1) ?? null};
}

const weekly = {
  sleep: ['Sleep', 'Compare your wind-down time on those nights with the week before.'],
  steps: ['Your step count', 'Look for a change in your usual walks or commute on those days.'],
  protein: ['Logged protein', 'Compare the meals you repeated across the two weeks.'],
  exercise: ['Exercise time', 'Check which sessions changed between the two weeks.'],
  restingHR: ['Resting heart rate', 'Check whether your watch routine or workout schedule changed too.']
};
const habits = {
  eveningWalk: ['an evening walk', 'Check your energy the day after an evening walk and again after an evening without one.'],
  morningCaffeine: ['morning caffeine', 'Check whether your morning routine also differed on those days.'],
  lateMeal: ['a late meal', 'Check whether your schedule also ran later on those days.']
};
const number = new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
const amount = (key,value) => key === 'protein' ? (value < .05 ? 'less than 0.1 g' : number.format(value)+' g') : readingText(key,value);

function weekChange(key,row,from,to) {
  const start = shift(to,-13);
  if (!row || !start) return null;
  const gaps = [];
  let first, last;
  for (let day=0;day<7;day++) {
    const date = shift(start,day);
    if (date < from) continue;
    const earlier = row.values.get(date), later = row.values.get(shift(start,day+7));
    if (earlier === undefined || later === undefined) continue;
    first ??= date;
    last = shift(date,7);
    gaps.push(later-earlier);
  }
  const {n,median} = spread(gaps,5);
  if (!median) return null;
  const count = gaps.filter(gap=>Math.sign(gap)===Math.sign(median)).length;
  if (count*3 < n*2) return null;
  const [label,tip] = weekly[key];
  const direction = ['sleep','exercise'].includes(key) ? (median>0?'longer':'shorter') : (median>0?'higher':'lower');
  const change = amount(key,Math.abs(median));
  return {
    key,n,from:first,to:last,source:row.source,tip,
    title:`${label} was ${change} ${direction} than a week earlier.`,
    detail:`That’s the median difference across matching weekdays. ${count} of ${n} pairs followed this pattern.`
  };
}

function comparison(item, filters) {
  const {factor,outcome,first,second,from,to,threshold} = item;
  if (!item.difference) return null;
  const energy = outcome==='energy';
  // Half-minute medians can round to the same displayed duration.
  if (!energy && readingText(outcome,first.value)===readingText(outcome,second.value)) return null;
  let when, other, tip, source;
  if (factor==='steps') {
    const split = number.format(threshold)+' steps';
    when = `after days with at least ${split}`;
    other = 'after days with fewer steps';
    source = [...new Set([filters.source,energy ? 'check-ins' : filters.sleepSource])].join(' and ');
    tip = 'Check whether the busier days also included a workout.';
  } else if (factor==='sleep') {
    const split = threshold%1===0 ? readingText('sleep',threshold) : number.format(threshold)+' minutes';
    when = `on days with at least ${split} of sleep`;
    other = 'on days with less sleep';
    source = 'Check-ins and '+filters.sleepSource;
    tip = 'Check whether the pattern holds on days with a similar schedule.';
  } else {
    if (!Object.hasOwn(habits,factor)) return null;
    const [name,suggestion] = habits[factor];
    when = 'after days with '+name;
    other = 'after days without '+name;
    source = energy ? 'Check-ins' : 'Check-ins and '+(outcome==='sleep' ? filters.sleepSource : filters.source);
    tip = factor==='eveningWalk' && !energy
      ? 'See whether the same pattern holds after your next few evening walks.' : suggestion;
  }
  const measure = outcome==='steps' ? 'step count' : 'sleep';
  const title = energy
    ? `You reported high energy in ${first.high} of ${first.n} check-ins ${when}, versus ${second.high} of ${second.n} ${other}.`
    : `Median ${measure} was ${readingText(outcome,first.value)} ${when}, versus ${readingText(outcome,second.value)} ${other}.`;
  return {key:outcome,factor,from,to,title,source,tip,
    detail:energy ? '' : `The two groups had ${first.n} and ${second.n} next-day readings.`};
}

export function findings(series,protein,discovery,filters,limit) {
  if (!series) return [];
  const changes = Object.keys(weekly).map(key=>weekChange(key,
    key==='protein' ? {source:'Complete Nutrition days',values:protein} : series.rows.get(key),
    filters.from,filters.to)).filter(Boolean).sort((a,b)=>b.n-a.n);
  const comparisons = discovery.comparisons.map(item=>comparison(item,filters)).filter(Boolean);
  // Preserve discovery's coverage order inside each group. A new reading
  // elsewhere in the record must not make an old comparison look recent.
  const cutoff = shift(filters.to,-6);
  const recent = comparisons.filter(item=>item.to>=cutoff);
  const routines = recent.filter(item=>Object.hasOwn(habits,item.factor));
  const sleep = recent.filter(item=>item.factor==='sleep');
  const movement = recent.filter(item=>item.factor==='steps');
  const older = comparisons.filter(item=>item.to<cutoff);
  const [lead,...otherChecks] = [...routines,...sleep];
  const candidates = [...changes,...otherChecks,...movement,...older];
  if (lead) candidates.unshift(lead);
  const chosen = [];
  for (const item of candidates) {
    if (chosen.some(other=>other.key===item.key || (item.factor && other.factor===item.factor))) continue;
    chosen.push(item);
    if (chosen.length===limit) break;
  }
  return chosen;
}

export function renderFindings(items,now) {
  if (!items.length) return null;
  const section = document.createElement('section');
  section.className = 'pf-findings';
  const add = (parent,tag,text) => {
    const node=document.createElement(tag);
    node.textContent=text;
    parent.append(node);
    return node;
  };
  add(section,'h2','What stands out');
  for (const item of items) {
    const row = add(section,'article','');
    add(row,'h3',item.title);
    add(row,'p',[item.detail,item.tip].filter(Boolean).join(' '));
    add(row,'small',formatRange(item.from,item.to,{now})+' · '+item.source);
  }
  if (items.some(item=>item.factor)) add(section,'small','Other routines and recording gaps could explain these differences.');
  return section;
}
