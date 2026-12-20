import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareContext, analyze, compareExperiment, summarize} from '../../live/insights/analysis.js';
const day = n => `2026-06-${String(n).padStart(2,'0')}`;
const context = (days, history = {}, quit = {}, transfer = {}) => ({history, today:()=>day(25), get:id=>({today:{days},quit,transfer}[id] || {})});
const find = (result, factor, outcome) => result.discovery.comparisons.find(x=>x.factor===factor && x.outcome===outcome);

test('explicit habit answers pair with next day, skipped and future answers are excluded', () => {
  const days = {};
  for (let i=1;i<=21;i++) days[day(i)] = {energy:i%2 ? 'Low':'High'};
  for (let i=1;i<=19;i+=2) days[day(i)].habits={eveningWalk:i<=9};
  days[day(20)].habits={}; days[day(25)]={habits:{eveningWalk:true},energy:'High'};
  const data=prepareContext(context(days));
  const result=analyze(data,{from:day(1),to:day(21)});
  const comparison=find(result,'eveningWalk','energy');
  assert.equal(comparison.first.n,5); assert.equal(comparison.second.n,5);
  assert.equal(comparison.first.high,5); assert.equal(comparison.second.high,5);
  assert.equal(comparison.from,day(2)); assert.equal(comparison.to,day(20));
  assert.equal(result.discovery.energyDays,21); assert.equal(data.to,day(21));
  assert.equal(summarize(context(days)).energyDays,21);
});

test('comparisons retain selected sleep source and pair same-day energy', () => {
  const days={}, xml=[], phone=[];
  for (let i=1;i<=10;i++) {
    days[day(i)]={energy:i<=5?'Low':'High'};
    xml.push({date:day(i),minutes:i<=5?300:500});
    phone.push({date:day(i),sleepMinutes:i<=5?600:200});
  }
  days[day(25)]={energy:'High'};
  const data=prepareContext(context(days,{apple:{sleep:xml}}, {}, {days:phone}));
  const filter={from:day(1),to:day(10),sleepSource:'Apple XML'};
  const first=find(analyze(data,filter),'sleep','energy');
  const second=find(analyze(data,{...filter,sleepSource:'iPhone transfer'}),'sleep','energy');
  assert.equal(first.difference,100); assert.equal(second.difference,-100);
  assert.equal(first.first.n,5); assert.equal(first.second.n,5);
  assert.equal(first.from,day(1)); assert.equal(first.to,day(10));
});

test('smoked event overrides smoke-free check-in while silent dates stay unknown', () => {
  const days={}, events=[], smokeFreeDates=[];
  const noon = n => new Date(2026, 5, n, 12).toISOString();
  for (let i=1;i<=19;i+=2) {
    const smoked=i<=9;
    days[day(i+1)]={energy:smoked?'High':'Low'};
    if (smoked) events.push({id:`event-${i}`,at:noon(i),kind:'smoked'});
    smokeFreeDates.push(day(i));
  }
  const duplicate={id:'event-1',at:noon(23),kind:'smoked'};
  const data=prepareContext(context(days,{}, {events,smokeFreeDates}, {events:[duplicate]}));
  const comparison=find(analyze(data,{from:day(1),to:day(24)}),'smoking','energy');
  assert.equal(comparison.first.n,5); assert.equal(comparison.second.n,5);
  assert.equal(comparison.difference,100);
  assert.equal(data.journal.smoking.has(day(23)),false);
});

test('experiment outcomes respect selected source and completed days', () => {
  const history={apple:{sleep:Array.from({length:6},(_,i)=>({date:day(i+1),minutes:300+i*10}))},
    strong:{sessions:[{start:day(2)+' 09:00'},{start:day(4)+' 09:00'},{start:day(4)+' 18:00'},{start:day(25)+' 09:00'}]}};
  const data=prepareContext(context({},history));
  const bedtime=compareExperiment(data,'none',{from:day(4),to:day(6),habit:'bedtime'},'Apple XML');
  assert.equal(bedtime.sleep.before.median,310); assert.equal(bedtime.sleep.during.median,340);
  assert.equal(bedtime.sleep.difference,30);
  assert.deepEqual(compareExperiment(data,'none',{from:day(4),to:day(6),habit:'training'}).training,{before:1,during:1});
});

test('duplicate and impossible sleep totals do not enter discovery or experiment', () => {
  const days={}, sleep=[];
  for (let i=1;i<=12;i++) {
    days[day(i)]={energy:i<=6?'Low':'High'};
    sleep.push({date:day(i),minutes:i===1?1500:i<=6?300:500});
  }
  sleep.push({date:day(2),minutes:400});
  const data=prepareContext(context(days,{apple:{sleep}}));
  const comparison=find(analyze(data,{from:day(1),to:day(12),sleepSource:'Apple XML'}),'sleep','energy');
  assert.equal(comparison.first.n,6); assert.equal(comparison.second.n,4);
  assert.equal(comparison.difference,null);
  const exp=compareExperiment(data,'none',{from:day(7),to:day(12),habit:'bedtime'},'Apple XML');
  assert.equal(exp.sleep.before.n,4); assert.equal(exp.sleep.during.n,6);
});
