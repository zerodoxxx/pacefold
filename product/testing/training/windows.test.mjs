import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, windows } from '../../live/training/analysis.js';
import { comparisonWindows, describeRanges } from '../../live/training/index.js';

const dayCount = r => (Date.parse(r.to + 'T00:00:00Z') - Date.parse(r.from + 'T00:00:00Z')) / 86400000 + 1;
const session = (date, reps, load, unit) => ({
  start: `${date} 10:00:00`,
  sets: [{ exercise: 'Bench', reps, load, ...(unit ? { unit } : {}) }],
});
const context = (today, sessions = [], mass = [], training = {}) => ({
  today: () => today,
  history: { strong: { sessions }, apple: { mass } },
  get: id => (id === 'training' ? training : {}),
});

// Catches off-by-one, overlap, DST drift, or month/year/leap-day errors in 7/28-day presets.
test('7-day and 28-day presets span year, month and leap-day boundaries inclusively', () => {
  const newYear7 = comparisonWindows('2026-01-03', 7);
  assert.deepEqual(newYear7, [
    { from: '2025-12-21', to: '2025-12-27' },
    { from: '2025-12-28', to: '2026-01-03' },
  ]);
  assert.equal(dayCount(newYear7[0]), 7);
  assert.equal(dayCount(newYear7[1]), 7);

  const leap7 = comparisonWindows('2024-03-03', 7);
  assert.deepEqual(leap7, [
    { from: '2024-02-19', to: '2024-02-25' },
    { from: '2024-02-26', to: '2024-03-03' },
  ]);

  const nonLeap7 = comparisonWindows('2026-03-03', 7);
  assert.deepEqual(nonLeap7, [
    { from: '2026-02-18', to: '2026-02-24' },
    { from: '2026-02-25', to: '2026-03-03' },
  ]);

  assert.deepEqual(comparisonWindows('2026-01-03', 28), windows('2026-01-03'));
  assert.throws(() => comparisonWindows('2026-02-30', 7), /Invalid date/);
  assert.throws(() => comparisonWindows('2026-01-03', 14), /Invalid window length/);
});

// Catches stale preset highlights or wrong endpoint attribution after manual edits or shortcuts.
test('describeRanges distinguishes today, last workout and custom endpoints', () => {
  const today = '2026-12-22';
  const lastWorkout = '2026-12-10';
  assert.deepEqual(describeRanges(comparisonWindows(today, 28), today, lastWorkout), {
    preset: 28, endpoint: 'today', end: today,
  });
  assert.deepEqual(describeRanges(comparisonWindows(today, 7), today, lastWorkout), {
    preset: 7, endpoint: 'today', end: today,
  });
  assert.deepEqual(describeRanges(comparisonWindows(lastWorkout, 28), today, lastWorkout), {
    preset: 28, endpoint: 'lastWorkout', end: lastWorkout,
  });
  assert.deepEqual(describeRanges(comparisonWindows(lastWorkout, 7), today, lastWorkout), {
    preset: 7, endpoint: 'lastWorkout', end: lastWorkout,
  });
  assert.deepEqual(describeRanges(comparisonWindows(today, 7), today, today), {
    preset: 7, endpoint: 'today', end: today,
  });
  const custom = [
    { from: '2026-11-01', to: '2026-11-10' },
    { from: '2026-11-15', to: '2026-11-24' },
  ];
  assert.deepEqual(describeRanges(custom, today, lastWorkout), {
    preset: 'custom', endpoint: 'custom', end: '2026-11-24',
  });
  const futureLast = '2027-01-01';
  assert.deepEqual(describeRanges(comparisonWindows(today, 7), today, futureLast), {
    preset: 7, endpoint: 'today', end: today,
  });
});

// Catches 7-day coverage denominator mistakes, leaked older records, or widened unit confirmations.
test('analyze on 7-day windows across year boundary keeps coverage and unit scope exact', () => {
  const today = '2026-01-03';
  const ranges7 = comparisonWindows(today, 7);
  const ranges28 = comparisonWindows(today, 28);
  const sessions = [
    session('2025-12-15', 5, 100, 'kg'), // inside 28d earlier, outside 7d pair
    session('2025-12-22', 5, 60, 'kg'),
    session('2025-12-25', 5, 62, 'kg'),
    session('2025-12-29', 5, 64, 'kg'),
    session('2026-01-02', 5, 66, 'kg'),
  ];
  const mass = [
    { date: '2025-12-23', value: 78, unit: 'kg' },
    { date: '2026-01-01', value: 77.2, unit: 'kg' },
  ];
  const result = analyze(context(today, sessions, mass), ranges7);
  assert.equal(result.periods[0].days, 7);
  assert.equal(result.periods[1].days, 7);
  assert.equal(result.periods[0].trainingDays, 2);
  assert.equal(result.periods[1].trainingDays, 2);
  assert.equal(result.periods[0].weekly, 2);
  assert.equal(result.periods[1].weekly, 2);
  assert.equal(result.lifts[0].periods[0].median, 61);
  assert.equal(result.lifts[0].periods[1].median, 65);
  assert.equal(result.lifts[0].delta, 4);
  assert.ok(Math.abs(result.weightDeltaKg + 0.8) < 0.001);

  const unlabelled = [
    session('2025-11-20', 5, 55), // in 28d earlier, outside 7d confirmation
    session('2025-12-22', 5, 60),
    session('2025-12-25', 5, 62),
    session('2025-12-29', 5, 64),
    session('2026-01-02', 5, 66),
  ];
  const training = {
    version: 1,
    waist: {},
    preferences: { keyLifts: [], units: [{ exercise: 'Bench', unit: 'kg', ranges: ranges7 }] },
  };
  const confirmed7 = analyze(context(today, unlabelled, [], training), ranges7);
  assert.equal(confirmed7.lifts[0].issue, null);
  assert.equal(confirmed7.lifts[0].delta, 4);
  const widened28 = analyze(context(today, unlabelled, [], training), ranges28);
  assert.equal(widened28.lifts[0].issue, 'unknown');
  assert.equal(widened28.lifts[0].delta, null);
});
