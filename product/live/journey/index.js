import {prepare, ending, compare} from './compare.js';

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const options = {
  steps: ['Overall recorded steps', 'steps/day'],
  sessions: ['Recorded training', 'sessions/week'],
  sleep: ['Sleep duration', 'minutes'],
  spread: ['Sleep duration variability', 'minutes'],
  weekend: ['Weekend minus weekday steps', 'steps/day'],
  heart: ['Resting heart rate', 'bpm']
};
const fmt = (value, id) => value == null ? 'Unknown' : new Intl.NumberFormat(undefined, {
  maximumFractionDigits: id === 'sessions' ? 1 : 0
}).format(value);
const difference = (value, id) => value == null ? 'Unknown' : `${value > 0 ? '+' : value < 0 ? '−' : ''}${fmt(Math.abs(value), id)}`;
const weight = value => new Intl.NumberFormat(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1}).format(value);
const dayNumber = date => Date.parse(`${date}T00:00:00Z`) / 86400000;
const tableCell = (row, tag, text) => { const node = el(tag, text); if (tag === 'th') node.scope = 'row'; row.append(node); };

export function mount(host, ctx) {
  const data = prepare(ctx.history || {}, ctx.today());
  const root = el('div', null, 'journey-content');
  const header = el('header', null, 'journey-heading');
  header.append(el('p', 'YOUR RECORD', 'journey-kicker'), el('h1', 'Journey'),
    el('p', 'Compare recorded periods and explore what changed.', 'journey-intro'));
  root.append(header);
  if (!data.first || !data.last) {
    const empty = el('section', null, 'journey-empty');
    empty.append(el('h2', 'No dated history available'), el('p', 'Add supported Apple Health or Strong history to compare periods. Missing measurements remain unknown.'));
    if (data.unsupported) empty.append(el('p', `${data.unsupported} weight records with unsupported units omitted.`));
    if (data.future) empty.append(el('p', `${data.future} future records omitted.`));
    root.append(empty); host.replaceChildren(root);
    return () => host.replaceChildren();
  }
  const info = el('p', `Available history ${data.first} to ${data.last}. Today is ${data.today}.`, 'journey-muted');
  root.append(info);
  const controls = el('section', null, 'journey-controls');
  controls.setAttribute('aria-label', 'Choose comparison periods');
  controls.append(el('h2', 'Choose two periods'), el('p', 'Dates include the start and end day. Select a milestone to set a 28-day period ending on that date.', 'journey-muted'));
  const grid = el('div', null, 'journey-periods');
  const fields = {};
  const addOption = (select, value, text) => { const option = el('option', text); option.value = value; select.append(option); };
  const labelControl = (parent, label, control) => { const wrap = el('label'); wrap.append(el('span', label), control); parent.append(wrap); };
  for (const [key, name] of [['a', 'Period A'], ['b', 'Period B']]) {
    const set = el('fieldset'); set.append(el('legend', name));
    const dateFields = el('div', null, 'journey-dates');
    const from = el('input'); from.type = 'date'; from.max = data.today;
    const to = el('input'); to.type = 'date'; to.max = data.today;
    labelControl(dateFields, 'From', from); labelControl(dateFields, 'Through', to); set.append(dateFields);
    const milestone = el('select'); addOption(milestone, '', 'Choose a weight milestone');
    for (let i = 0; i < data.milestones.length; i++) {
      const item = data.milestones[i];
      addOption(milestone, String(i), `${item.label} · ${item.date}`);
    }
    milestone.disabled = data.milestones.length === 0;
    labelControl(set, 'Explore around a measurement', milestone);
    grid.append(set); fields[key] = {from, to, milestone};
    for (const input of [from, to]) input.addEventListener('input', () => { milestone.value = ''; render(); });
    milestone.addEventListener('change', () => {
      if (milestone.value === '') return;
      const range = ending(data.milestones[Number(milestone.value)].date);
      from.value = range.from; to.value = range.to; render();
    });
  }
  const actions = el('div', null, 'journey-actions');
  const source = el('select');
  if (!data.sources.length) { addOption(source, '', 'No step source available'); source.disabled = true; }
  else for (const name of data.sources) addOption(source, name, name);
  labelControl(actions, 'Step source for both periods', source);
  const reset = el('button', 'Reset periods'); reset.type = 'button'; actions.append(reset);
  controls.append(grid, actions); root.append(controls);
  const status = el('p', '', 'journey-error'); status.setAttribute('role', 'alert'); root.append(status);
  const results = el('div', null, 'journey-results'); results.setAttribute('aria-live', 'polite'); root.append(results);
  const chart = el('section', null, 'journey-section');
  chart.append(el('h2', 'Recorded weight'), el('p', 'Each dot is a measurement. The horizontal spacing shows time between readings. A weight does not describe body composition.', 'journey-muted'));
  const chartBody = el('div', null, 'journey-chart-body'); chart.append(chartBody); root.append(chart);
  const notes = el('details', null, 'journey-notes');
  notes.append(el('summary', 'How this comparison works'), el('p', 'Daily measures use the median of recorded days. Sleep variability is the median absolute difference from the median duration. Weekend difference is weekend minus weekday median steps. Steps include training and reflect only the chosen source. Conflicting records for a day are omitted.'), el('p', 'Sessions per week divide recorded sessions by all calendar days in each period and multiply by seven. A missing log does not establish that no training took place. Ranking needs two non-overlapping periods of at least 14 days. Daily measures need records on at least half the days in each period. Training needs three recorded days in each period. Weekend differences also need three weekend days and five weekdays in each period.'), el('p', 'A ranked difference must reach 500 steps, 15 minutes of sleep duration or variability, 3 bpm or 0.5 sessions per week. Eligible measures are ordered by the lower of the two periods’ recorded-day coverage, then by display order. These thresholds are display choices, not clinical limits. Differences can reflect recording habits and do not establish cause.'));
  root.append(notes); host.replaceChildren(root);

  function selection() { return {a: {from: fields.a.from.value, to: fields.a.to.value}, b: {from: fields.b.from.value, to: fields.b.to.value}, source: source.value}; }
  function resetView() {
    for (const key of ['a', 'b']) { fields[key].from.value = data.defaults[key].from; fields[key].to.value = data.defaults[key].to; fields[key].milestone.value = ''; }
    source.value = data.defaults.source || ''; render();
  }
  function sampleText(sample, period, id) {
    const text = `${fmt(sample.value, id)} ${sample.value == null ? '' : options[id][1]} · ${sample.n} of ${period.days} days recorded`;
    const breakdown = id === 'sessions' && sample.sessions ? ` · ${sample.sessions} logged` : id === 'weekend' ? ` · ${sample.weekend} weekend days and ${sample.weekday} weekdays` : '';
    return `${text}${breakdown}${sample.last ? ` · last ${sample.last}` : ''}`;
  }
  function renderResults(result) {
    const summary = el('section', null, 'journey-section'); summary.append(el('h2', 'What changed'));
    summary.append(el('p', `A · ${result.a.from} to ${result.a.to} (${result.a.days} days)    B · ${result.b.from} to ${result.b.to} (${result.b.days} days)`, 'journey-muted'));
    if (result.overlap) summary.append(el('p', 'These periods overlap, so ranked differences are unavailable.', 'journey-warning'));
    if (result.ranked.length) {
      const list = el('ol', null, 'journey-ranked');
      for (const row of result.ranked) {
        const item = el('li');
        item.append(el('strong', `${options[row.id][0]} · ${difference(row.delta, row.id)} ${options[row.id][1]}`),
          el('p', `A ${sampleText(row.a, result.a, row.id)}. B ${sampleText(row.b, result.b, row.id)}.`)); list.append(item);
      }
      summary.append(list);
    } else if (result.rows.some(row => row.reason === 'Difference is below the display threshold.')) {
      summary.append(el('p', 'Some measures have enough coverage, but their differences are below the display thresholds. Other measures may still have too little evidence. See their limits below.'));
    } else summary.append(el('p', 'There is not enough comparable evidence for a ranked difference at these settings. The recorded values and their limits are below.'));
    const experiments = {
      steps: 'Try a short walk after one familiar meal this week. Compare that day with a similar day using the same step source.',
      sessions: 'For the next week, record training sessions when they happen.',
      sleep: 'For the next week, record sleep duration when available.',
      spread: 'For the next week, record sleep duration and notice its range.',
      weekend: 'Try the same short outing on a weekday and a weekend day. Compare the two totals from the same device.',
      heart: 'For the next week, record resting heart rate with the same source when available.'
    };
    summary.append(el('p', `One next step · ${experiments[result.ranked[0]?.id] || 'Choose one routine and record it for the next week on days that work for you.'}`, 'journey-next'),
      el('p', 'These observations describe the records available. They do not establish why a change occurred.', 'journey-muted'));
    const detail = el('details', null, 'journey-details'); detail.append(el('summary', 'View all comparison measures'));
    const wrap = el('div', null, 'journey-table-wrap'); wrap.tabIndex = 0;
    const table = el('table'); const caption = el('caption', 'Recorded measures in the selected periods'); table.append(caption);
    const head = el('thead'); const hr = el('tr'); for (const label of ['Measure', 'Period A', 'Period B', 'B − A', 'Comparison limits']) { const th = el('th', label); th.scope = 'col'; hr.append(th); } head.append(hr); table.append(head);
    const body = el('tbody');
    for (const row of result.rows) {
      const tr = el('tr'); tableCell(tr, 'th', options[row.id][0]);
      tableCell(tr, 'td', sampleText(row.a, result.a, row.id)); tableCell(tr, 'td', sampleText(row.b, result.b, row.id));
      tableCell(tr, 'td', row.delta == null ? 'Unknown' : `${difference(row.delta, row.id)} ${options[row.id][1]}`);
      const limit = row.reason || 'Meets comparison limits';
      const namedSource = row.id === 'heart' ? result.heartSource : ['steps', 'weekend'].includes(row.id) ? source.value : null;
      tableCell(tr, 'td', ['heart', 'steps', 'weekend'].includes(row.id) ? `${limit} Source ${namedSource || 'unavailable'}.` : limit);
      body.append(tr);
    }
    table.append(body); wrap.append(table); detail.append(wrap); summary.append(detail);
    results.append(summary);
  }
  const weightDetails = el('details', null, 'journey-details');
  weightDetails.append(el('summary', 'View all weight readings'));
  const weightBox = el('div', null, 'journey-table-wrap'); weightBox.tabIndex = 0;
  const weightTable = el('table'); weightTable.append(el('caption', 'Recorded weight readings and gaps'));
  const weightHead = el('thead'); const weightHeadRow = el('tr');
  for (const title of ['Date', 'Weight', 'Days since previous reading']) { const th = el('th', title); th.scope = 'col'; weightHeadRow.append(th); }
  weightHead.append(weightHeadRow); weightTable.append(weightHead);
  const weightBody = el('tbody'); let previousWeight = null;
  for (const point of data.weights) {
    const tr = el('tr'); tableCell(tr, 'th', point.date); tableCell(tr, 'td', `${weight(point.kg)} kg`);
    tableCell(tr, 'td', previousWeight == null ? 'First reading' : String(dayNumber(point.date) - dayNumber(previousWeight)));
    weightBody.append(tr); previousWeight = point.date;
  }
  weightTable.append(weightBody); weightBox.append(weightTable); weightDetails.append(weightBox);
  function drawWeight(result) {
    chartBody.replaceChildren();
    const quality = [];
    if (data.unsupported) quality.push(`${data.unsupported} weight record${data.unsupported === 1 ? '' : 's'} with unsupported units omitted`);
    if (data.future) quality.push(`${data.future} future record${data.future === 1 ? '' : 's'} omitted`);
    if (quality.length) chartBody.append(el('p', quality.join('. ') + '.', 'journey-muted'));
    if (!data.weights.length) { chartBody.append(el('p', 'No supported weight observations are available.')); return; }
    const last = data.weights[data.weights.length - 1];
    chartBody.append(el('p', `Latest recorded weight ${last.date}. Today is ${data.today}.`, 'journey-muted'));
    if (result && !result.error) {
      const cards = el('div', null, 'journey-weight-periods');
      for (const [name, period] of [['A', result.a], ['B', result.b]]) {
        const points = period.weights; const card = el('p');
        card.append(el('strong', `Period ${name}`));
        card.append(document.createTextNode(points.length === 1 ? ` · One reading on ${points[0].date}, ${weight(points[0].kg)} kg.` : points.length ? ` · ${points.length} readings. First ${points[0].date}, ${weight(points[0].kg)} kg. Last ${points.at(-1).date}, ${weight(points.at(-1).kg)} kg.` : ' · No weight readings.'));
        cards.append(card);
      }
      chartBody.append(cards);
    }
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg'); svg.setAttribute('viewBox', '0 0 720 230'); svg.setAttribute('aria-hidden', 'true');
    const first = dayNumber(data.weights[0].date), lastDay = dayNumber(last.date), daySpan = Math.max(1, lastDay - first);
    const {low, high} = data.weights.reduce((bounds, point) => ({low: Math.min(bounds.low, point.kg), high: Math.max(bounds.high, point.kg)}), {low: Infinity, high: -Infinity});
    const scale = high === low ? 1 : high - low;
    const svgNode = (tag, attrs) => { const n = document.createElementNS(svgNS, tag); for (const [key, value] of Object.entries(attrs)) n.setAttribute(key, String(value)); svg.append(n); return n; };
    const x = date => 100 + (dayNumber(date) - first) / daySpan * 580;
    if (result && !result.error) for (const [name, period] of [['a', result.a], ['b', result.b]]) {
      const start = Math.max(first, dayNumber(period.from)), end = Math.min(lastDay, dayNumber(period.to));
      if (start <= end) svgNode('rect', {x: 100 + (start - first) / daySpan * 580, y: 20, width: Math.max(2, (end - start) / daySpan * 580), height: 160, class: `journey-band-${name}`});
    }
    svgNode('line', {x1: 100, x2: 680, y1: 180, y2: 180, class: 'journey-axis'});
    for (const point of data.weights) svgNode('circle', {cx: x(point.date), cy: 165 - (point.kg - low) / scale * 130, r: 4, class: 'journey-dot'});
    const labels = [[100, 205, data.weights[0].date, 'start'], ...(first === lastDay ? [] : [[680, 205, last.date, 'end']]), ...(low === high ? [[95, 169, `${weight(low)} kg`, 'end']] : [[95, 39, `${weight(high)} kg`, 'end'], [95, 169, `${weight(low)} kg`, 'end']])];
    for (const [xx, yy, content, anchor] of labels) {
      const label = svgNode('text', {x: xx, y: yy, 'text-anchor': anchor}); label.textContent = content;
    }
    const scroll = el('div', null, 'journey-chart'); scroll.tabIndex = 0; scroll.setAttribute('aria-label', 'Scrollable weight chart. The table below contains all readings.'); scroll.append(svg); chartBody.append(scroll);
    chartBody.append(el('p', 'Period A is shaded lavender. Period B is shaded blue. Dots show readings, and empty space shows gaps.', 'journey-muted'));
    chartBody.append(weightDetails);
  }
  function render() {
    const result = compare(data, selection()); results.replaceChildren();
    status.textContent = result.error || '';
    if (!result.error) renderResults(result);
    drawWeight(result);
  }
  source.addEventListener('change', render); reset.addEventListener('click', resetView); resetView();
  return () => host.replaceChildren();
}
