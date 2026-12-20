const array = x => Array.isArray(x) ? x : [];
const median = xs => {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a,b) => a-b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid-1] + sorted[mid]) / 2;
};
const energy = x => ['Low','Steady','High'].includes(x);

function validEvent(row, shift) {
  if (!row || typeof row.id !== 'string' || !row.id || typeof row.at !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(row.at);
  if (!match || shift(match[1],0) !== match[1] || +match[2] > 23 || +match[3] > 59 || +match[4] > 59) return false;
  if (match[5] !== 'Z' && (+match[5].slice(1,3) > 23 || +match[5].slice(4,6) > 59)) return false;
  if (!Number.isFinite(Date.parse(row.at)) || !['craving','resisted','smoked'].includes(row.kind)) return false;
  if (row.trigger !== undefined && typeof row.trigger !== 'string') return false;
  if (row.count !== undefined && (!Number.isSafeInteger(row.count) || row.count <= 0)) return false;
  if (row.intensity !== undefined && (!Number.isInteger(row.intensity) || row.intensity < 1 || row.intensity > 10)) return false;
  return true;
}

export function journalEvidence(today, quit, transfer, yesterday, shift) {
  const valid = date => !!yesterday && shift(date,0) === date && date <= yesterday;
  const days = new Map();
  const raw = today?.days;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [date, entry] of Object.entries(raw)) {
    if (!valid(date) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const meaningful = energy(entry.energy) || ['Low','Okay','Good'].includes(entry.mood) ||
      (typeof entry.plan === 'string' && entry.plan.trim() && typeof entry.done === 'boolean') ||
      ['morningCaffeine','eveningWalk','lateMeal'].some(key => typeof entry.habits?.[key] === 'boolean');
    if (meaningful) days.set(date,entry);
  }
  const smoked = new Set(), seen = new Set();
  for (const events of [quit?.events, transfer?.events]) for (const row of array(events)) {
    if (!validEvent(row, shift)) continue;
    const date = new Date(row.at);
    const day = `${String(date.getFullYear()).padStart(4,'0')}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    if (!valid(day) || seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.kind === 'smoked') smoked.add(day);
  }
  const smoking = new Map();
  for (const date of array(quit?.smokeFreeDates)) if (valid(date)) smoking.set(date,false);
  for (const date of smoked) smoking.set(date,true);
  return {days, smoking};
}

export function discover(data, filters, shift) {
  const {from,to,source} = filters, within = date => date >= from && date <= to;
  const entries = data.journal?.days || new Map(), smoking = data.journal?.smoking || new Map();
  const stepMap = new Map([...(data.steps.get(source) || new Map())].filter(([d]) => within(d)));
  const sleepRows = data.sleepBySource.get(filters.sleepSource ?? data.sleepSources[0]) || [];
  const sleep = new Map();
  for (const row of sleepRows) if (within(row.date)) sleep.set(row.date,sleep.has(row.date) ? null : row.minutes);
  const training = new Set(data.sessions.map(x => x.start.slice(0,10)));
  const values = {energy:new Map([...entries].filter(([d,e]) => within(d) && energy(e.energy)).map(([d,e])=>[d,e.energy])),
    sleep:new Map([...sleep].filter(([,v])=>v !== null && v <= 1440)), steps:stepMap};
  const factors = new Map();
  for (const key of ['morningCaffeine','eveningWalk','lateMeal']) factors.set(key,new Map([...entries].filter(([d,e])=>within(d) && typeof e.habits?.[key] === 'boolean').map(([d,e])=>[d,e.habits[key]])));
  factors.set('mood',new Map([...entries].filter(([d,e])=>within(d) && ['Low','Okay','Good'].includes(e.mood)).map(([d,e])=>[d,e.mood === 'Good'])));
  factors.set('plan',new Map([...entries].filter(([d,e])=>within(d) && typeof e.plan === 'string' && e.plan.trim() && typeof e.done === 'boolean').map(([d,e])=>[d,e.done])));
  factors.set('smoking',new Map([...smoking].filter(([d])=>within(d))));
  factors.set('training',new Map([...stepMap.keys()].map(d=>[d,training.has(d)])));
  factors.set('steps',stepMap);
  factors.set('sleep',values.sleep);
  const comparisons = [];
  for (const [factor, inputs] of factors) {
    const outcomes = factor === 'sleep' ? ['energy'] : ['energy','sleep', ...(['morningCaffeine','eveningWalk','lateMeal','mood','plan','smoking'].includes(factor) ? ['steps'] : [])];
    for (const outcome of outcomes) {
      const pairs = [];
      for (const [date,input] of inputs) {
        const next = factor === 'sleep' ? date : shift(date,1);
        if (next && within(next) && values[outcome].has(next)) pairs.push({date:next,input,value:values[outcome].get(next)});
      }
      const threshold = ['sleep','steps'].includes(factor) ? median(pairs.map(p=>p.input)) : null;
      const firstRows = pairs.filter(p => threshold === null ? p.input === true : p.input >= threshold);
      const secondRows = pairs.filter(p => threshold === null ? p.input === false : p.input < threshold);
      const enough = firstRows.length >= 5 && secondRows.length >= 5;
      const group = rows => {
        const out = {n:rows.length,value:null};
        if (outcome === 'energy') {
          out.low = rows.filter(p=>p.value === 'Low').length;
          out.steady = rows.filter(p=>p.value === 'Steady').length;
          out.high = rows.filter(p=>p.value === 'High').length;
          if (enough) out.value = out.high * 100 / out.n;
        } else if (enough) out.value = median(rows.map(p=>p.value));
        return out;
      };
      const first = group(firstRows), second = group(secondRows), dates = pairs.map(p=>p.date).sort();
      comparisons.push({factor,outcome,first,second,difference:enough ? first.value-second.value : null,threshold,from:dates[0] ?? null,to:dates.at(-1) ?? null});
    }
  }
  const rank = item => item.difference === null ? 0 : item.difference === 0 ? 1 : 2;
  const smaller = item => Math.min(item.first.n, item.second.n);
  const total = item => item.first.n + item.second.n;
  comparisons.sort((a,b) => rank(b) - rank(a) || smaller(b) - smaller(a) || total(b) - total(a));
  return {energyDays:values.energy.size,supportedPatterns:comparisons.filter(item => rank(item) === 2).length,comparisons};
}
