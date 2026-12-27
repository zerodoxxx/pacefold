import {formatDay} from '../../live/ui.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {priorities, weekReview} from '../../live/today/priorities.js';
const day = iso => formatDay(iso, {now: new Date('2026-12-21T12:00:00')});

test('recorded sleep and a recent trend suggest a real-world action first', () => {
  const result = priorities({date:'2026-12-21', summaries:{
    insights:{from:'2026-11-23',to:'2026-12-20',calendarDays:28,recordedSleepDays:24},
    trends:{restingHREnd:'2026-12-20',restingHRDays:4,restingHRMedian:60}
  }});
  assert.match(result[0].action, /reminder.*wind down.*tonight/i);
  assert.match(result[0].reason, new RegExp(`24 of 28 days.*${day('2026-11-23')}.*${day('2026-12-20')}`));
  assert.equal(result[0].view, 'insights');
  assert.doesNotMatch(result[1].action, /^(review|explore)/i);
});

test('week counts a false answer but not missing, blank or future days', () => {
  const week = weekReview({
    '2026-12-15': {plan:'Read', done:true},
    '2026-12-16': {plan:'Walk', done:false},
    '2026-12-17': {habits:{morningCaffeine:false}},
    '2026-12-18': {habits:{}},
    '2026-12-22': {plan:'Future', done:true, mood:'Good'},
    '2026-12-14': {plan:'Old', done:true}
  }, '2026-12-21');
  assert.deepEqual([week.from,week.through,week.planned,week.completed,week.checkins], ['2026-12-15','2026-12-21',2,1,1]);
});

test('sparse context gives a useful idea and explains missing evidence', () => {
  const result = priorities({date:'2026-12-21'});
  assert.equal(result.length, 1);
  assert.match(result[0].reason, /not enough recent evidence/);
  assert.ok(result[0].action);
});

test('low energy uses the personal fallback first, then the chosen focus', () => {
  const result = priorities({date:'2026-12-21', profile:{fallback:'Read for a moment',preferences:{availability:'5 minutes',focus:'Nutrition',timing:'Evening'}},day:{energy:'Low'}, summaries:{training:{asOf:'2026-12-20',comparableLifts:2,decliningLifts:1},nutrition:{templateCount:3}}});
  assert.equal(result[0].action,'Read for a moment');
  assert.match(result[0].reason,/low energy.*evening/i);
  assert.equal(result[1].view,'nutrition');
  assert.equal(result[2].view,'training');
  assert.equal(new Set(result.map(x=>x.action)).size,result.length);
});

test('each independent summary can inform an action with its evidence', () => {
  const inputs = [
    ['training',{asOf:'2026-12-20',comparableLifts:3,decliningLifts:1},new RegExp(`${day('2026-12-20')}.*1 of 3`)],
    ['nutrition',{templateCount:2},/2 saved meal templates/],
    ['quit',{interventionAttempts:4,knownOutcomes:3,helpedOutcomes:2},/2 of 3.*4 attempts/],
    ['insights',{from:'2026-12-01',to:'2026-12-20',supportedPatterns:1,energyDays:5},new RegExp(`1 supported pattern.*5 energy.*${day('2026-12-01')}.*${day('2026-12-20')}`)],
    ['trends',{restingHREnd:'2026-12-20',restingHRDays:4,restingHRMedian:60},new RegExp(`${day('2026-12-20')}.*4 of 7`)]
  ];
  for (const [id,summary,reason] of inputs) {
    const result = priorities({date:'2026-12-21',summaries:{[id]:summary}});
    assert.equal(result[0].view,id);
    assert.match(result[0].reason,reason);
    assert.doesNotMatch(result[0].action,/^(review|explore)/i);
  }
});

test('saved timing sets when to place a wind-down reminder', () => {
  const [idea] = priorities({date:'2026-12-21',profile:{preferences:{timing:'Morning',availability:'15 minutes'}},summaries:{
    insights:{from:'2026-11-23',to:'2026-12-20',calendarDays:28,recordedSleepDays:24}
  }});
  assert.match(idea.action,/this morning, set a reminder to wind down tonight/i);
  assert.match(idea.reason,/15 minutes/);
});

test('only suggest a previously helpful response when an outcome was marked helpful', () => {
  const summaries = {quit:{interventionAttempts:2,knownOutcomes:2,helpedOutcomes:0}};
  assert.doesNotMatch(priorities({date:'2026-12-21',summaries})[0].action,/previously helpful/i);
  summaries.quit.helpedOutcomes = 1;
  assert.match(priorities({date:'2026-12-21',summaries})[0].action,/previously helpful/i);
});

test('a saved goal supports choosing a small step when evidence is sparse', () => {
  assert.match(priorities({date:'2026-12-21',profile:{goals:'Spend more time outside'}})[0].action,/small step.*goal/i);
});

test('stale, future, malformed and inconsistent evidence is not presented as current', () => {
  for (const asOf of ['2026-12-01','2026-12-22','2026-02-30',null]) {
    const result = priorities({date:'2026-12-21', summaries:{training:{asOf,comparableLifts:2,decliningLifts:1}}});
    assert.equal(result[0].view,null);
  }
  const result = priorities({date:'2026-12-21', summaries:{insights:{from:'2026-12-20',to:'2026-12-22',supportedPatterns:1,energyDays:2},trends:{restingHREnd:'2026-12-20',restingHRDays:8,restingHRMedian:60},quit:{interventionAttempts:1,knownOutcomes:2,helpedOutcomes:3}}});
  assert.equal(result[0].view,null);
});

test('today summaries retain valid zero without inventing an observation', () => {
  const result = priorities({date:'2026-12-21',summaries:{nutrition:{todayProteinG:0}}});
  assert.equal(result[0].view,'nutrition');
  assert.match(result[0].reason,/0 g protein for today/);
});

test('a focus works before any evidence exists and shows the available time', () => {
  const result = priorities({date:'2026-12-21',profile:{preferences:{focus:'Routine',availability:'15 minutes'}}});
  assert.match(result[0].reason,/routine as a focus.*15 minutes/);
  assert.match(result[0].action,/routine/);
});

test('malformed profile and check-ins do not become answers or break planning', () => {
  for (const focus of ['constructor','__proto__']) assert.ok(priorities({date:'2026-12-21',profile:{preferences:{focus}}})[0].action);
  const week = weekReview({'2026-12-21':{energy:'other',mood:'unknown'}},'2026-12-21');
  assert.equal(week.checkins,0);
  const ideas = priorities({date:'2026-12-21',summaries:{insights:{from:'2026-12-20',to:'2026-12-21',supportedPatterns:1,energyDays:3}}});
  assert.equal(ideas[0].view,null);
  const impossible = {from:'2026-12-20',to:'2026-12-21',recordedSleepDays:30,calendarDays:30};
  assert.equal(priorities({date:'2026-12-21',summaries:{insights:impossible}})[0].view,null);
  const valid = {...impossible, recordedSleepDays:1, calendarDays:2};
  assert.match(priorities({date:'2026-12-21',summaries:{insights:valid}})[0].reason,/1 of 2 days/);
});

test('routine focus ranks ahead of evidence and brief returns one idea', () => {
  const options = {date:'2026-12-21',profile:{preferences:{focus:'Routine'}},summaries:{nutrition:{templateCount:1}}};
  assert.match(priorities(options)[0].action,/routine/);
  options.profile.preferences.coaching = 'Brief';
  assert.equal(priorities(options).length,1);
});

test('week review next action reflects a finished or unfinished plan', () => {
  assert.match(weekReview({'2026-12-21':{plan:'Walk',done:true}},'2026-12-21').next,/Repeat/);
  assert.match(weekReview({'2026-12-21':{plan:'Walk',done:false}},'2026-12-21').next,/shorter/);
});

test('a recent training comparison suggests a real-world observation without overriding constraints or assuming how I feel', () => {
  const options = {date:'2026-12-21',evidence:{matchedTraining:{date:'2026-12-20',pairs:12}}};
  const [idea] = priorities(options);
  assert.match(idea.action,/energy/i);
  assert.equal(idea.view,'insights');
  assert.match(idea.reason,new RegExp(`12 .*pairs.*${day('2026-12-20')}`));
  assert.equal(priorities({...options,day:{energy:'Low'},profile:{fallback:'Read for a moment'}})[0].action,'Read for a moment');
  assert.equal(priorities({...options,evidence:{matchedTraining:{date:'2026-12-15',pairs:12}}})[0].view,'insights');
  for (const [date,pairs] of [['2026-12-14',12],['2026-12-13',12],['2026-12-22',12],['2026-12-20',7]]) {
    assert.equal(priorities({...options,evidence:{matchedTraining:{date,pairs}}})[0].view,null);
  }
});
