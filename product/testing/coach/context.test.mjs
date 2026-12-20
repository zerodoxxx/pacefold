import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createConversation} from '../../live/coach/context.js';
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
 const {c}=fixture(); assert.match(ask(c,'sleep yesterday').text,/2024-02-06.*480/);
 assert.match(ask(c,'why?').text,/2024-02-06.*480/);
 c.setDates(); assert.match(ask(c,'why?',{from:'2024-02-05',to:'2024-02-05'}).text,/2024-02-05.*420/);
 c.reset(); assert.match(ask(c,'why?').text,/try asking/i);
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
 const energy=ask(c,'How are my sleep and energy?'); assert.match(energy.text,/2 of 7 days/); assert.match(energy.text,/480 minutes/);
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
  assert.match(ask(c,'sleep').text,/415/);
  assert.match(ask(c,'steps').text,/Choose a step source/);
  assert.match(ask(c,'workouts').text,/1 recorded workout/);
});
test('explanations retain combined evidence and decline unrelated questions and unknown dates', () => {
  const {c}=fixture();
  ask(c,'sleep and energy yesterday');
  assert.match(ask(c,'Why?').text,/480.*(middle|median|cause)/i);
  assert.match(ask(c,'why is the sky blue?').text,/try asking/i);
  assert.match(ask(c,'sleep last 14 days').text,/unsupported/i);
  assert.match(ask(c,'what about last week?').text,/2024-01-29 to 2024-02-04.*energy.*sleep/i);
});
test('recap connects dated observations with a local goal without leaking its text', () => {
  const c = createConversation({today:()=> '2024-02-07',
    history:{apple:{sleep:[{date:'2024-02-05',minutes:415}]}},
    get:()=>({profile:{goals:'Eat more protein PRIVATE'}}),
    summary:id=>id==='nutrition'?{todayProteinG:53}:null});
  const result=ask(c,'weekly recap');
  assert.match(result.text,/415.*2024-02-07.*53 g/);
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
  assert.match(ask(c,'energy').text,/2024-01-01.*2024-02-06.*12 of 37/);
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
