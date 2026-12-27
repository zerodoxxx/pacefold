// Local, completed calendar days only. Each measurement keeps its own set of sources.
import {prepare, shift} from './analysis.js';
import {prepare as vitalSeries} from '../trends/analysis.js';
import {appleWeights, movementGroup} from '../training/analysis.js';
import catalog from '../transfer/metrics.json' with {type:'json'};

export const SIGNALS = {
  sleep: {label:'Sleep', unit:'min', field:'sleepMinutes'},
  restingHR: {label:'Resting heart rate', unit:'bpm', field:'restingHeartRateBpm'},
  hrvSDNN: {label:'HRV (SDNN)', unit:'ms', field:'hrvSDNNMs'},
  steps: {label:'Steps', unit:'steps', field:'steps'},
  respiratoryRate: {label:'Breathing rate', unit:'breaths/min', field:'respiratoryRate'},
  activeEnergy: {label:'Active energy', unit:'kcal', field:'activeEnergyKcal'},
  exercise: {label:'Exercise time', unit:'min', field:'exerciseMinutes'},
  walkingHR: {label:'Walking heart rate', unit:'bpm', field:'walkingHeartRateBpm'},
  distance: {label:'Walk and run', unit:'km', field:'walkingRunningKm'},
  vo2max: {label:'VO₂ max', unit:'mL/kg/min', field:'vo2Max'},
  weight: {label:'Weight', unit:'kg', field:'weightKg'},
  rem: {label:'REM sleep', unit:'min', field:'sleepREMMinutes'},
  deep: {label:'Deep sleep', unit:'min', field:'sleepDeepMinutes'},
  core: {label:'Core sleep', unit:'min', field:'sleepCoreMinutes'},
  awake: {label:'Time awake', unit:'min', field:'sleepAwakeMinutes'}
};
const DAY = 86400000;
export const WINDOW = 28;
export const dayIndex = date => Date.parse(date + 'T00:00:00Z') / DAY;
export const isoDay = index => new Date(index * DAY).toISOString().slice(0,10);
const entries = value => Array.isArray(value) ? value : [];
const validDay = date => typeof date === 'string' && shift(date,0) === date;
const byDate = (a,b) => a < b ? -1 : a > b ? 1 : 0;

function trainingDays(sessions, through) {
  const days = new Map();
  for (const session of sessions) {
    const match = /^(\d{4}-\d{2}-\d{2})(?:[ T]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?)?$/.exec(session.start);
    if (!match || match[1] > through) continue;
    const [,date,hour,minute] = match;
    const day = days.get(date) || {sessions:0, sets:0, first:null, groups:{}};
    day.sessions++;
    const named = entries(session.sets).filter(set => typeof set?.exercise === 'string' && set.exercise.trim());
    for (const set of named) {
      const name = movementGroup(set.exercise) || 'Other';
      day.groups[name] = (day.groups[name] || 0) + 1;
    }
    // A missing set list makes the total unknown. The earliest known start remains usable.
    day.sets = day.sets !== null && named.length ? day.sets + named.length : null;
    if (hour !== undefined) day.first = Math.min(day.first ?? Infinity, Number(hour)*60+Number(minute));
    days.set(date, day);
  }
  return new Map([...days].sort(([a],[b]) => byDate(a,b)));
}

export function signalRecord(ctx, prepared) {
  const history = ctx.history || {};
  const phone = entries(ctx.get?.('transfer')?.days);
  const data = prepared || prepare(history,ctx.today(),phone);
  const {yesterday} = data;
  const sources = new Map();
  let from = null, to = null;
  function add(key, name, observations) {
    if (!name.trim()) return;
    const days = new Map();
    for (const [date,value] of observations) {
      if (date > yesterday || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) continue;
      if (key === 'sleep' && value > 1440) continue;
      if (!days.has(date)) days.set(date,value);
      else if (days.get(date) !== value) days.set(date,null);
    }
    const values = new Map([...days].filter(([,v]) => v !== null).sort(([a],[b]) => byDate(a,b)));
    if (!values.size) return;
    if (!sources.has(key)) sources.set(key,new Map());
    sources.get(key).set(name,values);
    for (const date of values.keys()) {
      if (!from || date < from) from = date;
      if (!to || date > to) to = date;
    }
  }
  if (!yesterday) return {sources,training:new Map(),from,to,yesterday};
  for (const [name,values] of data.steps) add('steps',name,values);
  for (const [name,rows] of data.sleepBySource) add('sleep',name,rows.map(row => [row.date,row.minutes]));
  for (const series of vitalSeries(history)) {
    add(series.metric,series.source,series.points.map(point => [point.date,point.value]));
  }
  add('weight','Apple XML',appleWeights(history,yesterday,validDay));

  const unique = new Map();
  for (const row of phone) {
    if (!validDay(row?.date) || row.date > yesterday) continue;
    unique.set(row.date,unique.has(row.date) ? null : row);
  }
  for (const [key,{field}] of Object.entries(SIGNALS)) {
    if (key === 'steps' || key === 'sleep') continue;
    const spec = catalog[field], observations = [];
    for (const [date,day] of unique) {
      const value = day?.[field];
      if (!Number.isFinite(value) || (spec.positive && value <= 0) || (spec.integer && !Number.isSafeInteger(value)) ||
          (spec.max != null && value > spec.max)) continue;
      observations.push([date,value]);
    }
    let name = 'iPhone transfer', suffix = 1;
    while (sources.get(key)?.has(name)) name = `iPhone transfer (HealthKit ${suffix++})`;
    add(key,name,observations);
  }
  const training = trainingDays(data.sessions,yesterday);
  const lastReading = to;
  for (const date of training.keys()) {
    if (!from || date < from) from = date;
    if (!to || date > to) to = date;
  }
  return {sources,training,from,to,lastReading,yesterday};
}

export function calendarWindows(record) {
  if (!record.lastReading) return [];
  const last = dayIndex(record.lastReading), offsets = new Set();
  for (const sources of record.sources.values()) for (const values of sources.values()) {
    for (const date of values.keys()) offsets.add(Math.floor((last-dayIndex(date))/WINDOW));
  }
  return [...offsets].sort((a,b)=>a-b).map(i=>isoDay(last-i*WINDOW));
}

export function calendarRows(record,end,overrides={}) {
  const dates = Array.from({length:WINDOW},(_,i)=>isoDay(dayIndex(end)-i));
  const rows = [];
  for (const [key,definition] of Object.entries(SIGNALS)) {
    const choices = [];
    for (const [source,values] of record.sources.get(key) || []) {
      const recorded = dates.filter(date=>values.has(date));
      if (recorded.length) choices.push({source,values,last:recorded[0],n:recorded.length});
    }
    if (!choices.length) continue;
    choices.sort((a,b)=>byDate(b.last,a.last) || b.n-a.n || a.source.localeCompare(b.source));
    const selected = choices.find(choice=>choice.source===overrides[key]) || choices[0];
    // Keep this one source's earlier readings available for the trailing reference.
    rows.push({key,...definition,...selected,choices});
  }
  return rows;
}

// A manual source without readings in this window stays empty. It cannot silently fall back.
export function selectSignals(record, {from, to, latest = false, source, sleepSource, sources = {}} = {}) {
  from ??= record.from;
  to ??= record.to;
  if (!validDay(from) || !validDay(to) || from > to || to > record.yesterday) return null;
  const within = date => date >= from && date <= to;
  const rows = new Map();
  for (const [key,definition] of Object.entries(SIGNALS)) {
    const candidates = [];
    for (const [name, readings] of record.sources.get(key) || []) {
      const values = new Map([...readings].filter(([date]) => within(date)));
      if (values.size) candidates.push({key,...definition,source:name,values,last:[...values.keys()].at(-1)});
    }
    const selected = key === 'steps' ? source : key === 'sleep' ? sleepSource : sources[key];
    candidates.sort((a,b) => {
      if (latest && a.last !== b.last) return byDate(b.last,a.last);
      if (!latest && key === 'sleep') return Number(b.source === 'Apple XML') - Number(a.source === 'Apple XML');
      return b.values.size-a.values.size || a.source.localeCompare(b.source);
    });
    const row = selected === undefined ? candidates[0] : candidates.find(row => row.source === selected);
    if (row) rows.set(key,row);
  }
  const training = new Map([...record.training].filter(([date]) => within(date)));
  return {from,to,rows,training};
}

export function spread(values, minimum) {
  const n = values.length;
  if (n < minimum) return {n,median:null,low:null,high:null};
  const sorted = [...values].sort((a,b)=>a-b);
  const percentile = p => {
    const index = p * (n-1), i = Math.floor(index);
    return sorted[i] + (sorted[Math.ceil(index)]-sorted[i]) * (index-i);
  };
  return {n, median:percentile(.5),low:percentile(.25),high:percentile(.75)};
}

export function dayReading(row, date) {
  const earlier = [];
  const end = dayIndex(date);
  for (let d=end-WINDOW; d<end; d++) {
    const value = row.values.get(isoDay(d));
    if (value !== undefined) earlier.push(value);
  }
  const value = row.values.get(date) ?? null;
  const baseline = spread(earlier,7);
  const comparable = value !== null && baseline.median !== null;
  const position = comparable ? {below:0,same:0,above:0} : null;
  if (position) for (const past of earlier) position[past<value?'below':past>value?'above':'same']++;
  return {...baseline, value, position, difference:comparable ? value-baseline.median : null};
}

export function weekdayProfile(series,key) {
  const row = key === 'sets' ? {
    key, label:'Recorded sets', source:'Strong',
    values:new Map([...series.training].filter(([,day])=>day.sets!==null).map(([date,day])=>[date,day.sets]))
  } : series.rows.get(key);
  if (!row?.values.size) return null;
  const weekdays = Array.from({length:7},()=>[]);
  let first, last;
  for (const [date,value] of row.values) {
    const day = new Date(date+'T00:00:00Z').getUTCDay();
    weekdays[(day+6)%7].push(value);
    first ??= date;
    last = {date,value};
  }
  return {key,label:row.label,source:row.source,first,last,days:weekdays.map(values=>spread(values,3)),
    ...spread([...row.values.values()],3)};
}

export function workoutDates(record) {
  const dates = new Set();
  for (const sources of record.sources.values()) for (const values of sources.values()) {
    for (const date of values.keys()) dates.add(date);
  }
  return [...record.training.keys()].filter(date=>{
    const index=dayIndex(date);
    return [-1,0,1,2].some(offset=>dates.has(isoDay(index+offset)));
  });
}

export function workoutWindow(record,date) {
  const workout = record.training.get(date);
  if (!workout) return null;
  const index = dayIndex(date);
  const dates = [-1,0,1,2].map(offset=>{
    const day = isoDay(index+offset);
    return {date:day,complete:dayIndex(record.yesterday)>=index+offset,workout:record.training.get(day)};
  });
  const rows = [];
  for (const [key,definition] of Object.entries(SIGNALS)) {
    const candidates = [];
    for (const [source,values] of record.sources.get(key) || []) {
      const points = dates.map(day=>values.get(day.date) ?? null);
      const count = points.filter(Number.isFinite).length;
      if (!count) continue;
      // Keep all four observations out of the same historical reference.
      const baseline = dayReading({values},dates[0].date);
      candidates.push({key,...definition,source,count,values:points,median:baseline.median,n:baseline.n});
    }
    candidates.sort((a,b)=>b.count-a.count || b.n-a.n || a.source.localeCompare(b.source));
    if (candidates.length) rows.push(candidates[0]);
  }
  return {workout,dates,rows,from:isoDay(index-29),to:isoDay(index-2)};
}
