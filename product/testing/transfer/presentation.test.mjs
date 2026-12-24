import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readingGroups, sessionSummary} from '../../live/transfer/index.js';
test('phone import presents recorded metrics by group, including zero', () => {
  const groups = readingGroups({steps:0, proteinG:5, weightKg:70});
  assert.deepEqual([...groups.keys()], ['Activity', 'Body', 'Nutrition']);
  assert.match(groups.get('Activity').join(' '), /steps 0/i);
  assert.match(groups.get('Nutrition').join(' '), /protein 5 g/i);
});
test('Strong preview keeps exercise and missing loads visible without invented units', () => {
  const summary = sessionSummary([{exercise:'Squat',reps:5,load:45},{exercise:'Plank',reps:null,load:null}]);
  assert.match(summary, /Squat.*5 reps.*45/);
  assert.match(summary, /Plank.*not recorded/i);
  assert.doesNotMatch(summary, /kg|lb/);
});
