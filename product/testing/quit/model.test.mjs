import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readQuit, summarize, validDay, parseLocal, localDay, localInput} from '../../live/quit/model.js';

process.env.TZ = 'UTC';
const context = (quit = {}, transfer = {}, today = '2026-12-21') => ({get: id => id === 'quit' ? quit : transfer, today: () => today});
const event = (id, at, kind, extra = {}) => ({id, at, kind, ...extra});

test('duplicate phone event counts once and a smoking event overrides a check-in without filling gaps', () => {
 const local = event('one', '2026-12-21T10:00:00Z', 'smoked', {count:2});
 const phone = event('one', '2026-12-21T10:00:00Z', 'smoked', {count:9});
 const ctx = context({events:[local], smokeFreeDates:['2026-12-21', '2026-12-19']}, {events:[phone]});
 const result = readQuit(ctx);
 assert.equal(result.events.length, 1);
 assert.equal(result.events[0].count, 2);
 assert.deepEqual(result.checkIns, ['2026-12-19', '2026-12-21']);
 assert.deepEqual(result.confirmed, ['2026-12-19']);
 assert.deepEqual(result.summary, {loggedDays:2, todaySmoked:2, lastSmokedDate:'2026-12-21'});
 assert.deepEqual(summarize(ctx), result.summary);
});

test('unobserved days stay unknown and a smoke-free check-in makes only smoking zero', () => {
 assert.equal(summarize(context()), null);
 assert.deepEqual(summarize(context({smokeFreeDates:['2026-12-20']})), {loggedDays:1});
 assert.deepEqual(summarize(context({smokeFreeDates:['2026-12-21']})), {loggedDays:1, todaySmoked:0});
});

test('phone-only events are read-only and use local calendar dates after offset conversion', () => {
 process.env.TZ = 'Asia/Kolkata';
 try {
  const ctx = context({}, {events:[event('phone', '2026-12-20T23:30:00Z', 'craving', {count:3})]});
  const result = readQuit(ctx);
  assert.equal(result.events[0].day, '2026-12-21');
  assert.equal(result.events[0].local, false);
  assert.deepEqual(result.summary, {loggedDays:1, todayCravings:3});
 } finally { process.env.TZ = 'UTC'; }
});

test('invalid rows are flagged and do not suppress a valid duplicate from the phone', () => {
 const rows = [null, event('same', '2026-02-30T10:00:00Z', 'smoked'), event('bad-count', '2026-12-21T10:00:00Z', 'smoked', {count:0}), event('bad-trigger', '2026-12-21T10:00:00Z', 'craving', {trigger:2}), event('bad-intensity', '2026-12-21T10:00:00Z', 'resisted', {intensity:11}), event('bad-offset', '2026-12-21T10:00:00+25:00', 'smoked'), event('future', '2026-12-22T10:00:00Z', 'smoked')];
 const phone = event('same', '2026-12-21T11:00Z', 'resisted');
 const result = readQuit(context({events:rows, smokeFreeDates:['2026-02-30', '2026-12-22']}, {events:[phone]}));
 assert.equal(result.invalid, 7);
 assert.deepEqual(result.checkIns, []);
 assert.equal(result.events.length, 1);
 assert.equal(result.events[0].local, false);
 assert.deepEqual(result.summary, {loggedDays:1, todayResisted:1});
});

test('date editing rejects invalid calendar values and local daylight-saving gaps', () => {
 assert.equal(validDay('2024-02-29'), true);
 assert.equal(validDay('2026-02-29'), false);
 assert.equal(parseLocal('2026-02-30T09:00'), null);
 assert.equal(parseLocal('2026-12-21T24:00'), null);
 assert.equal(parseLocal('2026-12-21T09:05'), '2026-12-21T09:05:00.000Z');
 assert.equal(localInput('2026-12-21T09:05:00Z'), '2026-12-21T09:05');
 assert.equal(localDay('2026-12-21T09:05:00Z'), '2026-12-21');
 process.env.TZ = 'America/New_York';
 try { assert.equal(parseLocal('2026-03-08T02:30'), null); } finally { process.env.TZ = 'UTC'; }
});


test('phone intensity ten is accepted without rescaling', () => {
 const result = readQuit(context({}, {events:[event('phone-ten', '2026-12-21T12:00:00Z', 'craving', {intensity:10})]}));
 assert.equal(result.events[0].intensity, 10);
 assert.equal(result.invalid, 0);
});

test('follow-up counts deduplicate entries and retain uncertainty', async () => {
 const local = [event('one', '2026-12-21T10:00:00Z', 'craving', {count:3, intervention:'water', outcome:'unhelpful'}), event('two','2026-12-21T11:00:00Z','resisted',{intervention:'walk'}), event('three','2026-12-21T12:00:00Z','craving',{intervention:'none'}), event('four','2026-12-22T12:00:00Z','craving',{intervention:'walk'})];
 const phone = [event('one','2026-12-21T10:00:00Z','smoked',{intervention:'walk',outcome:'helped'}), event('phone','2026-12-20T10:00:00Z','craving',{intervention:'walk',outcome:'helped'})];
 const result = readQuit(context({events:local}, {events:phone}));
 assert.equal(result.future, 1);
 assert.equal(result.events.length, 4);
 assert.deepEqual(result.summary, {loggedDays:2,todayCravings:4,todayResisted:1,interventionAttempts:2,knownOutcomes:1,helpedOutcomes:0});
 const {analyze} = await import('../../live/quit/model.js');
 const analysis = analyze(result.events, '2026-12-21');
 assert.deepEqual(analysis.actions.find(a => a.code === 'water'), {code:'water',attempts:1,known:1,helped:0,unsure:0,missing:0});
 assert.equal(analysis.actions.find(a => a.code === 'walk').missing, 1);
 assert.equal(analysis.none, 1);
 assert.equal(analysis.sparse, true);
});

test('patterns use local hour, normalized triggers, observed outcomes and calendar dates', async () => {
 const {analyze} = await import('../../live/quit/model.js');
 process.env.TZ = 'Asia/Kolkata';
 try {
  const rows = [event('a','2026-12-20T23:30:00Z','craving',{trigger:'  Work ', intervention:'water',outcome:'helped'}), event('b','2026-12-19T00:00:00Z','craving',{trigger:'work',intervention:'walk',outcome:'unsure'}), event('c','2026-10-01T00:00:00Z','smoked',{trigger:'Unsure',intervention:'mystery'}), event('d','2026-10-01T01:00:00Z','craving')];
  const result = readQuit(context({events:rows}));
  const analysis = analyze(result.events, '2026-12-21');
  assert.equal(analysis.days, 3);
  assert.equal(analysis.sparse, false);
  assert.equal(analysis.stale, false);
  assert.deepEqual(analysis.triggers.find(x => x.label.toLowerCase() === 'work'), {label:'Work', count:2});
  assert(analysis.triggers.some(x => x.label === 'Not specified'));
  assert(analysis.triggers.some(x => x.label === 'Unsure'));
  assert.deepEqual(analysis.plan, {trigger:'Work',hour:'05:00–05:59',code:'water',matched:true});
  assert.equal(analysis.unsupported, 1);
  assert.equal(analysis.unlabeled, 1);
  assert.equal(analysis.actions.find(x => x.code === 'walk').unsure, 1);
  assert.equal(analyze(result.events, '2027-02-01').stale, true);
 } finally { process.env.TZ = 'UTC'; }
});

test('local edits preserve unrelated values and reject changed or phone rows', async () => {
 const {updateEvent} = await import('../../live/quit/model.js');
 const data = {events:[event('a','2026-12-21T10:00:00Z','craving',{custom:'keep',intervention:'unrecognized',outcome:'helped'})]};
 const row = readQuit(context(data)).events[0];
 updateEvent(data, row, {trigger:'Work', outcome:''});
 assert.deepEqual(data.events[0], event('a','2026-12-21T10:00:00Z','craving',{custom:'keep',intervention:'unrecognized',trigger:'Work'}));
 assert.throws(() => updateEvent(data, {...row,at:'2026-12-21T11:00:00Z'}, {trigger:'x'}));
 assert.throws(() => updateEvent(data, {...row,local:false}, {trigger:'x'}));
});

test('blank, unsure and unsupported follow-ups do not become known outcomes', async () => {
 const {analyze} = await import('../../live/quit/model.js');
 const rows = [event('a','2026-12-21T09:00:00Z','craving',{intervention:'water',outcome:'unsure'}), event('b','2026-12-21T08:00:00Z','craving',{intervention:'unsure',outcome:'helped'}), event('c','2026-12-21T07:00:00Z','craving',{intervention:'',outcome:'helped'}), event('d','2026-12-21T06:00:00Z','craving',{intervention:'water',outcome:'unsupported'}), event('e','2026-12-21T05:00:00Z','craving',{intervention:'unsupported',outcome:'helped'})];
 const result = readQuit(context({events:rows}));
 assert.deepEqual(result.summary, {loggedDays:1,todayCravings:5,interventionAttempts:2});
 const analysis = analyze(result.events, '2026-12-21');
 assert.deepEqual(analysis.actions, [{code:'water',attempts:2,known:0,helped:0,unsure:1,missing:1}]);
 assert.equal(analysis.unsure, 1);
 assert.equal(analysis.unlabeled, 1);
 assert.equal(analysis.unsupported, 1);
 assert.deepEqual(analysis.plan, {trigger:null,hour:'09:00–09:59',code:'pause',matched:false});
 assert.equal(analyze([], '2026-12-21').plan, null);
});
