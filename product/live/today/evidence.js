import metrics from '../transfer/metrics.json' with {type:'json'};
import {formatDay} from '../ui.js';

const DAY = 86400000;
const array = value => Array.isArray(value) ? value : [];
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}
const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
function median(values) {
  if (!values.length) return null;
  const numbers = [...values].sort((a, b) => a - b), mid = Math.floor(numbers.length / 2);
  return numbers.length % 2 ? numbers[mid] : (numbers[mid - 1] + numbers[mid]) / 2;
}
function measure(rows, today) {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted.at(-1), latestTime = day(latest.date);
  const baseline = sorted.filter(row => day(row.date) < latestTime && day(row.date) >= latestTime - 28 * DAY);
  return {...latest, age: (today - latestTime) / DAY, median: median(baseline.map(row => row.value)), days: new Set(baseline.map(row => row.date)).size};
}
export function readings(ctx) {
  const now = day(ctx.today());
  const apple = ctx.history?.apple || {}, strong = ctx.history?.strong || {};
  const validDate = date => day(date) !== null && day(date) <= now;
  const sleep = array(apple.sleep).filter(x => x && validDate(x.date) && numeric(x.minutes)).map(x => ({date:x.date,value:x.minutes}));
  const steps = array(apple.steps).filter(x => x && validDate(x.date) && numeric(x.count) && typeof x.source === 'string' && x.source.trim()).map(x => ({date:x.date,value:x.count,source:x.source}));
  const sources = new Map();
  for (const row of steps) {
    if (!sources.has(row.source)) sources.set(row.source, []);
    sources.get(row.source).push(row);
  }
  const candidates = [...sources.entries()].map(([name, rows]) => ({name, rows, latest: rows.reduce((a,x) => x.date > a ? x.date : a, ''), days: new Set(rows.map(x => x.date)).size}));
  candidates.sort((a,b) => b.latest.localeCompare(a.latest) || b.days - a.days || a.name.localeCompare(b.name));
  const sessions = array(strong.sessions).filter(x => typeof x?.start === 'string' && validDate(x.start.slice(0,10))).map(x => ({date:x.start.slice(0,10)})).sort((a,b) => b.date.localeCompare(a.date));
  // The export keeps timestamp order within a day, even though it exposes only dates.
  const mass = array(apple.mass)
    .filter(x => x && validDate(x.date) && numeric(x.value) && x.value > 0 && typeof x.unit === 'string' && x.unit.trim())
    .map(x => ({date:x.date,value:x.value,unit:x.unit}))
    .sort((a,b) => a.date.localeCompare(b.date)).reverse();
  let transferred = {};
  try { transferred = ctx.get?.('transfer') || {}; } catch { /* An unavailable transfer is missing data. */ }
  const phone = array(transferred.days).filter(x => x && validDate(x.date) && day(x.date) >= now - 6 * DAY).map(x => ({date:x.date,...Object.fromEntries(Object.keys(metrics).filter(key => numeric(x[key]) && (!metrics[key].positive || x[key] > 0) && (!metrics[key].integer || Number.isSafeInteger(x[key])) && (metrics[key].max == null || x[key] <= metrics[key].max)).map(key => [key,x[key]]))})).filter(x => Object.keys(x).length > 1).sort((a,b) => b.date.localeCompare(a.date));
  const rows = {sleep, steps:candidates[0]?.rows || [], stepSource:candidates[0]?.name};
  return {rows, sleep:measure(sleep,now),steps:measure(candidates[0]?.rows || [],now),sessions, recentSessions:sessions.filter(x => day(x.date) >= now - 6 * DAY),mass,phone};
}
export function summarize(ctx) {
  const r = readings(ctx), summary = {};
  if (r.sleep) { summary.sleepMinutes = r.sleep.value; summary.sleepDate = r.sleep.date; }
  if (r.steps) { summary.steps = r.steps.value; summary.stepsDate = r.steps.date; }
  if (r.recentSessions.length) { summary.workoutsLast7Days = r.recentSessions.length; summary.lastWorkoutDate = r.recentSessions[0].date; }
  if (r.mass[0]?.unit.toLowerCase() === 'kg') { summary.weightKg = r.mass[0].value; summary.weightDate = r.mass[0].date; }
  return Object.keys(summary).length ? summary : null;
}
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function ageLabel(age) { return age === 0 ? 'today' : age === 1 ? '1 day ago' : `${age} days ago`; }
function duration(minutes) { const rounded = Math.round(minutes); return `${Math.floor(rounded / 60)}h ${rounded % 60}m`; }
function reading(container, title, value, date, detail) {
  const row = element('div', undefined, 'reading');
  row.append(element('h3', title), element('strong', value));
  if (date) row.append(element('p', date));
  if (detail) row.append(element('small', detail));
  container.append(row);
}
export function renderEvidence(ctx) {
  const r = readings(ctx), section = element('section', undefined, 'evidence briefing');
  const dayLabel = date => formatDay(date, {now: new Date(`${ctx.today()}T12:00:00`)});
  section.append(element('h2','Latest readings'));
  if (!r.sleep && !r.steps && !r.sessions.length && !r.mass.length && !r.phone.length) {
    section.append(element('p', 'No sleep, step, training or weight readings yet. Open Imported history to check your sources.'));
    return section;
  }
  for (const [name, item, format] of [['Sleep',r.sleep,duration],['Steps',r.steps,value => value.toLocaleString()]]) {
    if (!item) { reading(section,name,'No reading'); continue; }
    const baseline = item.median === null ? 'No earlier readings in the prior 28 days.' :
      `28-day median ${format(item.median)} from ${item.days} of 28 days.`;
    const source = item.source ? `Source ${item.source}. ` : '';
    reading(section,name,format(item.value),`${dayLabel(item.date)} (${ageLabel(item.age)})`,source + baseline);
  }
  const sessions = r.recentSessions;
  reading(section, 'Training', sessions.length ? `${sessions.length} workouts in 7 days` : 'No recent sessions',
    sessions.length ? sessions.map(x => dayLabel(x.date)).join('; ') : r.sessions.length ? `Last session ${dayLabel(r.sessions[0].date)}` : '');
  const weights = r.mass.slice(0,5);
  reading(section,'Weight',weights.length ? `${weights[0].value} ${weights[0].unit}` : 'No reading',
    weights[0] && dayLabel(weights[0].date), weights.slice(1).map(x => `${dayLabel(x.date)}: ${x.value} ${x.unit}`).join('; '));
  const phone = element('div', undefined, 'reading');
  phone.append(element('h3','iPhone'));
  if (!r.phone.length) phone.append(element('p','No iPhone observations in the last 7 days.'));
  else for (const entry of r.phone) {
    const details = element('details', undefined, 'pf-disclosure');
    details.append(element('summary', dayLabel(entry.date)));
    const groups = new Map();
    for (const [field, definition] of Object.entries(metrics)) {
      if (!Object.hasOwn(entry, field)) continue;
      if (!groups.has(definition.group)) groups.set(definition.group, []);
      const value = entry[field].toLocaleString();
      const unit = definition.unit === 'count' ? '' : ` ${definition.unit}`;
      groups.get(definition.group).push(`${definition.label.toLowerCase()} ${value}${unit}`);
    }
    for (const [group, parts] of groups) details.append(element('p', `${group}: ${parts.join(', ')}`));
    phone.append(details);
  }
  if (r.phone.length) phone.append(element('small','iPhone data is shown separately from export data.'));
  const notes = element('details', undefined, 'pf-disclosure method');
  notes.append(element('summary', 'How readings are counted'), element('p',
    'Sleep days end at 18:00 and include merged intervals. Steps use one source. Medians exclude the latest day. Strong sessions count once, regardless of sets. Missing measurements remain unknown.'));
  section.append(phone, notes);
  return section;
}
