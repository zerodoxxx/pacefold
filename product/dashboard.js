/* Render only text and elements from the locally generated snapshot. */
(() => {
  'use strict';
  const data = JSON.parse(document.getElementById('history-data').textContent);
  const metrics = globalThis.HistoryMetrics;
  const byId = id => document.getElementById(id);
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  };
  const replace = (id, ...children) => byId(id).replaceChildren(...children);
  const num = value => value == null ? 'No data' : new Intl.NumberFormat(undefined, {maximumFractionDigits: 3}).format(value);
  const duration = value => value == null ? 'No data' : `${new Intl.NumberFormat(undefined, {maximumFractionDigits: 1}).format(value / 60)} hours`;
  const selection = () => ({source: byId('source').value || null, exercise: byId('exercise').value || null, reps: byId('reps').value ? Number(byId('reps').value) : null});
  const sortedUnique = values => [...new Set(values.filter(x => x != null && x !== ''))].sort((a, b) => String(a).localeCompare(String(b), undefined, {numeric: true}));
  function options(id, values, selected, emptyLabel) {
    const select = byId(id);
    select.replaceChildren();
    if (!values.length) select.append(el('option', emptyLabel));
    for (const value of values) {
      const option = el('option', value);
      option.value = String(value);
      select.append(option);
    }
    if (!values.length) select.value = '';
    else if (selected != null && values.some(value => String(value) === String(selected))) select.value = String(selected);
    select.disabled = !values.length;
  }
  const allSets = data.strong.sessions.flatMap(s => s.sets);
  function setRepOptions(selected) {
    const exercise = byId('exercise').value;
    const usable = allSets.filter(s => s.exercise === exercise && Number.isInteger(s.reps) && s.reps > 0).map(s => s.reps);
    const reps = sortedUnique(usable);
    const select = byId('reps');
    select.replaceChildren();
    const all = el('option', 'All repetitions'); all.value = ''; select.append(all);
    for (const value of reps) { const option = el('option', value); option.value = String(value); select.append(option); }
    select.value = selected != null && reps.includes(selected) ? String(selected) : '';
    select.disabled = !reps.length;
  }
  function table(caption, headings, rows) {
    const wrap = el('div', null, 'scroll');
    wrap.tabIndex = 0;
    const t = el('table');
    t.append(el('caption', caption));
    const head = el('thead'), header = el('tr');
    for (const title of headings) { const th = el('th', title); th.scope = 'col'; header.append(th); }
    head.append(header); t.append(head);
    const body = el('tbody');
    if (!rows.length) {
      const row = el('tr'), cell = el('td', 'No data');
      cell.colSpan = headings.length; row.append(cell); body.append(row);
    }
    for (const values of rows) {
      const row = el('tr');
      values.forEach((value, index) => {
        const cell = el(index === 0 ? 'th' : 'td');
        if (index === 0) cell.scope = 'row';
        if (value instanceof Node) cell.append(value); else cell.textContent = String(value ?? 'No data');
        row.append(cell);
      });
      body.append(row);
    }
    t.append(body); wrap.append(t); return wrap;
  }
  function metricCell(value, label, coverage, maximum) {
    const cell = el('div', null, 'metric-value');
    cell.append(el('strong', label));
    if (value != null && maximum > 0 && value >= 0) {
      const meter = el('meter'); meter.min = 0; meter.max = maximum; meter.value = value;
      meter.setAttribute('aria-label', `${label}, relative to the larger value in this comparison`);
      cell.append(meter);
    }
    cell.append(el('small', coverage));
    return cell;
  }
  function comparison(a, b) {
    const rows = [
      ['Sleep, median per recorded day', 'sleepMinutes', duration, x => `${x.sleepDays} of ${x.days} days recorded`],
      ['Steps, median per recorded day', 'steps', num, x => `${x.stepDays} of ${x.days} days recorded`],
      ['Workouts per week', 'sessionsPerWeek', num, x => `${num(x.sessions)} workouts · ${x.trainingDays} of ${x.days} days recorded`],
      ['Recorded sets', 'recordedSets', num, x => `${x.trainingDays} of ${x.days} training days recorded`]
    ].map(([label, key, format, cover]) => {
      const max = Math.max(a[key] ?? 0, b[key] ?? 0);
      return [label, metricCell(a[key], format(a[key]), cover(a), max), metricCell(b[key], format(b[key]), cover(b), max)];
    });
    replace('comparison', table('Comparison of selected periods', ['Observation', `A · ${a.from} to ${a.to}`, `B · ${b.from} to ${b.to}`], rows));
  }
  function brief() {
    const last = items => items.length ? items.reduce((a, b) => (a.date || a.start) > (b.date || b.start) ? a : b) : null;
    const sl = last(data.apple.sleep), step = last(data.apple.steps.filter(x => x.source === selection().source));
    const session = last(data.strong.sessions), mass = last(data.apple.mass);
    const items = [
      ['Latest sleep', sl ? duration(sl.minutes) : 'No data', sl ? `Sleep day ${sl.date}` : 'No asleep stages recorded.'],
      ['Latest steps', step ? num(step.count) : 'No data', step ? `Recorded ${step.date} for the selected source.` : 'No usable days for this source.'],
      ['Latest training', session ? `${session.sets.length} ${session.sets.length === 1 ? 'set' : 'sets'}` : 'No data', session ? `Recorded ${session.start.slice(0, 10)}` : 'No training sessions recorded.'],
      ['Latest body mass', mass ? `${num(mass.value)} ${mass.unit}` : 'No data', mass ? `Recorded ${mass.date}` : 'No measurement recorded.']
    ];
    replace('brief', ...items.map(([title, value, description]) => { const article = el('article'); article.append(el('small', title), el('strong', value), el('p', description)); return article; }));
  }
  function monthly(months) {
    const rows = months.map(m => [m.from.slice(0, 7), `${duration(m.sleepMinutes)} · ${m.sleepDays}/${m.days} days`, `${num(m.steps)} · ${m.stepDays}/${m.days} days`, `${num(m.sessions)} · ${m.trainingDays}/${m.days} days`, num(m.recordedSets)]);
    replace('monthly', table('Monthly history and coverage', ['Month', 'Sleep median', 'Steps median', 'Sessions', 'Recorded sets'], rows));
  }
  function trend(months) {
    const key = byId('metric').value;
    const names = {sleepMinutes: 'Sleep median in hours', steps: 'Steps median', sessions: 'Training sessions', recordedSets: 'Recorded sets'};
    const shown = months.slice(0, 12).reverse();
    if (!shown.length) { replace('trend', el('p', 'No observations to chart.')); return; }
    const values = shown.map(m => m[key] == null ? null : key === 'sleepMinutes' ? m[key] / 60 : m[key]);
    const max = Math.max(0, ...values.filter(x => x != null));
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 720 230'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-labelledby', 'trend-title trend-description');
    const add = (tag, attrs, text) => { const n = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); if (text != null) n.textContent = text; svg.append(n); return n; };
    add('title', {id: 'trend-title'}, names[key]);
    add('desc', {id: 'trend-description'}, 'Latest twelve calendar months. Missing observations leave gaps. The complete values and coverage follow in the monthly table.');
    add('line', {x1: 45, y1: 177, x2: 700, y2: 177, stroke: 'currentColor', opacity: '.35'});
    add('text', {x: 40, y: 27, 'text-anchor': 'end', 'font-size': 11, fill: 'currentColor'}, num(max));
    add('text', {x: 40, y: 180, 'text-anchor': 'end', 'font-size': 11, fill: 'currentColor'}, '0');
    const spacing = 650 / Math.max(shown.length, 1);
    values.forEach((value, i) => {
      const x = 50 + spacing * i + spacing / 2;
      if (value != null) {
        const height = max ? value / max * 145 : 0;
        add('rect', {x: x - Math.min(16, spacing * .3), y: 177 - height, width: Math.min(32, spacing * .6), height: Math.max(height, 1), fill: '#28796f'});
      } else add('text', {x, y: 169, 'text-anchor': 'middle', 'font-size': 15, fill: 'currentColor'}, '·');
      add('text', {x, y: 197, 'text-anchor': 'middle', 'font-size': 10, fill: 'currentColor'}, shown[i].from.slice(2, 7));
    });
    replace('trend', svg);
  }
  function quality() {
    const rows = Object.entries(data.apple.issues).map(([key, value]) => [`Apple Health · ${key}`, num(value)]).concat(Object.entries(data.strong.issues).map(([key, value]) => [`Strong · ${key}`, num(value)]));
    const totals = el('p', `${num(data.apple.records)} Apple Health records · ${num(data.strong.rows)} Strong rows · ${num(data.strong.sessions.length)} grouped sessions · ${num(allSets.length)} retained sets`);
    const stepsNote = el('p', 'Steps are grouped by source and start day. Exact duplicates are collapsed. A source day with conflicting overlaps is excluded.');
    const detail = (label, content) => { const node = el('details'); node.append(el('summary', label), content); return node; };
    replace('quality', totals, stepsNote, table('Import diagnostics', ['Check', 'Count'], rows),
      detail('Apple record types and units', table('Apple record inventory', ['Type', 'Unit', 'Records', 'First day', 'Last day'], data.apple.inventory.map(x => [x.type, x.unit || 'Unspecified', num(x.count), x.first, x.last]))),
      detail('Apple sources', table('Apple sources and coverage', ['Source', 'Records', 'First day', 'Last day'], data.apple.sources.map(x => [x.name, num(x.count), x.first, x.last]))));
  }
  function daily(a, b, source) {
    const inside = (date, period) => date >= period.from && date <= period.to;
    const days = new Map();
    const day = date => {
      if (!inside(date, a) && !inside(date, b)) return null;
      if (!days.has(date)) days.set(date, {sleep: null, steps: null, sessions: null});
      return days.get(date);
    };
    for (const entry of data.apple.sleep) {
      const row = day(entry.date);
      if (row) row.sleep = entry.minutes;
    }
    for (const entry of data.apple.steps) {
      if (entry.source !== source) continue;
      const row = day(entry.date);
      if (row) row.steps = entry.count;
    }
    for (const entry of data.strong.sessions) {
      const row = day(entry.start.slice(0, 10));
      if (row) row.sessions = (row.sessions ?? 0) + 1;
    }
    const rows = [...days].sort(([x], [y]) => y.localeCompare(x)).map(([date, values]) => [
      date, [inside(date, a) ? 'A' : null, inside(date, b) ? 'B' : null].filter(Boolean).join(' + '),
      duration(values.sleep), num(values.steps), num(values.sessions)
    ]);
    replace('daily', table('Observed days in the selected periods', ['Date', 'Period', 'Sleep', 'Steps', 'Sessions'], rows));
  }
  let monthKey = null, cachedMonths = [], automaticSource = true;
  function render() {
    if (automaticSource) {
      const name = metrics.bestSource(data, ['a','b'].map(id => ({from:byId(id+'-from').value, to:byId(id+'-to').value})));
      byId('source').value = name || '';
    }
    const s = selection(), a = metrics.summary(data, {...s, from: byId('a-from').value, to: byId('a-to').value}), b = metrics.summary(data, {...s, from: byId('b-from').value, to: byId('b-to').value});
    byId('source-note').textContent = s.source ? `Steps use ${s.source}.` : 'No step source is available in these periods.';
    brief();
    const key = JSON.stringify([s.source, s.exercise, s.reps]);
    if (key !== monthKey) {
      cachedMonths = metrics.months(data, s);
      monthly(cachedMonths);
      monthKey = key;
    }
    trend(cachedMonths);
    if (!a || !b) {
      const empty = !bounds.first && ['a-from', 'a-to', 'b-from', 'b-to'].every(id => !byId(id).value);
      replace('error', ...(empty ? [] : [document.createTextNode('Choose a valid start and end date for each period. The end must be on or after the start.')]));
      replace('comparison', ...(empty ? [el('p', 'No dated observations are available to compare.')] : []));
      replace('daily'); replace('sets'); replace('mass'); return;
    }
    replace('error'); comparison(a, b);
    daily(a, b, s.source);
    const setRows = [a, b].flatMap((period, i) => period.sets.filter(set => s.reps === null || set.reps === s.reps).map(set => [i ? 'B' : 'A', set.start, num(set.reps), set.load == null ? 'No data' : `${num(set.load)} · unit unknown`]));
    replace('sets', table('Selected exercise sets in each period', ['Period', 'Date', 'Repetitions', 'Load'], setRows));
    const massRows = [a, b].flatMap((period, i) => period.mass.map(x => [i ? 'B' : 'A', x.date, `${num(x.value)} ${x.unit}`]));
    replace('mass', table('Recorded body mass in each period', ['Period', 'Date', 'Measurement'], massRows));
  }
  function reset() {
    const d = metrics.defaults(data);
    automaticSource = true;
    byId('a-from').value = d.a.from || ''; byId('a-to').value = d.a.to || '';
    byId('b-from').value = d.b.from || ''; byId('b-to').value = d.b.to || '';
    options('source', sortedUnique(data.apple.steps.map(x => x.source)), d.source, 'No source available');
    options('exercise', sortedUnique(allSets.map(x => x.exercise)), d.exercise, 'No exercise available');
    setRepOptions(null); byId('metric').value = 'sleepMinutes'; render();
  }
  const bounds = metrics.bounds(data);
  replace('extent', document.createTextNode(bounds.first ? `${bounds.first} to ${bounds.last}` : 'No dated observations'));
  quality(); reset();
  for (const id of ['a-from', 'a-to', 'b-from', 'b-to', 'reps', 'metric']) byId(id).addEventListener('change', render);
  byId('source').addEventListener('change', () => { automaticSource = false; render(); });
  byId('exercise').addEventListener('change', () => { setRepOptions(null); render(); });
  byId('reset').addEventListener('click', reset);
})();
