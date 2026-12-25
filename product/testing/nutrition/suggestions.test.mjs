import { test } from 'node:test';
import assert from 'node:assert/strict';
import { read, shift } from '../../live/nutrition/model.js';
import { recordedSummary, recentWeight } from '../../live/nutrition/suggestions.js';

test('summary uses completed days only and does not expose food names or notes', () => {
  const state = read({});
  const today = '2026-12-25';
  state.days[shift(today, -1)] = { complete: true, foods: [{name:'private marker',unit:'portion',quantity:1,kcal:0,proteinG:0}] };
  state.days[shift(today, -8)] = { complete: true, foods: [{name:'second',unit:'portion',quantity:1,kcal:2000,proteinG:100}] };
  state.days[shift(today, -9)] = { complete: false, foods: [{name:'ignored',unit:'portion',quantity:1,kcal:3000,proteinG:200}] };
  const result = recordedSummary(state, [], today);
  assert.equal(result.completeDays, 2);
  assert.equal(result.meanKcal, 1000);
  assert.equal(result.meanProteinG, 50);
  assert.equal(result.kgPerWeek, null);
  assert.equal(result.maintenanceKcal, null);
  assert.equal(JSON.stringify(result).includes('private marker'), false);
});

test('recent weight prefers the newer valid phone measurement and never the future', () => {
  const today = '2026-12-25', state = read({});
  const apple = [{date:'2026-12-22',value:70,unit:'kg'}];
  const phone = {days:[{date:'2026-12-24',weightKg:71},{date:'2026-12-26',weightKg:2}]};
  assert.deepEqual(recentWeight(state, apple, phone, today), {date:'2026-12-24',kg:71,source:'Phone'});
  assert.equal(recentWeight(state, apple, {days:[{date:'2026-12-01',weightKg:60}]}, today).source, 'Apple');
});
