import catalog from './metrics.json' with {type:'json'};
import {formatDay} from '../ui.js';

export const METRICS = catalog;
export function formatReading(field, value) {
  const metric = METRICS[field];
  if (!metric) return String(value);
  return `${metric.label} ${Number(value).toLocaleString()}${metric.unit && metric.unit !== 'count' ? ` ${metric.unit}` : ''}`;
}

// A local date and time for copy. Accepts ISO timestamps and Strong's "YYYY-MM-DD HH:MM:SS".
export function formatMoment(value) {
  const date = new Date(typeof value === 'string' ? value.replace(' ', 'T') : value);
  if (Number.isNaN(date.valueOf())) return value;
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
  return `${formatDay(day)}, ${date.toLocaleTimeString(undefined, {hour:'numeric', minute:'2-digit'})}`;
}

export function sessionSummary(sets) {
  return sets.map(set => {
    const reps = set.reps == null ? 'reps not recorded' : `${Number(set.reps).toLocaleString()} reps`;
    const load = set.load == null ? 'load not recorded' : `load ${Number(set.load).toLocaleString()} (unit not recorded)`;
    return `${set.exercise}: ${reps}, ${load}`;
  }).join('; ');
}

const LIMIT = 2 * 1024 * 1024;
const ORIGINAL_FIELDS = ['sleepMinutes', 'steps', 'workouts'];
const EXTRA_FIELDS = ['restingHeartRateBpm', 'hrvSDNNMs', 'activeEnergyKcal', 'weightKg'];
const DAY_FIELDS = Object.keys(METRICS);
const EVENT_FIELDS = ['id', 'at', 'kind', 'trigger', 'intensity', 'count'];
const own = (object, key) => Object.hasOwn(object, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
const finite = (value, positive = false) => typeof value === 'number' && Number.isFinite(value) && (positive ? value > 0 : value >= 0);

function allowed(value, fields) {
  return object(value) && Object.keys(value).every(key => fields.includes(key));
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function validTimestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  return !!match && validDate(match[1]) && +match[2] <= 23 && +match[3] <= 59 && +match[4] <= 59 &&
    (match[5] === 'Z' || (+match[6] <= 23 && +match[7] <= 59)) && Number.isFinite(Date.parse(value));
}

function validSession(session) {
  if (!allowed(session, ['start', 'sets']) || typeof session.start !== 'string' ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(session.start) ||
      !validDate(session.start.slice(0, 10)) || +session.start.slice(11,13) > 23 ||
      +session.start.slice(14,16) > 59 || +session.start.slice(17,19) > 59 ||
      !Array.isArray(session.sets) || !session.sets.length) return false;
  return session.sets.every(set => allowed(set, ['exercise','reps','load']) &&
    own(set, 'exercise') && own(set, 'reps') && own(set, 'load') &&
    typeof set.exercise === 'string' && set.exercise === set.exercise.trim() &&
    set.exercise.length > 0 && new TextEncoder().encode(set.exercise).length <= 200 &&
    !/[\x00-\x1f\x7f-\x9f]/.test(set.exercise) &&
    (set.reps === null || integer(set.reps, 1)) &&
    (set.load === null || (finite(set.load) && set.load <= Number.MAX_SAFE_INTEGER)));
}

function validMetric(field, value) {
  const meta = METRICS[field];
  return !!meta && (meta.integer ? integer(value, meta.positive ? 1 : 0) : finite(value, meta.positive)) &&
    value <= Number.MAX_SAFE_INTEGER && (meta.max === null || meta.max === undefined || value <= meta.max);
}

function validate(data, emptyAllowed) {
  if (!allowed(data, data?.version === 3 ? ['version', 'days', 'events', 'strongSessions'] : ['version', 'days', 'events']) ||
      ![1, 2, 3].includes(data.version) || !Array.isArray(data.days) || !Array.isArray(data.events) ||
      (own(data, 'strongSessions') && !Array.isArray(data.strongSessions))) {
    throw new Error('Expected a supported transfer with days and events arrays.');
  }
  if (!emptyAllowed && data.days.length === 0 && data.events.length === 0 && !data.strongSessions?.length) throw new Error('The file has no days or events.');
  for (let i = 0; i < data.days.length; i++) {
    const day = data.days[i];
    const fields = data.version === 1 ? ORIGINAL_FIELDS : data.version === 2 ? [...ORIGINAL_FIELDS, ...EXTRA_FIELDS] : DAY_FIELDS;
    if (!allowed(day, ['date', ...fields]) || !validDate(day.date) ||
      (own(day, 'sleepMinutes') && !integer(day.sleepMinutes, 0, 1440)) ||
      (own(day, 'steps') && !integer(day.steps, 0)) || (own(day, 'workouts') && !integer(day.workouts, 0)) ||
      (own(day, 'restingHeartRateBpm') && !finite(day.restingHeartRateBpm, true)) ||
      (own(day, 'hrvSDNNMs') && !finite(day.hrvSDNNMs)) ||
      (own(day, 'activeEnergyKcal') && !finite(day.activeEnergyKcal)) ||
      (own(day, 'weightKg') && !finite(day.weightKg, true)) ||
      (data.version === 3 && fields.some(field => own(day, field) && !validMetric(field, day[field])))) {
      throw new Error(`Invalid day at position ${i + 1}. Check its date, fields and values.`);
    }
  }
  for (let i = 0; i < data.events.length; i++) {
    const event = data.events[i];
    if (!allowed(event, EVENT_FIELDS) || typeof event.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(event.id) ||
      !validTimestamp(event.at) || !['craving', 'resisted', 'smoked'].includes(event.kind) ||
      (own(event, 'trigger') && typeof event.trigger !== 'string') ||
      (own(event, 'intensity') && !integer(event.intensity, 1, 10)) || (own(event, 'count') && !integer(event.count, 1))) {
      throw new Error(`Invalid event at position ${i + 1}. Check its ID, timestamp, fields and values.`);
    }
  }
  const sessionStarts = new Set();
  for (const session of data.strongSessions || []) {
    if (!validSession(session) || sessionStarts.has(session.start)) throw new Error('Invalid or duplicate Strong session.');
    sessionStarts.add(session.start);
  }
}

export function mergeStrongHistory(historyStrong, transfer) {
  const history = object(historyStrong) ? historyStrong : {};
  const sessions = new Map();
  for (const session of Array.isArray(history.sessions) ? history.sessions : []) {
    if (typeof session?.start !== 'string') continue;
    if (!sessions.has(session.start)) sessions.set(session.start, []);
    sessions.get(session.start).push(structuredClone(session));
  }
  for (const session of Array.isArray(transfer?.strongSessions) ? transfer.strongSessions : []) {
    const matches = sessions.get(session.start);
    if (!matches || matches.length === 1) sessions.set(session.start, [structuredClone(session)]);
  }
  return {...history, sessions: [...sessions.values()].flat().sort((a,b) => a.start.localeCompare(b.start))};
}

function sameEvent(a, b) {
  return EVENT_FIELDS.every(key => key === 'id' ? a.id.toLowerCase() === b.id.toLowerCase() :
    own(a, key) === own(b, key) && a[key] === b[key]);
}

export async function previewFile(file, stored) {
  if (!file || typeof file.name !== 'string' || !/\.json$/i.test(file.name)) throw new Error('Choose a JSON file.');
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > LIMIT) throw new Error('Choose a nonempty JSON file no larger than 2 MiB.');
  let incoming;
  try {
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength !== file.size || bytes.byteLength > LIMIT) throw new Error();
    incoming = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  } catch {
    throw new Error('Could not read the file as UTF-8 JSON.');
  }
  validate(incoming, false);
  const existing = object(stored) && Object.keys(stored).length === 0 ? {version: 1, days: [], events: []} : stored;
  try { validate(existing, true); } catch { throw new Error('Saved transfer data is invalid. No changes were made.'); }
  const days = new Map(), events = new Map(), sessions = new Map();
  for (const day of existing.days) {
    if (days.has(day.date)) throw new Error('Saved transfer data contains duplicate days. No changes were made.');
    days.set(day.date, {...day});
  }
  for (const event of existing.events) {
    const key = event.id.toLowerCase();
    if (events.has(key)) throw new Error('Saved transfer data contains duplicate events. No changes were made.');
    events.set(key, {...event});
  }
  for (const session of existing.strongSessions || []) sessions.set(session.start, structuredClone(session));
  const seenDays = new Map();
  for (const day of incoming.days) {
    const seen = seenDays.get(day.date) || {};
    for (const field of DAY_FIELDS) {
      if (!own(day, field)) continue;
      if (own(seen, field) && seen[field] !== day[field]) throw new Error(`Conflict on ${day.date} for ${field}. Resolve the file before importing.`);
      seen[field] = day[field];
    }
    seenDays.set(day.date, seen);
  }
  const addedDates = new Set(), updatedDates = new Set(), changesByDate = new Map();
  let addedEvents = 0, addedSessions = 0, duplicates = 0;
  for (const day of incoming.days) {
    const previous = days.get(day.date);
    if (!previous) { days.set(day.date, {...day}); addedDates.add(day.date); continue; }
    let changed = false, differs = false;
    for (const field of DAY_FIELDS) {
      if (!own(day, field)) continue;
      if (own(previous, field) && previous[field] !== day[field]) {
        if (!changesByDate.has(day.date)) changesByDate.set(day.date, new Map());
        changesByDate.get(day.date).set(field, {date: day.date, field, saved: previous[field], phone: day[field]});
        differs = true;
      }
      if (!own(previous, field)) { previous[field] = day[field]; changed = true; }
    }
    if (changed && !addedDates.has(day.date)) updatedDates.add(day.date);
    if (!changed && !differs) duplicates++;
  }
  for (const event of incoming.events) {
    const key = event.id.toLowerCase(), previous = events.get(key);
    if (!previous) { events.set(key, {...event}); addedEvents++; continue; }
    if (!sameEvent(previous, event)) throw new Error(`Conflict for event ${event.id}. Resolve the file before importing.`);
    duplicates++;
  }
  const changes = [...changesByDate.values()].flatMap(fields => [...fields.values()]);
  for (const session of incoming.strongSessions || []) {
    const prior = sessions.get(session.start);
    if (!prior) { sessions.set(session.start, structuredClone(session)); addedSessions++; continue; }
    const same = prior.sets.length === session.sets.length && prior.sets.every((set, i) =>
      ['exercise','reps','load'].every(field => set[field] === session.sets[i][field]));
    if (!same) changes.push({field:'strongSessions', date:session.start, saved:structuredClone(prior.sets), phone:structuredClone(session.sets)});
    else duplicates++;
  }
  const mergedDays = [...days.values()];
  const version = existing.version === 3 || incoming.version === 3 ? 3 :
    mergedDays.some(day => EXTRA_FIELDS.some(field => own(day, field))) || changes.some(change => EXTRA_FIELDS.includes(change.field)) ? 2 : 1;
  const merged = {version, days: mergedDays, events: [...events.values()]};
  if (version === 3 && sessions.size) merged.strongSessions = [...sessions.values()];
  const result = {merged, addedDays: addedDates.size, updatedDays: updatedDates.size, addedEvents, addedSessions, duplicates, incoming, changes};
  for (const choice of changes.length ? ['keep', 'phone'] : ['keep']) {
    const encoded = JSON.stringify(resolvePreview(result, choice));
    if (new TextEncoder().encode(encoded).length + 64 > 8 * 1024 * 1024) {
      throw new Error('The merged journal exceeds the 8 MiB save limit. Saved records are unchanged.');
    }
  }
  return result;
}

export function resolvePreview(result, choice) {
  if (result.changes.length && choice !== 'keep' && choice !== 'phone') {
    const {date, field} = result.changes[0];
    throw new Error(`Conflict on ${date} for ${field}. Choose which readings to keep.`);
  }
  const days = result.merged.days.map(day => ({...day}));
  const events = result.merged.events.map(event => ({...event}));
  const sessions = (result.merged.strongSessions || []).map(session => structuredClone(session));
  if (choice === 'phone') {
    const byDate = new Map(days.map(day => [day.date, day]));
    const byStart = new Map(sessions.map(session => [session.start, session]));
    for (const change of result.changes) {
      if (change.field === 'strongSessions') byStart.get(change.date).sets = structuredClone(change.phone);
      else byDate.get(change.date)[change.field] = change.phone;
    }
  }
  const version = result.merged.version === 3 ? 3 : days.some(day => EXTRA_FIELDS.some(field => own(day, field))) ? 2 : 1;
  const output = {version, days, events};
  if (version === 3 && sessions.length) output.strongSessions = sessions;
  return output;
}

export function summarize(ctx) {
  const data = ctx.get('transfer');
  if (object(data) && Object.keys(data).length === 0) return null;
  try { validate(data, true); } catch { return null; }
  const days = data.days.filter(day => DAY_FIELDS.some(field => own(day, field)));
  if (!days.length && !data.events.length) return null;
  const result = {recordedDays: new Set(days.map(day => day.date)).size, eventCount: data.events.length,
    cravingEvents: 0, resistedEvents: 0, smokedEvents: 0};
  for (const event of data.events) result[`${event.kind}Events`]++;
  for (const [field, dateField] of [['sleepMinutes', 'sleepDate'], ['steps', 'stepsDate'], ['workouts', 'workoutsDate'], ['restingHeartRateBpm', 'restingHeartRateDate'], ['hrvSDNNMs', 'hrvDate'], ['activeEnergyKcal', 'activeEnergyDate'], ['weightKg', 'weightDate']]) {
    const latest = days.filter(day => own(day, field)).sort((a, b) => b.date.localeCompare(a.date))[0];
    if (latest) { result[field] = latest[field]; result[dateField] = latest.date; }
  }
  if (data.events.length) {
    const latest = data.events.reduce((a, b) => Date.parse(a.at) >= Date.parse(b.at) ? a : b);
    result.lastEventDate = latest.at.slice(0, 10);
  }
  return result;
}
