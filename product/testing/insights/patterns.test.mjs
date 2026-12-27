import assert from 'node:assert/strict';
import test from 'node:test';
import {shift} from '../../live/insights/analysis.js';
import {signalRecord, selectSignals, dayReading, weekdayProfile, workoutWindow, calendarWindows, calendarRows} from '../../live/insights/signals.js';
import {findPatterns, inspectPattern, jointPattern} from '../../live/insights/matches.js';
import {readingText, differenceText, headline} from '../../live/insights/pattern-display.js';

const date = n => shift('2026-01-05', n); // Monday
const vital = (n, value, source = 'Watch') => ({date:date(n), metric:'restingHR', value, unit:'count/min', source});
const session = (n, hour = '10', sets = 5) => ({
  start:date(n) + ' ' + hour + ':00:00', sets:Array.from({length:sets}, () => ({exercise:'Press', reps:5, load:15}))
});
const ctx = (apple, sessions = [], phone = [], end = 160) => ({
  history:{apple,strong:{sessions}}, today:() => date(end), get:id => id === 'transfer' ? {days:phone} : {}
});
const signals = (input, options) => selectSignals(signalRecord(input), options);
const inspect = (input, options = {}) => inspectPattern(findPatterns(signals(input), options));
function mondays(deltas = Array(8).fill(4), earlier = deltas.map(()=>0)) {
  const steps = [], vitals = [], sessions = [];
  for (const [i, gap] of deltas.entries()) {
    const d = i * 14;
    sessions.push(session(d));
    steps.push({date:date(d), count:5600, source:'Phone'}, {date:date(d+7), count:5000, source:'Phone'});
    vitals.push(vital(d+1, 60 + gap), vital(d+8, 60), vital(d-1, 60 + earlier[i]), vital(d+6, 60));
  }
  // The last no-log day has a log on either side and the final log has no following reading.
  sessions.push(session(deltas.length * 14));
  return ctx({steps, vitals}, sessions);
}

test('a fixed Monday workout schedule cannot be compared with Tuesdays or an unobserved week', () => {
  const rows = mondays();
  rows.history.strong.sessions = Array.from({length:17}, (_, i) => session(i * 7));
  const result = findPatterns(signals(rows));
  assert.equal(result.items.find(item => item.factor === 'training' && item.outcome === 'restingHR').pairs.length, 0);
  assert.equal(result.lead, null);
  const hole = mondays();
  hole.history.strong.sessions.splice(1,1);
  assert.equal(inspect(hole).n, 6);
});

test('an observation on a workout date can come from a different measure than the following reading', () => {
  const input=mondays();
  const recorded=input.history.apple.steps.map(item=>({date:item.date,activeEnergyKcal:170}));
  input.history.apple.steps=[];
  input.get=id=>id==='transfer' ? {days:recorded} : {};
  const result=inspect(input);
  assert.equal(result.n,8);
  assert.equal(result.after.median,4);
});

test('only distinct, fully observed following dates on nearby matching weekdays enter the estimate', () => {
  const input = mondays();
  const result = inspect(input);
  assert.equal(result.n, 8);
  assert.equal(result.after.median, 4);
  assert.equal(result.after.higher, 8);
  assert.equal(new Set(result.pairs.flatMap(p => [p.first, p.second])).size, 16);
  assert.deepEqual(result.pairs.map(p=>[p.first,p.second]), Array.from({length:8},(_,i)=>[date(i*14),date(i*14+7)]));
  input.history.apple.vitals.push(vital(8, 77), vital(8, 100, 'Second watch'), vital(9, 62));
  const sparse = inspect(input);
  assert.equal(sparse.n, 7);
  assert.equal(sparse.after.median, null);
  assert.equal(sparse.after.higher, null);
  assert.equal(findPatterns(signals(input)).lead, null);
});

test('the median within-pair gap, contrary days, ties and a prior gap stay visible together', () => {
  const input = mondays([4,4,4,4,4,-7,0,20], Array(8).fill(4));
  // The baseline varies. Subtracting the two group medians would produce a different answer.
  for (let i=0; i<8; i++) {
    const offset = i < 4 ? -10 : 10;
    input.history.apple.vitals[4*i].value += offset;
    input.history.apple.vitals[4*i+1].value += offset;
  }
  const result = inspect(input);
  assert.deepEqual([result.after.median,result.after.low,result.after.high], [4,3,4]);
  assert.deepEqual([result.after.higher,result.after.lower,result.after.tied], [6,1,1]);
  assert.equal(result.before.median, 4);
  assert.equal(result.withPrior.median, 4);
  assert.equal(result.alreadyPresent, true);
  input.history.apple.vitals = input.history.apple.vitals.filter(x => x.date !== date(-1));
  const reduced = inspect(input);
  assert.equal(reduced.before.n, 7);
  assert.equal(reduced.before.median, null);
  assert.equal(reduced.withPrior.median, null);
  assert.equal(reduced.after.n, 8);
  assert.equal(reduced.alreadyPresent, false);
});

test('earlier and later pairs can disagree. Bigger gaps cannot win the opening position', () => {
  const input = mondays([4,4,4,4,-3,-3,-3,-3]);
  const apple = input.history.apple;
  apple.vitals.push(...apple.vitals.map(r => ({...r, metric:'hrvSDNN', unit:'ms', value:r.value*10})));
  const result = inspect(input);
  assert.equal(result.outcome,'restingHR');
  assert.deepEqual([result.early.median, result.late.median], [4,-3]);
  assert.equal(result.reversed, true);
  assert.equal(result.after.median, 0.5);
});

test('stricter matching needs both earlier sleep readings and includes a 45 minute difference', () => {
  const input = mondays();
  input.history.apple.sleep = Array.from({length:16}, (_,i) => ({date:date(7*i-1), minutes:i===1?406:i%2?405:360}));
  const original = inspect(input);
  const strict = inspect(input,{similarSleep:true});
  assert.equal(original.n,8);
  assert.equal(strict.n,7);
  assert.equal(strict.after.median,null);
  assert.ok(strict.pairs.every(pair => Math.abs(pair.sleepGap)<=45));
  assert.equal(inspect(input).n,8);
});

test('a logged day combines sessions once and uses its first start without guessing a weight unit', () => {
  const input = mondays();
  input.history.strong.sessions = Array.from({length:16},(_,i) => i%2 ?
    [session(i*7,'18',5)] : [session(i*7,'20',5),session(i*7,'09',4)]).flat().reverse();
  const sizes = inspect(input, {factor:'sets', outcome:'restingHR'});
  assert.deepEqual([sizes.n, sizes.after.median],[8,4]);
  const times = inspect(input, {factor:'evening',outcome:'restingHR'});
  assert.deepEqual([times.n,times.after.median],[8,-4]);
  assert.equal(times.pairs[0].first,date(7));
  assert.equal(times.pairs[0].second,date(0));
  input.history.strong.sessions.push({...session(0),start:date(0)});
  assert.equal(signals(input).training.get(date(0)).first,540,'A date-only session cannot erase the first known start');
});

test('personal ranges exclude the selected and unfinished days, preserve zero and never splice devices', () => {
  const phone = [{date:date(0),steps:0,restingHeartRateBpm:77}, {date:date(1),steps:1}];
  const input = ctx({
    steps:Array.from({length:8}, (_,i)=>({date:date(-i-1), source:'Watch', count:1000*(i+1)})),
    vitals:[vital(0,55),vital(0,55),vital(1,60),vital(2,80),{...vital(-1,50),unit:'kg'}, {...vital(-3,55),date:'2026-02-30'}]
  }, [], phone, 1);
  const record = signalRecord(input);
  const current = selectSignals(record,{latest:true});
  assert.equal(current.to,date(0));
  assert.equal(current.rows.get('steps').source, 'iPhone transfer');
  assert.equal(dayReading(current.rows.get('steps'),date(0)).value, 0);
  assert.equal(dayReading(current.rows.get('steps'),date(-1)).value, null);
  assert.equal(dayReading(current.rows.get('steps'),date(0)).median, null);
  const all = selectSignals(record,{source:'Watch'});
  assert.equal(all.rows.get('restingHR').values.size, 1);
  const prior = dayReading(all.rows.get('steps'),date(-1));
  assert.deepEqual([prior.n,prior.median,prior.low,prior.high],[7,5000,3500,6500]);
  assert.deepEqual(prior.position,{below:0,same:0,above:7});
  assert.equal(dayReading(all.rows.get('steps'),date(-2)).median,null);
  assert.equal(dayReading(all.rows.get('steps'),date(-2)).position,null);
  assert.equal(selectSignals(record,{from:date(0),to:date(-1)}),null);
});

test('boundaries and phone-only readings change both sides of a match without copying unselected data', () => {
  const input = mondays();
  const phone = input.history.apple.vitals.map(r => ({date:r.date, restingHeartRateBpm:130-r.value}));
  input.get = id => id === 'transfer' ? {days:phone} : {};
  const original = JSON.stringify(input.history);
  const selected = signals(input,{sources:{restingHR:'iPhone transfer'}});
  assert.equal(inspectPattern(findPatterns(selected)).after.median,-4);
  const limited = signals(input,{from:date(0),to:date(100)});
  assert.equal(inspectPattern(findPatterns(limited)).after.median,null);
  assert.equal(JSON.stringify(input.history),original);
  const phoneOnly = signals(ctx({},[],[{date:date(0), hrvSDNNMs:0, respiratoryRate:13}, {date:date(1),sleepMinutes:1700}, {date:date(2),workouts:3}]));
  assert.equal(phoneOnly.rows.get('hrvSDNN').values.get(date(0)),0);
  assert.equal(phoneOnly.rows.has('sleep'),false);
  assert.equal(phoneOnly.training.size,0);
});

test('headlines distinguish a pre-existing or reversing gap from a consistent direction and a rounded tie', () => {
  const prior = inspect(mondays(Array(8).fill(4), Array(8).fill(4)));
  assert.match(headline(prior),/before/i);
  assert.match(headline(inspect(mondays([4,4,4,4,-3,-3,-3,-3]))),/reversed|switched/i);
  assert.match(headline(inspect(mondays())),/4 bpm higher/i);
  assert.match(headline(inspect(mondays(Array(8).fill(.01)))),/less than 0.1 bpm/i);
  assert.equal(differenceText('sleep', -72),'−1h 12m');
  assert.equal(readingText('sleep', 419.99),'7h 00m');
  assert.equal(readingText('hrvSDNN',0),'0 ms');
  assert.equal(readingText('steps',null),'No data');
});

test('two readings must share both outcome dates, and a usual weekly change needs exact seven-day gaps', () => {
  const input=mondays(Array(10).fill(4));
  const days = input.history.apple.vitals;
  const hrv = days.map(r=>({...r,metric:'hrvSDNN',unit:'ms',value:115-r.value}));
  days.push(...hrv.filter(row=>row.date!==date(1)));
  const data = signals(input);
  const result = inspectPattern(findPatterns(data));
  const joint = jointPattern(result,data);
  assert.equal(result.n,10);
  assert.equal(joint.n,9);
  assert.deepEqual(joint.common,{first:'higher',second:'lower',n:9});
  assert.equal(joint.cells.flat().reduce((total,cell)=>total+cell.n,0),9);
  assert.equal(result.weekly.n,38);
  assert.equal(result.weekly.median,2);
  input.history.apple.vitals = days.filter(row=>row.metric!=='hrvSDNN' || ![date(15),date(29)].includes(row.date));
  const reduced=signals(input);
  assert.equal(jointPattern(inspectPattern(findPatterns(reduced)),reduced),null);
});

test('a weekday view works without steps, sleep or check-ins and keeps sparse days outside the range',()=>{
  const input = ctx({vitals:[vital(0,51),vital(7,54),vital(14,58),vital(1,77),vital(15,70)]},[session(1), session(1,'18',4),session(10)]);
  const data = signals(input);
  const pulse=weekdayProfile(data,'restingHR');
  assert.equal(pulse.days[0].median,54);
  assert.equal(pulse.days[1].n,2);
  assert.equal(pulse.days[1].median,null);
  assert.equal(pulse.days[6].n,0);
  const training=weekdayProfile(data,'sets');
  assert.equal(training.days[1].n,1);
  assert.equal(training.days[0].n,0);
  assert.equal(training.last.value,5);
  assert.equal(weekdayProfile(data,'sleep'),null);
});

test('a supported body measurement takes priority over more numerous step counts without looking at direction', () => {
  const input = mondays(Array(10).fill(0));
  input.history.apple.steps.push(...input.history.apple.vitals.map(r=>({date:r.date,count:1200,source:'Phone'})));
  input.history.apple.vitals.splice(0,4);
  const patterns=findPatterns(signals(input));
  assert.equal(patterns.lead.outcome,'restingHR');
  assert.equal(patterns.lead.pairs.length,9);
  assert.equal(patterns.items.find(item=>item.factor==='training' && item.outcome==='steps').pairs.length,10);
});

test('workout replay fixes a single source and baseline before all four dates, including with another session', () => {
  const input = ctx({vitals:[...Array.from({length:7},(_,i)=>vital(-i-2,54+i)),vital(-1,82),vital(0,60),vital(1,64),
    vital(2,90),vital(1,88,'Another device'),vital(-8,120,'Another device')]},
    [session(0,'19',4),session(0,'09',6), session(1)],[],2);
  const replay = workoutWindow(signalRecord(input),date(0));
  assert.deepEqual(replay.dates.map(row=>row.date),[-1,0,1,2].map(date));
  assert.deepEqual(replay.dates.map(row=>row.workout?.sessions || null),[null,2,1,null]);
  assert.deepEqual([replay.workout.sets,replay.workout.first],[10,540]);
  assert.equal(replay.dates[3].complete,false);
  const pulse = replay.rows.find(row=>row.key==='restingHR');
  assert.deepEqual(pulse.values,[82,60,64,null]);
  assert.deepEqual([pulse.source,pulse.n,pulse.median],['Watch',7,57]);
  assert.equal(workoutWindow(signalRecord(input),date(2)),null);
});

test('a fresh phone day cannot hide earlier Watch history or borrow the Watch baseline',()=>{
  const input=ctx({vitals:Array.from({length:70},(_,i)=>vital(-i-1,55))},[],[{date:date(0),restingHeartRateBpm:70}]);
  const data=signalRecord(input);
  const windows=calendarWindows(data);
  assert.deepEqual(windows,[date(0),date(-28),date(-56)]);
  const first=calendarRows(data,windows[0])[0];
  assert.equal(first.source,'iPhone transfer');
  assert.equal(dayReading(first,date(0)).median,null);
  assert.equal(first.choices.length,2);
  const watch=calendarRows(data,windows[0],{restingHR:'Watch'})[0];
  assert.equal(dayReading(watch,date(-1)).median,55);
  assert.deepEqual(dayReading(watch,date(-1)).position,{below:0,same:28,above:0});
  assert.equal(dayReading(watch,date(0)).value,null);
  assert.equal(calendarRows(data,windows[1])[0].source,'Watch');
});
