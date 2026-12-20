/* Calculations for the local snapshot. Dates represent calendar days in UTC arithmetic. */
(() => {
  const DAY = 86400000;
  const parseDay = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const time = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
  };
  const formatDay = (time) => {
    const date = new Date(time);
    if (!Number.isFinite(date.valueOf())) return null;
    const text = date.toISOString();
    return /^\d{4}-/.test(text) ? text.slice(0, 10) : null;
  };
  const median = (numbers) => {
    if (!numbers.length) return null;
    const sorted = [...numbers].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  const fields = (data) => ({
    sleep: data?.apple?.sleep || [], steps: data?.apple?.steps || [],
    mass: data?.apple?.mass || [], sessions: data?.strong?.sessions || []
  });
  function bounds(data) {
    const f = fields(data);
    const dates = [...f.sleep.map(x => x.date), ...f.steps.map(x => x.date),
      ...f.mass.map(x => x.date), ...f.sessions.map(x => x.start?.slice(0, 10))]
      .filter(x => parseDay(x) !== null).sort();
    return {first: dates[0] ?? null, last: dates.at(-1) ?? null};
  }
  function summary(data, filters) {
    const {from, to, source, exercise, reps} = filters || {};
    const start = parseDay(from), end = parseDay(to);
    if (start === null || end === null || start > end) return null;
    const f = fields(data);
    const inside = day => parseDay(day) !== null && day >= from && day <= to;
    const sleep = f.sleep.filter(x => inside(x.date) && Number.isFinite(x.minutes));
    const steps = f.steps.filter(x => source != null && x.source === source && inside(x.date) && Number.isFinite(x.count));
    const sessions = f.sessions.filter(x => inside(x.start?.slice(0, 10)));
    const sets = sessions.flatMap(session => (session.sets || [])
      .filter(set => exercise != null && set.exercise === exercise)
      .map(set => ({start: session.start, reps: set.reps, load: set.load})));
    const loads = sets.filter(set => reps != null && set.reps === reps && Number.isFinite(set.load) && set.load > 0).map(set => set.load);
    return {from, to, days: (end - start) / DAY + 1,
      sessions: sessions.length || null, trainingDays: new Set(sessions.map(x => x.start.slice(0, 10))).size,
      sleepDays: new Set(sleep.map(x => x.date)).size, sleepMinutes: median(sleep.map(x => x.minutes)),
      stepDays: new Set(steps.map(x => x.date)).size, steps: median(steps.map(x => x.count)),
      best: loads.length ? loads.reduce((highest, load) => Math.max(highest, load), 0) : null, sets,
      mass: f.mass.filter(x => inside(x.date))};
  }
  function months(data, selection) {
    const {first, last} = bounds(data);
    if (!first || !last) return [];
    let current = `${last.slice(0, 7)}-01`;
    const firstMonth = `${first.slice(0, 7)}-01`;
    const result = [];
    // Bound work for malformed extreme date ranges while keeping the latest history.
    while (current >= firstMonth && result.length < 1200) {
      const date = new Date(parseDay(current));
      date.setUTCMonth(date.getUTCMonth() + 1);
      const end = formatDay(date.getTime() - DAY);
      if (!end) break;
      result.push(summary(data, {...selection, from: current, to: end}));
      date.setUTCMonth(date.getUTCMonth() - 2);
      current = formatDay(date.getTime());
      if (!current) break;
    }
    return result;
  }
  function mostFrequent(items) {
    const counts = new Map();
    for (const item of items) counts.set(item, (counts.get(item) || 0) + 1);
    let best = null, count = 0;
    for (const [item, n] of counts) if (n > count) {best = item; count = n;}
    return best;
  }
  function defaults(data) {
    const f = fields(data), {last} = bounds(data);
    const latest = parseDay(last);
    const a = latest === null ? {from: null, to: null} : {from: formatDay(latest - 27 * DAY), to: last};
    const b = latest === null ? {from: null, to: null} : {from: formatDay(latest - 55 * DAY), to: formatDay(latest - 28 * DAY)};
    const sourceDays = new Map();
    for (const step of f.steps) if (step.source != null && parseDay(step.date) !== null && Number.isFinite(step.count)) {
      if (!sourceDays.has(step.source)) sourceDays.set(step.source, new Set());
      sourceDays.get(step.source).add(step.date);
    }
    let source = null, sourceCount = 0;
    for (const [name, days] of sourceDays) if (days.size > sourceCount) {source = name; sourceCount = days.size;}
    const allSets = f.sessions.flatMap(session => session.sets || []).filter(set => set.exercise);
    const usable = allSets.filter(set => Number.isInteger(set.reps) && set.reps > 0 && Number.isFinite(set.load) && set.load > 0);
    const exercise = mostFrequent((usable.length ? usable : allSets).map(set => set.exercise));
    const reps = mostFrequent(usable.filter(set => set.exercise === exercise).map(set => set.reps));
    return {a, b, source, exercise, reps};
  }
  globalThis.HistoryMetrics = {bounds, summary, months, defaults};
})();
