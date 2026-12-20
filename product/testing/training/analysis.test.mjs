import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyze, windows, summarize, readTraining} from '../../live/training/analysis.js';

const today = '2026-12-21';
const ranges = windows(today);
const session = (date, reps, load, unit) => ({start:date+' 10:00:00',sets:[{exercise:'Squat',reps,load,...(unit ? {unit} : {})}]});
const context = (sessions=[], mass=[], training={}, nutrition={}) => ({today:()=>today,history:{strong:{sessions},apple:{mass}},get:id=>id==='training'?training:nutrition});

test('different reps or unknown units never manufacture a direction', () => {
  const mismatch = context([session('2026-11-01',5,60),session('2026-12-01',8,60)]);
  assert.equal(analyze(mismatch).lifts[0].delta,null);
  const unknown = context([session('2026-11-01',5,60),session('2026-11-03',5,60),session('2026-12-01',5,65),session('2026-12-03',5,65)]);
  const lift=analyze(unknown).lifts[0];
  assert.equal(lift.issue,'unknown'); assert.equal(lift.delta,null); assert.equal(lift.periods[0].sessions[0].loads[0],60);
});

test('confirmed matching reps compare session medians and respect date scope', () => {
  const sessions=[session('2026-11-01',5,60),session('2026-11-03',5,62),session('2026-12-01',5,65),session('2026-12-03',5,67)];
  sessions[0].sets.push({exercise:'Squat',reps:5,load:80});
  const training={version:1,waist:{},preferences:{units:[{exercise:'Squat',unit:'kg',ranges}],keyLifts:['Squat']}};
  const result=analyze(context(sessions,[],training));
  assert.equal(result.lifts[0].periods[0].sessions[0].median,70);
  assert.equal(result.lifts[0].periods[0].median,66);
  assert.equal(result.lifts[0].delta,0);
  assert.equal(summarize(context(sessions,[],training)).comparableLifts,1);
  training.preferences.units[0].ranges=[{from:'2026-11-03',to:'2026-11-23'},ranges[1]];
  assert.equal(analyze(context(sessions,[],training)).lifts[0].issue,'unknown');
});

test('mixed and unsupported units cannot be confirmed away', () => {
  const sessions=[session('2026-11-01',5,60,'kg'),session('2026-11-03',5,60,'kg'),session('2026-12-01',5,65,'lb'),session('2026-12-03',5,65,'lb')];
  assert.equal(analyze(context(sessions)).lifts[0].issue,'mixed');
  sessions[3].sets[0].unit='stones';
  const training={version:1,waist:{},preferences:{units:[{exercise:'Squat',unit:'kg',ranges}]}};
  assert.equal(analyze(context(sessions,[],training)).lifts[0].issue,'unsupported');
});

test('rep group selection uses coverage and exposes alternatives', () => {
  const sessions=[session('2026-11-01',5,60,'kg'),session('2026-11-03',5,60,'kg'),session('2026-12-01',5,65,'kg'),session('2026-12-03',5,65,'kg')];
  sessions[0].sets.push({exercise:'Squat',reps:8,load:40,unit:'kg'});
  sessions[2].sets.push({exercise:'Squat',reps:8,load:42,unit:'kg'});
  const ctx=context(sessions);
  assert.equal(analyze(ctx).lifts[0].reps,5);
  const selected=analyze(ctx,ranges,{exercise:'Squat',reps:8}).lifts[0];
  assert.equal(selected.issue,'sparse'); assert.deepEqual(selected.repOptions,[5,8]);
});

test('weights prefer Nutrition, conflicting Apple days are omitted, waist and gaps are dated', () => {
  const mass=[{date:'2026-11-01',value:70,unit:'kg'},{date:'2026-11-01',value:70,unit:'kg'},{date:'2026-11-02',value:70,unit:'kg'},{date:'2026-11-02',value:74,unit:'kg'},{date:'2026-12-03',value:154.323583529,unit:'lb'},{date:'2027-01-01',value:99,unit:'kg'}];
  const training={version:1,waist:{'2026-11-01':90,'2026-12-03':88},preferences:{}};
  const nutrition={version:1,days:{'2026-11-01':{kg:72}}};
  const result=analyze(context([session('2026-11-01',5,1),session('2026-12-03',5,1)],mass,training,nutrition));
  assert.equal(result.days.find(x=>x.date==='2026-11-01').source,'Nutrition');
  assert.equal(result.periods[0].kg,72); assert.equal(result.periods[0].weightDays,1);
  assert.ok(Math.abs(result.weightDeltaKg+2)<0.001); assert.equal(result.waistDeltaCm,-2);
  assert.deepEqual(result.gaps,[{before:'2026-11-01',after:'2026-12-03',days:31}]);
  assert.ok(result.warnings.some(x=>x.includes('Future')));
});

test('invalid windows and unsupported saved version fail without overwriting', () => {
  assert.throws(()=>analyze(context(),[{from:'2026-12-01',to:'2026-12-12'},{from:'2026-12-10',to:'2026-12-20'}]));
  assert.throws(()=>readTraining({version:2}));
  assert.deepEqual(readTraining({version:1,extra:{x:1}}).extra,{x:1});
  assert.equal(summarize(context()),null);
});


test('unsupported Nutrition versions and invalid sets are excluded with notice', () => {
  const invalid=session('2026-11-01',0,60,'kg');
  const result=analyze(context([invalid],[{date:'2026-11-01',value:70,unit:'kg'}],{}, {version:2,days:{'2026-11-01':{kg:99}}}));
  assert.equal(result.periods[0].kg,70);
  assert.ok(result.warnings.some(x=>x.includes('Nutrition')));
  assert.ok(result.warnings.some(x=>x.includes('sets')));
  assert.equal(result.periods[1].weekly,null);
});
