import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare, compare, ending} from '../../live/journey/compare.js';

const date = n => new Date(Date.UTC(2024, 0, n)).toISOString().slice(0, 10);
const period = (a, b) => ({from: date(a), to: date(b)});
const blank = () => ({apple:{steps:[], sleep:[], mass:[], vitals:[]}, strong:{sessions:[]}});
const get = (result, id) => result.rows.find(row => row.id === id);

test('selects one source, omits conflicts and normalizes sessions over unequal periods', () => {
  const h = blank();
  for (let d = 1; d <= 42; d++) {
    h.apple.steps.push({date:date(d), source:'watch', count:d <= 14 ? 2000 : 4000});
    h.apple.steps.push({date:date(d), source:'phone', count:90000});
    if (d % 7 === 1) h.strong.sessions.push({start:date(d) + ' 10:00:00'});
  }
  h.apple.steps.push({date:date(1), source:'watch', count:2000}, {date:date(2), source:'watch', count:2500});
  const data = prepare(h, date(50));
  const r = compare(data, {a:period(1,14), b:period(15,42), source:'watch'});
  assert.equal(get(r, 'steps').a.value, 2000);
  assert.equal(get(r, 'steps').a.n, 13);
  assert.equal(get(r, 'steps').b.value, 4000);
  assert.equal(get(r, 'sessions').a.value, 1);
  assert.equal(get(r, 'sessions').b.value, 1);
  assert.equal(get(r, 'steps').delta, 2000);
  assert.ok(r.ranked.some(row => row.id === 'steps'));
});

test('keeps real sparse weight points, rejects future dates, and hides unsupported comparisons', () => {
  const h = blank();
  h.apple.mass.push({date:date(1), value:100, unit:'kg'}, {date:date(1), value:220, unit:'lb'},
    {date:date(40), value:90, unit:'kg'}, {date:date(42), value:5, unit:'stone'}, {date:date(60), value:1, unit:'kg'});
  h.apple.sleep.push({date:date(1), minutes:400}, {date:date(30), minutes:500});
  const p = prepare(h, date(50));
  assert.equal(p.weights.length, 3);
  assert.equal(p.unsupported, 1);
  assert.equal(p.future, 1);
  assert.equal(p.milestones.filter(x => x.date === date(1)).length, 1);
  const r = compare(p, {a:period(1,14), b:period(29,42), source:''});
  assert.equal(r.a.weights.length, 2);
  assert.equal(get(r,'sleep').a.n, 1);
  assert.equal(get(r,'spread').a.n, 1);
  assert.equal(get(r,'spread').a.value, null);
  assert.equal(get(r,'spread').delta, null);
  assert.equal(r.ranked.length, 0);
  assert.ok(compare(p, {a:period(1,14), b:period(49,51), source:''}).error);
  assert.ok(compare(p, {a:{from:'2024-02-30',to:date(42)}, b:period(29,42), source:''}).error);
  assert.deepEqual(ending(date(28)), period(1,28));
});

test('applies coverage, overlap, weekend and magnitude boundaries before ranking', () => {
  const h = blank();
  for (let d = 1; d <= 28; d++) {
    h.apple.steps.push({date:date(d), source:'watch', count:d <= 14 ? 2000 : 2499});
    h.apple.sleep.push({date:date(d), minutes:d <= 14 ? 400 : 420});
    h.apple.vitals.push({date:date(d), source:'watch', metric:'restingHR', unit:'count/min', value:d <= 14 ? 60 : 64});
  }
  const p = prepare(h,date(35));
  const r = compare(p,{a:period(1,14),b:period(15,28),source:'watch'});
  assert.ok(!r.ranked.some(x => x.id === 'steps'));
  assert.ok(r.ranked.some(x => x.id === 'sleep'));
  assert.ok(r.ranked.some(x => x.id === 'heart'));
  assert.equal(r.heartSource,'watch');
  assert.equal(compare(p,{a:period(1,14),b:period(14,28),source:'watch'}).ranked.length,0);
});

test('calculates sleep variability and weekend gap with source matched heart coverage', () => {
  const h = blank();
  for (let d = 1; d <= 28; d++) {
    const day = new Date(date(d) + 'T00:00:00Z').getUTCDay();
    h.apple.steps.push({date:date(d), source:'watch', count:[0,6].includes(day) ? (d <= 14 ? 1000 : 2500) : 3000});
    h.apple.sleep.push({date:date(d), minutes:(d <= 14 ? 400 : 420) + (d % 2 ? 10 : -10)});
    h.apple.vitals.push({date:date(d), source:'joint', metric:'restingHR', unit:'count/min', value:d <= 14 ? 60 : 65});
    if (d <= 14) h.apple.vitals.push({date:date(d), source:'one-sided', metric:'restingHR', unit:'count/min', value:90});
  }
  const result = compare(prepare(h,date(40)), {a:period(1,14), b:period(15,28), source:'watch'});
  assert.equal(get(result,'spread').a.value, 10);
  assert.equal(get(result,'spread').b.value, 10);
  assert.equal(get(result,'weekend').a.value, -2000);
  assert.equal(get(result,'weekend').b.value, -500);
  assert.equal(get(result,'weekend').delta, 1500);
  assert.equal(result.heartSource, 'joint');
  assert.equal(get(result,'heart').delta, 5);
});

test('keeps missing values unknown and converts supported weight units', () => {
  const h = blank();
  h.apple.mass.push({date:date(1), value:100, unit:'lb'}, {date:date(2), value:100, unit:'lbs'});
  h.apple.steps.push({date:date(1), source:'watch', count:100});
  const p = prepare(h,date(40));
  assert.equal(p.weights[0].kg,45.359237);
  assert.equal(p.weights[1].kg,45.359237);
  const result = compare(p,{a:period(5,18), b:period(19,32), source:'watch'});
  for (const row of result.rows) {
    assert.equal(row.a.value,null);
    assert.equal(row.b.value,null);
    assert.equal(row.delta,null);
  }
  assert.equal(result.ranked.length,0);
  const empty = prepare(blank(),date(40));
  assert.equal(empty.first,null);
  assert.equal(empty.last,null);
  assert.equal(compare(empty,{a:period(1,14), b:period(15,28), source:''}).ranked.length,0);
});

test('date milestones never attach a single weight to a day', () => {
  const h = blank();
  h.apple.mass.push({date:date(1), value:90, unit:'kg'}, {date:date(1), value:100, unit:'kg'});
  const p = prepare(h,date(20));
  assert.equal(p.weights.length, 2);
  assert.equal(p.milestones.length, 1);
  assert.equal(Object.hasOwn(p.milestones[0], 'kg'), false);
});
