import {test} from 'node:test';
import assert from 'node:assert/strict';
import {saveDay} from '../../live/today/daily.js';

test('a dated check-in persists through the shell and never moves to a new day', async () => {
  let date = '2026-12-21', stored;
  const ctx = {today: () => date, save: async (id, value) => { assert.equal(id, 'today'); stored = structuredClone(value); }};
  const journal = {version: 1, profile: {}, days: {'2026-12-20': {plan: 'Stretch'}}};
  await saveDay(ctx, journal, '2026-12-21', {plan: 'Walk', done: true});
  assert.equal(stored.days['2026-12-21'].plan, 'Walk');
  assert.equal(stored.days['2026-12-20'].plan, 'Stretch');
  date = '2026-12-22';
  await assert.rejects(saveDay(ctx, journal, '2026-12-21', {plan: 'Read'}), /date has changed/i);
  assert.equal(stored.days['2026-12-21'].plan, 'Walk');
});

test('a failed shell save leaves the journal untouched for retry', async () => {
  const journal = {version: 1, profile: {}, days: {}};
  const ctx = {today: () => '2026-12-21', save: async () => { throw Error('conflict'); }};
  await assert.rejects(saveDay(ctx, journal, '2026-12-21', {plan: 'Walk'}), /conflict/);
  assert.deepEqual(journal.days, {});
});

test('optional habit answers keep false and remove unknown without disturbing other fields', async () => {
  const {setHabit} = await import('../../live/today/daily.js');
  const day = {energy: 'Low', habits: {morningCaffeine: true, other: 'retained'}};
  setHabit(day, 'eveningWalk', 'no');
  setHabit(day, 'morningCaffeine', 'unknown');
  assert.deepEqual(day, {energy: 'Low', habits: {eveningWalk: false, other: 'retained'}});
  setHabit(day, 'lateMeal', 'yes');
  assert.equal(day.habits.lateMeal, true);
});
