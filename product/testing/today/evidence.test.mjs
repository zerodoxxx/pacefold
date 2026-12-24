import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readings, summarize} from '../../live/today/evidence.js';
const context = history => ({today:()=> '2024-03-10', history, get:()=>({days:[]})});
test('phone observations retain new measurements including recorded zero',()=>{
 const day={date:'2024-03-10',restingHeartRateBpm:61.5,hrvSDNNMs:0,activeEnergyKcal:0,weightKg:70.2};
 const ctx={today:()=> '2024-03-10',history:{},get:()=>({version:2,days:[day],events:[]})};
 assert.deepEqual(readings(ctx).phone,[day]);
});
test('stale observations keep dates and overlapping devices remain separate',()=>{
 const ctx=context({apple:{sleep:[{date:'2024-03-01',minutes:0},{date:'2024-03-03',minutes:400},{date:'2024-03-05',minutes:500},{date:'2024-03-11',minutes:700}],steps:[{date:'2024-03-01',source:'Watch',count:0},{date:'2024-03-03',source:'Watch',count:100},{date:'2024-03-05',source:'Watch',count:200},{date:'2024-03-05',source:'Phone',count:9000}]},strong:{sessions:[]}});
 const r=readings(ctx);
 assert.deepEqual([r.sleep.date,r.sleep.value,r.sleep.age,r.sleep.median,r.sleep.days],['2024-03-05',500,5,200,2]);
 assert.deepEqual([r.steps.date,r.steps.value,r.steps.source,r.steps.age,r.steps.median,r.steps.days],['2024-03-05',200,'Watch',5,50,2]);
 const summary=summarize(ctx); assert.equal(summary.steps,200); assert.equal(summary.stepsDate,'2024-03-05');
});
test('invalid and future inputs do not hide recorded zero or create measurements',()=>{
 const ctx=context({apple:{sleep:[{date:'2024-02-30',minutes:600},{date:'2024-03-09',minutes:0},{date:'2024-03-10',minutes:-1}],steps:[{source:'Watch',date:'2024-03-09',count:0},{source:'Watch',date:'2024-03-11',count:999}]},strong:{sessions:[]}});
 const r=readings(ctx); assert.equal(r.sleep.value,0); assert.equal(r.steps.value,0); assert.equal(r.sleep.median,null); assert.equal(r.steps.days,0);
 assert.equal(readings(context({})).sleep,null);
});
test('sessions, original weight units and iPhone observations retain their own dates',()=>{
 const ctx={today:()=> '2024-03-10',history:{apple:{mass:[{date:'2024-03-01',value:160,unit:'lb'},{date:'2024-03-11',value:70,unit:'kg'},{date:'2024-02-01',value:72,unit:'kg'}]},strong:{sessions:[{start:'2024-03-04 08:00:00',sets:[{},{}]},{start:'2024-03-05 08:00:00',sets:[{}]},{start:'2024-03-05 18:00:00',sets:[{}]},{start:'2024-03-11 08:00:00'}]}},get:()=>({days:[{date:'2024-03-10',steps:0,sleepMinutes:0,workouts:1},{date:'2024-03-03',steps:999},{date:'2024-03-11',steps:999}]})};
 const r=readings(ctx); assert.equal(r.recentSessions.length,3); assert.deepEqual(r.mass.map(x=>x.unit),['lb','kg']); assert.deepEqual(r.phone,[{date:'2024-03-10',sleepMinutes:0,steps:0,workouts:1}]);
 assert.deepEqual(summarize(ctx),{workoutsLast7Days:3,lastWorkoutDate:'2024-03-05'});
});
test('the last weight recorded on the same date leads the briefing and summary',()=>{
 const ctx=context({apple:{mass:[{date:'2024-03-02',value:70,unit:'kg'},{date:'2024-03-02',value:71,unit:'kg'}]}});
 assert.deepEqual(readings(ctx).mass.map(row=>row.value),[71,70]);
 assert.equal(summarize(ctx).weightKg,71);
});
test('summary contains only numeric measurements and observation dates',()=>{
 const ctx=context({apple:{sleep:[{date:'2024-03-09',minutes:420}],steps:[{date:'2024-03-09',count:42,source:'Private source'}],mass:[{date:'2024-03-01',value:70,unit:'kg'}]},strong:{sessions:[]}});
 assert.deepEqual(summarize(ctx),{sleepMinutes:420,sleepDate:'2024-03-09',steps:42,stepsDate:'2024-03-09',weightKg:70,weightDate:'2024-03-01'});
});
test('expanded phone readings retain known fields and zero without inventing missing values',()=>{
 const ctx={today:()=> '2024-03-10',history:{},get:()=>({version:3,days:[{date:'2024-03-10',walkingRunningKm:1.5,proteinG:0,heartRateBpm:65,oxygenPercent:-1,unknownPrivate:55}],events:[]})};
 assert.deepEqual(readings(ctx).phone,[{date:'2024-03-10',walkingRunningKm:1.5,proteinG:0,heartRateBpm:65}]);
});
