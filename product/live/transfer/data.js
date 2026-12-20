const LIMIT = 2 * 1024 * 1024;
const DAY_FIELDS = ['sleepMinutes', 'steps', 'workouts'];
const EVENT_FIELDS = ['id', 'at', 'kind', 'trigger', 'intensity', 'count'];
const own = (object, key) => Object.hasOwn(object, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;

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

function validate(data, emptyAllowed) {
  if (!allowed(data, ['version', 'days', 'events']) || data.version !== 1 || !Array.isArray(data.days) || !Array.isArray(data.events)) {
    throw new Error('Expected a version 1 file with days and events arrays.');
  }
  if (!emptyAllowed && data.days.length === 0 && data.events.length === 0) throw new Error('The file has no days or events.');
  for (let i = 0; i < data.days.length; i++) {
    const day = data.days[i];
    if (!allowed(day, ['date', ...DAY_FIELDS]) || !validDate(day.date) ||
      (own(day, 'sleepMinutes') && !integer(day.sleepMinutes, 0, 1440)) ||
      (own(day, 'steps') && !integer(day.steps, 0)) || (own(day, 'workouts') && !integer(day.workouts, 0))) {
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
  const days = new Map(), events = new Map();
  for (const day of existing.days) {
    if (days.has(day.date)) throw new Error('Saved transfer data contains duplicate days. No changes were made.');
    days.set(day.date, {...day});
  }
  for (const event of existing.events) {
    const key = event.id.toLowerCase();
    if (events.has(key)) throw new Error('Saved transfer data contains duplicate events. No changes were made.');
    events.set(key, {...event});
  }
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
  let addedEvents = 0, duplicates = 0;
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
  const result = {merged: {version: 1, days: [...days.values()], events: [...events.values()]}, addedDays: addedDates.size, updatedDays: updatedDates.size, addedEvents, duplicates, incoming, changes};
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
  if (choice === 'phone') {
    const byDate = new Map(days.map(day => [day.date, day]));
    for (const change of result.changes) byDate.get(change.date)[change.field] = change.phone;
  }
  return {version: 1, days, events};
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
  for (const [field, dateField] of [['sleepMinutes', 'sleepDate'], ['steps', 'stepsDate'], ['workouts', 'workoutsDate']]) {
    const latest = days.filter(day => own(day, field)).sort((a, b) => b.date.localeCompare(a.date))[0];
    if (latest) { result[field] = latest[field]; result[dateField] = latest.date; }
  }
  if (data.events.length) {
    const latest = data.events.reduce((a, b) => Date.parse(a.at) >= Date.parse(b.at) ? a : b);
    result.lastEventDate = latest.at.slice(0, 10);
  }
  return result;
}
