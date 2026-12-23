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

// The shortcuts must keep the weight anchor even when another source is newer.
test('Journey shortcuts compare recorded endpoints without using a later step as weight', async () => {
  const {mount} = await import('../../live/journey/index.js');
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.value = ''; this.attrs = {}; this.textContent = ''; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener(key, fn) { this.listeners[key] = fn; }
    trigger(key) { this.listeners[key]?.({target:this}); }
  }
  const document = globalThis.document;
  globalThis.document = {createElement: tag => new Element(tag), createElementNS: (_,tag) => new Element(tag), createTextNode: text => { const n = new Element('#text'); n.textContent = text; return n; }};
  const all = node => [node, ...node.children.flatMap(all)];
  try {
    const host = new Element('main');
    mount(host, {today: () => '2026-12-31', go:()=>{}, history:{apple:{
      mass:[{date:'2026-01-01',value:80,unit:'kg'}, {date:'2026-01-01',value:81,unit:'kg'}, {date:'2026-10-01',value:75,unit:'kg'}],
      steps:[{date:'2026-12-01',count:1234,source:'Watch'}]
    }, strong:{}}});
    const find = text => all(host).find(node => node.textContent === text);
    const inputs = () => all(host).filter(node => node.tagName === 'input');
    find('Beginning vs latest').trigger('click');
    assert.deepEqual(inputs().map(node => node.value), ['2026-01-01','2026-01-28','2026-11-04','2026-12-01']);
    const pick = all(host).find(node => node.attrs['aria-label'] === 'Earlier weight milestone');
    pick.value = '0'; pick.trigger('change');
    find('Compare with latest weight').trigger('click');
    assert.deepEqual(inputs().map(node => node.value), ['2025-12-05','2026-01-01','2026-09-04','2026-10-01']);
    // Two points on one day must stay independently inspectable.
    const active = () => all(host).find(node => node.className === 'journey-active-weight').textContent;
    assert.equal(active(), '75.0 kg');
    find('Previous reading').trigger('click');
    assert.equal(active(), '81.0 kg');
    assert.ok(find('Same day as the previous reading'));
    find('Previous reading').trigger('click');
    assert.equal(active(), '80.0 kg');
    assert.ok(find('First reading'));
    find('Next reading').trigger('click');
    assert.equal(active(), '81.0 kg');
    assert.deepEqual(inputs().map(node => node.value), ['2025-12-05','2026-01-01','2026-09-04','2026-10-01']);
    find('Reset periods').trigger('click');
    assert.equal(active(), '75.0 kg');
    const short = new Element('main');
    mount(short, {today: () => '2026-01-31', go:()=>{}, history:{apple:{mass:[
      {date:'2026-01-01',value:80,unit:'kg'}, {date:'2026-01-20',value:79,unit:'kg'}
    ]}, strong:{}}});
    const shortFind = text => all(short).find(node => node.textContent === text);
    assert.equal(shortFind('Beginning vs latest').disabled, true);
    assert.ok(shortFind('Beginning vs latest needs at least 56 days of history.'));
    shortFind('Compare with latest weight').trigger('click');
    assert.ok(shortFind('These periods overlap, so ranked differences are unavailable.'));
  } finally { globalThis.document = document; }
});
