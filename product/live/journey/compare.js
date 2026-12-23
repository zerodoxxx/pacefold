const DAY = 86400000;
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
};
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const days = period => (time(period.to) - time(period.from)) / DAY + 1;
const median = values => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const inside = (date, period) => date >= period.from && date <= period.to;
const list = value => Array.isArray(value) ? value : [];
const validNumber = value => Number.isFinite(value) && value >= 0;

export function ending(date) {
  const at = time(date);
  return at === null ? {from:'', to:''} : {from:iso(at - 27 * DAY), to:date};
}

// Conflicting values for a source and day are excluded rather than averaged.
function daily(records, valueKey, source) {
  const map = new Map();
  for (const item of records) {
    if (source !== undefined && item.source !== source) continue;
    const value = item[valueKey];
    if (!validNumber(value)) continue;
    if (!map.has(item.date)) map.set(item.date, value);
    else if (map.get(item.date) !== value) map.set(item.date, null);
  }
  return [...map].filter(([, value]) => value !== null).map(([date, value]) => ({date, value}));
}

export function prepare(history, today) {
  const apple = history?.apple || {}, strong = history?.strong || {};
  const now = time(today);
  let future = 0;
  const usable = (items, dayOf) => list(items).filter(item => {
    if (!item || typeof item !== 'object') return false;
    const date = dayOf(item), at = time(date);
    if (at === null) return false;
    if (now === null || at > now) { future++; return false; }
    return true;
  });
  const rawMass = usable(apple.mass, x => x.date);
  const steps = usable(apple.steps, x => x.date).filter(x => typeof x.source === 'string' && x.source.trim() && validNumber(x.count));
  const sleep = usable(apple.sleep, x => x.date).filter(x => Number.isFinite(x.minutes) && x.minutes > 0);
  const vitals = usable(apple.vitals, x => x.date).filter(x => x.metric === 'restingHR' && x.unit === 'count/min' && typeof x.source === 'string' && x.source.trim() && Number.isFinite(x.value) && x.value > 0);
  const sessions = usable(strong.sessions, x => typeof x.start === 'string' ? x.start.slice(0, 10) : null);
  let unsupported = 0;
  const weights = [];
  for (const x of rawMass) {
    if (!Number.isFinite(x.value) || x.value <= 0) continue;
    const unit = typeof x.unit === 'string' ? x.unit.toLowerCase() : '';
    if (!['kg','lb','lbs'].includes(unit)) { unsupported++; continue; }
    weights.push({date:x.date, kg:unit === 'kg' ? x.value : x.value * 0.45359237});
  }
  weights.sort((a, b) => a.date.localeCompare(b.date));
  const dates = [...weights.map(x => x.date), ...steps.map(x => x.date), ...sleep.map(x => x.date), ...vitals.map(x => x.date), ...sessions.map(x => x.start.slice(0,10))].sort();
  const first = dates[0] ?? null, last = dates.at(-1) ?? null;
  let a = {from:'',to:''}, b = {from:'',to:''};
  if (last) {
    const span = (time(last) - time(first)) / DAY + 1;
    const length = Math.min(28, Math.max(1, Math.floor(span / 2)));
    b = {from:iso(time(last) - (length - 1) * DAY), to:last};
    a = {from:iso(time(b.from) - length * DAY), to:iso(time(b.from) - DAY)};
  }
  const sources = [...new Set(steps.map(x => x.source))].sort((x, y) => {
    const score = source => {
      const entries = daily(steps, 'count', source);
      const ca = entries.filter(p => inside(p.date, a)).length, cb = entries.filter(p => inside(p.date, b)).length;
      return [Math.min(ca, cb), ca + cb];
    };
    const sx = score(x), sy = score(y);
    return sy[0] - sx[0] || sy[1] - sx[1] || x.localeCompare(y);
  });
  const milestones = [];
  if (weights.length) {
    const low = weights.reduce((x, y) => y.kg < x.kg ? y : x);
    const high = weights.reduce((x, y) => y.kg > x.kg ? y : x);
    for (const [label, point] of [['First',weights[0]], ['Lowest',low], ['Highest',high], ['Latest',weights.at(-1)]]) {
      const existing = milestones.find(x => x.date === point.date);
      if (existing) existing.label += ' / ' + label;
      else milestones.push({label, date:point.date});
    }
  }
  return {today, first, last, sources, weights, unsupported, future, milestones, defaults:{a,b,source:sources[0] || ''}, steps, sleep, vitals, sessions};
}

function sample(entries, period) {
  const selected = entries.filter(x => inside(x.date, period)).sort((x,y) => x.date.localeCompare(y.date));
  return {value:median(selected.map(x => x.value)), n:selected.length, last:selected.at(-1)?.date ?? null};
}
function weekendSample(entries, period) {
  const selected = entries.filter(x => inside(x.date, period));
  const weekend = selected.filter(x => [0, 6].includes(new Date(time(x.date)).getUTCDay()));
  const weekday = selected.filter(x => ![0, 6].includes(new Date(time(x.date)).getUTCDay()));
  const weekendValue = median(weekend.map(x => x.value)), weekdayValue = median(weekday.map(x => x.value));
  return {value:weekendValue === null || weekdayValue === null ? null : weekendValue - weekdayValue,
    n:selected.length, last:selected.map(x => x.date).sort().at(-1) ?? null,
    weekend:weekend.length, weekday:weekday.length, weekendValue, weekdayValue};
}
function sessionSample(records, period) {
  const selected = records.filter(x => inside(x.start.slice(0,10), period));
  const dates = [...new Set(selected.map(x => x.start.slice(0,10)))].sort();
  return {value:selected.length ? selected.length * 7 / days(period) : null,
    n:dates.length, last:dates.at(-1) ?? null, sessions:selected.length};
}
export function bestSource(data, a, b) {
  return [...data.sources].sort((x, y) => {
    const score = source => {
      const entries = daily(data.steps, 'count', source);
      const ca = entries.filter(p => inside(p.date, a)).length, cb = entries.filter(p => inside(p.date, b)).length;
      return [Math.min(ca, cb), ca + cb];
    };
    const sx = score(x), sy = score(y);
    return sy[0] - sx[0] || sy[1] - sx[1] || x.localeCompare(y);
  })[0] || '';
}

export function compare(data, selection) {
  const a = selection?.a, b = selection?.b, source = selection?.source;
  if (!a || !b || [a,b].some(p => time(p.from) === null || time(p.to) === null || p.from > p.to || p.to > data.today))
    return {error:'Enter valid start and end dates up to today.'};
  if (source && !data.sources.includes(source)) return {error:'Choose an available step source.'};
  const overlap = a.from <= b.to && b.from <= a.to;
  const periods = [a,b];
  const stepDays = daily(data.steps, 'count', source || undefined).filter(x => source);
  const sleepDays = daily(data.sleep, 'minutes');
  const heartSources = [...new Set(data.vitals.map(x => x.source))];
  heartSources.sort((x,y) => {
    const coverage = s => {
      const entries = daily(data.vitals, 'value', s);
      const counts = periods.map(p => entries.filter(e => inside(e.date,p)).length);
      return [Math.min(...counts.map((n,i) => n / days(periods[i]))), counts[0] + counts[1]];
    };
    const sx = coverage(x), sy = coverage(y);
    return sy[0] - sx[0] || sy[1] - sx[1] || x.localeCompare(y);
  });
  const heartSource = heartSources[0] || null;
  const heartDays = heartSource ? daily(data.vitals, 'value', heartSource) : [];
  const spread = period => {
    const base = sample(sleepDays, period);
    const selected = sleepDays.filter(x => inside(x.date, period));
    return {...base, value:selected.length < 2 ? null : median(selected.map(x => Math.abs(x.value - base.value)))};
  };
  const metrics = [
    ['steps', p => sample(stepDays,p), 500],
    ['sessions', p => sessionSample(data.sessions,p), 0.5],
    ['sleep', p => sample(sleepDays,p), 15],
    ['spread', spread, 15],
    ['weekend', p => weekendSample(stepDays,p), 500],
    ['heart', p => sample(heartDays,p), 3]
  ];
  const rows = metrics.map(([id, measure, threshold]) => {
    const left = measure(a), right = measure(b);
    const delta = left.value === null || right.value === null ? null : right.value - left.value;
    let reason = null;
    if (overlap) reason = 'Periods overlap.';
    else if (days(a) < 14 || days(b) < 14) reason = 'Each period needs at least 14 days.';
    else if (delta === null) reason = 'Measurements are missing.';
    else if (id === 'sessions' && (left.n < 3 || right.n < 3)) reason = 'Each period needs three recorded training days.';
    else if (id !== 'sessions' && (left.n < days(a) / 2 || right.n < days(b) / 2)) reason = 'Each period needs records on at least half its days.';
    else if (id === 'weekend' && (left.weekend < 3 || right.weekend < 3 || left.weekday < 5 || right.weekday < 5)) reason = 'Each period needs three weekend days and five weekdays.';
    else if (Math.abs(delta) < threshold) reason = 'Difference is below the display threshold.';
    return {id, a:left, b:right, delta, reason};
  });
  const ranked = rows.filter(x => x.reason === null).map((row, index) => ({row, index,
    coverage:Math.min(row.a.n / days(a), row.b.n / days(b))}))
    .sort((x,y) => y.coverage - x.coverage || x.index - y.index).slice(0,3).map(x => x.row);
  const periodResult = p => ({...p, days:days(p), weights:data.weights.filter(x => inside(x.date,p))});
  return {a:periodResult(a), b:periodResult(b), overlap, heartSource, rows, ranked};
}
