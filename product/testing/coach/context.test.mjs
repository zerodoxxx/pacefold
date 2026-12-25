import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createConversation} from '../../live/coach/context.js';
import {formatDay,formatRange} from '../../live/ui.js';
const fixture = () => {
  let requests = 0;
  const ctx = {today:()=> '2024-02-07', history:{apple:{sleep:[{date:'2024-02-05',minutes:420},{date:'2024-02-06',minutes:480}],steps:[{date:'2024-02-05',source:'Phone',count:0},{date:'2024-02-06',source:'Phone',count:20}]},strong:{sessions:[]}}, summary:id=>id==='nutrition'?{todayProteinG:987,templateCount:2}:null, get:()=>({profile:{goals:'SECRET_PRIVATE'}}), ask:()=>{requests++;}};
  return {c:createConversation(ctx),requests:()=>requests};
};
const ask=(c,question,extra={})=>c.ask({question,from:'2024-02-01',to:'2024-02-07',source:'',...extra});
test('historical question does not attribute current snapshot or send private information',()=>{
 const {c,requests}=fixture(); const r=ask(c,'nutrition on 2024-02-05 SECRET_PRIVATE');
 assert.doesNotMatch(r.text,/987|SECRET_PRIVATE/); assert.match(r.text,/historical|unavailable/i); assert.equal(requests(),0);
});
test('follow-up keeps date and topic until date controls change or reset',()=>{
 const {c}=fixture(); assert.match(ask(c,'sleep yesterday').text,/2024-02-06.*Median sleep 8 h /);
 assert.match(ask(c,'why?').text,/2024-02-06.*Median sleep 8 h /);
 c.setDates(); assert.match(ask(c,'why?',{from:'2024-02-05',to:'2024-02-05'}).text,/2024-02-05.*Median sleep 7 h /);
 c.reset(); assert.match(ask(c,'why?').text,/try asking/i);
});
test('new questions use selected dates while follow-ups keep their effective period',()=>{
 const c=createConversation({today:()=> '2026-02-21',history:{strong:{sessions:[{start:'2026-01-03 10:00:00'},{start:'2026-02-04 10:00:00'}]}}});
 const controls={from:'2026-01-01',to:'2026-02-21'};
 assert.equal(ask(c,'sleep last 7 days',controls).range.span,7);
 assert.equal(ask(c,'Why?',controls).range.span,7);
 const workouts=ask(c,'How was my workout frequency?',controls);
 assert.equal(workouts.range.span,52); assert.match(workouts.text,/2 recorded workouts.*Strong/i);
 assert.equal(ask(c,'workouts on 2026-01-03',controls).range.span,1);
 assert.equal(ask(c,'workouts',controls).range.span,52);
 c.setDates(); const empty=ask(c,'Why?',{from:'2026-02-20',to:'2026-02-21'});
 assert.equal(empty.range.span,2); assert.match(empty.text,/Strong/); assert.doesNotMatch(empty.action,/Review a recorded workout/);
 assert.match(ask(c,'workouts on 2026-01-03',controls).text,/\(1 day\)/);
});
test('named sources stay separate, absent evidence and future periods remain explicit',()=>{
 const {c}=fixture(); assert.match(ask(c,'Phone steps on 2024-02-05').text,/Phone: 0/);
 assert.match(ask(c,'sleep on 2024-02-08').text,/dates|future/i);
 assert.match(ask(c,'tell me about penguins').text,/try asking/i);
 assert.match(ask(c,'what about penguins last week?').text,/try asking/i);
});
test('generic share option is based on coverage and excludes local question',()=>{
 const {c,requests}=fixture(); const r=ask(c,'sleep SECRET_PRIVATE');
 assert.deepEqual(r.share,{question:'What can I learn from my recorded sleep during this period?',keys:['Sleep']});
 assert.equal(requests(),0);
});
test('coaching examples use dated evidence and approved preferences',()=>{
 const ctx={today:()=> '2024-02-07',history:{apple:{sleep:[{date:'2024-02-06',minutes:480}]},strong:{sessions:[]}},get:()=>({profile:{goals:'SECRET',preferences:{focus:'Nutrition',availability:'5 minutes'}}}),summary:id=>({training:{asOf:'2024-02-06',comparableLifts:3,improvingLifts:1,decliningLifts:1,weightDeltaKg:2},insights:{from:'2024-02-01',to:'2024-02-07',energyDays:2,supportedPatterns:1},quit:{interventionAttempts:4,knownOutcomes:3,helpedOutcomes:2},nutrition:{todayProteinG:55}}[id] || null)};
 const c=createConversation(ctx), training=ask(c,'Am I getting stronger?');
 assert.match(training.text,/1 improving.*1 declining.*3 comparable/); assert.match(training.text,/body composition/);
 const energy=ask(c,'How are my sleep and energy?'); assert.match(energy.text,/2 of 7 days/); assert.match(energy.text,/Median sleep 8 h /);
 assert.match(ask(c,'What helped with cravings?').text,/2 helped out of 3 known outcomes across 4 attempts/);
 const nutrition=ask(c,'How is my protein intake?'); assert.match(nutrition.text,/55 g/);
 const plan=ask(c,'What should I focus on this morning?'); assert.equal(plan.target,'nutrition'); assert.match(plan.action,/5 minutes/); assert.doesNotMatch(plan.action,/SECRET/);
});
test('inconsistent outcomes and future snapshots do not become evidence',()=>{
 const c=createConversation({today:()=> '2024-02-07',history:{},summary:id=>id==='quit'?{interventionAttempts:1,knownOutcomes:2,helpedOutcomes:3}:{asOf:'2024-02-08',comparableLifts:10,improvingLifts:5,decliningLifts:0}});
 assert.match(ask(c,'What helped with cravings?').text,/unavailable/);
 assert.match(ask(c,'Am I getting stronger?').text,/unavailable/);
});
test('bad rows and broken collections do not hide valid measurements', () => {
  const history = {apple:{sleep:[null,{date:'2024-02-05',minutes:415}],steps:{}},
    strong:{sessions:[null,{start:123},{start:'2024-02-05T12:00'}]}};
  const c = createConversation({today:()=> '2024-02-07',history});
  assert.match(ask(c,'sleep').text,/Median sleep 6 h 55 m /);
  assert.match(ask(c,'steps').text,/Step records are unavailable/);
  assert.match(ask(c,'workouts').text,/1 recorded workout/);
});
test('explanations retain combined evidence and decline unrelated questions and unknown dates', () => {
  const {c}=fixture();
  ask(c,'sleep and energy yesterday');
  assert.match(ask(c,'Why?').text,/8 h .*(middle|median|cause)/i);
  assert.match(ask(c,'why is the sky blue?').text,/try asking/i);
  assert.equal(ask(c,'sleep and energy last 14 days').range.span,14);
  assert.match(ask(c,'what about last week?').text,/2024-01-29 to 2024-02-04.*energy.*sleep/i);
});
test('recap connects dated observations with a local goal without leaking its text', () => {
  const c = createConversation({today:()=> '2024-02-07',
    history:{apple:{sleep:[{date:'2024-02-05',minutes:415}]}},
    get:()=>({profile:{goals:'Eat more protein PRIVATE'}}),
    summary:id=>id==='nutrition'?{todayProteinG:53}:null});
  const result=ask(c,'weekly recap');
  assert.match(result.text,new RegExp(`6 h 55 m.*${formatDay('2024-02-07')}.*53 g`));
  assert.equal(result.target,'nutrition');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  assert.doesNotMatch(ask(c,'what about last week?').text,/53 g/);
});
test('separate Insights dates and empty comparison groups are explicit', () => {
  const c = createConversation({today:()=> '2024-02-07',summary:id=>({
    insights:{from:'2024-01-01',to:'2024-02-06',energyDays:12},
    quit:{interventionAttempts:2,knownOutcomes:0,helpedOutcomes:0},
    training:{asOf:'2024-02-07',comparableLifts:0,improvingLifts:0,decliningLifts:0}
  }[id])});
  assert.match(ask(c,'energy').text,new RegExp(`${formatRange('2024-01-01','2024-02-06')}.*12 of 37`));
  assert.doesNotMatch(ask(c,'quit').text,/out of 0/);
  assert.doesNotMatch(ask(c,'strength').text,/out of 0/);
});
test('an empty meal library and unscored attempts do not stand in for observations', () => {
  const c = createConversation({today:()=> '2024-02-07',summary:id=>({
    nutrition:{templateCount:0,completeDays:0},quit:{interventionAttempts:3},
    training:{asOf:'2024-02-05',weightDeltaKg:1}
  }[id])});
  assert.match(ask(c,'protein').text,/protein.*unavailable/i);
  assert.match(ask(c,'cravings').text,/3 attempts.*no known outcomes/i);
  assert.match(ask(c,'weight').text,/training comparison.*snapshot/i);
});
test('morning timing preserves the measurement and its relevant destination', () => {
  const {c}=fixture();
  assert.equal(ask(c,'Phone steps this morning').target,'insights');
  const sleep = ask(c,'How was my sleep this morning?');
  assert.match(sleep.text,/Median sleep/);
  assert.match(sleep.text,/2024-02-07 to 2024-02-07.*unavailable/);
  ask(c,'sleep last week');
  assert.equal(ask(c,'What should I focus on this morning?').range.to,'2024-02-07');
  assert.match(ask(c,'energy').action,/Insights/);
});
test('named months, arbitrary recent days and automatic source use requested dates', () => {
 const c=createConversation({today:()=> '2026-02-21',history:{apple:{steps:[{date:'2025-01-03',source:'Watch',count:10},{date:'2025-01-04',source:'Watch',count:20},{date:'2025-01-04',source:'Phone',count:900}]},strong:{sessions:[{start:'2025-01-03 10:00:00'},{start:'2026-02-20 10:00:00'}]}}});
 const jan=ask(c,'How many workouts in January 2025?'); assert.deepEqual([jan.range.from,jan.range.to],['2025-01-01','2025-01-31']); assert.match(jan.text,/1 recorded workout/);
 assert.deepEqual([ask(c,'Why?').range.from,ask(c,'Why?').range.to],['2025-01-01','2025-01-31']);
 const steps=ask(c,'steps in January 2025'); assert.equal(steps.source,'Watch'); assert.match(steps.text,/Watch: 15/);
 const last=ask(c,'workouts last 28 days'); assert.deepEqual([last.range.from,last.range.to],['2026-01-25','2026-02-21']);
 const month=ask(c,'workouts last month'); assert.deepEqual([month.range.from,month.range.to],['2026-01-01','2026-01-31']);
 const unsupported=ask(c,'workouts next week'); assert.equal(unsupported.needsClarification,true); assert.equal(unsupported.range,undefined);
});

test('unsupported and ambiguous dates request clarification instead of using controls',()=>{
 const {c}=fixture();
 for(const q of ['workouts tomorrow','workouts next week','workouts in January','workouts last quarter','workouts in summer','workouts on 2024-2-07','workouts in 2024-02-30']) {
  const r=ask(c,q); assert.equal(r.needsClarification,true,q); assert.equal(r.range,undefined,q);
 }
 const r=ask(c,'steps'); assert.equal(r.source,'Phone'); assert.match(r.text,/Phone: 10/);
});

test('follow-up named months preserve topic and reselect source for that period',()=>{
 const c=createConversation({today:()=> '2026-02-21',history:{apple:{steps:[{source:'Phone',date:'2026-02-01',count:3},{source:'Watch',date:'2026-01-01',count:20},{source:'Watch',date:'2026-01-02',count:30}]}}});
 const first=ask(c,'steps this month'); assert.equal(first.source,'Phone');
 const second=ask(c,'what about January 2026?'); assert.equal(second.source,'Watch'); assert.match(second.text,/Watch: 25/);
});
test('historical strength uses matching dated lift evidence, never a current snapshot',()=>{
 const sessions=[];
 for (const [date,load] of [['2025-01-05',50],['2025-01-07',50],['2025-02-03',55],['2025-02-07',55]]) sessions.push({start:date+' 10:00:00',sets:[{exercise:'Bench Press',reps:5,load,unit:'kg'}]});
 const c=createConversation({today:()=> '2026-02-21',history:{strong:{sessions}},get:()=>({}),summary:()=>({asOf:'2025-02-07',comparableLifts:99,improvingLifts:99,decliningLifts:0})});
 const r=ask(c,'strength in February 2025'); assert.match(r.text,/1 improving.*1 comparable/); assert.doesNotMatch(r.text,/99/); assert.match(r.text,new RegExp(formatRange('2025-01-04','2025-01-31')));
});
test('unsupported relative dates and multiple years request clarification',()=>{
 const {c}=fixture();
 for (const q of ['workouts two weeks ago','workouts in 2023 vs 2024','workouts a month ago','workouts 3 months ago','workouts during 2022 and 2023','workouts between 2022 and 2023','workouts 2023 vs 2024','workouts 2024-02-01 vs 2024-02-05','workouts last week compared with last year','workouts 2024-02-01 since 2023','workouts last night']) {
  const r=ask(c,q); assert.equal(r.needsClarification,true,q); assert.equal(r.range,undefined,q);
 }
 ask(c,'workouts'); assert.equal(ask(c,'what about two weeks ago?').needsClarification,true);
 const explicit=ask(c,'workouts from 2024-02-01 to 2024-02-05');
 assert.deepEqual([explicit.range.from,explicit.range.to],['2024-02-01','2024-02-05']);
});
test('ISO dates following a preposition use the full requested dates',()=>{
 const {c}=fixture();
 for (const q of ['workouts for 2024-02-03', 'workouts in 2024-02-03', 'workouts during 2024-02-03']) {
  const result=ask(c,q); assert.deepEqual([result.range?.from,result.range?.to],['2024-02-03','2024-02-03'],q);
 }
 const r=ask(c,'workouts for 2024-02-01 to 2024-02-05');
 assert.deepEqual([r.range?.from,r.range?.to],['2024-02-01','2024-02-05']);
});
test('local movement questions show frequency, sets and safely comparable progress',()=>{
 const sessions=[];
 for (const [date,load] of [['2024-01-25',50],['2024-01-27',50],['2024-02-01',55],['2024-02-03',55]]) {
  sessions.push({start:date+' 10:00:00',sets:[{exercise:'Bench Press',reps:5,load,unit:'kg'}, {exercise:'Leg Press',reps:5,load}]});
 }
 const c=createConversation({today:()=> '2024-02-07',history:{strong:{sessions}},get:()=>({})});
 const result=ask(c,'How are push, pull and legs progressing?');
 assert.equal(result.target,'training'); assert.match(result.text,/2 workouts.*2.*week.*4.*sets/i);
 assert.match(result.text,/Push.*\+10%/i); assert.match(result.text,/Legs.*unavailable/i);
 assert.match(result.text,/confirm.*unit/i); assert.match(result.text,new RegExp(formatRange('2024-01-25','2024-01-31')));
 assert.match(ask(c,'Why?').text,/Push.*\+10%/i);
 assert.match(ask(c,'PPL').text,/Push.*\+10%/i);
 assert.match(ask(c,'How are my leg days progressing?').text,/Legs.*unavailable/i);
});
