import test from 'node:test';
import assert from 'node:assert/strict';
import {METRICS, prepare, analyze, shift, summarize} from '../../live/trends/analysis.js';

const point = (date, value, source = 'Watch', metric = 'restingHR', unit = METRICS[metric].unit) =>
  ({date, value, source, metric, unit});
const history = (vitals, sleep = [], sessions = []) => ({apple: {vitals, sleep}, strong: {sessions}});
const day = n => `2024-01-${String(n).padStart(2, '0')}`;

test('source and unit isolation, malformed rows, duplicate days and deterministic ordering', () => {
  const input = history([
    point(day(3), 30, 'A'), point(day(3), 30, 'A'),
    point(day(2), 20, 'A'), point(day(2), 21, 'A'),
    point(day(3), 90, 'B'), point(day(1), 10, 'B'),
    point(day(2), 40, 'B'), point(day(3), 5, 'A', 'restingHR', 'wrong'),
    point('2024-02-30', 9), point(day(1), 0),
    point(day(1), NaN), point(day(1), 2, ''),
    point(day(1), 40, 'A', 'hrvSDNN')
  ]);
  const copy = structuredClone(input);
  const series = prepare(input);
  assert.deepEqual(series.map(x => [x.metric, x.source, x.first, x.last]), [
    ['restingHR', 'B', day(1), day(3)], ['restingHR', 'A', day(3), day(3)],
    ['hrvSDNN', 'A', day(1), day(1)]
  ]);
  assert.deepEqual(series[1].points, [{date: day(3), value: 30}]);
  assert.deepEqual(input, copy);
});

test('calendar windows preserve missing days and require sufficient coverage for change', () => {
  const input = history([1, 2, 3, 8, 10, 11].map(n => point(day(n), n)));
  const series = prepare(input)[0];
  const result = analyze(input, series, day(14), 7);
  assert.deepEqual(result.previous, {from: day(1), to: day(7), count: 3, median: 2});
  assert.deepEqual(result.current, {from: day(8), to: day(14), count: 3, median: 10});
  assert.equal(result.delta, 8);
  assert.equal(result.days.length, 14);
  assert.deepEqual(result.days[3], {date: day(4), value: null});
  assert.equal(analyze(input, series, day(14), 14).delta, null);
  assert.equal(analyze(input, series, '2024-02-30', 7), null);
  assert.equal(analyze(input, series, day(14), 5), null);
  assert.equal(shift('2024-03-01', -1), '2024-02-29');
  assert.equal(shift('0001-01-01', -1), null);
});

test('pairs days with sleep and training without treating missing logs as rest', () => {
  const vital = Array.from({length: 10}, (_, i) => point(day(i + 1), 50 + i));
  const sleep = Array.from({length: 8}, (_, i) => ({date: day(i + 1), minutes: i + 1}));
  const sessions = [2, 3, 4, 8].map(n => ({start: `${day(n)} 08:00:00`}));
  const input = history(vital, sleep, sessions);
  const result = analyze(input, prepare(input)[0], day(10), 7);
  assert.deepEqual(result.sleep, {
    threshold: 4.5, low: {count: 4, median: 51.5}, high: {count: 4, median: 55.5}
  });
  assert.deepEqual(result.training, {
    logged: {count: 4, median: 52.5}, unlogged: {count: 3, median: 55}
  });
  const sparse = analyze(history(vital, sleep.slice(0, 4), sessions.slice(0, 1)), prepare(input)[0], day(10), 7);
  assert.deepEqual(sparse.sleep.low, {count: 2, median: null});
  assert.deepEqual(sparse.sleep.high, {count: 2, median: null});
  assert.deepEqual(sparse.training.unlogged, {count: 0, median: null});
});

test('summary uses latest source then coverage and stable tie break with fixed fields only', () => {
  const input = history([
    point(day(10), 80, 'Secret A'), point(day(9), 40, 'Secret A'),
    point(day(10), 60, 'Secret B'), point(day(9), 70, 'Secret B'), point(day(8), 80, 'Secret B'),
    point(day(10), 100, 'Secret C')
  ]);
  assert.deepEqual(summarize({history: input}), {restingHRMedian: 70, restingHRDays: 3, restingHREnd: day(10)});
  assert.equal(JSON.stringify(summarize({history: input})).includes('Secret'), false);
  assert.equal(summarize({history: history([])}), null);
  const tie = history([point(day(10), 80, 'B'), point(day(10), 40, 'A')]);
  assert.equal(summarize({history: tie}).restingHRMedian, 40);
});
