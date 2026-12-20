export async function saveDay(ctx, journal, date, entry) {
  if (ctx.today() !== date) throw new Error('The date has changed. Your draft is still here.');
  const next = structuredClone(journal);
  next.days = {...next.days, [date]: structuredClone(entry)};
  await ctx.save('today', next);
  return next;
}

export function setHabit(day, key, answer) {
  const habits = day.habits && typeof day.habits === 'object' && !Array.isArray(day.habits) ? {...day.habits} : {};
  if (answer === 'yes' || answer === 'no') habits[key] = answer === 'yes';
  else delete habits[key];
  if (Object.keys(habits).length) day.habits = habits;
  else delete day.habits;
}
