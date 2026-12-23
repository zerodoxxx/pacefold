import {test} from 'node:test';
import assert from 'node:assert/strict';
import './metrics.js';
const m = globalThis.HistoryMetrics;
const data = {apple:{sleep:[{date:'2024-02-28',minutes:300},{date:'2024-02-29',minutes:420}],steps:[{source:'Watch',date:'2024-02-28',count:0},{source:'Watch',date:'2024-02-29',count:100},{source:'Phone',date:'2024-02-29',count:999}],mass:[{date:'2024-02-29',value:70,unit:'kg'}]},strong:{sessions:[{start:'2024-02-28 09:00:00',sets:[{exercise:'Press',reps:5,load:20},{exercise:'Press',reps:8,load:30},{exercise:'Row',reps:5,load:100}]},{start:'2024-02-29 09:00:00',sets:[{exercise:'Press',reps:5,load:25},{exercise:'Press',reps:5,load:0}]}]}};
const filters = {from:'2024-02-28',to:'2024-02-29',source:'Watch',exercise:'Press',reps:5};
test('workout counts cover all exercises and never compare unknown loads',()=>{
 const s=m.summary(data,filters);
 assert.equal(s.recordedSets,5);
 assert.equal(s.sessionsPerWeek,7);
 assert.equal(s.best,undefined);
 assert.equal(m.summary(data,{...filters,exercise:null}).recordedSets,5);
 assert.equal(m.summary(data,{...filters,from:'2024-03-01',to:'2024-03-02'}).recordedSets,null);
 assert.equal(m.bestSource(data,[{from:'2024-02-28',to:'2024-02-29'}]),'Watch');
 assert.equal(m.bestSource(data,[{from:'2024-02-29',to:'2024-02-29'}]),'Phone');
 assert.equal(m.bestSource(data,[{from:'2024-03-01',to:'2024-03-02'}]),null);
 assert.equal(m.summary(data,{...filters,source:'Phone'}).steps,999);
 // An overlapping pair must not count the same source-day twice.
 assert.equal(m.bestSource(data,[{from:'2024-02-28',to:'2024-02-29'},{from:'2024-02-29',to:'2024-02-29'}]),'Watch');
});
test('inclusive leap-day window preserves zero and selected exercise evidence',()=>{
 const s=m.summary(data,filters);
 assert.equal(s.days,2); assert.equal(s.sleepDays,2); assert.equal(s.sleepMinutes,360);
 assert.equal(s.stepDays,2); assert.equal(s.steps,50);
 assert.equal(s.sessions,2); assert.equal(s.trainingDays,2); assert.equal(s.sets.length,4);
 assert.deepEqual(s.mass,[{date:'2024-02-29',value:70,unit:'kg'}]);
});
test('missing differs from zero and invalid dates fail',()=>{
 const s=m.summary(data,{...filters,from:'2024-03-01',to:'2024-03-02'});
 assert.equal(s.sessions,null); assert.equal(s.sleepMinutes,null); assert.equal(s.steps,null);
 assert.equal(s.stepDays,0); assert.deepEqual(s.mass,[]);
 assert.equal(m.summary(data,{...filters,from:'2024-02-30'}),null);
 assert.equal(m.summary(data,{...filters,from:'2024-03-01'}),null);
 assert.equal(m.summary(data,{...filters,to:'2024-02-28'}).steps,0);
});
test('full calendar months include empty gaps and actual leap month length',()=>{
 const extended=structuredClone(data); extended.apple.mass.push({date:'2024-04-01',value:70,unit:'kg'});
 const months=m.months(extended,filters);
 assert.deepEqual(months.map(x=>[x.from,x.to,x.days]),[['2024-04-01','2024-04-30',30],['2024-03-01','2024-03-31',31],['2024-02-01','2024-02-29',29]]);
 assert.equal(months[1].sleepMinutes,null);
});
test('defaults choose most covered source and exercise and comparable repetitions',()=>{
 assert.deepEqual(m.bounds(data),{first:'2024-02-28',last:'2024-02-29'});
 assert.deepEqual(m.defaults(data),{a:{from:'2024-02-02',to:'2024-02-29'},b:{from:'2024-01-05',to:'2024-02-01'},source:'Watch',exercise:'Press',reps:5});
 const empty={apple:{sleep:[],steps:[],mass:[]},strong:{sessions:[]}};
 assert.deepEqual(m.bounds(empty),{first:null,last:null});
 assert.equal(m.defaults(empty).a.from,null); assert.deepEqual(m.months(empty,{}),[]);
});
