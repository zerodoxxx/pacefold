import { analyze as analyzeTraining } from '../training/analysis.js';
import { formatDay, formatRange } from '../ui.js';
export const DAY = 86400000;
export const parseDay = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const n = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === value ? n : null;
};
export const day = n => new Date(n).toISOString().slice(0, 10);
export const median = values => {
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
export const rounded = n => Math.round(n * 100) / 100;
// Same rule as `duration` in transfer/index.js, copied so Coach does not load another feature's module.
const duration = value => {
  const minutes = Math.round(value);
  if (minutes < 60) return `${minutes} m`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} m` : `${Math.floor(minutes / 60)} h`;
};
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const explicitPeriod = q => /\b(?:\d{4}-\d{2}-\d{2}|today|yesterday|tomorrow|(?:last|past|this|next)\s+(?:week|month|year|\d+\s+(?:days?|weeks?|months?))|(?:january|february|march|april|may|june|july|august|september|october|november|december)\b)/i.test(q);
export function bounds(q, from, to, today) {
  let a = from, b = to;
  const now = parseDay(today); if (now === null) return null;
  const dates = q.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  const monthNames = [...q.matchAll(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\b(?:\s+(\d{4}))?/gi)];
  const years = [...q.matchAll(/\b(?:in|during|for)\s+(\d{4})\b(?!-\d)/gi)];
  const relative = [...q.matchAll(/\b(today|yesterday|(?:last|past)\s+\d+\s+days?|last week|this week|last month|this month|last year|this year)\b/gi)];
  if (dates.length > 2 || monthNames.length > 1 || relative.length > 1 || years.length > 1 || (years.length && (dates.length || monthNames.length || relative.length)) || (dates.length && (monthNames.length || relative.length)) || (monthNames.length && relative.length)) return null;
  // Do not silently ignore an additional or unsupported date expression.
  const unparsed = q
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b(?:\s+\d{4})?/gi, ' ')
    .replace(/\b(?:in|during|for)\s+\d{4}\b/gi, ' ')
    .replace(/\b(?:today|yesterday|(?:last|past)\s+\d+\s+days?|last week|this week|last month|this month|last year|this year)\b/gi, ' ');
  if (/\b(?:vs\.?|versus|compared? (?:to|with|against))\b/i.test(q) && (dates.length || monthNames.length || years.length || relative.length || /\b(?:19|20)\d{2}\b/.test(unparsed))) return null;
  if (/\b(?:ago|before|after|since|until|throughout|previous|earlier|later|next|last night|quarter|quarters|spring|summer|autumn|fall|winter|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|weekends|ytd|year-to-date|month-to-date)\b|\b(?:19|20)\d{2}\b|\b(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:days?|weeks?|months?|years?)\b/i.test(unparsed)) return null;
  if (dates.length) { a = dates[0]; b = dates[1] || dates[0]; }
  else if (monthNames.length) {
    if (!monthNames[0][2]) return null;
    const year = Number(monthNames[0][2]), month = MONTHS.indexOf(monthNames[0][1].toLowerCase());
    if (year < 1000) return null;
    a = day(Date.UTC(year, month, 1)); b = day(Date.UTC(year, month + 1, 0));
  } else if (years.length) {
    a = `${years[0][1]}-01-01`; b = Number(years[0][1]) === new Date(now).getUTCFullYear() ? today : `${years[0][1]}-12-31`;
  } else if (relative.length) {
    const phrase = relative[0][0].toLowerCase(), current = new Date(now);
    if (phrase === 'last month' || phrase === 'this month') {
      const offset = phrase === 'last month' ? -1 : 0;
      a = day(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + offset, 1));
      b = offset ? day(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 0)) : today;
    } else if (phrase === 'last year' || phrase === 'this year') {
      const year = current.getUTCFullYear() - (phrase === 'last year' ? 1 : 0);
      a = `${year}-01-01`; b = phrase === 'last year' ? `${year}-12-31` : today;
    } else if (phrase === 'last week' || phrase === 'this week') {
      const weekday = current.getUTCDay() || 7;
      const end = phrase === 'last week' ? now - weekday * DAY : now;
      b = day(end); a = day(phrase === 'last week' ? end - 6 * DAY : now - (weekday - 1) * DAY);
    } else {
      const n = phrase.match(/\d+/); const days = n ? Number(n[0]) : 1;
      if (!Number.isSafeInteger(days) || days < 1 || days > 36500) return null;
      const end = phrase === 'yesterday' ? now - DAY : now;
      b = day(end); a = day(end - (days - 1) * DAY);
    }
  } else if (explicitPeriod(q) || /\b(?:next|past|last|this)\s+(?:\d+\s+)?(?:days?|weeks?|months?|years?|quarters?)\b|\b(?:spring|summer|autumn|fall|winter)\b|\b\d{4}-\d{1,2}-\d{1,2}\b/i.test(q)) return null;
  const start = parseDay(a), end = parseDay(b);
  if (start === null || end === null || start > end || end > now) return null;
  return {from:a,to:b,span:(end-start)/DAY+1};
}
const rows = value => Array.isArray(value) ? value : [];
export function selectStepSource(history, range) {
  const counts = new Map();
  for (const item of rows(history?.apple?.steps)) {
    if (typeof item?.source !== 'string' || !item.source.trim() || parseDay(item.date) === null || item.date < range.from || item.date > range.to || typeof item.count !== 'number' || !Number.isFinite(item.count) || item.count < 0 || item.count > 200000) continue;
    if (!counts.has(item.source)) counts.set(item.source, new Set());
    counts.get(item.source).add(item.date);
  }
  return [...counts].sort((a,b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))[0]?.[0] || '';
}
export function evidence(history, range, source) {
  source = source || selectStepSource(history,range);
  const inside = d => parseDay(d) !== null && d >= range.from && d <= range.to;
  const valid = (n,max) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max;
  const sleep = rows(history?.apple?.sleep).filter(x => inside(x?.date) && valid(x.minutes,1440));
  const steps = rows(history?.apple?.steps).filter(x => source && x?.source === source && inside(x.date) && valid(x.count,200000));
  const workouts = rows(history?.strong?.sessions).filter(x => typeof x?.start === 'string' && inside(x.start.slice(0,10)));
  const count = (xs,date) => new Set(xs.map(date)).size;
  return {source,sleep,steps,workouts,sleepDays:count(sleep,x=>x.date),stepDays:count(steps,x=>x.date),workoutDays:count(workouts,x=>x.start.slice(0,10))};
}
const number = n => typeof n === 'number' && Number.isFinite(n);
const count = n => number(n) && Number.isSafeInteger(n) && n >= 0;
const topicOf = q => {
  if (/\b(weekly (recap|review|summary)|recap|week in review|summari[sz]e my week)\b/i.test(q)) return 'recap';
  if (/\b(morning plan|plan my day|plan for today|what should i focus on)\b/i.test(q)) return 'plan';
  if (/\bppl\b|\bpush\s*[/, -]+\s*pull\b|\b(?:push|pull|legs?)\s+(?:days?|training|workouts?|progress\w*)\b/i.test(q)) return 'movements';
  if (/\b(transform|transformation|body composition|weight|waist|muscle|strength|stronger|lifts?|lifting)\b/i.test(q)) return 'training';
  if (/\b(energy|energetic|tired|fatigue)\b/i.test(q)) return /\b(sleep|slept)\b/i.test(q) ? 'sleepEnergy' : 'energy';
  if (/\b(sleep|slept)\b/i.test(q)) return 'sleep';
  if (/\b(step|steps|walking|walked)\b/i.test(q)) return 'steps';
  if (/\b(workouts?|training|sessions?|exercise)\b/i.test(q)) return 'workouts';
  if (/\b(nutrition|meal|meals|food|protein|eating)\b/i.test(q)) return 'nutrition';
  if (/\b(quit|quitting|smok\w*|cigarette\w*|craving\w*)\b/i.test(q)) return 'quit';
  if (/\b(trends?|journal)\b/i.test(q)) return 'trends';
  if (/^(my )?(plan|weekly|review|morning|morning review)[?.!]*$/i.test(q)) return 'plan';
  return null;
};

const explanations = {
  sleep: 'The median is the middle recorded daily total, averaging the middle two when needed. Missing days are excluded.',
  steps: 'The median uses only the selected source’s daily counts. Missing days are excluded.',
  workouts: 'Each Strong session counts once, regardless of the number of sets.',
  training: 'Only comparable lifts contribute to the strength counts. These observations cannot measure muscle gain directly.',
  movements: 'Load changes average comparable lifts equally. Movement groups are approximate and a workout can include multiple groups.',
  energy: 'Coverage counts days with check-ins. It cannot explain what caused an energy change.',
  sleepEnergy: 'The sleep median uses recorded daily totals. Coverage alone cannot show whether sleep caused an energy change.',
  nutrition: 'Meal entries may be incomplete, so recorded amounts cannot establish your total intake.',
  quit: 'Only attempts with a recorded outcome can tell us whether you found the support helpful.',
  trends: 'Each median uses recorded days in its own seven-day window. This cannot explain a change.',
  plan: 'The suggestion uses your saved focus or a recognizable goal when available. Missing days are excluded.',
  recap: 'The recap counts distinct days for coverage and each recorded workout once. Snapshots have their own dates.'
};

function liftComparison(s) {
  if (!count(s?.comparableLifts) || !s.comparableLifts || !count(s.improvingLifts) ||
      !count(s.decliningLifts) || s.improvingLifts + s.decliningLifts > s.comparableLifts) return '';
  return `As of ${formatDay(s.asOf)}, ${s.improvingLifts} improving and ${s.decliningLifts} declining out of ${s.comparableLifts} comparable lifts`;
}

function energyCoverage(s, range, today) {
  const window = s && bounds('',s.from,s.to,today);
  const exact = window && window.from === range.from && window.to === range.to;
  if (!window || (!exact && range.to !== today) || !count(s.energyDays) || s.energyDays > window.span)
    return 'Energy evidence for this period is unavailable.';
  const label = exact ? '' : `Separate Insights window ${formatRange(window.from, window.to)}. `;
  const stale = parseDay(today) - parseDay(window.to) > 30*DAY;
  const caution = stale ? ' This window is stale.' : s.energyDays < 2 ? ' Too few check-ins to compare.' : '';
  const patterns = count(s.supportedPatterns) ? ` Insights lists ${s.supportedPatterns} supported patterns overall.` : '';
  return `${label}Energy was recorded on ${s.energyDays} of ${window.span} days.${caution}${patterns}`;
}

function planFor(profile, recap) {
  const preferences = profile?.preferences;
  const goals = typeof profile?.goals === 'string' ? profile.goals : '';
  const choices = {
    Nutrition: ['nutrition', /\b(protein|food|meals?|nutrition)\b/i, 'Choose a meal to log.'],
    Training: ['training', /\b(stronger|strength|training|muscle|lifting)\b/i, 'Pick one lift to track next time.'],
    Quit: ['quit', /\b(quit|smoking|cravings?)\b/i, 'Choose one support option to keep handy.'],
    Patterns: ['insights', /\b(sleep|energy|patterns)\b/i, 'Review one recorded pattern.'],
    Routine: ['today', /\broutine\b/i, 'Choose one small routine for today.']
  };
  const focus = typeof preferences?.focus === 'string' && Object.hasOwn(choices, preferences.focus)
    ? preferences.focus : Object.keys(choices).find(key => choices[key][1].test(goals));
  const [target,,step] = choices[focus] || ['today',null,recap ? 'Choose one thing to repeat next week.' : 'Pick one small action in Today.'];
  const time = ['5 minutes','15 minutes','30+ minutes'].includes(preferences?.availability) ? ` You set aside ${preferences.availability}.` : '';
  return {target,action:step + time,focus};
}

function snapshot(summary, focus, range, today) {
  if (range.to !== today) return '';
  const order = new Set([focus,'Training','Nutrition','Quit','Patterns']);
  for (const key of order) {
    if (key === 'Training') {
      const s = summary('training');
      if (parseDay(s?.asOf) !== null && s.asOf >= range.from && s.asOf <= today &&
          parseDay(today) - parseDay(s.asOf) <= 7*DAY && liftComparison(s)) return 'Training comparison snapshot. ' + liftComparison(s) + '.';
    }
    if (key === 'Nutrition') {
      const s = summary('nutrition');
      if (number(s?.todayProteinG) && s.todayProteinG >= 0) return `Today only (${formatDay(today)}), ${rounded(s.todayProteinG)} g of protein logged.`;
      if (count(s?.templateCount) && s.templateCount) return `Currently ${s.templateCount} saved meal templates.`;
    }
    if (key === 'Quit') {
      const s = summary('quit');
      if (count(s?.todayCravings)) return `Today only (${formatDay(today)}), ${s.todayCravings} cravings recorded.`;
    }
    if (key === 'Patterns') {
      const s = summary('insights');
      if (count(s?.energyDays) && s.energyDays && s.from === range.from && s.to === range.to && s.energyDays <= range.span)
        return `Energy check-ins on ${s.energyDays} of ${range.span} days.`;
    }
  }
  return '';
}

export function createConversation(ctx, {includeDatePrefix = true} = {}) {
  let previous = null, previousRange = null, previousSource = '', previousExplicit = false;
  const summary = id => { try { const s=ctx.summary?.(id); return s && typeof s === 'object' && !Array.isArray(s) ? s : null; } catch { return null; } };
  const reset = () => { previous = null; previousRange = null; previousSource = ''; previousExplicit = false; };
  const setDates = () => { previousRange = null; previousExplicit = false; };
  function ask({question='',from,to,source=''}) {
    const q=question.trim();
    if (!q) return {text:'Enter a question to get started.'};
    if (/\b(diagnos|medication|medicine|dosage|dose|prescri)/i.test(q)) return {text:'I cannot diagnose or advise on medication. A qualified clinician can help with those questions.'};
    let topic=topicOf(q);
    const clean = q.replace(/[?.!]+$/, '').trim();
    const explain = /^(why( is that)?|how( so| did you calculate (that|it)| do you know)?|tell me more|can you explain( that)?|explain( that)?)$/i.test(clean);
    const follow = explain || /^(?:what about|how about|and)\s+(?:(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:days?|weeks?|months?|years?)\b|(?:next|previous|last night)\b)/i.test(clean) || (/^(?:what about|how about|and)\s+(?:last|past|this|today|yesterday|january|february|march|april|may|june|july|august|september|october|november|december|\d{4})\b/i.test(clean) && explicitPeriod(clean)) || /^(what should i do next|what next|what about (that|it|this|the same)|(?:(?:what about|how about|and) )?(?:last week|last month|this month|(?:last|past) \d+ days|yesterday|today|\d{4}-\d{2}-\d{2}))$/i.test(clean);
    if (!topic && follow) topic=previous;
    if (!topic) return {text:'Try asking about sleep, steps, workouts, nutrition, quit, or trends. Online questions can be written separately below.'};
    let base=(follow && previousRange) || {from,to};
    const morning = /\bthis morning\b/i.test(q) && !explicitPeriod(q);
    if ((topic === 'recap' && !follow && !explicitPeriod(q)) || (topic === 'plan' && morning))
      base={from:day(parseDay(ctx.today())-6*DAY),to:ctx.today()};
    else if (morning) base={from:ctx.today(),to:ctx.today()};
    const range=bounds(q,base.from,base.to,ctx.today());
    if (!range) return {text:'That period is invalid or unsupported. Please clarify using dates no later than today, such as January 2025 or 2024-02-01 to 2024-02-07.',needsClarification:true};
    if (topic === 'steps') {
      const names=[...new Set(rows(ctx.history?.apple?.steps).map(x=>x?.source).filter(x=>typeof x==='string' && x))];
      const words=q.toLocaleLowerCase();
      const matches=names.filter(name=>{const n=name.toLocaleLowerCase(); let i=words.indexOf(n); while(i!==-1){if(!/[\p{L}\p{N}]/u.test(words[i-1]||'')&&!/[\p{L}\p{N}]/u.test(words[i+n.length]||'')) return true; i=words.indexOf(n,i+1);} return false;}).sort((a,b)=>b.length-a.length);
      if(matches.length && (matches.length===1 || matches[0].length>matches[1].length)) source=matches[0];
      else if(!source && previous==='steps' && follow) source=previousSource;
    }
    const chosenSource = source;
    const e=evidence(ctx.history,range,source); source=e.source; const prefix=`${range.from} to ${range.to} (${range.span} ${range.span === 1 ? 'day' : 'days'}). `;
    let text='', target='', action='', share;
    const shareFor = (key, days) => days>=2 ? {question:`What can I learn from my recorded ${key.toLowerCase()} during this period?`,keys:[key]} : undefined;
    if(topic==='sleep') { text=e.sleepDays?`Median sleep ${duration(median(e.sleep.map(x=>x.minutes)))} across ${e.sleepDays} recorded ${e.sleepDays === 1 ? 'day' : 'days'}.`:'Sleep is unavailable for this period.'; target='today'; action='Review a recorded sleep day.'; share=shareFor('Sleep',e.sleepDays); }
    if(topic==='steps') { text=!source?'Step records are unavailable for this period.':e.stepDays?`Median steps for ${source}: ${rounded(median(e.steps.map(x=>x.count)))} across ${e.stepDays} recorded ${e.stepDays === 1 ? 'day' : 'days'}.`:`Steps for ${source} are unavailable for this period.`; target='insights'; action='Review step coverage in Insights.'; share=shareFor('Steps',e.stepDays); }
    if (topic === 'workouts') {
      const sessions = e.workouts.length;
      text = e.workoutDays
        ? `${sessions} recorded ${sessions === 1 ? 'workout' : 'workouts'} in Strong on ${e.workoutDays} ${e.workoutDays === 1 ? 'day' : 'days'}. Missing records do not establish inactivity.`
        : 'Strong workout records are unavailable for this period.';
      target = 'training';
      action = e.workoutDays ? 'Review a recorded workout.' : 'Check your Strong history or choose another period.';
      share = shareFor('Workouts', e.workoutDays);
    }
    if (topic === 'movements') {
      target = 'training';
      action = 'Review movement progress and confirm missing units in Training.';
      try {
        const earlierEnd = parseDay(range.from) - DAY;
        const earlier = {from:day(earlierEnd - (range.span - 1)*DAY),to:day(earlierEnd)};
        const local = {today:ctx.today, history:ctx.history, get:key => { try { return ctx.get?.(key) || {}; } catch { return {}; } }};
        const result = analyzeTraining(local,[earlier,range]);
        const latest = result.periods[1];
        const requested = /\bppl\b|\bpush\s*[/, -]+\s*pull\b/i.test(q) || follow ? null
          : /\bpush\b/i.test(q) ? 'Push' : /\bpull\b/i.test(q) ? 'Pull' : /\blegs?\b/i.test(q) ? 'Legs' : null;
        const groups = result.groups.filter(group => !requested || group.name === requested);
        const parts = [latest.sessions
          ? `${latest.sessions} workouts, ${rounded(latest.sessionsPerWeek)} per week and ${latest.sets} recorded sets on ${latest.trainingDays} days in Strong.`
          : 'Strong workout records are unavailable for this period.'];
        parts.push(`Compared with ${formatRange(earlier.from, earlier.to)}.`);
        for (const group of groups) {
          const current = group.periods[1];
          const activity = current.days ? `${current.sets} sets on ${current.days} recorded days` : 'no recorded group days';
          const change = group.changePct === null ? 'load progress unavailable' : `load change ${group.changePct > 0 ? '+' : ''}${rounded(group.changePct)}% across ${group.comparable} comparable lifts`;
          parts.push(`${group.name}: ${activity}; ${change}.`);
        }
        if (groups.some(group => group.changePct === null)) parts.push('Comparable progress needs matching repetitions, consistent known units and at least two recorded days in each period. Confirm missing units in Training when appropriate.');
        parts.push('Movement groups are approximate. Missing records do not establish inactivity.');
        text=parts.join(' ');
      } catch { text='Movement progress is unavailable for this period. Check your Strong history in Training.'; }
    }
    if(topic==='nutrition' || topic==='quit') {
      target=topic; action=topic==='nutrition'?'Review one meal or template.':'Review one check-in or support option.';
      const s=summary(topic);
      if(!s) text=`The ${topic} summary is unavailable.`;
      else if(range.to!==ctx.today()) text=`The ${topic} summary is a current snapshot and is unavailable for this historical period.`;
      else if(topic==='nutrition') {
        const parts=[]; if(number(s.todayProteinG) && s.todayProteinG>=0) parts.push(`Protein recorded today (${formatDay(ctx.today())}): ${rounded(s.todayProteinG)} g`);
        else parts.push(`Protein recorded today (${formatDay(ctx.today())}) is unavailable`);
        if(number(s.todayKcal) && s.todayKcal>=0) parts.push(`${rounded(s.todayKcal)} kcal recorded today`);
        if(count(s.templateCount) && s.templateCount>0) parts.push(`${s.templateCount} saved templates, current count`);
        text=parts.length?parts.join('. ')+'. Coverage beyond today is unknown.':`The ${topic} summary is unavailable for this question.`;
      } else {
        const parts=[]; if(count(s.todayCravings)) parts.push(`${s.todayCravings} cravings recorded today (${formatDay(ctx.today())})`);
        if(count(s.helpedOutcomes)&&count(s.knownOutcomes)&&s.knownOutcomes>0&&count(s.interventionAttempts)&&s.helpedOutcomes<=s.knownOutcomes&&s.knownOutcomes<=s.interventionAttempts) parts.push(`${s.helpedOutcomes} helped out of ${s.knownOutcomes} known outcomes across ${s.interventionAttempts} attempts, current snapshot without dates`);
        if ((s.knownOutcomes === 0 || s.knownOutcomes === undefined) && count(s.interventionAttempts))
          parts.push(`Current journal, ${s.interventionAttempts} attempts with no known outcomes. Helpfulness is unavailable`);
        text=parts.length?parts.join('. ')+'. Missing outcomes remain unknown.':`The ${topic} summary is unavailable for this question.`;
      }
    }
    if(topic==='training') {
      target='training'; action='Review one comparable lift or add a waist measurement if useful.';
      const requestedComparison = explicitPeriod(q) || (follow && previousRange && previousExplicit) || range.to !== ctx.today();
      const s=summary('training'); const dated=!requestedComparison && s && parseDay(s.asOf)!==null && s.asOf<=ctx.today() && s.asOf>=range.from && s.asOf<=range.to;
      const parts=[];
      if (dated) parts.push(`Training comparison snapshot as of ${formatDay(s.asOf)}, using Training’s own periods`);
      if(dated && liftComparison(s)) parts.push(liftComparison(s));
      else if(dated) parts.push('A lift comparison is unavailable');
      else if(parseDay(s?.asOf) !== null && s.asOf > ctx.today()) parts.push('The training snapshot is future-dated and unavailable');
      else if(parseDay(s?.asOf) !== null && s.asOf < range.from) parts.push(`The latest training snapshot (${formatDay(s.asOf)}) predates this period and is unavailable here`);
      if(dated && number(s.weightDeltaKg)) parts.push(`Median weight change ${rounded(s.weightDeltaKg)} kg`);
      if(dated && number(s.waistDeltaCm)) parts.push(`Median waist change ${rounded(s.waistDeltaCm)} cm`);
      if (requestedComparison && /\b(strength|stronger|lifts?|lifting)\b/i.test(q) || (requestedComparison && follow && previous === 'training')) {
        try {
          const earlierEnd = parseDay(range.from) - DAY;
          const earlier = {from:day(earlierEnd - (range.span - 1)*DAY),to:day(earlierEnd)};
          const local = {today:ctx.today,history:ctx.history,get:key => { try { return ctx.get?.(key) || {}; } catch { return {}; } }};
          const comparable = analyzeTraining(local,[earlier,range]).lifts.filter(lift => lift.delta !== null);
          parts.length = 0;
          if (comparable.length) parts.push(`${comparable.filter(lift=>lift.delta>0).length} improving and ${comparable.filter(lift=>lift.delta<0).length} declining out of ${comparable.length} comparable lifts, compared with ${formatRange(earlier.from, earlier.to)}`);
          else parts.push(`No comparable lifts for ${formatRange(earlier.from, earlier.to)} and the requested period. Matching repetitions, confirmed units and at least two recorded days in each period are needed`);
        } catch { parts.length = 0; }
      }
      text=(parts.length?parts.join('. ')+'. ':'Comparable lift and measurement evidence is unavailable for this period. ')+'Weight change alone does not establish body composition.';
      if(dated && parseDay(ctx.today())-parseDay(s.asOf)>30*DAY) text+=' This evidence is stale.';
    }
    if(topic==='energy' || topic==='sleepEnergy') {
      target='insights';
      action='Review energy coverage in Insights.';
      text=energyCoverage(summary('insights'),range,ctx.today());
      if (topic==='sleepEnergy') {
        text+=e.sleepDays ? ` Median sleep ${duration(median(e.sleep.map(x=>x.minutes)))} across ${e.sleepDays} recorded days in the requested period.` : ' Sleep is unavailable for this period.';
        if (!explain) text+=' These totals alone cannot establish a connection.';
      }
    }
    if(topic==='trends') {
      target='trends'; action='Review a dated trend.'; const s=summary('trends'); const parts=[];
      for (const [key,label,unit] of [['restingHR','Resting heart rate','count/min'],['hrvSDNN','Heart rate variability','ms'],['respiratoryRate','Respiratory rate','breaths/min'],['vo2max','VO₂ max','mL/kg/min']]) {
        const end=s?.[`${key}End`], days=s?.[`${key}Days`], value=s?.[`${key}Median`];
        if (parseDay(end)!==null && end<=ctx.today() && count(days) && days>0 && days<=7 && number(value) && value>=0) {
          const start=day(parseDay(end)-6*DAY); if(start>=range.from && end<=range.to) parts.push(`${label} median ${rounded(value)} ${unit}, ${days} recorded days, ${formatRange(start, end)}${parseDay(ctx.today())-parseDay(end)>30*DAY?' (stale)':''}`);
        }
      }
      text=parts.length?parts.slice(0,2).join('. ')+'.':'The trends summary is unavailable for this period.';
    }
    if(topic==='plan' || topic==='recap') {
      let profile;
      try { profile=ctx.get?.('today')?.profile; } catch { /* optional profile */ }
      const plan = planFor(profile,topic==='recap');
      target = plan.target;
      action = plan.action;
      const sleep = e.sleepDays ? `Median sleep ${duration(median(e.sleep.map(x=>x.minutes)))} (${e.sleepDays} of ${range.span} days).` : 'Sleep evidence is unavailable.';
      const workouts = e.workoutDays ? `${e.workouts.length} workouts recorded on ${e.workoutDays} of ${range.span} days.` : 'Workout evidence is unavailable.';
      const detail = snapshot(summary,plan.focus,range,ctx.today());
      const headline = topic==='recap' ? 'Recap' : 'Morning plan';
      text = [headline + '.', sleep, workouts, detail].filter(Boolean).join(' ');
      if (e.sleepDays < 2 && e.workoutDays < 2) text+=' Too few recorded days to infer a trend.';
      const keys=[]; if(e.sleepDays>=2) keys.push('Sleep'); if(e.workoutDays>=2) keys.push('Workouts');
      if(keys.length) share={question:'What can I learn from my recorded activity and sleep during this period?',keys};
    }
    if (morning && topic !== 'plan') {
      if (topic === 'sleep' && !e.sleepDays) text='Median sleep is unavailable for today.';
      text+=' Only daily records are available, so I cannot isolate the morning.';
    }
    if (explain) text+=' '+explanations[topic];
    previousExplicit = explicitPeriod(q) || (follow && previousExplicit);
    previous=topic; previousRange=range; previousSource=chosenSource;
    return {text:(includeDatePrefix ? prefix : '')+text,range,source,target,action,share};
  }
  return {ask,reset,setDates};
}
