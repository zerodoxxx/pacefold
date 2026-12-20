import test from 'node:test';
import assert from 'node:assert/strict';
import { predict, walkForward } from '../../live/insights/model.js';

const day = index => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
const alternating = count => new Map(Array.from({length: count}, (_, i) => [day(i), i % 2 ? 3000 : 1000]));

// A useful model must beat a historical mean on observations it has never seen.
test('finds an alternating pattern and forecasts the next calendar day', () => {
  const result = predict(new Map([...alternating(45)].reverse()));
  assert.equal(result.pairs, 44);
  assert.equal(result.trials, 24);
  assert.equal(result.useful, true);
  assert.ok(result.mae < 1e-8);
  assert.ok(result.gain > 0.99);
  assert.ok(Math.abs(result.slope + 1) < 1e-8);
  assert.ok(Math.abs(result.forecast - 3000) < 1e-8);
  assert.equal(result.date, day(45));
});

// Future values must never influence a previously issued prediction or baseline.
test('changing a target and later days preserves earlier scores', () => {
  const original = alternating(50);
  const altered = new Map(original);
  altered.set(day(35), 9999);
  altered.set(day(40), 12345);
  const before = walkForward(original).filter(row => row.date <= day(35));
  const after = walkForward(altered).filter(row => row.date <= day(35));
  assert.ok(before.length > 0);
  assert.deepEqual(before.map(({date, prediction, baseline}) => ({date, prediction, baseline})),
    after.map(({date, prediction, baseline}) => ({date, prediction, baseline})));
});

test('sparse and constant inputs suppress the model', () => {
  for (const input of [new Map(), alternating(20), new Map(Array.from({length: 50}, (_, i) => [day(i), 1000]))]) {
    const result = predict(input);
    assert.equal(result.useful, false);
    assert.equal(result.forecast, null);
    assert.equal(result.slope, null);
    assert.equal(result.date, null);
  }
});

test('missing dates do not form a training pair', () => {
  const input = alternating(45);
  input.delete(day(10));
  const result = predict(input);
  assert.equal(result.pairs, 42);
  assert.equal(result.trials, 22);
});

test('suppresses an out-of-sample model that fails the baseline', () => {
  let seed = 27;
  const input = new Map(Array.from({length: 100}, (_, i) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return [day(i), 1000 + seed % 5000];
  }));
  const result = predict(input);
  assert.ok(result.trials >= 10);
  assert.equal(result.useful, false);
  assert.equal(result.forecast, null);
});
