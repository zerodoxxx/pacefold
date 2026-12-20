const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = (value, min, exclusive = false) => typeof value === 'number' && Number.isFinite(value) && (exclusive ? value > min : value >= min);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const fail = () => { throw new Error('Nutrition data is invalid or uses an unsupported version.'); };

export function shift(date, days) {
  if (!validDate(date) || !Number.isInteger(days)) fail();
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function validFood(food, favourite = false) {
  return keys(food, favourite ? ['name','unit','quantity','kcal','proteinG'] : ['name','unit','quantity','kcal','proteinG','repeated']) &&
    typeof food.name === 'string' && food.name.trim().length > 0 && typeof food.unit === 'string' && food.unit.trim().length > 0 &&
    number(food.quantity, 0, true) && number(food.kcal, 0) && number(food.proteinG, 0) &&
    (food.repeated === undefined || food.repeated === true) && Number.isFinite(food.quantity * food.kcal) && Number.isFinite(food.quantity * food.proteinG);
}

export function totals(foods) {
  if (!Array.isArray(foods) || foods.length === 0) return null;
  const total = foods.reduce((sum, food) => ({kcal: sum.kcal + food.quantity * food.kcal, proteinG: sum.proteinG + food.quantity * food.proteinG}), {kcal:0,proteinG:0});
  if (!Number.isFinite(total.kcal) || !Number.isFinite(total.proteinG)) fail();
  return total;
}

export function read(raw) {
  if (!object(raw)) fail();
  if (Object.keys(raw).length === 0) return {version:1,days:{},goals:{},favourites:[],templates:[]};
  if (!keys(raw,['version','days','goals','favourites','templates']) || raw.version !== 1 || !object(raw.days) || !keys(raw.goals,['kcal','proteinG']) || !Array.isArray(raw.favourites) || (raw.templates !== undefined && !Array.isArray(raw.templates))) fail();
  for (const [key, value] of Object.entries(raw.goals)) if (!number(value,0)) fail();
  for (const food of raw.favourites) if (!validFood(food,true)) fail();
  const names = new Set();
  for (const template of raw.templates || []) {
    if (!keys(template,['name','foods']) || typeof template.name !== 'string' || !template.name.trim() || !Array.isArray(template.foods) || !template.foods.length || template.foods.some(food => !validFood(food,true))) fail();
    const name = template.name.trim().toLowerCase();
    if (names.has(name)) fail();
    names.add(name);
    totals(template.foods);
  }
  for (const [date, day] of Object.entries(raw.days)) {
    if (!validDate(date) || !keys(day,['foods','complete','kg']) || !Array.isArray(day.foods) || typeof day.complete !== 'boolean' || (day.complete && !day.foods.length) || (day.kg !== undefined && !number(day.kg,0,true))) fail();
    for (const food of day.foods) if (!validFood(food)) fail();
    totals(day.foods);
  }
  const copy = JSON.parse(JSON.stringify(raw));
  copy.templates ||= [];
  return copy;
}

export function saveTemplate(state, name, foods) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Enter a template name.');
  if (!Array.isArray(foods) || !foods.length) throw new Error('Select at least one food.');
  if ((state.templates || []).some(t => t.name.trim().toLowerCase() === name.trim().toLowerCase())) throw new Error('A template with that name already exists.');
  const selected = foods.map(({repeated, ...food}) => ({...food}));
  if (selected.some(food => !validFood(food,true))) throw new Error('Check the selected foods.');
  totals(selected);
  (state.templates ||= []).push({name:name.trim(),foods:selected});
}

export function shortcut(state, text, today) {
  if (!validDate(today)) fail();
  const match = typeof text === 'string' && text.trim().match(/^(\d+(?:\.\d+)?|\.\d+)\s+(.+)$/);
  if (!match || !number(Number(match[1]),0,true)) throw new Error('Enter a positive quantity, unit and food name.');
  const query = match[2].trim().toLowerCase();
  const foods = [...state.favourites, ...(state.templates || []).flatMap(t => t.foods), ...Object.entries(state.days).filter(([date]) => date <= today).flatMap(([,day]) => day.foods)];
  const matches = foods.filter(food => `${food.unit.trim()} ${food.name.trim()}`.toLowerCase() === query);
  if (!matches.length) throw new Error('No known food matches that unit and name.');
  const first = matches[0];
  if (matches.some(food => food.unit.trim().toLowerCase() !== first.unit.trim().toLowerCase() || food.name.trim().toLowerCase() !== first.name.trim().toLowerCase() || food.kcal !== first.kcal || food.proteinG !== first.proteinG)) throw new Error('This food has conflicting serving values. Choose a specific entry.');
  const {repeated, ...food} = first;
  const result = {...food,quantity:Number(match[1])};
  if (!validFood(result,true)) throw new Error('Check the quantity and serving values.');
  return result;
}

export function prepareChange(state, date, indices, change) {
  if (!validDate(date) || !Array.isArray(indices)) fail();
  const draft = structuredClone(state);
  const tracked = indices.map(index => draft.days[date]?.foods[index]).filter(Boolean);
  const result = change(draft);
  const selected = Array.isArray(result) ? result : tracked;
  const foods = draft.days[date]?.foods || [];
  const nextIndices = selected.map(food => foods.indexOf(food)).filter(index => index >= 0);
  return {state:read(draft),indices:nextIndices};
}

export function appendBatch(draft, date, foods) {
  if (!validDate(date) || !Array.isArray(foods) || !foods.length) throw new Error('Select at least one food.');
  const copies = foods.map(({repeated, ...food}) => ({...food}));
  if (copies.some(food => !validFood(food,true))) throw new Error('Check the selected foods.');
  const day = draft.days[date] ||= {foods:[],complete:false};
  day.foods.push(...copies);
  day.complete = false;
  return copies;
}

export function undoBatch(draft, date, indices) {
  const day = draft.days[date];
  if (!day) return;
  const selected = new Set(indices);
  day.foods = day.foods.filter((_,index) => !selected.has(index));
  day.complete = false;
}

const median = values => {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : sorted[mid-1] / 2 + sorted[mid] / 2;
};

export function proteinReference(state, appleMass, date) {
  if (!validDate(date)) fail();
  for (let offset = 0; offset <= 6; offset++) {
    const day = shift(date,-offset), manual = state.days[day]?.kg;
    if (number(manual,0,true)) return {date:day,kg:manual,source:'Manual',units:'kg',grams:manual*0.83};
    const values = [];
    for (const item of Array.isArray(appleMass) ? appleMass : []) {
      if (!object(item) || item.date !== day || !number(item.value,0,true)) continue;
      const kg = item.unit === 'kg' ? item.value : item.unit === 'lb' || item.unit === 'lbs' ? item.value * 0.45359237 : NaN;
      if (number(kg,0,true)) values.push({kg,unit:item.unit});
    }
    const unique = [...new Set(values.map(value => value.kg))];
    if (!unique.length || Math.max(...unique) - Math.min(...unique) > 2) continue;
    const kg = median(unique);
    return {date:day,kg,source:'Apple',units:[...new Set(values.map(value => value.unit))].sort().join(', '),grams:kg*0.83};
  }
  return null;
}

export function estimate(state, appleMass, today) {
  if (!validDate(today)) fail();
  const start = shift(today,-28), end = shift(today,-1);
  const samples = new Map();
  let excluded = 0;
  for (const item of Array.isArray(appleMass) ? appleMass : []) {
    if (!object(item) || !validDate(item.date) || item.date < start || item.date > end) continue;
    let value = item.value;
    if (!number(value,0,true)) { excluded++; continue; }
    if (item.unit === 'lb' || item.unit === 'lbs') value *= 0.45359237;
    else if (item.unit !== 'kg') value = NaN;
    if (!number(value,0,true)) { excluded++; continue; }
    if (state.days[item.date]?.kg !== undefined) { excluded++; continue; }
    if (!samples.has(item.date)) samples.set(item.date, []);
    samples.get(item.date).push(value);
  }
  const weights = new Map();
  for (const [date, entries] of samples) {
    const unique = [...new Set(entries)];
    if (Math.max(...unique) - Math.min(...unique) > 2) { excluded += entries.length; continue; }
    excluded += entries.length - unique.length;
    weights.set(date,median(unique));
  }
  for (let i = 0; i < 28; i++) {
    const date = shift(start,i), kg = state.days[date]?.kg;
    if (number(kg,0,true)) weights.set(date,kg);
  }
  const allWeights = [...weights.values()];
  const coarse = allWeights.length > 1 && new Set(allWeights).size < allWeights.length;
  const weeks = [], reasons = [], weeklyMeans = [];
  let completeDays = 0, totalEnergy = 0;
  for (let w = 0; w < 4; w++) {
    const weekStart = shift(start,w*7), weekEnd = shift(weekStart,6);
    let completed = 0, qualifying = 0, energy = 0, meanProteinG = 0;
    const values = [];
    for (let d = 0; d < 7; d++) {
      const date = shift(weekStart,d), day = state.days[date], intake = day ? totals(day.foods) : null;
      if (day?.complete && intake) { completed++; meanProteinG += (intake.proteinG - meanProteinG) / completed; if (intake.kcal > 0) { qualifying++; energy += intake.kcal; } }
      if (weights.has(date)) values.push(weights.get(date));
    }
    completeDays += completed;
    totalEnergy += energy;
    const unstable = values.length > 1 && Math.max(...values) - Math.min(...values) > 2;
    weeks.push({start:weekStart,end:weekEnd,completeDays:completed,positiveDays:qualifying,meanKcal:completed ? energy/completed : null,meanProteinG:completed ? meanProteinG : null,weightDays:values.length,medianKg:median(values),unstable});
    if (qualifying < 7) reasons.push(`${weekStart} to ${weekEnd}: record and mark ${7-qualifying} more positive-energy days complete.`);
    if (values.length < 3) reasons.push(`${weekStart} to ${weekEnd}: record weight on ${3-values.length} more distinct dates.`);
    if (unstable) reasons.push(`${weekStart} to ${weekEnd}: daily weights span more than 2 kg.`);
    weeklyMeans.push(energy/7);
  }
  if (weeks.every(w => w.weightDays >= 3) && Math.max(...weeks.map(w=>w.medianKg)) - Math.min(...weeks.map(w=>w.medianKg)) > 0.5) reasons.push('Weekly weight medians span more than 0.5 kg. Continue recording to observe a stable period.');
  let maintenanceKcal = null, low = null, high = null;
  if (!reasons.length && Number.isFinite(totalEnergy)) {
    const mean = totalEnergy / 28;
    maintenanceKcal = Math.round(mean / 50) * 50;
    low = Math.floor(Math.min(mean * 0.85,...weeklyMeans) / 50) * 50;
    high = Math.ceil(Math.max(mean * 1.15,...weeklyMeans) / 50) * 50;
    if (![maintenanceKcal,low,high].every(Number.isFinite) || maintenanceKcal <= 0) {
      maintenanceKcal = low = high = null;
      reasons.push('Recorded energy is too small to show a rounded estimate. Check the food records.');
    }
  }
  const eligible = weeks.map((week,index) => ({week,index})).filter(({week}) => week.weightDays >= 3 && !week.unstable);
  let trend = null;
  if (eligible.length >= 2) {
    const first = eligible[0], last = eligible[eligible.length-1];
    trend = {fromIndex:first.index,toIndex:last.index,kgPerWeek:(last.week.medianKg-first.week.medianKg)/(last.index-first.index),kcalPerDayChange:first.week.positiveDays === 7 && last.week.positiveDays === 7 ? last.week.meanKcal-first.week.meanKcal : null};
  }
  return {weeks,completeDays,maintenanceKcal,low,high,excluded,reasons,coarse,trend};
}

export function summarize(ctx) {
  try {
    const state = read(ctx.get('nutrition')), today = ctx.today();
    const daily = state.days[today] ? totals(state.days[today].foods) : null;
    const result = {};
    if (daily) { result.todayKcal = daily.kcal; result.todayProteinG = daily.proteinG; }
    if (state.goals.proteinG !== undefined) result.proteinGoalG = state.goals.proteinG;
    result.templateCount = state.templates.length;
    const computed = estimate(state,ctx.history?.apple?.mass,today);
    result.completeDays = computed.completeDays;
    if (computed.maintenanceKcal !== null) result.maintenanceKcal = computed.maintenanceKcal;
    return result;
  } catch { return null; }
}
