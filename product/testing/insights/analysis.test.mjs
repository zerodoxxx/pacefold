import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare, prepareContext, analyze, compareExperiment, summarize, shift} from '../../live/insights/analysis.js';

const day = n => `2026-01-${String(n).padStart(2, '0')}`;
const history = () => ({apple:{steps:Array.from({length:15},(_,i)=>({source:'Watch',date:day(i+1),count:(i+1)*100})), sleep:Array.from({length:6},(_,i)=>({date:day(i+1),minutes:i<3?300:480})), mass:[{date:'2001-01-01'}]}, strong:{sessions:[1,3,5,10,12,14].map(n=>({start:`${day(n)} 10:00:00`,sets:[{exercise:'Press',reps:5,load:n<8?20:18,unit:'kg'},{exercise:'Press',reps:8,load:900}]}))}});
const filters = {from:day(1),to:day(15),source:'Watch',exercise:'Press',reps:5};

test('coverage, equal halves, matching lift and odd middle day',()=>{
 const data=prepare(history(),'2026-02-01'), result=analyze(data,filters);
 assert.deepEqual([data.from,data.to,data.sources[0]],[day(1),day(15),'Watch']);
 assert.equal(result.days,15); assert.equal(result.stepDays,15); assert.equal(result.medianSteps,800);
 assert.equal(result.early.to,day(7)); assert.equal(result.late.from,day(9));
 assert.equal(result.early.perWeek,3); assert.equal(result.late.perWeek,3);
 assert.equal(result.retention,0.9); assert.equal(result.early.median,20); assert.equal(result.late.median,18);
 assert.equal(result.routine.trained.n,6); assert.equal(result.routine.other.n,9); assert.equal(result.routine.difference,-50);
 const sparse = analyze(data,{...filters,to:day(4)});
 assert.equal(sparse.routine.difference,null); assert.equal(sparse.routine.trained.median,null);
});

test('sleep pairs with the following recorded day and missing values are excluded',()=>{
 const h=history(); h.apple.steps=h.apple.steps.filter(x=>x.date!==day(2));
 let r=analyze(prepare(h,'2026-02-01'),filters);
 assert.equal(r.sleep.lower.n,2); assert.equal(r.sleep.upper.n,3); assert.equal(r.sleep.difference,null);
 h.apple.steps.push({source:'Watch',date:day(2),count:200});
 r=analyze(prepare(h,'2026-02-01'),filters);
 assert.equal(r.sleep.lower.median,300); assert.equal(r.sleep.upper.median,600); assert.equal(r.sleep.difference,300);
 assert.equal(r.sleep.lower.logged,1); assert.equal(r.sleep.upper.logged,1);
});

test('source selection, invalid entries and empty dates do not fabricate observations',()=>{
 const h=history(); h.apple.steps.push({source:'Phone',date:day(1),count:999},{source:'Watch',date:'2026-02-30',count:40},{source:'Watch',date:'2026-01-20',count:-1});
 const data=prepare(h,'2026-01-16'); assert.equal(data.sources[0],'Watch');
 assert.equal(analyze(data,{...filters,source:'Phone'}).stepDays,1);
 assert.equal(analyze(data,{...filters,to:'2026-01-16'}),null);
 assert.equal(analyze(data,{...filters,from:'2026-02-30'}),null);
 assert.equal(prepare({apple:{mass:[{date:day(1)}]}},'2026-02-01').from,null);
 assert.equal(shift('2026-02-30',1),null); assert.equal(shift('0001-01-01',-1),null);
});

test('experiment uses full source history and equally long preceding window',()=>{
 const data=prepare(history(),'2026-02-01');
 const result=compareExperiment(data,'Watch',{from:day(9),to:day(12)});
 assert.deepEqual([result.before.from,result.before.to,result.before.n,result.before.median],[day(5),day(8),4,650]);
 assert.equal(result.during.median,1050); assert.equal(result.difference,400);
 assert.equal(compareExperiment(data,'Watch',{from:'0001-01-01',to:'0001-01-03'}),null);
 assert.equal(compareExperiment(data,'Phone',{from:day(9),to:day(12)}).difference,null);
});

test('an ongoing experiment counts completed days only, even with future records', () => {
  const data = prepare(history(), day(6));
  const result = compareExperiment(data, 'Watch', {from:day(4), to:day(7)});
  assert.equal(result.during.n, 2);
  assert.equal(result.difference, null);
});

test('briefing contains only numeric, boolean or date values without names',()=>{
 const h=history(); h.apple.steps.forEach(x=>x.source='Private source');
 const summary=summarize({history:h,today:()=> '2026-02-01'});
 assert.ok(summary); assert.ok(Object.values(summary).every(x=>typeof x==='number' && Number.isFinite(x) || typeof x==='boolean' || typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x)));
 assert.ok(!JSON.stringify(summary).includes('Private source')); assert.equal(summarize({history:{},today:()=> '2026-02-01'}),null);
});

test('fictional phone transfer supplies independent steps, sleep and briefing', async () => {
 const {readFile} = await import('node:fs/promises');
 const fixture = JSON.parse(await readFile(new URL('../../../apple/Tests/fictional.json', import.meta.url), 'utf8'));
 const data = prepare({}, '2026-12-22', fixture.days);
 const r = analyze(data, {from:'2026-12-20',to:'2026-12-20',source:'iPhone transfer'});
 assert.deepEqual(data.sources,['iPhone transfer']); assert.deepEqual(data.sleepSources,['iPhone transfer']);
 assert.equal(r.stepDays,1); assert.equal(r.medianSteps,3200); assert.equal(r.sleepDays,1); assert.equal(r.medianSleepMinutes,90);
 const summary = summarize({history:{},today:()=> '2026-12-22',get:id=>id === 'transfer' ? fixture : {}});
 assert.equal(summary.recordedStepDays,1); assert.equal(summary.recordedSleepDays,1); assert.equal(summary.medianSleepMinutes,90);
});

test('phone and XML sources stay separate and ignore unfinished, invalid or duplicate days',()=>{
 const xml = {apple:{steps:[{source:'iPhone transfer',date:day(2),count:700}],sleep:[{date:day(2),minutes:400}]}};
 const phone = [{date:day(2),steps:0,sleepMinutes:0},{date:day(3),steps:1000,sleepMinutes:9999},
   {date:day(4),steps:-1,sleepMinutes:2.5},{date:day(5),steps:20},{date:day(5),steps:30},{date:day(6),steps:100,sleepMinutes:100}, {date:day(1),workouts:2}];
 const data=prepare(xml,'2026-01-06',phone), phoneSource=data.sources.find(x=>x !== 'iPhone transfer');
 assert.ok(phoneSource); assert.deepEqual(data.sleepSources,['Apple XML','iPhone transfer']);
 const filter={from:day(1),to:day(5),source:phoneSource,sleepSource:'iPhone transfer'};
 const p=analyze(data,filter); assert.equal(p.stepDays,2); assert.equal(p.medianSteps,500); assert.equal(p.sleepDays,1); assert.equal(p.medianSleepMinutes,0);
 const x=analyze(data,{...filter,source:'iPhone transfer',sleepSource:'Apple XML'});
 assert.equal(x.medianSteps,700); assert.equal(x.medianSleepMinutes,400);
 const mixed=analyze(data,{...filter,source:phoneSource,sleepSource:'Apple XML'});
 assert.equal(mixed.medianSteps,500); assert.equal(mixed.medianSleepMinutes,400);
});


test('load progress requires consistent known or confirmed units and matching recorded days',()=>{
 const h=history();
 h.strong.sessions.forEach((s,i)=>{ s.sets[0].load=i<3?50:110; delete s.sets[0].unit; });
 const data=prepare(h,'2026-02-01');
 let result=analyze(data,filters);
 assert.equal(result.retention,null); assert.equal(result.sets,12);
 h.strong.sessions.forEach((s,i)=>s.sets[0].unit=i<3?'kg':'lb');
 result=analyze(prepare(h,'2026-02-01'),filters); assert.equal(result.retention,null);
 h.strong.sessions.forEach(s=>delete s.sets[0].unit);
 const training={version:1,preferences:{units:[{exercise:'Press',unit:'kg',ranges:[{from:day(1),to:day(7)},{from:day(9),to:day(15)}]}]}};
 const confirmed=prepareContext({history:h,today:()=> '2026-02-01',get:key=>key==='training'?training:{}});
 result=analyze(confirmed,filters); assert.equal(result.retention,2.2); assert.equal(result.early.median,50); assert.equal(result.late.median,110);
 confirmed.training.preferences.units[0].ranges[1].to=day(12);
 assert.equal(analyze(confirmed,filters).retention,null);
 assert.equal(analyze(confirmed,{...filters,reps:12}).retention,null);
});

test('confirmed loads compare session medians and need two distinct dates per half',()=>{
 const h=history();
 h.strong.sessions.forEach((s,i)=>{ s.sets=[{exercise:'Press',reps:5,load:i<3?10:20,unit:'kg'},{exercise:'Press',reps:5,load:i<3?30:60,unit:'kg'}]; });
 let r=analyze(prepare(h,'2026-02-01'),filters);
 assert.equal(r.early.median,20); assert.equal(r.late.median,40); assert.equal(r.retention,2);
 h.strong.sessions[1].start=h.strong.sessions[0].start;
 h.strong.sessions[2].start=h.strong.sessions[0].start;
 r=analyze(prepare(h,'2026-02-01'),filters);
 assert.equal(r.retention,null); assert.equal(r.early.liftDays,1);
});
