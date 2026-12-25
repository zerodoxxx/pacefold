import {prepare, ending, compare, bestSource} from './compare.js';
import {formatDay, formatRange} from '../ui.js';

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
const kg = new Intl.NumberFormat(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1});
const weight = value => kg.format(value);
const dayNumber = date => Date.parse(`${date}T00:00:00Z`) / 86400000;
const measure = (value, id) => {
  if (value == null) return 'No data';
  if (id !== 'sleep' && id !== 'spread') return `${fmt(value, id)} ${options[id][1]}`;
  const hours = Math.floor(value / 60), minutes = value % 60;
  return hours ? `${hours}h${minutes ? ' ' + minutes + 'm' : ''}` : `${minutes} min`;
};
const tableCell = (row, tag, text) => { const node = el(tag, text); if (tag === 'th') node.scope = 'row'; row.append(node); };

export function mount(host, ctx) {
  const data = prepare(ctx.history || {}, ctx.today());
  const now = new Date(`${data.today}T12:00:00`);
  const readableDate = date => formatDay(date, {now});
  const root = el('div', null, 'journey-content');
  const header = el('header', null, 'pf-page-header');
  header.append(el('h1', 'Journey'));
  root.append(header);
  if (!data.first || !data.last) {
    const empty = el('section', null, 'journey-empty');
    const invite = el('div', null, 'pf-empty');
    const importButton = el('button', 'Add your history', 'pf-btn pf-btn--primary'); importButton.type = 'button'; importButton.dataset.openHistory = '';
    invite.append(el('p', 'Add supported Apple Health or Strong history to compare periods. Missing measurements remain unknown.'), importButton);
    empty.append(el('h2', 'No dated history available'), invite);
    if (data.unsupported) empty.append(el('p', `${data.unsupported} weight records with unsupported units omitted.`));
    if (data.future) empty.append(el('p', `${data.future} future records omitted.`));
    root.append(empty); host.replaceChildren(root);
    return () => host.replaceChildren();
  }
  header.append(el('p', `Records from ${readableDate(data.first)} to ${readableDate(data.last)}. Today is ${readableDate(data.today)}.`));
  const controls = el('section', null, 'journey-controls');
  controls.setAttribute('aria-label', 'Choose comparison periods');
  const shortcuts = el('div', null, 'journey-shortcuts');
  const recent = el('button', 'Recent periods'); recent.type = 'button';
  const beginning = el('button', 'Beginning vs latest'); beginning.type = 'button';
  const enoughHistory = dayNumber(data.last) - dayNumber(data.first) >= 55;
  const beginningPeriods = enoughHistory
    ? {a:{from:data.first, to:new Date((dayNumber(data.first) + 27) * 86400000).toISOString().slice(0, 10)}, b:ending(data.last)}
    : null;
  const samePeriod = (x, y) => !!x && !!y && x.from === y.from && x.to === y.to;
  const matchesPreset = (current, preset) => !!preset && samePeriod(current.a, preset.a) && samePeriod(current.b, preset.b);
  beginning.disabled = !enoughHistory;
  recent.setAttribute('aria-pressed', 'false');
  beginning.setAttribute('aria-pressed', 'false');
  const reason = el('p', enoughHistory ? '' : 'Beginning vs latest needs at least 56 days of history.', 'journey-muted');
  const earlier = el('select'); earlier.setAttribute('aria-label', 'Earlier weight milestone');
  const latestWeight = data.weights.at(-1)?.date;
  const earlierMilestones = data.milestones.filter(item => item.date < latestWeight);
  for (const [index, item] of earlierMilestones.entries()) {
    const option = el('option', `${item.label} (${readableDate(item.date)})`); option.value = String(index); earlier.append(option);
  }
  if (earlierMilestones.length) earlier.value = '0';
  earlier.disabled = !earlierMilestones.length;
  const weightCompare = el('button', 'Compare with latest weight', 'pf-btn pf-btn--secondary'); weightCompare.type = 'button'; weightCompare.disabled = !earlierMilestones.length;
  const weightReason = el('p', earlierMilestones.length ? `28 days ending at each weight, latest on ${readableDate(latestWeight)}.` : 'Two weight milestones on different dates are needed.', 'journey-muted');
  const weightShortcut = el('div', null, 'journey-weight-shortcut');
  const milestoneLabel = el('label', null, 'pf-field'); milestoneLabel.append(el('span', 'Earlier weight milestone', 'pf-field__label'), earlier);
  weightShortcut.append(milestoneLabel, weightCompare);
  const endpoints = el('div', null, 'journey-endpoints');
  const presetGroup = el('div', null, 'journey-preset-group pf-segmented');
  presetGroup.setAttribute('role', 'group');
  presetGroup.setAttribute('aria-label', 'Comparison period presets');
  presetGroup.append(recent, beginning);
  endpoints.append(presetGroup, reason);
  const milestones = el('div');
  milestones.append(weightShortcut, weightReason);
  shortcuts.append(endpoints); controls.append(shortcuts);
  const grid = el('div', null, 'journey-periods');
  const fields = {};
  const addOption = (select, value, text) => { const option = el('option', text); option.value = value; select.append(option); };
  const labelControl = (parent, label, control) => { const wrap = el('label', null, 'pf-field'); wrap.append(el('span', label, 'pf-field__label'), control); parent.append(wrap); };
  for (const [key, name] of [['a', 'Period A'], ['b', 'Period B']]) {
    const set = el('fieldset'); set.append(el('legend', name));
    const dateFields = el('div', null, 'journey-dates');
    const from = el('input'); from.type = 'date'; from.max = data.today;
    const to = el('input'); to.type = 'date'; to.max = data.today;
    labelControl(dateFields, 'From', from); labelControl(dateFields, 'Through', to); set.append(dateFields);
    const milestone = el('select'); addOption(milestone, '', 'Choose a weight milestone');
    for (let i = 0; i < data.milestones.length; i++) {
      const item = data.milestones[i];
      addOption(milestone, String(i), `${item.label} (${readableDate(item.date)})`);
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
  if (data.sources.length > 1) labelControl(actions, 'Step source for both periods', source);
  const reset = el('button', 'Reset periods', 'pf-btn pf-btn--quiet'); reset.type = 'button'; actions.append(reset);
  const custom = el('details', null, 'pf-disclosure journey-custom');
  custom.append(el('summary', 'Adjust dates, milestones and source'), milestones, grid, actions);
  controls.append(custom); root.append(controls);
  const status = el('p', '', 'journey-error'); status.setAttribute('role', 'alert'); root.append(status);
  const results = el('div', null, 'journey-results'); root.append(results);
  const chart = el('section', null, 'journey-weight');
  const chartBody = el('div', null, 'journey-chart-body');
  chart.append(el('h2', 'Recorded weight'), chartBody);
  let activeIndex = data.weights.length - 1;
  const notes = el('details', null, 'pf-explain journey-notes');
  const notesBody = el('div', null, 'pf-explain__body');
  notes.append(el('summary', 'How this comparison works'), notesBody);
  notesBody.append(el('p', 'Daily measures use the median of recorded days. Sleep variability is the median absolute difference from the median duration. Weekend difference is weekend minus weekday median steps. Steps include training and reflect only the chosen source. Conflicting records for a day are omitted.'), el('p', 'Sessions per week divide recorded sessions by all calendar days in each period and multiply by seven. A missing log does not establish that no training took place. Ranking needs two non-overlapping periods of at least 14 days. Daily measures need records on at least half the days in each period. Training needs three recorded days in each period. Weekend differences also need three weekend days and five weekdays in each period.'), el('p', 'A ranked difference must reach 500 steps, 15 minutes of sleep duration or variability, 3 bpm or 0.5 sessions per week. Eligible measures are ordered by the lower of the two periods’ recorded-day coverage, then by display order. These thresholds are display choices, not clinical limits. Differences can reflect recording habits and do not establish cause.'));
  root.append(notes); host.replaceChildren(root);

  function selection() { return {a: {from: fields.a.from.value, to: fields.a.to.value}, b: {from: fields.b.from.value, to: fields.b.to.value}, source: source.value}; }
  let automaticSource = true;
  function resetView() {
    for (const key of ['a', 'b']) { fields[key].from.value = data.defaults[key].from; fields[key].to.value = data.defaults[key].to; fields[key].milestone.value = ''; }
    activeIndex = data.weights.length - 1;
    if (earlierMilestones.length) earlier.value = '0';
    automaticSource = true; source.value = data.defaults.source || ''; render();
  }
  function applyPeriods(a, b) {
    for (const [key, period] of [['a', a], ['b', b]]) {
      fields[key].from.value = period.from; fields[key].to.value = period.to; fields[key].milestone.value = '';
    }
    render();
  }
  beginning.addEventListener('click', () => {
    if (!beginningPeriods) return;
    applyPeriods(beginningPeriods.a, beginningPeriods.b);
  });
  recent.addEventListener('click', resetView);
  weightCompare.addEventListener('click', () => {
    const selected = earlierMilestones[Number(earlier.value)];
    if (selected && latestWeight) applyPeriods(ending(selected.date), ending(latestWeight));
  });
  function sampleText(sample, period, id) {
    const text = `${measure(sample.value, id)}. ${sample.n} of ${period.days} days recorded.`;
    const breakdown = id === 'sessions' && sample.sessions ? ` ${sample.sessions} logged.` : id === 'weekend' ? ` ${sample.weekend} weekend days and ${sample.weekday} weekdays.` : '';
    return `${text}${breakdown}${sample.last ? ` Last ${readableDate(sample.last)}.` : ''}`;
  }
  let moreChangesOpen = false;
  function renderResults(result) {
    const periods = el('div', null, 'journey-range');
    for (const [label, period] of [['A', result.a], ['B', result.b]]) {
      const range = el('p');
      range.append(el('b', label), el('span', formatRange(period.from, period.to, {now})),
        el('small', `${period.days} ${period.days === 1 ? 'day' : 'days'}`));
      periods.append(range);
    }
    results.append(periods);
    const summary = el('section', null, 'journey-section');
    summary.setAttribute('aria-live', 'polite');
    summary.append(el('h2', 'What changed?'));
    if (result.overlap) summary.append(el('p', 'These periods overlap, so ranked differences are unavailable.', 'journey-warning'));
    if (result.ranked.length) {
      const list = el('ol', null, 'journey-ranked');
      const more = el('details', null, 'pf-disclosure journey-more-changes');
      more.open = moreChangesOpen;
      more.addEventListener('toggle', () => { moreChangesOpen = more.open; });
      const otherList = el('ol', null, 'journey-ranked journey-ranked-secondary');
      for (const [index, row] of result.ranked.entries()) {
        const item = el('li');
        const direction = row.delta > 0 ? 'higher' : 'lower';
        item.append(el('span', options[row.id][0]), el('strong', `${measure(Math.abs(row.delta), row.id)} ${direction} in B`));
        for (const [label, sample, period] of [['A', row.a, result.a], ['B', row.b, result.b]]) {
          const line = el('p');
          line.append(el('b', label), el('span', measure(sample.value, row.id)), el('small', `${sample.n} of ${period.days} days`));
          item.append(line);
        }
        if (row.id === 'heart') item.append(el('small', `Source: ${result.heartSource}`));
        (index ? otherList : list).append(item);
      }
      summary.append(list);
      if (result.ranked.length > 1) {
        more.append(el('summary', 'More recorded changes'), otherList);
        summary.append(more);
      }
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
    summary.append(el('p', `Step source: ${source.value || 'Unavailable'}. Differences describe the records and cannot explain a cause.`, 'journey-muted'));
    const next = el('div', null, 'journey-next');
    next.append(el('p', experiments[result.ranked[0]?.id] || 'Choose one routine and record it for the next week on days that work for you.'));
    const explore = el('button', 'Explore patterns in Insights', 'pf-btn pf-btn--secondary'); explore.type = 'button';
    explore.addEventListener('click', () => ctx.go('insights')); next.append(explore);
    const detail = el('details', null, 'pf-disclosure journey-details'); detail.append(el('summary', 'View all comparison measures'));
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
    table.append(body); wrap.append(table); detail.append(wrap);
    results.append(summary, chart, next, detail);
  }
  const weightDetails = el('details', null, 'pf-disclosure journey-details');
  weightDetails.append(el('summary', 'View all weight readings'));
  const weightBox = el('div', null, 'journey-table-wrap'); weightBox.tabIndex = 0;
  const weightTable = el('table'); weightTable.append(el('caption', 'Recorded weight readings and gaps'));
  const weightHead = el('thead'); const weightHeadRow = el('tr');
  for (const title of ['Date', 'Weight', 'Days since previous reading']) { const th = el('th', title); th.scope = 'col'; weightHeadRow.append(th); }
  weightHead.append(weightHeadRow); weightTable.append(weightHead);
  const weightBody = el('tbody'); let previousWeight = null;
  for (const point of data.weights) {
    const tr = el('tr'); tableCell(tr, 'th', readableDate(point.date)); tableCell(tr, 'td', `${weight(point.kg)} kg`);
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
    const last = data.weights.at(-1);
    const inspector = el('div', null, 'journey-inspector');
    const value = el('strong', null, 'journey-active-weight'), date = el('time'), gap = el('p', null, 'journey-muted');
    const readout = el('div'); readout.setAttribute('aria-live', 'polite'); readout.append(value, date, gap);
    const prev = el('button', 'Previous reading', 'pf-btn pf-btn--secondary pf-btn--sm'), next = el('button', 'Next reading', 'pf-btn pf-btn--secondary pf-btn--sm');
    prev.type = next.type = 'button';
    inspector.append(readout, prev, next);
    chartBody.append(inspector);
    const plot = el('div', null, 'journey-chart');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    const svgNode = (tag, attrs) => {
      const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [key, v] of Object.entries(attrs)) n.setAttribute(key, String(v));
      svg.append(n); return n;
    };
    const selected = result && !result.error ? [result.a, result.b] : [];
    const first = Math.min(dayNumber(data.weights[0].date), ...selected.map(p => dayNumber(p.from)));
    const end = Math.max(dayNumber(last.date), ...selected.map(p => dayNumber(p.to)));
    const span = end - first + 1;
    const x = (date, offset = .5) => `${(dayNumber(date) - first + offset) * 100 / span}%`;
    const {low, high} = data.weights.reduce((bounds, point) => ({
      low: Math.min(bounds.low, point.kg), high: Math.max(bounds.high, point.kg)
    }), {low: Infinity, high: -Infinity});
    selected.forEach((period, i) => {
      const band = {x:x(period.from, 0), width:`${period.days * 100 / span}%`, class:`journey-band-${i ? 'b' : 'a'}`};
      svgNode('rect', {...band, y:0, height:'100%'});
      svgNode('rect', {...band, y:i ? '97%' : 0, height:'3%', class:band.class + ' journey-band-edge'});
    });
    for (const y of low === high ? [50] : [10, 90]) {
      svgNode('line', {x1:0, x2:'100%', y1:y + '%', y2:y + '%', class:'journey-axis'});
    }
    const guide = svgNode('line', {y1:0, y2:'100%', class:'journey-guide'});
    const dots = data.weights.map((point, i) => {
      const cy = high === low ? 50 : 90 - (point.kg - low) / (high - low) * 80;
      const dot = svgNode('circle', {cx:x(point.date), cy:cy + '%', r:4, class:'journey-dot'});
      dot.addEventListener('click', () => inspect(i));
      return dot;
    });
    const axis = el('div', null, 'journey-axis-values');
    axis.append(el('span', weight(high) + ' kg'));
    if (high !== low) axis.append(el('span', weight(low) + ' kg'));
    const dates = el('div', null, 'journey-axis-dates');
    for (const day of new Set([first, end])) dates.append(el('span', readableDate(new Date(day * 86400000).toISOString().slice(0, 10))));
    plot.append(axis, svg, dates);
    chartBody.append(plot);
    function inspect(i) {
      if (i < 0 || i >= dots.length) return;
      dots[activeIndex].setAttribute('r', '4');
      dots[activeIndex].setAttribute('class', 'journey-dot');
      activeIndex = i;
      const point = data.weights[i];
      const days = i ? dayNumber(point.date) - dayNumber(data.weights[i - 1].date) : null;
      date.textContent = readableDate(point.date);
      date.setAttribute('datetime', point.date);
      value.textContent = weight(point.kg) + ' kg';
      gap.textContent = days === null ? 'First reading' : days === 0 ? 'Same day as the previous reading' :
        `${days} ${days === 1 ? 'day' : 'days'} since the previous reading`;
      dots[i].setAttribute('class', 'journey-dot journey-current');
      dots[i].setAttribute('r', '7');
      guide.setAttribute('x1', x(point.date)); guide.setAttribute('x2', x(point.date));
      const focused = document.activeElement;
      prev.disabled = i === 0; next.disabled = i === dots.length - 1;
      if (focused === prev && prev.disabled) next.focus({preventScroll:true});
      if (focused === next && next.disabled) prev.focus({preventScroll:true});
    }
    prev.addEventListener('click', () => inspect(activeIndex - 1));
    next.addEventListener('click', () => inspect(activeIndex + 1));
    inspector.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      inspect(activeIndex + (event.key === 'ArrowRight' ? 1 : -1));
    });
    inspect(activeIndex);
    chartBody.append(el('p', `Latest reading ${readableDate(last.date)}. Dots are measurements. Blank stretches are gaps.`, 'journey-muted'));
    if (result && !result.error) {
      const cards = el('div', null, 'journey-weight-periods');
      for (const [name, period] of [['A', result.a], ['B', result.b]]) {
        const points = period.weights; const card = el('p');
        card.append(el('strong', `Period ${name}`));
        card.append(document.createTextNode(points.length === 1 ? `One reading on ${readableDate(points[0].date)}, ${weight(points[0].kg)} kg.` : points.length ? `${points.length} readings. First ${readableDate(points[0].date)}, ${weight(points[0].kg)} kg. Last ${readableDate(points.at(-1).date)}, ${weight(points.at(-1).kg)} kg.` : 'No weight readings.'));
        cards.append(card);
      }
      chartBody.append(cards);
    }
    chartBody.append(el('p', 'Weight alone cannot describe body composition.', 'journey-muted'));
    chartBody.append(weightDetails);
  }
  function render() {
    const current = selection();
    const isRecent = matchesPreset(current, data.defaults);
    const isBeginning = matchesPreset(current, beginningPeriods);
    recent.setAttribute('aria-pressed', String(isRecent));
    beginning.setAttribute('aria-pressed', String(isBeginning));
    if (automaticSource) source.value = bestSource(data, current.a, current.b);
    const result = compare(data, selection()); results.replaceChildren();
    if (!enoughHistory) reason.textContent = 'Beginning vs latest needs at least 56 days of history.';
    else if (isRecent && isBeginning) reason.textContent = 'Compares the first and last 28 calendar days (same as recent periods).';
    else if (isBeginning) reason.textContent = 'Compares the first and last 28 calendar days.';
    else if (isRecent) reason.textContent = 'Compares the two most recent 28 calendar days.';
    else if (result.error) reason.textContent = 'Adjust the dates below to compare two valid periods.';
    else reason.textContent = 'Comparing custom dates.';
    status.textContent = result.error || '';
    if (!result.error) renderResults(result);
    else results.append(chart);
    drawWeight(result);
  }
  source.addEventListener('change', () => { automaticSource = false; render(); }); reset.addEventListener('click', resetView); resetView();
  return () => host.replaceChildren();
}
