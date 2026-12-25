import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveTrainingEdit } from '../../live/training/index.js';

const initial = () => ({version:1, waist:{'2026-12-01':80}, preferences:{keyLifts:[], units:[], future:'keep'}, future:{keep:true}});

test('waist correction can be undone while preserving unknown fields', async () => {
  const writes = [];
  const ctx = {save: async (id, value) => writes.push([id, value])};
  const state = initial();
  const updated = await saveTrainingEdit(ctx, state, {type:'waist', date:'2026-12-01', value:81});
  assert.equal(updated.waist['2026-12-01'], 81);
  const undone = await saveTrainingEdit(ctx, updated, {type:'undo', date:'2026-12-01', previous:80});
  assert.deepEqual(undone, state);
  assert.equal(writes[0][0], 'training');
});

test('key lifts and dated unit confirmation are saved without losing fields', async () => {
  const ctx = {save: async () => {}};
  const state = initial();
  const keys = await saveTrainingEdit(ctx, state, {type:'keys', lifts:['Squat']});
  const ranges = [{from:'2026-10-27',to:'2026-11-23'},{from:'2026-11-24',to:'2026-12-21'}];
  const units = await saveTrainingEdit(ctx, keys, {type:'unit', exercise:'Squat', unit:'kg', ranges});
  assert.deepEqual(units.preferences.keyLifts, ['Squat']);
  assert.deepEqual(units.preferences.units, [{exercise:'Squat', unit:'kg', ranges}]);
  assert.deepEqual(units.future, {keep:true});
  assert.equal(units.preferences.future, 'keep');
  const cleared = await saveTrainingEdit(ctx, units, {type:'clearUnit', exercise:'Squat'});
  assert.deepEqual(cleared.preferences.units, []);
});

test('rejected save keeps original state unchanged', async () => {
  const state = initial();
  const ctx = {save: async () => { throw Error('conflict'); }};
  await assert.rejects(saveTrainingEdit(ctx, state, {type:'waist', date:'2026-12-01', value:90}), /conflict/);
  assert.deepEqual(state, initial());
});

test('bulk confirmation saves eligible lifts once and never overwrites a saved unit', async () => {
  const state = initial();
  const ranges = [{from:'2026-10-27',to:'2026-11-23'},{from:'2026-11-24',to:'2026-12-21'}];
  state.preferences.units = [{exercise:'Bench',unit:'lb',ranges}];
  const writes = [];
  const ctx = {save: async (id, value) => writes.push([id, value])};
  const next = await saveTrainingEdit(ctx, state, {type:'bulkUnits', exercises:['Squat','Bench','Row'], unit:'kg', ranges});
  assert.equal(writes.length, 1);
  assert.deepEqual(next.preferences.units, [{exercise:'Bench',unit:'lb',ranges},{exercise:'Squat',unit:'kg',ranges},{exercise:'Row',unit:'kg',ranges}]);
  assert.equal(state.preferences.units.length, 1);
  await assert.rejects(saveTrainingEdit({save:async()=>{throw Error('conflict')}}, state, {type:'bulkUnits', exercises:['Squat'],unit:'kg',ranges}), /conflict/);
  assert.equal(state.preferences.units.length, 1);
});

// Undo after clearing a confirmation must bring back the whole entry, or a saved field is silently lost.
test('a cleared unit confirmation can be restored as the same entry', async () => {
  const ctx = {save: async () => {}};
  const state = initial();
  const ranges = [{from:'2026-10-27',to:'2026-11-23'},{from:'2026-11-24',to:'2026-12-21'}];
  const entry = {exercise:'Squat', unit:'kg', ranges, future:'keep'};
  state.preferences.units = [entry, {exercise:'Bench', unit:'lb', ranges}];
  const cleared = await saveTrainingEdit(ctx, state, {type:'clearUnit', exercise:'Squat'});
  const restored = await saveTrainingEdit(ctx, cleared, {type:'restoreUnit', entry, index:0});
  assert.deepEqual(restored, state);
});
