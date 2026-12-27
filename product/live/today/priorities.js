import {formatDay} from '../ui.js';

const DAY = 86400000;
const dayNumber = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return null;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? parsed / DAY : null;
};
const count = value => Number.isSafeInteger(value) && value >= 0;
const clean = value => typeof value === 'string' ? value.trim() : '';
const habitNames = ['morningCaffeine', 'eveningWalk', 'lateMeal'];

export function weekReview(days, date) {
  const end = dayNumber(date);
  if (end === null) return {from:null, through:null, planned:0, completed:0, checkins:0, next:'Choose one small action when you are ready.'};
  const from = new Date((end - 6) * DAY).toISOString().slice(0, 10);
  let planned = 0, completed = 0, checkins = 0;
  for (const [key, entry] of Object.entries(days && typeof days === 'object' ? days : {})) {
    const d = dayNumber(key);
    if (d === null || d < end - 6 || d > end || !entry || typeof entry !== 'object') continue;
    if (clean(entry.plan)) { planned++; if (entry.done === true) completed++; }
    if (['Low', 'Steady', 'High'].includes(entry.energy) || ['Low', 'Okay', 'Good'].includes(entry.mood) || habitNames.some(name => typeof entry.habits?.[name] === 'boolean')) checkins++;
  }
  const next = completed ? 'Repeat a finished action if it fits today.' : planned ? 'Try a shorter version of a recorded plan.' : 'Choose one small action to try today.';
  return {from, through:date, planned, completed, checkins, next};
}

export function priorities({date, profile = {}, day = {}, summaries = {}, evidence = {}} = {}) {
  profile = profile && typeof profile === 'object' ? profile : {};
  day = day && typeof day === 'object' ? day : {};
  summaries = summaries && typeof summaries === 'object' ? summaries : {};
  evidence = evidence && typeof evidence === 'object' ? evidence : {};
  const pref = profile.preferences && typeof profile.preferences === 'object' ? profile.preferences : {};
  const now = dayNumber(date);
  const dayLabel = value => formatDay(value, {now: new Date(`${date}T12:00:00`)});
  const recent = value => { const d = dayNumber(value); return now !== null && d !== null && d <= now && now - d <= 7; };
  const candidates = [];
  const add = (action, reason, view, focus) => candidates.push({action, reason, view, focus});
  if (day.energy === 'Low' || pref.availability === '5 minutes') {
    add(clean(profile.fallback) ? profile.fallback : 'Set aside five minutes for a walk or a pause', day.energy === 'Low' ? 'You reported low energy today. A smaller action may fit.' : 'You chose five minutes as your available time.', null, 'constraint');
  }
  const training = summaries.training;
  const matched = evidence.matchedTraining;
  if (recent(matched?.date) && now-dayNumber(matched.date)<7 && matched.date < date && count(matched.pairs) && matched.pairs >= 8) {
    const action = dayNumber(date)-dayNumber(matched.date) === 1
      ? 'Notice your energy the day after training'
      : 'Set a reminder to check your energy after your next workout';
    add(action, `You have ${matched.pairs} matched weekday pairs and a workout logged on ${dayLabel(matched.date)}. Notice how you feel at the same time on each day. A check-in is optional.`, 'insights', 'Training');
  }
  if (recent(training?.asOf) && count(training.comparableLifts) && training.comparableLifts > 0 && count(training.decliningLifts) && training.decliningLifts <= training.comparableLifts) {
    add('Set out what you need for your next short training session', `As of ${dayLabel(training.asOf)}, ${training.decliningLifts} of ${training.comparableLifts} comparable lifts were lower. Choose a session that fits today.`, 'training', 'Training');
  }
  const nutrition = summaries.nutrition;
  if (count(nutrition?.templateCount) && nutrition.templateCount > 0) {
    add('Use a saved meal template to plan your next meal', `You have ${nutrition.templateCount} saved meal ${nutrition.templateCount === 1 ? 'template' : 'templates'} available.`, 'nutrition', 'Nutrition');
  } else if (Number.isFinite(nutrition?.todayProteinG) && nutrition.todayProteinG >= 0 && now !== null) {
    add('Plan your next meal with ingredients you have', `Nutrition records ${nutrition.todayProteinG} g protein for today. Choose a meal that suits you.`, 'nutrition', 'Nutrition');
  }
  const quit = summaries.quit;
  if (count(quit?.knownOutcomes) && quit.knownOutcomes > 0 && count(quit.helpedOutcomes) && quit.helpedOutcomes <= quit.knownOutcomes && count(quit.interventionAttempts) && quit.knownOutcomes <= quit.interventionAttempts) {
    add(quit.helpedOutcomes > 0 ? 'Choose a previously helpful response to keep handy' : 'Choose a response to have handy for a craving', `${quit.helpedOutcomes} of ${quit.knownOutcomes} recorded outcomes were marked helpful, from ${quit.interventionAttempts} attempts.`, 'quit', 'Quit');
  } else if (count(quit?.todayCravings) && quit.todayCravings > 0 && now !== null) {
    add('Choose a response to have handy for a craving', `You recorded ${quit.todayCravings} ${quit.todayCravings === 1 ? 'craving' : 'cravings'} today.`, 'quit', 'Quit');
  }
  const insights = summaries.insights;
  const span = recent(insights?.to) && dayNumber(insights?.from) !== null
    ? dayNumber(insights.to) - dayNumber(insights.from) + 1 : 0;
  const validRange = span > 0 && (insights.calendarDays === undefined || insights.calendarDays === span);
  if (validRange && count(insights.supportedPatterns) && insights.supportedPatterns > 0 && count(insights.energyDays) && insights.energyDays > 0 && insights.energyDays <= span) {
    add('Set aside a short pause at a time that fits', `Insights has ${insights.supportedPatterns} supported ${insights.supportedPatterns === 1 ? 'pattern' : 'patterns'} and ${insights.energyDays} energy check-in days from ${dayLabel(insights.from)} to ${dayLabel(insights.to)}. Use your check-ins to choose when a pause fits.`, 'insights', 'Patterns');
  } else if (validRange && count(insights.recordedSleepDays) && insights.recordedSleepDays > 0 && insights.recordedSleepDays <= insights.calendarDays) {
    add('Set a reminder to wind down tonight', `Insights includes sleep on ${insights.recordedSleepDays} of ${insights.calendarDays} days from ${dayLabel(insights.from)} to ${dayLabel(insights.to)}. Use those nights as a reference if you try a different routine.`, 'insights', 'Patterns');
  }
  const trends = summaries.trends;
  for (const [key,label] of [['restingHR','resting heart rate'],['hrvSDNN','heart rate variability'],['respiratoryRate','respiratory rate'],['vo2max','VO₂ max']]) {
    if (recent(trends?.[`${key}End`]) && count(trends?.[`${key}Days`]) && trends[`${key}Days`] > 0 && trends[`${key}Days`] <= 7 && Number.isFinite(trends[`${key}Median`]) && trends[`${key}Median`] >= 0) {
      add('Choose a short walk or pause', `The ${label} trend ends ${dayLabel(trends[`${key}End`])} and covers ${trends[`${key}Days`]} of 7 days. These observations can provide context for your routine.`, 'trends', 'Patterns');
      break;
    }
  }
  const focusActions = {
    Training: ['Set out what you need for your next short training session', 'training'],
    Nutrition: ['Plan your next meal with ingredients you have', 'nutrition'],
    Quit: ['Choose a support option to keep handy', 'quit'],
    Patterns: ['Set aside a short pause at a time that fits', 'insights'],
    Routine: ['Choose a time for one part of your routine', null]
  };
  if (typeof pref.focus === 'string' && Object.hasOwn(focusActions, pref.focus) && !candidates.some(item => item.focus === pref.focus)) {
    const [action, view] = focusActions[pref.focus];
    add(action, `You chose ${pref.focus.toLowerCase()} as a focus.`, view, pref.focus);
  }
  if (typeof pref.focus === 'string' && Object.hasOwn(focusActions, pref.focus)) {
    const start = candidates[0]?.focus === 'constraint' ? 1 : 0;
    const index = candidates.findIndex((item, i) => i >= start && item.focus === pref.focus);
    if (index > start) candidates.splice(start, 0, candidates.splice(index, 1)[0]);
  }
  if (clean(profile.training) && !candidates.some(item => item.focus === 'Training')) add('Set out what you need for your next short training session', 'This reflects the training preference you saved.', 'training', 'Training');
  if (clean(profile.food) && !candidates.some(item => item.focus === 'Nutrition')) add('Plan your next meal with ingredients you have', 'This reflects the food preference you saved.', 'nutrition', 'Nutrition');
  if (clean(profile.goals) && !candidates.length) add('Set a time for one small step toward your saved goal', 'Pick a backup time in case your routine changes.', null, 'Routine');
  if (!candidates.length) {
    const sleep = evidence.sleep;
    const reason = recent(sleep?.date) ? `Your latest sleep observation is dated ${dayLabel(sleep.date)}. Choose an action that fits today.` : 'There is not enough recent evidence for a tailored idea yet.';
    add('Take a short walk', reason, null, 'Routine');
  }
  const timing = ['Morning','Afternoon','Evening'].includes(pref.timing) ? pref.timing.toLowerCase() : '';
  if (timing && candidates.length && !(candidates[0].focus === 'constraint' && clean(profile.fallback))) {
    const action = candidates[0].action;
    candidates[0].action = `This ${timing}, ${action[0].toLowerCase()}${action.slice(1)}`;
  }
  if (timing && candidates.length) candidates[0].reason += ` You prefer the ${timing}.`;
  if (['15 minutes','30+ minutes'].includes(pref.availability)) candidates[0].reason += ` You have chosen ${pref.availability} as your available time.`;
  return candidates.slice(0, pref.coaching === 'Brief' ? 1 : 3).map(({action,reason,view}) => ({action,reason,view}));
}
