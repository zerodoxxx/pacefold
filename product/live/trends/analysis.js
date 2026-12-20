/* Local calendar calculations for source-separated measurements. */
export const METRICS = Object.freeze({
  restingHR: {label: 'Resting heart rate', unit: 'count/min'},
  hrvSDNN: {label: 'Heart rate variability SDNN', unit: 'ms'},
  respiratoryRate: {label: 'Respiratory rate', unit: 'count/min'},
  vo2max: {label: 'VO₂ max', unit: 'mL/kg/min'}
});

const DAY = 86400000;
const validDay = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};

export function shift(date, days) {
  if (!validDay(date) || !Number.isSafeInteger(days)) return null;
  const time = Date.parse(`${date}T00:00:00.000Z`) + days * DAY;
  if (!Number.isFinite(time) || Math.abs(time) > 8640000000000000) return null;
  const result = new Date(time).toISOString();
  return /^\d{4}-/.test(result) && validDay(result.slice(0, 10)) ? result.slice(0, 10) : null;
}

const median = values => {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : ordered[middle - 1] / 2 + ordered[middle] / 2;
};
const array = value => Array.isArray(value) ? value : [];

export function prepare(history) {
  const groups = new Map();
  for (const item of array(history?.apple?.vitals)) {
    if (!item || !Object.hasOwn(METRICS, item.metric) ||
        typeof item.source !== 'string' || !item.source.trim() ||
        item.unit !== METRICS[item.metric].unit || !validDay(item.date) ||
        !Number.isFinite(item.value) || item.value <= 0) continue;
    const key = JSON.stringify([item.metric, item.source]);
    if (!groups.has(key)) groups.set(key, {metric: item.metric, source: item.source, values: new Map()});
    const values = groups.get(key).values;
    if (!values.has(item.date)) values.set(item.date, item.value);
    else if (values.get(item.date) !== item.value) values.set(item.date, null);
  }
  const result = [];
  for (const {metric, source, values} of groups.values()) {
    const points = [...values].filter(([, value]) => value !== null)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([date, value]) => ({date, value}));
    if (points.length) result.push({metric, source, first: points[0].date, last: points.at(-1).date, points});
  }
  const metricOrder = Object.keys(METRICS);
  const lastWeekCount = series => {
    const from = shift(series.last, -6);
    return series.points.filter(point => from === null || point.date >= from).length;
  };
  return result.sort((a, b) => metricOrder.indexOf(a.metric) - metricOrder.indexOf(b.metric) ||
    (a.last < b.last ? 1 : a.last > b.last ? -1 : 0) ||
    lastWeekCount(b) - lastWeekCount(a) || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}

export function analyze(history, series, end, days) {
  if (!validDay(end) || ![7, 14, 28, 90].includes(days) ||
      !series || !Object.hasOwn(METRICS, series.metric) || typeof series.source !== 'string' ||
      !Array.isArray(series.points)) return null;
  const start = shift(end, 1 - 2 * days);
  const currentStart = shift(end, 1 - days);
  const previousEnd = shift(currentStart, -1);
  if (!start || !currentStart || !previousEnd) return null;
  const points = new Map();
  for (const entry of series.points) {
    if (!entry || !validDay(entry.date) || !Number.isFinite(entry.value) || entry.value <= 0) continue;
    if (!points.has(entry.date)) points.set(entry.date, entry.value);
    else if (points.get(entry.date) !== entry.value) points.set(entry.date, null);
  }
  const timeline = Array.from({length: days * 2}, (_, i) => {
    const date = shift(start, i);
    return {date, value: points.get(date) ?? null};
  });
  const group = items => {
    const values = items.map(item => item.value).filter(Number.isFinite);
    return {count: values.length, median: median(values)};
  };
  const first = group(timeline.slice(0, days));
  const second = group(timeline.slice(days));
  const previous = {from: start, to: previousEnd, ...first};
  const current = {from: currentStart, to: end, ...second};
  const delta = first.count >= 3 && second.count >= 3 ? second.median - first.median : null;

  const sleepDays = new Map();
  for (const item of array(history?.apple?.sleep)) {
    if (!item || !validDay(item.date) || !Number.isFinite(item.minutes) || item.minutes <= 0) continue;
    if (!sleepDays.has(item.date)) sleepDays.set(item.date, item.minutes);
    else if (sleepDays.get(item.date) !== item.minutes) sleepDays.set(item.date, null);
  }
  const paired = timeline.filter(item => item.value !== null && sleepDays.get(item.date) != null);
  const threshold = median(paired.map(item => sleepDays.get(item.date)));
  const grouped = (left, right) => {
    const a = group(left), b = group(right);
    if (a.count < 3 || b.count < 3) { a.median = null; b.median = null; }
    return [a, b];
  };
  const [low, high] = grouped(
    paired.filter(item => sleepDays.get(item.date) < threshold),
    paired.filter(item => sleepDays.get(item.date) >= threshold)
  );

  const sessionDays = [...new Set(array(history?.strong?.sessions)
    .map(item => typeof item?.start === 'string' ? item.start.slice(0, 10) : null).filter(validDay))].sort();
  const firstSession = sessionDays[0], lastSession = sessionDays.at(-1);
  const sessionSet = new Set(sessionDays);
  const eligible = firstSession ? timeline.filter(item => item.value !== null && item.date >= firstSession && item.date <= lastSession) : [];
  const [logged, unlogged] = grouped(
    eligible.filter(item => sessionSet.has(item.date)),
    eligible.filter(item => !sessionSet.has(item.date))
  );
  return {current, previous, delta, days: timeline, sleep: {threshold, low, high}, training: {logged, unlogged}};
}

export function summarize(ctx) {
  const all = prepare(ctx?.history);
  if (!all.length) return null;
  const result = {};
  for (const metric of Object.keys(METRICS)) {
    const series = all.find(item => item.metric === metric);
    if (!series) continue;
    const from = shift(series.last, -6);
    const values = series.points.filter(point => from === null || point.date >= from).map(point => point.value);
    result[`${metric}Median`] = median(values);
    result[`${metric}Days`] = values.length;
    result[`${metric}End`] = series.last;
  }
  return result;
}
