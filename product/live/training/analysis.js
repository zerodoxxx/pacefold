const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const positive = x => typeof x === 'number' && Number.isFinite(x) && x > 0;
const DAY = 86400000;
export const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10) === s;
const time = d => Date.parse(d+'T00:00:00Z');
const shift = (d,n) => new Date(time(d)+n*DAY).toISOString().slice(0,10);
const median = a => { if (!a.length) return null; const s=[...a].sort((x,y)=>x-y), i=Math.floor(s.length/2); return s.length%2?s[i]:s[i-1]/2+s[i]/2; };
const inside = (d,r) => d>=r.from && d<=r.to;
const validRange = r => object(r) && isDate(r.from) && isDate(r.to) && r.from<=r.to;
// Names are only an approximate guide. Ambiguous names remain unclassified.
const movements = {
  Legs:/\b(squat|squats|lunge|lunges|leg press|leg curl|leg extension|calf raise|calf raises|romanian deadlift|deadlift|hip thrust|step up|step-up)\b/i,
  Push:/\b(bench press|chest press|overhead press|shoulder press|incline press|push up|push-up|pushup|dip|dips|chest fly|chest flye|lateral raise|triceps extension|tricep extension|triceps pushdown|tricep pushdown)\b/i,
  Pull:/\b(row|rows|pulldown|pull down|pull-down|pull up|pull-up|pullup|chin up|chin-up|chinup|biceps curl|bicep curl|face pull)\b/i,
};
export function movementGroup(exercise) {
  if (typeof exercise !== 'string') return null;
  const matches=Object.entries(movements).filter(([,pattern])=>pattern.test(exercise));
  return matches.length===1 ? matches[0][0] : null;
}
export function windows(end) {
  if (!isDate(end)) throw Error('Invalid date');
  return [{from:shift(end,-55),to:shift(end,-28)},{from:shift(end,-27),to:end}];
}
export function readTraining(raw) {
  if (!object(raw)) throw Error('Unsupported training data');
  if (Object.keys(raw).length && raw.version !== 1) throw Error('Unsupported training data');
  const waist=raw.waist ?? {}, preferences=raw.preferences ?? {};
  if (!object(waist) || !object(preferences) || !Object.entries(waist).every(([d,v])=>isDate(d)&&positive(v))) throw Error('Invalid training data');
  const keyLifts=preferences.keyLifts ?? [], units=preferences.units ?? [];
  const validUnit = x => object(x) && typeof x.exercise === 'string' && x.exercise.trim()
    && ['kg','lb'].includes(x.unit) && Array.isArray(x.ranges) && x.ranges.length === 2
    && x.ranges.every(validRange) && x.ranges[0].to < x.ranges[1].from;
  if (!Array.isArray(keyLifts) || !keyLifts.every(x => typeof x === 'string' && x.trim())
    || !Array.isArray(units) || !units.every(validUnit)
    || new Set(units.map(x => x.exercise)).size !== units.length) {
    throw Error('Invalid training preferences');
  }
  return {...raw,version:1,waist:{...waist},preferences:{...preferences,keyLifts:[...keyLifts],units:units.map(x=>({...x,ranges:x.ranges.map(r=>({...r}))}))}};
}
// The personal calendar uses the same unit and within-day conflict rules as Training.
export function appleWeights(history,today,selected=()=>true,mark=()=>{}) {
  const mass=new Map(), weights=new Map();
  for (const item of Array.isArray(history.apple?.mass)?history.apple.mass:[]) {
    if (!isDate(item?.date)) {mark('Some weight records have invalid dates and were excluded.');continue;}
    if (item.date>today) {mark('Future weight records were excluded.');continue;}
    if (!selected(item.date)) continue;
    if (!positive(item.value) || !['kg','lb','lbs'].includes(item.unit)) {mark('Some invalid or unsupported weight records were excluded.');continue;}
    const value=item.unit==='kg'?item.value:item.value*0.45359237;
    if (!positive(value)) {mark('Some invalid or unsupported weight records were excluded.');continue;}
    if (!mass.has(item.date)) mass.set(item.date,[]);
    mass.get(item.date).push(value);
  }
  for (const [date,entries] of mass) {
    const unique=[...new Set(entries)];
    if (Math.max(...unique)-Math.min(...unique)>2) {mark('Conflicting Apple weight records on a day were excluded.');continue;}
    weights.set(date,median(unique));
  }
  return weights;
}
export function analyze(ctx, ranges=windows(ctx.today()), selection={}) {
  const today=ctx.today();
  if (!isDate(today) || !Array.isArray(ranges) || ranges.length!==2 || !ranges.every(validRange) || ranges[0].to>=ranges[1].from || ranges[1].to>today) throw Error('Invalid comparison windows');
  const training=readTraining(ctx.get('training')), nutrition=ctx.get('nutrition'), warnings=[];
  const mark = s => { if (!warnings.includes(s)) warnings.push(s); };
  const history=ctx.history || {}, rawSessions=Array.isArray(history.strong?.sessions)?history.strong.sessions:[];
  const sessions=[];
  for (const s of rawSessions) {
    const date=typeof s?.start==='string'?s.start.slice(0,10):'';
    if (!isDate(date)) {mark('Some training records have invalid dates and were excluded.');continue;}
    if (date>today) {mark('Future training records were excluded.');continue;}
    sessions.push({...s,date,sets:Array.isArray(s.sets)?s.sets:[]});
  }
  sessions.sort((a,b)=>a.start.localeCompare(b.start));
  if (history.strong?.issues?.['Repeated set entries']>0) mark('Strong reports repeated set entries. Session values may include them.');
  const workoutDates=[...new Set(sessions.map(s=>s.date))];
  const gaps=[];
  for (let i=1; i<workoutDates.length; i++) {
    const n = (time(workoutDates[i])-time(workoutDates[i-1]))/DAY;
    if (n >= 14 && ranges.some(r => inside(workoutDates[i],r))) {
      gaps.push({before:workoutDates[i-1],after:workoutDates[i],days:n-1});
    }
  }
  const recorded=new Map();
  const dayFor = d => { if (!recorded.has(d)) recorded.set(d,{date:d,period:ranges.findIndex(r=>inside(d,r)),sessions:0,kg:null,source:null,cm:null}); return recorded.get(d); };
  const selected = d => ranges.some(r=>inside(d,r));
  sessions.filter(s=>selected(s.date)).forEach(s=>dayFor(s.date).sessions++);
  for (const [date,kg] of appleWeights(history,today,selected,mark)) {
    const day=dayFor(date); day.kg=kg; day.source='Apple';
  }
  if (Object.keys(nutrition || {}).length && nutrition?.version !== 1) {
    mark('Unsupported Nutrition data was excluded.');
  }
  if (nutrition?.version === 1 && object(nutrition.days)) for (const [date,entry] of Object.entries(nutrition.days)) {
    if (!isDate(date)) {mark('Some Nutrition dates were invalid and excluded.');continue;}
    if (date>today) {if(entry?.kg!==undefined) mark('Future weight records were excluded.');continue;}
    if (entry?.kg!==undefined && !positive(entry.kg)) {mark('Some invalid weight records were excluded.');continue;}
    if (selected(date) && positive(entry?.kg)) {const day=dayFor(date);day.kg=entry.kg;day.source='Nutrition';}
  }
  for (const [date,value] of Object.entries(training.waist)) {
    if(date>today) {mark('Future waist records were excluded.');continue;}
    if(selected(date)) dayFor(date).cm=value;
  }
  const days=[...recorded.values()].sort((a,b)=>a.date.localeCompare(b.date));
  const periods = ranges.map((range,i) => {
    const entries = days.filter(x => x.period === i);
    const count = (time(range.to)-time(range.from))/DAY+1;
    const trained = entries.filter(x => x.sessions > 0).length;
    const weights = entries.filter(x => x.kg !== null);
    const waists = entries.filter(x => x.cm !== null);
    const totalSessions=entries.reduce((a,x) => a+x.sessions,0);
    return {days:count,trainingDays:trained,sessions:totalSessions,sets:0,sessionsPerWeek:totalSessions ? totalSessions*7/count : null,
      weekly:trained ? trained*7/count : null,weightDays:weights.length,
      kg:median(weights.map(x => x.kg)),waistDays:waists.length,cm:median(waists.map(x => x.cm))};
  });
  // Index once so changing a lift does not scan every workout for every session.
  const byExercise = new Map();
  for (const exercise of training.preferences.keyLifts) byExercise.set(exercise, new Map());
  for (const session of sessions) {
    for (const set of session.sets) {
      if (typeof set?.exercise !== 'string' || !set.exercise.trim()) continue;
      if (!byExercise.has(set.exercise)) byExercise.set(set.exercise, new Map());
      if (!selected(session.date)) continue;
      if (!Number.isInteger(set.reps) || set.reps <= 0 || !positive(set.load)) {
        mark('Some sets with invalid repetitions or loads were excluded.');
        continue;
      }
      const reps = byExercise.get(set.exercise);
      if (!reps.has(set.reps)) reps.set(set.reps, new Map());
      const grouped = reps.get(set.reps);
      if (!grouped.has(session)) grouped.set(session, []);
      grouped.get(session).push(set);
    }
  }
  const makeLifts = (choice = {}) => [...byExercise].map(([exercise, repsMap]) => {
    const repOptions = [...repsMap.keys()].sort((a,b) => a-b);
    const coverage = rep => ranges.map(range => new Set(
      [...(repsMap.get(rep)?.keys() || [])]
        .filter(session => inside(session.date, range)).map(session => session.date)
    ).size);
    const ranked = [...repOptions].sort((a,b) => {
      const ac = coverage(a), bc = coverage(b);
      return Math.min(...bc)-Math.min(...ac) || (bc[0]+bc[1])-(ac[0]+ac[1]) || a-b;
    });
    const reps = choice.exercise === exercise && repOptions.includes(choice.reps)
      ? choice.reps : (ranked[0] ?? null);
    const grouped = repsMap.get(reps) || new Map();
    const confirm = training.preferences.units.find(x => x.exercise === exercise);
    const unitOf = (session,set) => {
      if (set.unit === undefined || set.unit === null || set.unit === '') {
        return confirm && confirm.ranges.some(range => inside(session.date,range)) ? confirm.unit : null;
      }
      if (set.unit === 'lbs') return 'lb';
      return ['kg','lb'].includes(set.unit) ? set.unit : 'unsupported';
    };
    const units = [...grouped].flatMap(([session,sets]) => sets.map(set => unitOf(session,set)));
    const known = [...new Set(units.filter(x => x && x !== 'unsupported'))];
    const counts = coverage(reps);
    const issue = !reps || counts.some(x => x === 0) ? 'reps'
      : units.includes('unsupported') ? 'unsupported'
      : known.length > 1 ? 'mixed'
      : units.includes(null) ? 'unknown'
      : counts.some(x => x < 2) ? 'sparse' : null;
    const unit = known.length === 1 && !units.includes('unsupported') && !units.includes(null)
      ? known[0] : null;
    const groups = ranges.map(range => {
      const values = [...grouped].filter(([session]) => inside(session.date,range)).map(([session,sets]) => {
        const localUnits = sets.map(set => unitOf(session,set));
        const sameUnit = localUnits.every(x => x && x !== 'unsupported' && x === localUnits[0]);
        return {start:session.start,loads:sets.map(set => set.load),
          median:sameUnit ? median(sets.map(set => set.load)) : null};
      });
      return {days:new Set(values.map(x => x.start.slice(0,10))).size,sessions:values,
        median:issue === null ? median(values.map(x => x.median)) : null};
    });
    return {exercise,reps,repOptions,unit,issue,periods:groups,
      delta:issue === null ? groups[1].median-groups[0].median : null};
  }).sort((a,b) => (a.issue === null ? 0 : 1)-(b.issue === null ? 0 : 1) || a.exercise.localeCompare(b.exercise));
  const lifts=makeLifts(selection), automatic=selection.exercise && selection.reps ? makeLifts() : lifts;
  const groupDays=new Map(Object.keys(movements).map(name=>[name,ranges.map(()=>new Map())]));
  const unclassified=new Set(), unitInfo=new Map();
  for (const session of sessions) {
    const period=ranges.findIndex(range=>inside(session.date,range));
    if (period<0) continue;
    for (const set of session.sets) {
      if (typeof set?.exercise !== 'string' || !set.exercise.trim()) continue;
      periods[period].sets++;
      const name=set.exercise, group=movementGroup(name);
      if (group) {
        const map=groupDays.get(group)[period];
        map.set(session.date,(map.get(session.date)||0)+1);
      } else unclassified.add(name);
      if (!unitInfo.has(name)) unitInfo.set(name,{valid:false,explicit:false});
      const info=unitInfo.get(name);
      if (Number.isInteger(set.reps) && set.reps>0 && positive(set.load)) info.valid=true;
      if (set.unit !== undefined && set.unit !== null && set.unit !== '') info.explicit=true;
    }
  }
  const groups=['Push','Pull','Legs'].map(name=>{
    const eligible=automatic.filter(lift=>movementGroup(lift.exercise)===name && lift.delta!==null && positive(lift.periods[0].median));
    const changes=eligible.map(lift=>100*lift.delta/lift.periods[0].median);
    return {name,changePct:changes.length ? changes.reduce((a,b)=>a+b,0)/changes.length : null,
      comparable:eligible.length,exercises:eligible.map(lift=>lift.exercise),
      periods:groupDays.get(name).map((days,i)=>{const count=days.size, sets=[...days.values()].reduce((a,b)=>a+b,0);
        return {days:count,sets,daysPerWeek:count ? count*7/periods[i].days : null,setsPerDay:count ? sets/count : null};})};
  });
  const unitCandidates=[...unitInfo].filter(([name,info])=>info.valid && !info.explicit && !training.preferences.units.some(unit=>unit.exercise===name)).map(([name])=>name).sort((a,b)=>a.localeCompare(b));
  const delta = key => periods.every(p=>p[key]!==null)?periods[1][key]-periods[0][key]:null;
  return {ranges:ranges.map(x=>({...x})),lastWorkout:workoutDates.at(-1)??null,days,periods,gaps,warnings,lifts,groups,unclassified:[...unclassified].sort((a,b)=>a.localeCompare(b)),unitCandidates,weightDeltaKg:delta('kg'),waistDeltaCm:delta('cm'),asOf:days.at(-1)?.date??null};
}
export function summarize(ctx) {
  const result=analyze(ctx), fav=readTraining(ctx.get('training')).preferences.keyLifts;
  const comparable=result.lifts.filter(x=>x.delta!==null && (!fav.length || fav.includes(x.exercise)));
  if (!result.asOf && !comparable.length) return null;
  return {comparableLifts:comparable.length,improvingLifts:comparable.filter(x=>x.delta>0).length,decliningLifts:comparable.filter(x=>x.delta<0).length,weightDeltaKg:result.weightDeltaKg,waistDeltaCm:result.waistDeltaCm,asOf:result.asOf};
}
