import {SIGNALS} from './signals.js';

const amount = new Intl.NumberFormat(undefined, {maximumFractionDigits:1});
const duration = value => {
  const minutes = Math.round(value);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes/60)}h ${String(minutes%60).padStart(2,'0')}m`;
};
export function readingText(key, value, compact = false) {
  if (!Number.isFinite(value)) return 'No data';
  if (key === 'sets') return compact ? amount.format(value) : `${amount.format(value)} ${value===1?'set':'sets'}`;
  const {unit} = SIGNALS[key];
  if (value>0 && value<(unit==='min' ? 1 : .05)) return unit==='min' ? '<1 min' : `<0.1 ${unit}`;
  if (unit === 'min') return duration(value);
  if (key === 'steps' && compact) return amount.format(value);
  return `${amount.format(value)} ${unit}`;
}
export function differenceText(key,value) {
  if (!Number.isFinite(value)) return 'No data';
  const sign = value < 0 ? '−' : value > 0 ? '+' : '';
  const text = magnitude(key,value,true);
  return text.startsWith('<') ? `${value<0?'↓':'↑'} ${text}` : sign + text;
}
function magnitude(key, value, short = false) {
  const {unit} = SIGNALS[key], size = Math.abs(value);
  const precision = unit === 'min' ? 1 : 0.1;
  if (size > 0 && size < precision-1e-10) {
    if (short && unit!=='min' && size>=.01) return `${size.toLocaleString(undefined,{maximumFractionDigits:2})} ${unit}`;
    return `${short ? '<' : 'less than '}${amount.format(precision)} ${unit}`;
  }
  return readingText(key,size);
}
export const setting = {
  training:'a logged workout', sets:'workouts with more sets', evening:'evening workouts',
  steps:'days with more steps', sleep:'longer sleep'
};
export const comparison = {
  training:'Strong workouts vs. days without a log',
  sets:'More vs. fewer sets, at least four apart',
  evening:'Workouts starting at 6 pm or later vs. earlier starts',
  steps:'More vs. fewer steps, at least 3,000 apart',
  sleep:'Longer vs. shorter sleep, at least an hour apart'
};
const nameOf = key => key==='hrvSDNN' ? 'HRV' : key==='steps' ? 'step count' : SIGNALS[key].label.toLowerCase();
const direction = (key,higher) => key==='sleep' ? (higher ? 'longer':'shorter') : (higher ? 'higher':'lower');
export function headline(result) {
  const {outcome,factor,after,reversed,alreadyPresent} = result;
  const name = SIGNALS[outcome].label, what = nameOf(outcome);
  if (after.median === null) return 'A few more matching days are needed.';
  if (reversed) return `The next-day ${what} gap switched direction over time.`;
  if (alreadyPresent) return `Your ${what} was already ${direction(outcome,after.median>0)} the day before ${setting[factor]}.`;
  if (after.median === 0) return `No median difference in ${what} the day after ${setting[factor]}.`;
  const adjective = direction(outcome,after.median>0);
  const difference = magnitude(outcome,after.median);
  if (outcome === 'steps') return `Your step count was ${difference} ${adjective} the day after ${setting[factor]}.`;
  if (outcome === 'sleep') return `Sleep was ${difference} ${adjective} in the window following ${setting[factor]}.`;
  return `${name} was ${difference} ${adjective} the day after ${setting[factor]}.`;
}

export function jointText(result,joint) {
  const phrase = (key,sign) => `${nameOf(key)} was ${sign==='tied' ? 'the same' : direction(key,sign==='higher')}`;
  const {common,n} = joint;
  return `In ${common.n} of ${n} pairs with both readings, ${phrase(result.outcome,common.first)} and ${phrase(joint.key,common.second)}.`;
}

export function checkText(result) {
  const {early,late,reversed,alreadyPresent,before,withPrior,outcome,after} = result;
  const diff = x => differenceText(outcome,x.median);
  if (reversed) return `The median gap went from ${diff(early)} in earlier pairs to ${diff(late)} in later ones.`;
  if (alreadyPresent) return `For the same ${before.n} pairs the median gap was ${diff(before)} the day before and ${diff(withPrior)} the day after.`;
  if (before.median === null) return 'Too few prior readings to check whether a difference was already there.';
  if (after.median === 0 || early.median === 0 || late.median === 0) return `The median gap was ${diff(early)} in earlier pairs and ${diff(late)} in later ones.`;
  return `In ${before.n} pairs with prior readings, the median gap was ${diff(before)} the day before and ${diff(withPrior)} the day after.`;
}

// One mark per pair in chronological order. The centre line is a zero difference.
export function pairedBars(values) {
  const limit = values.reduce((high,value)=>Math.max(high,Math.abs(value)),0) || 1;
  const chart = document.createElementNS('http://www.w3.org/2000/svg','svg');
  chart.setAttribute('viewBox',`0 0 ${values.length*10} 100`);
  chart.setAttribute('preserveAspectRatio','none');
  chart.setAttribute('aria-hidden','true');
  const tracks = {higher:'',lower:'',same:''};
  for (const [i,value] of values.entries()) {
    const dy = value === 0 ? 1 : Math.sign(value)*Math.max(1,Math.abs(value)/limit*44);
    tracks[value>0?'higher':value<0?'lower':'same'] += `M${i*10+2},50v${-dy}h6v${dy}Z`;
  }
  for (const [key,d] of Object.entries(tracks)) {
    const path = document.createElementNS(chart.namespaceURI,'path');
    path.setAttribute('class','pair-'+key);
    path.setAttribute('d',d);
    chart.append(path);
  }
  return chart;
}
