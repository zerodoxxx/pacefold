import {test} from 'node:test';
import assert from 'node:assert/strict';
import {previewFile, resolvePreview, summarize, mergeStrongHistory, formatReading} from '../../live/transfer/data.js';

const id = '123e4567-e89b-42d3-a456-426614174000';
const event = {id, at: '2026-12-20T09:00:00+05:30', kind: 'smoked', count: 1};
const file = value => new File([JSON.stringify(value)], 'phone.json');
const payload = (days = [], events = []) => ({version: 1, days, events});

test('v3 imports preserve prior readings and require review for changed Strong sessions', async () => {
  const session = {start:'2026-12-20 08:00:00',sets:[{exercise:'Squat',reps:5,load:20}]};
  const old = {version:3,days:[{date:'2026-12-20',steps:5000,sleepMinutes:420}],events:[],strongSessions:[session]};
  const incoming = {version:3,days:[{date:'2026-12-20',steps:6000,walkingRunningKm:2}],events:[],strongSessions:[{...session,sets:[{exercise:'Squat',reps:6,load:20}]}]};
  const draft = await previewFile(file(incoming), old);
  assert.equal(draft.changes.length,2);
  assert.deepEqual(resolvePreview(draft,'keep').strongSessions,[session]);
  const updated = resolvePreview(draft,'phone');
  assert.equal(updated.days[0].sleepMinutes,420);
  assert.equal(updated.days[0].steps,6000);
  assert.equal(updated.strongSessions[0].sets[0].reps,6);
  assert.equal(updated.version,3);
  assert.equal((await previewFile(file(incoming),updated)).addedSessions,0);
  assert.equal((await previewFile(file(payload([{date:'2026-12-21',steps:10}])), updated)).merged.version,3);
});

test('v3 rejects personal extra fields and malformed sessions without changing saved data', async () => {
  const prior = payload([{date:'2026-12-20',steps:10}]);
  const session = {start:'2026-12-20 08:00:00',sets:[{exercise:'Squat',reps:5,load:20}]};
  for (const value of [
    {version:3,days:[{date:'2026-12-20',notes:'private'}],events:[]},
    {version:3,days:[],events:[],strongSessions:[{...session,notes:'private'}]},
    {version:3,days:[],events:[],strongSessions:[session,session]},
    {version:3,days:[],events:[],strongSessions:[{...session,sets:[{exercise:'Squat',reps:0,load:1}]}]},
    {version:3,days:[{date:'2026-12-20',walkingRunningKm:-1}],events:[]},
  ]) await assert.rejects(previewFile(file(value), prior));
  assert.equal(prior.days[0].steps,10);
});

test('Strong journal sessions take precedence over an imported history without mutation', () => {
  const external = {sessions:[{start:'2026-12-20 08:00:00',sets:[{exercise:'Squat',reps:1,load:10}]}]};
  const transfer = {strongSessions:[{start:'2026-12-20 08:00:00',sets:[{exercise:'Squat',reps:2,load:20}]}]};
  assert.equal(mergeStrongHistory(external,transfer).sessions[0].sets[0].reps,2);
  assert.equal(external.sessions[0].sets[0].reps,1);
  assert.match(formatReading('steps',10),/10/);
});

test('simultaneous external workouts remain visible when journal matching is ambiguous', () => {
  const start = '2026-12-20 08:00:00';
  const first = {start, sets:[{exercise:'Squat', reps:5, load:20}]};
  const second = {start, sets:[{exercise:'Row', reps:8, load:10}]};
  const different = {start:'2026-12-21 08:00:00',sets:[{exercise:'Press',reps:6,load:15}]};
  const history = {sessions:[first, second, different]};
  const noMatch = mergeStrongHistory(history,{strongSessions:[]});
  assert.deepEqual(noMatch.sessions,[first,second,different]);
  const ambiguous = mergeStrongHistory(history,{strongSessions:[{start,sets:[{exercise:'Squat',reps:7,load:20}]}]});
  assert.deepEqual(ambiguous.sessions,[first,second,different]);
  assert.deepEqual(history.sessions,[first,second,different]);
});

test('a Strong-only import is counted once and survives later legacy imports', async () => {
  const session = {start:'2026-12-20 08:00:00',sets:[{exercise:'Row',reps:null,load:0}]};
  const incoming = {version:3,days:[],events:[],strongSessions:[session]};
  const first = await previewFile(file(incoming), {});
  assert.equal(first.addedSessions,1);
  const saved = resolvePreview(first,'keep');
  assert.equal((await previewFile(file(incoming),saved)).duplicates,1);
  const legacy = await previewFile(file(payload([{date:'2026-12-21',steps:9}])),saved);
  assert.deepEqual(resolvePreview(legacy,'keep').strongSessions,[session]);
});

test('version 2 readings merge with v1 while preserving gaps and requiring a choice for changes', async () => {
  const saved = payload([{date:'2026-12-20', steps:5000}]);
  const incoming = {version:2, days:[{date:'2026-12-20', steps:6000, restingHeartRateBpm:63.5, hrvSDNNMs:0, activeEnergyKcal:0, weightKg:70.2}], events:[event]};
  const preview = await previewFile(file(incoming), saved);
  assert.equal(preview.changes.length, 1);
  assert.throws(() => resolvePreview(preview), /conflict/i);
  const kept = resolvePreview(preview, 'keep');
  assert.equal(kept.version, 2);
  assert.deepEqual(kept.days[0], {...incoming.days[0], steps:5000});
  assert.deepEqual(kept.events, [event]);
  assert.equal(resolvePreview(preview, 'phone').days[0].steps, 6000);
  assert.deepEqual((await previewFile(file(payload([{date:'2026-12-20', workouts:0}])), kept)).merged.days[0], {...kept.days[0], workouts:0});
  assert.equal(summarize({get:()=>kept}).hrvSDNNMs, 0);
});

test('v2 boundaries reject invalid readings and v1 rejects v2 fields', async () => {
  for (const [field, value] of [['restingHeartRateBpm',0], ['hrvSDNNMs',-1], ['activeEnergyKcal',-1], ['weightKg',0], ['weightKg','70']]) {
    await assert.rejects(previewFile(file({version:2, days:[{date:'2026-12-20',[field]:value}], events:[]}), {}), /invalid day/i);
  }
  await assert.rejects(previewFile(file(payload([{date:'2026-12-20',weightKg:70}])), {}), /invalid day/i);
});

test('a journal within the UTF-8 limit accepts a small import even with large Unicode text', async () => {
  const stored = payload([], [{...event, trigger: 'é'.repeat(1500000)}]);
  const incoming = payload([{date: '2026-12-20', steps: 5}], []);
  const result = await previewFile(file(incoming), stored);
  assert.equal(result.merged.days[0].steps, 5);
  assert.equal(result.merged.events[0].trigger, stored.events[0].trigger);
});

test('oversized UTF-8 merged journal is rejected before preview', async () => {
  const stored = payload([], [{...event, trigger: 'é'.repeat(4000000)}]);
  const incoming = payload([], [{...event, id: '123e4567-e89b-42d3-a456-426614174001', trigger: 'é'.repeat(300000)}]);
  assert(file(incoming).size < 2 * 1024 * 1024);
  await assert.rejects(previewFile(file(incoming), stored), /8 MiB.*unchanged/i);
  assert.equal(stored.events.length, 1);
});

test('phone choice cannot grow a near-limit journal beyond the save request limit', async () => {
  const stored = payload([{date: '2026-12-20', steps: 1}], [{...event, trigger: ''}]);
  stored.events[0].trigger = 'x'.repeat(8 * 1024 * 1024 - 64 - JSON.stringify(stored).length);
  const incoming = payload([{date: '2026-12-20', steps: 123456789}], []);
  await assert.rejects(previewFile(file(incoming), stored), /8 MiB.*unchanged/i);
  assert.equal(stored.days[0].steps, 1);
});

test('a refreshed day and new event require an explicit choice while preserving missing readings', async () => {
  const stored = payload([{date: '2026-12-20', steps: 5000, sleepMinutes: 420}], []);
  const incoming = payload([{date: '2026-12-20', steps: 6000, workouts: 0}], [event]);
  const preview = await previewFile(file(incoming), stored);
  assert.deepEqual(preview.changes, [{date: '2026-12-20', field: 'steps', saved: 5000, phone: 6000}]);
  assert.equal(preview.updatedDays, 1);
  assert.equal(preview.duplicates, 0);
  assert.throws(() => resolvePreview(preview), /conflict.*2026-12-20.*steps/i);
  const kept = resolvePreview(preview, 'keep');
  const updated = resolvePreview(preview, 'phone');
  assert.deepEqual(kept, payload([{date: '2026-12-20', steps: 5000, sleepMinutes: 420, workouts: 0}], [event]));
  assert.deepEqual(updated, payload([{date: '2026-12-20', steps: 6000, sleepMinutes: 420, workouts: 0}], [event]));
  assert.equal(preview.merged.days[0].steps, 5000);
  assert.equal(stored.days[0].steps, 5000);
  assert.deepEqual((await previewFile(file(incoming), updated)).changes, []);
});

test('changed event count under the same id must never replace saved history', async () => {
  const stored = payload([], [event]);
  await assert.rejects(previewFile(file(payload([], [{...event, count: 2}])), stored), /conflict/i);
  assert.equal(stored.events[0].count, 1);
});

test('fictional file imports missing fields and reimport skips all records', async () => {
  const fixture = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('./phone.json', import.meta.url), 'utf8'));
  const first = await previewFile(file(fixture), {});
  assert.deepEqual(first.merged, fixture);
  assert.equal(first.addedDays, 2);
  assert.equal(first.addedEvents, 1);
  const again = await previewFile(file(fixture), first.merged);
  assert.equal(again.duplicates, 3);
  assert.deepEqual(again.merged, fixture);
});

test('days fill gaps and require a choice for changed saved values', async () => {
  const stored = payload([{date: '2026-12-20', steps: 5000}], []);
  const next = await previewFile(file(payload([{date: '2026-12-20', sleepMinutes: 420}])), stored);
  assert.deepEqual(next.merged.days, [{date: '2026-12-20', steps: 5000, sleepMinutes: 420}]);
  assert.equal(next.updatedDays, 1);
  const changed = await previewFile(file(payload([{date: '2026-12-20', steps: 6000}])), stored);
  assert.throws(() => resolvePreview(changed), /conflict.*2026-12-20.*steps/i);
  assert.deepEqual(resolvePreview(next), next.merged);
  await assert.rejects(previewFile(file(payload([{date: '2026-12-20', steps: 5000}, {date: '2026-12-20', steps: 6000}])), {}), /conflict/i);
  await assert.rejects(previewFile(file(payload([{date: '2026-12-20', steps: 5000}, {date: '2026-12-20', steps: 6000}])), stored), /conflict/i);
  assert.deepEqual(stored.days, [{date: '2026-12-20', steps: 5000}]);
});

test('one choice applies each changed value once, including zero', async () => {
  const saved = payload([{date: '2026-12-20', steps: 5, workouts: 1}]);
  const input = payload([{date: '2026-12-20', steps: 0}, {date: '2026-12-20', workouts: 2}, {date: '2026-12-20', steps: 0}]);
  const preview = await previewFile(file(input), saved);
  assert.deepEqual(preview.changes, [
    {date: '2026-12-20', field: 'steps', saved: 5, phone: 0},
    {date: '2026-12-20', field: 'workouts', saved: 1, phone: 2}
  ]);
  assert.equal(preview.updatedDays, 0);
  assert.equal(preview.duplicates, 0);
  assert.deepEqual(resolvePreview(preview, 'keep'), saved);
  assert.deepEqual(resolvePreview(preview, 'phone'), payload([{date: '2026-12-20', steps: 0, workouts: 2}]));
  assert.throws(() => resolvePreview(preview, 'invalid'), /conflict/i);
});

test('case-insensitive IDs and records within the file deduplicate', async () => {
  const result = await previewFile(file(payload([{date: '2026-12-20'}, {date: '2026-12-20', steps: 0}], [event, {...event, id: id.toUpperCase()}])), {});
  assert.equal(result.merged.days.length, 1);
  assert.equal(result.merged.days[0].steps, 0);
  assert.equal(result.merged.events.length, 1);
  assert.equal(result.duplicates, 1);
  await assert.rejects(previewFile(file(payload([], [event, {...event, id: id.toUpperCase(), count: 2}])), {}), /conflict/i);
});

test('field, type, value, date and timestamp boundaries are strict', async () => {
  const invalidDays = [
    {date: '2026-02-29'}, {date: '2026-13-01'}, {date: '2026-04-31'},
    {date: '0000-01-01'}, {date: '2026-12-20', sleepMinutes: 1441},
    {date: '2026-12-20', sleepMinutes: -1}, {date: '2026-12-20', steps: 1.5},
    {date: '2026-12-20', steps: Number.MAX_SAFE_INTEGER + 1},
    {date: '2026-12-20', workouts: '1'}, {date: '2026-12-20', notes: 'secret'},
    JSON.parse('{"date":"2026-12-20","__proto__":{"bad":true}}')
  ];
  for (const day of invalidDays) await assert.rejects(previewFile(file(payload([day])), {}), /invalid day/i);
  const invalidEvents = [
    {...event, at: '2026-02-29T09:00:00Z'}, {...event, at: '2026-12-20T25:00:00Z'},
    {...event, at: '2026-12-20T09:00:00'}, {...event, at: '2026-12-20T09:00:00+24:00'},
    {...event, id: 'bad'}, {...event, kind: 'other'}, {...event, intensity: 0},
    {...event, count: 0}, {...event, trigger: null}, {...event, route: []}
  ];
  for (const invalid of invalidEvents) await assert.rejects(previewFile(file(payload([], [invalid])), {}), /invalid event/i);
  const valid = await previewFile(file(payload([{date: '2024-02-29', sleepMinutes: 1440, steps: 0}], [{...event, at: '2026-12-20T09:00:00.123Z', trigger: '<img src=x onerror=alert(1)>'}])), {});
  assert.equal(valid.merged.events[0].trigger, '<img src=x onerror=alert(1)>');
});

test('rejects invalid, empty, unexpected, oversized, non-UTF8 and malformed inputs', async () => {
  for (const input of [payload(), {version: 2, days: [], events: []}, {...payload([], [event]), notes: 'x'}, {version: 1, days: null, events: []}]) {
    await assert.rejects(previewFile(file(input), {}));
  }
  await assert.rejects(previewFile(new File(['x'], 'phone.txt'), {}), /JSON file/i);
  await assert.rejects(previewFile(new File([], 'phone.json'), {}), /nonempty/i);
  await assert.rejects(previewFile(new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'phone.json'), {}), /2 MiB/i);
  await assert.rejects(previewFile(new File([new Uint8Array([0xff])], 'phone.json'), {}), /UTF-8 JSON/i);
  await assert.rejects(previewFile(new File(['{'], 'phone.json'), {}), /UTF-8 JSON/i);
  await assert.rejects(previewFile(file(payload([], [event])), {days: [], events: []}), /saved transfer data is invalid/i);
});

test('summary selects each latest known value without exposing text or identifiers', async () => {
  const source = payload([{date: '2026-12-18', sleepMinutes: 400}, {date: '2026-12-19', steps: 0}, {date: '2026-12-20'}], [{...event, trigger: 'private words'}]);
  const summary = summarize({get: () => source});
  assert.deepEqual(summary, {recordedDays: 2, eventCount: 1, cravingEvents: 0, resistedEvents: 0, smokedEvents: 1, sleepMinutes: 400, sleepDate: '2026-12-18', steps: 0, stepsDate: '2026-12-19', lastEventDate: '2026-12-20'});
  assert.equal(JSON.stringify(summary).includes('private'), false);
  assert.equal(JSON.stringify(summary).includes(id), false);
  assert.equal(summarize({get: () => ({})}), null);
  assert.equal(summarize({get: () => payload([{date: '2026-12-20'}])}), null);
});

test('preview counts changed dates once even when multiple rows fill fields', async () => {
  const incoming = payload([
    {date: '2026-12-18', steps: 1}, {date: '2026-12-18', sleepMinutes: 2},
    {date: '2026-12-19', steps: 3}, {date: '2026-12-19', workouts: 1}
  ]);
  const result = await previewFile(file(incoming), payload([{date: '2026-12-19'}]));
  assert.equal(result.addedDays, 1);
  assert.equal(result.updatedDays, 1);
});
