const pad = value => String(value).padStart(2, '0');

export const interventions = Object.freeze({walk:'Take a walk', water:'Drink water', change:'Change surroundings', pause:'Take a quiet moment', timer:'Use the timer', other:'Other', none:'None', unsure:'Unsure'});
export const outcomes = Object.freeze({helped:'Helped', unhelpful:'Did not help', unsure:'Unsure'});
const namedAction = value => typeof value === 'string' && Object.hasOwn(interventions, value) && value !== 'none' && value !== 'unsure';


export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function localDay(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function localInput(value) {
  const date = value instanceof Date ? value : new Date(value);
  const day = localDay(date);
  return day ? `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}` : '';
}

export function parseLocal(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match || !validDay(match[1]) || +match[2] > 23 || +match[3] > 59) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || localInput(date) !== value) return null;
  return date.toISOString();
}

function validTimestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || !validDay(match[1]) || +match[2] > 23 || +match[3] > 59 || +match[4] > 59) return false;
  const offset = match[5];
  if (offset !== 'Z' && (+offset.slice(1, 3) > 23 || +offset.slice(4, 6) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

function validEvent(row) {
  return row && typeof row === 'object' && !Array.isArray(row) &&
    typeof row.id === 'string' && row.id.length > 0 && validTimestamp(row.at) &&
    ['craving', 'resisted', 'smoked'].includes(row.kind) &&
    (row.trigger === undefined || typeof row.trigger === 'string') &&
    (row.count === undefined || (Number.isSafeInteger(row.count) && row.count > 0)) &&
    (row.intensity === undefined || (Number.isInteger(row.intensity) && row.intensity >= 1 && row.intensity <= 10));
}

export function readQuit(ctx) {
  const quit = ctx.get('quit') || {};
  const transfer = ctx.get('transfer') || {};
  const today = ctx.today();
  const seen = new Set();
  const events = [];
  let invalid = 0;
  let future = 0;
  for (const [source, local] of [[quit.events, true], [transfer.events, false]]) {
    if (source === undefined) continue;
    if (!Array.isArray(source)) { invalid++; continue; }
    for (const [index, row] of source.entries()) {
      if (!validEvent(row)) { invalid++; continue; }
      const day = localDay(row.at);
      if (day > today) { future++; continue; }
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const entry = {...row, count: row.count === undefined ? 1 : row.count, day, local};
      if (local) entry.localIndex = index;
      else { delete entry.intervention; delete entry.outcome; delete entry.localIndex; }
      events.push(entry);
    }
  }
  events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const rawCheckIns = quit.smokeFreeDates;
  if (rawCheckIns !== undefined && !Array.isArray(rawCheckIns)) invalid++;
  const checkIns = [...new Set((Array.isArray(rawCheckIns) ? rawCheckIns : []).filter(day => {
    if (!validDay(day)) { invalid++; return false; }
    return day <= today;
  }))].sort();
  const smokedDays = new Set(events.filter(row => row.kind === 'smoked').map(row => row.day));
  const confirmed = checkIns.filter(day => !smokedDays.has(day));
  const days = new Set([...events.map(row => row.day), ...checkIns]);
  let summary = null;
  if (days.size) {
    summary = {loggedDays: days.size};
    for (const [kind, field] of [['craving', 'todayCravings'], ['resisted', 'todayResisted'], ['smoked', 'todaySmoked']]) {
      const matching = events.filter(row => row.day === today && row.kind === kind);
      if (matching.length) summary[field] = matching.reduce((sum, row) => sum + row.count, 0);
      else if (kind === 'smoked' && confirmed.includes(today)) summary[field] = 0;
    }
    if (smokedDays.size) summary.lastSmokedDate = [...smokedDays].sort().at(-1);
    const attempts = events.filter(row => row.local && namedAction(row.intervention));
    if (attempts.length) {
      summary.interventionAttempts = attempts.length;
      const known = attempts.filter(row => row.outcome === 'helped' || row.outcome === 'unhelpful');
      if (known.length) {
        summary.knownOutcomes = known.length;
        summary.helpedOutcomes = known.filter(row => row.outcome === 'helped').length;
      }
    }
  }
  return {events, checkIns, confirmed, invalid, future, summary};
}

export function summarize(ctx) {
  return readQuit(ctx).summary;
}

export function updateEvent(data, event, fields) {
  const row = Array.isArray(data.events) && data.events[event.localIndex];
  if (!event.local || !Number.isInteger(event.localIndex) || !validEvent(row) || row.id !== event.id || row.at !== event.at) throw Error('Entry is no longer available');
  const updated = {...row};
  for (const name of ['at', 'count', 'trigger', 'intensity', 'intervention', 'outcome']) {
    if (fields[name] === undefined) continue;
    if (fields[name] === '') delete updated[name];
    else updated[name] = fields[name];
  }
  if (!validEvent(updated)) throw Error('Invalid entry');
  data.events[event.localIndex] = updated;
}

const hourLabel = date => `${pad(date.getHours())}:00–${pad(date.getHours())}:59`;
const triggerKey = row => {
  const label = typeof row.trigger === 'string' ? row.trigger.trim() : '';
  return !label ? '' : label.toLowerCase() === 'unsure' ? 'unsure' : label.toLowerCase();
};
const dayNumber = day => Date.parse(`${day}T00:00:00Z`) / 86400000;

export function analyze(events, today) {
  const dates = [...new Set(events.map(row => row.day))].sort();
  const maps = {hours:new Map(), weekdays:new Map(), bands:new Map(), triggers:new Map()};
  const add = (map, key, label) => {
    const found = map.get(key);
    if (found) found.count++;
    else map.set(key, {label, count:1});
  };
  const actionMap = new Map();
  let unlabeled = 0, none = 0, unsure = 0, unsupported = 0;
  for (const row of events) {
    const date = new Date(row.at);
    const hour = date.getHours();
    const hourText = hourLabel(date);
    const weekday = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][date.getDay()];
    const band = hour < 6 ? 'Night · midnight–6 am' : hour < 12 ? 'Morning · 6 am–noon' : hour < 18 ? 'Afternoon · noon–6 pm' : 'Evening · 6 pm–midnight';
    const key = triggerKey(row);
    const label = key === '' ? 'Not specified' : key === 'unsure' ? 'Unsure' : row.trigger.trim();
    add(maps.hours, hourText, hourText); add(maps.weekdays, weekday, weekday);
    add(maps.bands, band, band); add(maps.triggers, key, label);
    if (!row.local) continue;
    const code = row.intervention;
    if (code === undefined || code === null || code === '') { unlabeled++; continue; }
    if (code === 'none') { none++; continue; }
    if (code === 'unsure') { unsure++; continue; }
    if (!namedAction(code)) { unsupported++; continue; }
    if (!actionMap.has(code)) actionMap.set(code, {code, attempts:0, known:0, helped:0, unsure:0, missing:0});
    const item = actionMap.get(code); item.attempts++;
    if (row.outcome === 'helped' || row.outcome === 'unhelpful') { item.known++; if (row.outcome === 'helped') item.helped++; }
    else if (row.outcome === 'unsure') item.unsure++;
    else item.missing++;
  }
  const groups = map => [...map.values()].sort((a,b) => b.count - a.count || a.label.localeCompare(b.label));
  let plan = null;
  if (events.length) {
    const latest = events[0], key = triggerKey(latest);
    const match = key && key !== 'unsure' ? events.find(row => row.local && triggerKey(row) === key && namedAction(row.intervention) && row.outcome === 'helped') : null;
    plan = {trigger:key && key !== 'unsure' ? latest.trigger.trim() : null, hour:hourLabel(new Date(latest.at)), code:match?.intervention || 'pause', matched:!!match};
  }
  return {days:dates.length, first:dates[0] || null, last:dates.at(-1) || null,
    sparse:dates.length < 3, stale:!!dates.length && dayNumber(today) - dayNumber(dates.at(-1)) > 30,
    hours:groups(maps.hours), weekdays:groups(maps.weekdays), bands:groups(maps.bands), triggers:groups(maps.triggers),
    actions:[...actionMap.values()].sort((a,b) => b.attempts - a.attempts || a.code.localeCompare(b.code)), plan, unlabeled, none, unsure, unsupported};
}
