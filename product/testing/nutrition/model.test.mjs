import { test } from 'node:test';
import assert from 'node:assert/strict';
import { read, shift, totals, estimate, summarize, saveTemplate, shortcut, prepareChange, appendBatch, undoBatch, proteinReference } from '../../live/nutrition/model.js';

const food = { name: 'Fictional meal', unit: 'portion', quantity: 1, kcal: 2000, proteinG: 80 };
const today = '2026-12-21';
function fixture() {
  const state = read({});
  for (let i = 1; i <= 28; i++) state.days[shift(today, -i)] = { foods: [{...food}], complete: true };
  const mass = [];
  for (let w = 0; w < 4; w++) for (let d = 1; d <= 3; d++) mass.push({date: shift(today, -(w * 7 + d)), value: 70, unit: 'kg'});
  return { state, mass };
}

test('duplicate observations cannot provide three weight dates', () => {
  const {state, mass} = fixture();
  const date = shift(today, -1);
  const records = mass.filter(x => x.date < shift(today, -7)).concat(Array(3).fill({date, value: 70, unit:'kg'}));
  const result = estimate(state, records, today);
  assert.equal(result.weeks[3].weightDays, 1);
  assert.equal(result.maintenanceKcal, null);
  assert.ok(result.excluded >= 2);
});

test('complete stable fictional records yield rounded proxy and conservative range', () => {
  const {state, mass} = fixture();
  mass[0] = {...mass[0], value: 154.3235835, unit:'lb'};
  const result = estimate(state, mass, today);
  assert.equal(result.completeDays, 28);
  assert.equal(result.maintenanceKcal, 2000);
  assert.ok(result.low <= 1700 && result.high >= 2300);
  assert.equal(result.coarse, true);
  const bad = [...mass, {date:shift(today,-1),value:'154',unit:'lb'}];
  assert.equal(estimate(state,bad,today).excluded, result.excluded + 1);
});

test('missing intake, unstable weeks and conflicting readings withhold estimates', () => {
  const {state, mass} = fixture();
  state.days[shift(today,-1)].complete = false;
  assert.equal(estimate(state,mass,today).completeDays, 27);
  assert.equal(estimate(state,mass,today).maintenanceKcal, null);
  state.days[shift(today,-1)].complete = true;
  state.days[shift(today,-1)].foods[0].kcal = 0;
  assert.equal(estimate(state,mass,today).completeDays, 28);
  assert.equal(estimate(state,mass,today).maintenanceKcal, null);
  state.days[shift(today,-1)].foods[0].kcal = 2000;
  const shifted = mass.map(x => x.date >= shift(today,-7) ? {...x,value:71} : x);
  assert.equal(estimate(state,shifted,today).maintenanceKcal, null);
  mass.push({date: shift(today,-1), value: 75, unit:'kg'});
  assert.equal(estimate(state,mass,today).weeks[3].weightDays, 2);
  state.days[shift(today,-1)].kg = 70;
  assert.equal(estimate(state,mass,today).maintenanceKcal, 2000);
});

test('summary carries only known numbers and rejects invalid state', () => {
  const {state,mass} = fixture();
  state.days[today] = {foods:[{...food, quantity: 0.5}],complete:false};
  state.goals.proteinG = 100;
  const ctx = {get: () => state, history:{apple:{mass}},today:()=>today};
  assert.deepEqual(summarize(ctx), {todayKcal:1000,todayProteinG:40,proteinGoalG:100,templateCount:0,completeDays:28,maintenanceKcal:2000});
  assert.equal(summarize({...ctx,get:()=>({version:2})}), null);
  assert.throws(() => read({version:1,days:{},goals:{},favourites:[],unknown:'keep me'}));
  assert.equal(totals([]), null);
  assert.deepEqual(read({version:1,days:{},goals:{},favourites:[]}).templates, []);
  assert.throws(() => read({version:1,days:{},goals:{},favourites:[],templates:[{name:'',foods:[food]}]}));
});

test('tiny positive intake cannot present zero as a maintenance estimate', () => {
  const {state,mass} = fixture();
  for (const day of Object.values(state.days)) day.foods[0].kcal = 1;
  const result = estimate(state,mass,today);
  assert.equal(result.maintenanceKcal,null);
  assert.ok(result.reasons.length);
});

test('weekly trends compare changing weights and completed intake across gaps', () => {
  const {state,mass} = fixture();
  const start = shift(today,-28);
  for (let w=0; w<4; w++) for (let d=0; d<7; d++) state.days[shift(start,w*7+d)].foods[0].kcal = 2100-w*50;
  const changing = mass.map(x => ({...x,value:72-Math.floor((Date.parse(x.date)-Date.parse(start))/604800000)*0.3}));
  const result = estimate(state,changing,today);
  assert.equal(result.maintenanceKcal,null);
  assert.ok(Math.abs(result.trend.kgPerWeek + 0.3) < 1e-10);
  assert.equal(result.trend.kcalPerDayChange,-150);
  assert.equal(result.weeks[0].meanKcal,2100);
  assert.equal(estimate(state,mass,today).trend.kgPerWeek,0);
  const gaps = changing.filter(x => x.date < shift(start,7) || x.date >= shift(start,21));
  state.days[shift(start,21)].complete = false;
  state.days[shift(start,22)].foods[0].kcal = 0;
  const partial = estimate(state,gaps,today);
  assert.deepEqual([partial.trend.fromIndex,partial.trend.toIndex],[0,3]);
  assert.ok(Math.abs(partial.trend.kgPerWeek + 0.3) < 1e-10);
  assert.equal(partial.trend.kcalPerDayChange,null);
  assert.equal(partial.weeks[3].meanKcal,1950*5/6);
  assert.equal(partial.weeks[3].positiveDays,5);
  assert.equal(estimate(state,gaps.filter(x => x.date < shift(start,7)),today).trend,null);
});

test('template batch undo preserves identical unrelated and repeated foods through edits', () => {
  let state = read({});
  state.days[today] = {foods:[{...food},{...food,repeated:true}],complete:true};
  saveTemplate(state,'Lunch',[{...food,repeated:true}]);
  assert.equal(state.templates[0].foods[0].repeated,undefined);
  assert.throws(() => saveTemplate(state,' lunch ',[food]));
  assert.throws(() => saveTemplate(state,'Empty',[]));
  let result = prepareChange(state,today,[],s => appendBatch(s,today,[{...food,quantity:0.5}]));
  assert.equal(result.state.days[today].complete,false);
  assert.deepEqual(result.indices,[2]);
  result = prepareChange(result.state,today,result.indices,s => { s.days[today].foods.splice(0,1); });
  result = prepareChange(result.state,today,result.indices,s => { Object.assign(s.days[today].foods[1],{quantity:1.5}); });
  result = prepareChange(result.state,today,result.indices,s => { undoBatch(s,today,result.indices); });
  assert.deepEqual(result.state.days[today].foods,[{...food,repeated:true}]);
  result = prepareChange(state,today,[],s => appendBatch(s,today,[food]));
  result = prepareChange(result.state,today,result.indices,s => { s.days[today].foods = s.days[today].foods.filter(f => !f.repeated); });
  result = prepareChange(result.state,today,result.indices,s => { undoBatch(s,today,result.indices); });
  assert.deepEqual(result.state.days[today].foods,[food]);
});

test('shortcut only accepts unambiguous known serving values and fractional quantities', () => {
  const state = read({});
  state.favourites.push({...food,unit:'cup',name:'Oats'});
  assert.deepEqual(shortcut(state,'0.5 CUP oats',today),{...food,unit:'cup',name:'Oats',quantity:0.5});
  assert.throws(() => shortcut(state,'0 cup oats',today));
  assert.throws(() => shortcut(state,'1 g oats',today));
  assert.throws(() => shortcut(state,'1 cup unknown',today));
  state.days[shift(today,-1)] = {foods:[{...food,unit:'cup',name:'oats',proteinG:10}],complete:false};
  assert.throws(() => shortcut(state,'1 cup oats',today));
  delete state.days[shift(today,-1)];
  state.days[shift(today,1)] = {foods:[{...food,unit:'cup',name:'oats',proteinG:10}],complete:false};
  assert.equal(shortcut(state,'1 cup oats',today).proteinG,80);
});

test('protein reference uses recent consistent dated weight and manual override', () => {
  const state = read({});
  const mass = [{date:shift(today,-1),value:154,unit:'lb'},{date:shift(today,1),value:80,unit:'kg'}];
  const ref = proteinReference(state,mass,today);
  assert.equal(ref.date,shift(today,-1));
  assert.equal(ref.source,'Apple');
  assert.equal(ref.units,'lb');
  assert.ok(Math.abs(ref.grams - 154*0.45359237*0.83)<1e-9);
  mass.push({date:shift(today,-1),value:75,unit:'kg'});
  assert.equal(proteinReference(state,mass,today),null);
  state.days[shift(today,-1)] = {foods:[],complete:false,kg:70};
  assert.deepEqual(proteinReference(state,mass,today),{date:shift(today,-1),kg:70,source:'Manual',units:'kg',grams:70*0.83});
  assert.equal(proteinReference(read({}),[{date:shift(today,-7),value:70,unit:'kg'}],today),null);
  assert.equal(proteinReference(read({}),[{date:today,value:70,unit:'stone'}],today),null);
});

test('weekly protein averages only completed days and preserve explicit zero', () => {
  const state = read({});
  state.days[shift(today,-1)] = {foods:[{...food,proteinG:0}],complete:true};
  state.days[shift(today,-2)] = {foods:[{...food,proteinG:20}],complete:true};
  state.days[shift(today,-3)] = {foods:[{...food,proteinG:100}],complete:false};
  const weeks = estimate(state,[],today).weeks;
  assert.equal(weeks[3].meanProteinG,10);
  assert.equal(weeks[3].completeDays,2);
  assert.equal(weeks[0].meanProteinG,null);
});
