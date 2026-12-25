import {METRICS, prepare, analyze, shift} from './analysis.js';
import {formatDay} from '../ui.js';
import {icon} from '../icons.js';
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
  const today = ctx?.today?.();
  const now = today ? new Date(`${today}T12:00:00`) : new Date();
  const readableDate = value => formatDay(value, {now});
  host.replaceChildren();
  const wrap = element('div', null, 'trends-content');
  const heading = element('header', null, 'pf-page-header');
  heading.append(element('h1', 'Trends'), element('p', 'Explore changes in your recorded measurements.'));
  wrap.append(heading);
  if (!series.length) {
    const empty = element('section', null, 'trends-empty');
    const invite = element('div', null, 'pf-empty');
    const help = element('button', 'Add health history', 'pf-btn pf-btn--primary'); help.type = 'button'; help.dataset.openHistory = '';
    invite.append(element('p', 'This history has no supported resting heart rate, heart rate variability, respiratory rate or VO₂ max observations. Import a supported Apple Health export to explore them.'), help);
    empty.append(element('h2', 'No measurements available'), invite);
    wrap.append(empty);
    host.append(wrap);
    return () => host.replaceChildren();
  }

  const controls = element('section', null, 'trends-controls');
  controls.setAttribute('aria-label', 'Explore measurements');
  const fields = element('div', null, 'trends-fields');
  function field(labelText, control) {
    const label = element('label', null, 'pf-field');
    label.append(element('span', labelText, 'pf-field__label'), control);
    fields.append(label);
    return control;
  }
  const metric = field('Measurement', attr(element('select'), 'metric'));
  const period = field('Days per period', attr(element('select'), 'period'));
  period.parentElement.hidden = true;
  const presets = element('div', null, 'trends-presets pf-segmented');
  presets.setAttribute('role', 'group'); presets.setAttribute('aria-label', 'Days per period');
  fields.append(presets);
  const advanced = element('details', null, 'pf-disclosure trends-advanced');
  advanced.append(element('summary', 'Change date or source'));
  const advancedFields = element('div', null, 'trends-fields');
  const source = attr(element('select'), 'source');
  const sourceLabel = element('label', null, 'pf-field'); sourceLabel.append(element('span', 'Source', 'pf-field__label'), source); advancedFields.append(sourceLabel);
  const end = attr(element('input'), 'end');
  const endLabel = element('label', null, 'pf-field'); endLabel.append(element('span', 'End date', 'pf-field__label'), end); advancedFields.append(endLabel);
  advanced.append(advancedFields);
  end.type = 'date';
  const addOption = (select, value, text) => {
    const option = element('option', text);
    option.value = String(value);
    select.append(option);
  };
  for (const key of Object.keys(METRICS)) if (series.some(s => s.metric === key)) addOption(metric, key, METRICS[key].label);
  const presetButtons = [];
  for (const n of [7, 14, 28, 90]) {
    addOption(period, n, `${n} days`);
    const b = element('button', `${n} days`); b.type = 'button'; b.dataset.days = String(n);
    b.addEventListener('click', () => { period.value = String(n); render(); });
    presets.append(b); presetButtons.push(b);
  }
  const actions = element('div', null, 'trends-actions');
  const button = (name, label, variant = 'secondary') => { const b = attr(element('button', label, `pf-btn pf-btn--${variant} pf-btn--sm`), name); b.type = 'button'; actions.append(b); return b; };
  const earlier = button('earlier', 'Earlier');
  earlier.prepend(icon('chevron'));
  const later = button('later', 'Later');
  later.append(icon('chevron'));
  const latest = button('latest', 'Latest');
  const reset = button('reset', 'Reset', 'quiet');
  const active = element('p', '', 'trends-active');
  controls.append(fields, actions, active);
  const error = element('p', null, 'trends-error');
  error.setAttribute('role', 'alert');
  const comparison = attr(element('div', null, 'trends-comparison'), 'comparison');
  comparison.setAttribute('aria-live', 'polite');
  comparison.tabIndex = -1;
  const chartSection = element('section', null, 'trends-section');
  const chartHead = element('div', null, 'trends-section-head');
  const chartTitle = element('h2', 'Daily observations');
  chartHead.append(chartTitle, element('p', 'Gaps show days without a recorded measurement.'));
  const chart = attr(element('div', null, 'trends-chart'), 'chart');
  chart.tabIndex = 0;
  chart.setAttribute('aria-label', 'Scrollable daily observations chart');
  const detail = element('details', null, 'pf-disclosure trends-details');
  detail.append(element('summary', 'View daily values'));
  const tableContainer = attr(element('div', null, 'trends-table-wrap'), 'table');
  tableContainer.tabIndex = 0;
  detail.append(tableContainer);
  chartSection.append(chartHead, chart, detail);
  const relationSection = element('details', null, 'pf-disclosure trends-section trends-history');
  relationSection.append(element('summary', 'Explore sleep and training'), element('p', 'These observations do not establish a cause. Recording habits and other factors can affect comparisons.', 'trends-muted'));
  const relations = element('div', null, 'trends-relations');
  const sleep = attr(element('article'), 'sleep');
  const training = attr(element('article'), 'training');
  relations.append(sleep, training);
  relationSection.append(relations);
  const note = element('p', 'Each period compares the median of daily values from one source. Each daily value is a median. Identical records are counted once. Sources can overlap, and missing days are unknown.', 'trends-footnote');
  const methodology = element('details', null, 'pf-explain trends-methodology');
  const methodBody = element('div', null, 'pf-explain__body');
  methodBody.append(note);
  methodology.append(element('summary', 'How this comparison works'), methodBody);
  wrap.append(controls, error, chartSection, comparison, methodology, advanced, relationSection);
  host.append(wrap);

  let manualSource = false, manualEnd = false;
  function selectedSeries() { return series.find(s => s.metric === metric.value && s.source === source.value); }
  function latestDate() { return series.filter(s => s.metric === metric.value).map(s => s.last).sort().at(-1) || ''; }
  function chooseSource() {
    const length = Number(period.value), currentStart = shift(end.value, 1 - length), start = shift(end.value, 1 - 2 * length);
    if (!start || !currentStart) return;
    const candidates = series.filter(s => s.metric === metric.value).map(item => {
      const previous = item.points.filter(p => p.date >= start && p.date < currentStart).length;
      const current = item.points.filter(p => p.date >= currentStart && p.date <= end.value).length;
      return {item, balanced: Math.min(previous, current), total: previous + current};
    }).sort((a,b) => b.balanced-a.balanced || b.total-a.total || (a.item.source < b.item.source ? -1 : a.item.source > b.item.source ? 1 : 0));
    if (candidates.length) source.value = candidates[0].item.source;
  }
  function setSources() {
    source.replaceChildren();
    const options = series.filter(item => item.metric === metric.value);
    for (const s of options) addOption(source, s.source, s.source);
    sourceLabel.hidden = options.length < 2;
    manualSource = false;
    chooseSource();
  }
  function resetView() {
    metric.value = series[0].metric;
    manualEnd = false;
    period.value = '7'; end.value = latestDate();
    setSources();
    detail.open = false; advanced.open = false; relationSection.open = false; methodology.open = false;
    render();
  }
  function periodBlock(titleText, item, unit, className) {
    const block = element('article', null, `trends-period ${className}`);
    const dates = element('p', null, 'trends-date');
    const from = element('time', readableDate(item.from)), to = element('time', readableDate(item.to));
    from.dateTime = item.from; to.dateTime = item.to; dates.append(from, document.createTextNode(' – '), to);
    const reading = element('p', valueText(item.median, unit), item.median == null ? 'trends-reading pf-missing' : 'trends-reading');
    block.append(element('p', titleText, 'trends-period-label'), dates, reading, element('p', `${item.count} of ${period.value} days recorded`, 'trends-coverage'));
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
    svgElement('desc', {}, 'Previous and current periods are labeled below the chart. Empty dates leave gaps. The table below lists each day.');
    const values = items.filter(item => item.value != null).map(item => item.value);
    if (!values.length) { chart.replaceChildren(element('p', 'No measurements in these periods. Choose an earlier date or a longer period.')); return; }
    const min = Math.min(...values), max = Math.max(...values);
    const padding = max === min ? Math.max(Math.abs(max) * 0.05, 1) : (max - min) * 0.12;
    const low = Math.max(0, min - padding), high = max + padding;
    const x = i => 58 + (items.length === 1 ? 0 : i * 640 / (items.length - 1));
    const y = value => 177 - (value - low) / (high - low) * 145;
    svgElement('rect', {x: 52, y: 16, width: 326, height: 161, fill: 'var(--pf-wisteria-tint)'});
    svgElement('rect', {x: 378, y: 16, width: 336, height: 161, fill: 'var(--pf-lagoon-tint)'});
    svgElement('line', {x1: 52, y1: 177, x2: 710, y2: 177, stroke: 'var(--pf-line-strong)'});
    svgElement('text', {x: 46, y: 26, 'text-anchor': 'end'}, number(high));
    svgElement('text', {x: 46, y: 180, 'text-anchor': 'end'}, number(low));
    svgElement('text', {x: 58, y: 207}, readableDate(items[0].date));
    svgElement('text', {x: 698, y: 207, 'text-anchor': 'end'}, readableDate(items.at(-1).date));
    svgElement('text', {x: 58, y: 225}, 'Previous');
    svgElement('text', {x: 698, y: 225, 'text-anchor': 'end'}, 'Current');
    let prior = null;
    items.forEach((item, index) => {
      if (item.value == null) { prior = null; return; }
      const color = index < items.length / 2 ? 'var(--pf-wisteria)' : 'var(--pf-lagoon)';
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
      const day = element('th'); day.scope = 'row';
      const time = element('time', readableDate(item.date)); time.dateTime = item.date; day.append(time);
      row.append(day, element('td', i < items.length / 2 ? 'Previous' : 'Current'), element('td', valueText(item.value, unit)));
      body.append(row);
    });
    table.append(body); tableContainer.replaceChildren(table);
  }
  function relation(target, titleText, aLabel, a, bLabel, b, unit, explanation) {
    const detail = element('p', explanation, 'trends-muted');
    target.replaceChildren(element('h3', titleText), detail);
    if (a.median == null || b.median == null) {
      target.append(element('p', `${aLabel}: ${a.count} days. ${bLabel}: ${b.count} days. At least 3 recorded days in each group are needed. Try a longer period.`, 'trends-sparse'));
      return;
    }
    const list = element('dl', null, 'trends-groups');
    for (const [label, item] of [[aLabel, a], [bLabel, b]]) {
      const part = element('div');
      part.append(element('dt', `${label}, ${item.count} days`), element('dd', valueText(item.median, unit)));
      list.append(part);
    }
    target.append(list);
  }
  function render() {
    if (!manualSource) chooseSource();
    const selected = selectedSeries();
    presetButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.days === period.value)));
    active.textContent = selected ? `Using ${selected.source}, ${end.value ? `ending ${readableDate(end.value)}` : 'choose an end date'}.` : '';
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
      const expand = element('button', `Try ${next} days`, 'pf-btn pf-btn--secondary pf-btn--sm trends-expand');
      expand.type = 'button';
      expand.addEventListener('click', () => {
        period.value = String(next);
        render();
        comparison.focus({preventScroll:true});
      });
      change.append(expand);
    }
    comparison.replaceChildren(periodBlock('Previous median', result.previous, unit, 'trends-previous'), periodBlock('Current median', result.current, unit, 'trends-current'), change);
    makeChart(result.days, unit); makeTable(result.days, unit);
    const sleepExplanation = result.sleep.threshold == null ? 'No paired sleep observations across the two periods.' : `Paired on the same sleep day across both periods. The split is ${number(result.sleep.threshold / 60)} hours, the median of paired sleep days.`;
    relation(sleep, 'Sleep', 'Below median sleep', result.sleep.low, 'At or above median sleep', result.sleep.high, unit, sleepExplanation);
    relation(training, 'Training log', 'Session logged', result.training.logged, 'No session logged', result.training.unlogged, unit, 'Across both periods, only measurement days between the first and last Strong session are included. An unlogged day does not establish rest.');
  }
  metric.addEventListener('change', () => { if (!manualEnd) end.value = latestDate(); setSources(); render(); });
  source.addEventListener('change', () => { manualSource = true; render(); });
  period.addEventListener('change', render);
  end.addEventListener('change', () => { manualEnd = true; render(); });
  earlier.addEventListener('click', () => { manualEnd = true; end.value = shift(end.value, -Number(period.value)) || end.value; render(); });
  later.addEventListener('click', () => { manualEnd = true; end.value = shift(end.value, Number(period.value)) || end.value; render(); });
  latest.addEventListener('click', () => { manualEnd = false; end.value = latestDate(); render(); });
  reset.addEventListener('click', resetView);
  resetView();
  return () => host.replaceChildren();
}
