import {METRICS, prepare, analyze, shift} from './analysis.js';
export {summarize} from './analysis.js';

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const attr = (node, name) => { node.dataset.trends = name; return node; };
const number = value => new Intl.NumberFormat(undefined, value !== 0 && Math.abs(value) < 0.01
  ? {maximumSignificantDigits: 2} : {maximumFractionDigits: 2}).format(value);
const valueText = (value, unit) => value == null ? 'No data' : `${number(value)} ${unit}`;

export function mount(host, ctx) {
  const history = ctx?.history || {};
  const series = prepare(history);
  host.replaceChildren();
  const wrap = element('div', null, 'trends-content');
  const heading = element('div', null, 'trends-heading');
  const title = element('div');
  title.append(element('p', 'YOUR RECORD', 'trends-kicker'), element('h1', 'Trends'), element('p', 'Explore changes in your recorded measurements.', 'trends-intro'));
  heading.append(title);
  wrap.append(heading);
  if (!series.length) {
    const empty = element('section', null, 'trends-empty');
    empty.append(element('h2', 'No measurements available'), element('p', 'This history has no supported resting heart rate, heart rate variability, respiratory rate or VO₂ max observations. Import a supported Apple Health export to explore them.'));
    wrap.append(empty);
    host.append(wrap);
    return () => host.replaceChildren();
  }

  const controls = element('section', null, 'trends-controls');
  controls.setAttribute('aria-label', 'Explore measurements');
  const fields = element('div', null, 'trends-fields');
  function field(labelText, control) {
    const label = element('label');
    label.append(element('span', labelText), control);
    fields.append(label);
    return control;
  }
  const metric = field('Measurement', attr(element('select'), 'metric'));
  const source = field('Source', attr(element('select'), 'source'));
  const period = field('Days per period', attr(element('select'), 'period'));
  const end = field('End date', attr(element('input'), 'end'));
  end.type = 'date';
  const addOption = (select, value, text) => {
    const option = element('option', text);
    option.value = String(value);
    select.append(option);
  };
  for (const key of Object.keys(METRICS)) if (series.some(s => s.metric === key)) addOption(metric, key, METRICS[key].label);
  for (const n of [7, 14, 28, 90]) addOption(period, n, `${n} days`);
  const actions = element('div', null, 'trends-actions');
  const button = (name, label) => { const b = attr(element('button', label), name); b.type = 'button'; actions.append(b); return b; };
  const earlier = button('earlier', '← Earlier');
  const later = button('later', 'Later →');
  const latest = button('latest', 'Latest');
  const reset = button('reset', 'Reset');
  controls.append(fields, actions);
  const error = element('p', null, 'trends-error');
  error.setAttribute('role', 'alert');
  const comparison = attr(element('div', null, 'trends-comparison'), 'comparison');
  comparison.setAttribute('aria-live', 'polite');
  const chartSection = element('section', null, 'trends-section');
  const chartHead = element('div', null, 'trends-section-head');
  const chartTitle = element('h2', 'Daily observations');
  chartHead.append(chartTitle, element('p', 'Gaps show days without a recorded measurement.'));
  const chart = attr(element('div', null, 'trends-chart'), 'chart');
  chart.tabIndex = 0;
  chart.setAttribute('aria-label', 'Scrollable daily observations chart');
  const detail = element('details', null, 'trends-details');
  detail.append(element('summary', 'View daily values'));
  const tableContainer = attr(element('div', null, 'trends-table-wrap'), 'table');
  tableContainer.tabIndex = 0;
  detail.append(tableContainer);
  chartSection.append(chartHead, chart, detail);
  const relationSection = element('section', null, 'trends-section');
  relationSection.append(element('h2', 'Explore alongside your history'), element('p', 'These observations do not establish a cause. Recording habits and other factors can affect comparisons.', 'trends-muted'));
  const relations = element('div', null, 'trends-relations');
  const sleep = attr(element('article'), 'sleep');
  const training = attr(element('article'), 'training');
  relations.append(sleep, training);
  relationSection.append(relations);
  const note = element('p', 'Each period compares the median of daily values from one source. Each daily value is a median. Identical records are counted once. Sources can overlap, and missing days are unknown.', 'trends-footnote');
  wrap.append(controls, error, comparison, chartSection, relationSection, note);
  host.append(wrap);

  function selectedSeries() { return series.find(s => s.metric === metric.value && s.source === source.value); }
  function setSources() {
    source.replaceChildren();
    for (const s of series.filter(item => item.metric === metric.value)) addOption(source, s.source, s.source);
    end.value = selectedSeries()?.last || '';
  }
  function resetView() {
    metric.value = series[0].metric;
    setSources();
    period.value = '7';
    detail.open = false;
    render();
  }
  function periodBlock(titleText, item, unit, className) {
    const block = element('article', null, `trends-period ${className}`);
    block.append(element('p', titleText, 'trends-period-label'), element('p', `${item.from} – ${item.to}`, 'trends-date'), element('p', valueText(item.median, unit), 'trends-reading'), element('p', `${item.count} of ${period.value} days recorded`, 'trends-coverage'));
    return block;
  }
  function makeChart(items, unit) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 720 230');
    svg.setAttribute('role', 'img');
    const svgElement = (tag, attributes, text) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
      if (text != null) node.textContent = text;
      svg.append(node);
      return node;
    };
    svgElement('title', {}, `Daily observations in ${unit}`);
    svgElement('desc', {}, 'Previous period appears in grey, current period in violet. Empty dates leave gaps. The table below lists each day.');
    const values = items.filter(item => item.value != null).map(item => item.value);
    if (!values.length) { chart.replaceChildren(element('p', 'No measurements in these periods. Choose an earlier date or a longer period.')); return; }
    const min = Math.min(...values), max = Math.max(...values);
    const padding = max === min ? Math.max(Math.abs(max) * 0.05, 1) : (max - min) * 0.12;
    const low = Math.max(0, min - padding), high = max + padding;
    const x = i => 58 + (items.length === 1 ? 0 : i * 640 / (items.length - 1));
    const y = value => 177 - (value - low) / (high - low) * 145;
    svgElement('rect', {x: 378, y: 16, width: 336, height: 161, fill: '#f0effe'});
    svgElement('line', {x1: 52, y1: 177, x2: 710, y2: 177, stroke: '#bdbdc8'});
    svgElement('text', {x: 46, y: 26, 'text-anchor': 'end'}, number(high));
    svgElement('text', {x: 46, y: 180, 'text-anchor': 'end'}, number(low));
    svgElement('text', {x: 58, y: 207}, items[0].date);
    svgElement('text', {x: 698, y: 207, 'text-anchor': 'end'}, items.at(-1).date);
    svgElement('text', {x: 58, y: 225}, 'Previous');
    svgElement('text', {x: 698, y: 225, 'text-anchor': 'end'}, 'Current');
    let prior = null;
    items.forEach((item, index) => {
      if (item.value == null) { prior = null; return; }
      const color = index < items.length / 2 ? '#858595' : '#5146dd';
      if (prior && index !== items.length / 2) svgElement('line', {x1: prior.x, y1: prior.y, x2: x(index), y2: y(item.value), stroke: color, 'stroke-width': 2});
      svgElement('circle', {cx: x(index), cy: y(item.value), r: items.length > 60 ? 2 : 3.5, fill: color});
      prior = {x: x(index), y: y(item.value)};
    });
    chart.replaceChildren(svg);
  }
  function makeTable(items, unit) {
    const table = element('table');
    table.append(element('caption', `Daily observations in ${unit}`));
    const head = element('thead');
    const header = element('tr');
    for (const label of ['Date', 'Period', 'Daily median']) { const th = element('th', label); th.scope = 'col'; header.append(th); }
    head.append(header); table.append(head);
    const body = element('tbody');
    items.forEach((item, i) => {
      const row = element('tr');
      const day = element('th', item.date); day.scope = 'row';
      row.append(day, element('td', i < items.length / 2 ? 'Previous' : 'Current'), element('td', valueText(item.value, unit)));
      body.append(row);
    });
    table.append(body); tableContainer.replaceChildren(table);
  }
  function relation(target, titleText, aLabel, a, bLabel, b, unit, explanation) {
    const detail = element('p', explanation, 'trends-muted');
    target.replaceChildren(element('h3', titleText), detail);
    if (a.median == null || b.median == null) {
      target.append(element('p', `${aLabel} ${a.count} days · ${bLabel} ${b.count} days. At least 3 recorded days in each group are needed. Try a longer period.`, 'trends-sparse'));
      return;
    }
    const list = element('dl', null, 'trends-groups');
    for (const [label, item] of [[aLabel, a], [bLabel, b]]) {
      const part = element('div');
      part.append(element('dt', `${label} · ${item.count} days`), element('dd', valueText(item.median, unit)));
      list.append(part);
    }
    target.append(list);
  }
  function render() {
    const selected = selectedSeries();
    const result = analyze(history, selected, end.value, Number(period.value));
    if (!result) {
      error.textContent = 'Choose a valid end date that allows both comparison periods.';
      comparison.replaceChildren(); chart.replaceChildren(); tableContainer.replaceChildren(); sleep.replaceChildren(); training.replaceChildren();
      return;
    }
    error.textContent = '';
    const unit = {restingHR: 'beats/min', respiratoryRate: 'breaths/min'}[selected.metric] ?? METRICS[selected.metric].unit;
    const direction = result.delta == null ? 'At least 3 recorded days in each period are needed to show a change.' : result.delta === 0 ? 'The period medians are the same.' : `${result.delta > 0 ? 'Higher' : 'Lower'} by ${number(Math.abs(result.delta))} ${unit} in the current period.`;
    const change = element('div', null, 'trends-change');
    change.append(element('p', direction));
    if (result.delta == null && Number(period.value) < 90) {
      const next = [14, 28, 90].find(days => days > Number(period.value));
      const expand = element('button', `Try ${next} days`, 'trends-expand');
      expand.type = 'button';
      expand.addEventListener('click', () => {
        period.value = String(next);
        render();
        period.focus();
      });
      change.append(expand);
    }
    comparison.replaceChildren(periodBlock('Previous median', result.previous, unit, 'trends-previous'), periodBlock('Current median', result.current, unit, 'trends-current'), change);
    makeChart(result.days, unit); makeTable(result.days, unit);
    const sleepExplanation = result.sleep.threshold == null ? 'No paired sleep observations across the two periods.' : `Paired on the same sleep day across both periods. The split is ${number(result.sleep.threshold / 60)} hours, the median of paired sleep days.`;
    relation(sleep, 'Sleep', 'Below median sleep', result.sleep.low, 'At or above median sleep', result.sleep.high, unit, sleepExplanation);
    relation(training, 'Training log', 'Session logged', result.training.logged, 'No session logged', result.training.unlogged, unit, 'Across both periods, only measurement days between the first and last Strong session are included. An unlogged day does not establish rest.');
  }
  metric.addEventListener('change', () => { setSources(); render(); });
  source.addEventListener('change', () => { end.value = selectedSeries()?.last || ''; render(); });
  period.addEventListener('change', render);
  end.addEventListener('change', render);
  earlier.addEventListener('click', () => { end.value = shift(end.value, -Number(period.value)) || end.value; render(); });
  later.addEventListener('click', () => { end.value = shift(end.value, Number(period.value)) || end.value; render(); });
  latest.addEventListener('click', () => { end.value = selectedSeries()?.last || ''; render(); });
  reset.addEventListener('click', resetView);
  resetView();
  return () => host.replaceChildren();
}
