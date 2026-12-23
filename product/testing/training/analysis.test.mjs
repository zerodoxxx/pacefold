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

test('workout overview combines comparable movement changes without selecting a lift', () => {
  const dates=['2026-11-01','2026-11-03','2026-12-01','2026-12-03'];
  const rows=dates.map((date,i)=>({start:date+' 10:00:00',sets:[
    {exercise:'Bench Press',reps:5,load:i<2?100:110,unit:'kg'},
    {exercise:'Overhead Press',reps:5,load:i<2?50:60,unit:'kg'},
    {exercise:'Leg Curl',reps:5,load:20},
    {exercise:'Mystery Exercise',reps:5,load:20},
    ...(i===0 ? [{exercise:'Row',reps:5,load:30,unit:'kg'}] : [])
  ]}));
  rows[0].sets.push({exercise:'Bench Press',reps:8,load:45,unit:'kg'});
  rows[2].sets.push({exercise:'Bench Press',reps:8,load:55,unit:'kg'});
  rows.push({start:'2026-11-01 12:00:00',sets:[{exercise:'Row',reps:5,load:30,unit:'kg'}]});
  const ctx=context(rows); const result=analyze(ctx);
  const push=result.groups.find(g=>g.name==='Push'), pull=result.groups.find(g=>g.name==='Pull'), legs=result.groups.find(g=>g.name==='Legs');
  assert.ok(Math.abs(push.changePct-15)<1e-8); assert.equal(push.comparable,2);
  assert.equal(pull.periods[0].days,1); assert.equal(pull.periods[0].sets,2);
  assert.equal(legs.periods[0].days,2); assert.equal(legs.periods[0].setsPerDay,1);
  assert.equal(legs.changePct,null); assert.deepEqual(result.unclassified,['Mystery Exercise']);
  assert.equal(result.periods[0].sessions,3); assert.equal(result.periods[0].sessionsPerWeek,0.75);
  const inspected=analyze(ctx,ranges,{exercise:'Bench Press',reps:8});
  assert.equal(inspected.lifts.find(l=>l.exercise==='Bench Press').reps,8);
  assert.deepEqual(inspected.groups,result.groups);
  assert.deepEqual(result.unitCandidates,['Leg Curl','Mystery Exercise']);
});

test('bulk unit candidates exclude saved, conflicting, unsupported and explicitly labelled lifts', () => {
  const sets=[
    {exercise:'Squat',reps:5,load:40}, {exercise:'Squat',reps:5,load:41,unit:'kg'},
    {exercise:'Row',reps:5,load:40}, {exercise:'Row',reps:5,load:41,unit:'stones'},
    {exercise:'Bench Press',reps:5,load:40}, {exercise:'Leg Curl',reps:5,load:40},
    {exercise:'Invalid',reps:0,load:40},
  ];
  const training={version:1,waist:{},preferences:{units:[{exercise:'Bench Press',unit:'kg',ranges}]}};
  const result=analyze(context([{start:'2026-11-01 10:00:00',sets}],[],training));
  assert.deepEqual(result.unitCandidates,['Leg Curl']);
  assert.equal(result.groups.find(x=>x.name==='Pull').changePct,null);
  assert.equal(result.groups.find(x=>x.name==='Pull').periods[1].daysPerWeek,null);
});

test('period set totals count recorded named sets once, including unknown loads and movements', () => {
  const rows=[
    {start:'2026-11-01 10:00:00',sets:[{exercise:'Bench Press',reps:5,load:10},{exercise:'Mystery',reps:null,load:null},{exercise:'  ',reps:5,load:10},{}]},
    {start:'2026-11-01 12:00:00',sets:[{exercise:'Leg Curl',reps:5,load:10}]},
    {start:'2026-12-01 10:00:00',sets:[{exercise:'Row',reps:5,load:10},{exercise:'Mystery',reps:0,load:0}]},
    {start:'2026-01-01 10:00:00',sets:[{exercise:'Squat'}]},
    {start:'2027-01-01 10:00:00',sets:[{exercise:'Squat'}]},
    {start:'invalid',sets:[{exercise:'Squat'}]},
  ];
  assert.deepEqual(analyze(context(rows)).periods.map(period=>period.sets),[3,2]);
  assert.deepEqual(analyze(context()).periods.map(period=>period.sets),[0,0]);
});
