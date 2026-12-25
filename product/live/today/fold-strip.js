// The seven-day fold strip: sleep, movement and food per day. It shows coverage and rhythm, never a goal.
import {read, totals} from '../nutrition/model.js';

const ROWS = [
  {id: 'sleep', title: 'Sleep', field: 'sleepMinutes'},
  {id: 'move', title: 'Movement', field: 'steps'},
  {id: 'food', title: 'Food'}
];

const el = (tag, textContent = '', className = '') => Object.assign(document.createElement(tag), {textContent, className});
// The bars grow in once per page load; later redraws show them at full width.
let drawn = false;

// Daily energy totals only. A day without foods, or a journal Nutrition cannot read, is missing data.
export function foodTotals(nutrition) {
  try {
    return new Map(Object.entries(read(nutrition).days).flatMap(([date, day]) => {
      const total = totals(day.foods);
      return total ? [[date, total.kcal]] : [];
    }));
  } catch { return new Map(); }
}

const spoken = {
  sleep: minutes => `${Math.floor(Math.round(minutes) / 60)} h ${Math.round(minutes) % 60} min`,
  move: steps => `${steps.toLocaleString()} ${steps === 1 ? 'step' : 'steps'}`,
  food: kcal => `${Math.round(kcal).toLocaleString()} kcal`
};
// Cell labels in two parts, so a narrow cell can stack them.
const short = {
  sleep: minutes => [`${Math.floor(Math.round(minutes) / 60)} h`, `${Math.round(minutes) % 60} m`],
  move: steps => [steps < 1000 ? steps.toLocaleString() : `${(steps / 1000).toLocaleString(undefined, {maximumFractionDigits: 1})}k`, steps === 1 ? 'step' : 'steps'],
  food: kcal => [Math.round(kcal).toLocaleString(), 'kcal']
};
export const describeValue = (row, value) => value === undefined ? 'No data' : spoken[row](value);

// Each row comes from one source, never a sum: the export, or iPhone when it recorded more of these days.
export function weekData({today, days, readings, nutrition}) {
  const dates = [6, 5, 4, 3, 2, 1, 0].map(offset => {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() - offset);
    return date.toISOString().slice(0, 10);
  });
  const recorded = values => dates.filter(date => values.has(date)).length;
  const pick = (rows, field, source) => {
    const exported = new Map(rows.map(row => [row.date, row.value]));
    const phone = new Map(readings.phone.filter(day => Object.hasOwn(day, field)).map(day => [day.date, day[field]]));
    return recorded(phone) > recorded(exported) ? {values: phone, source: 'iPhone'} : {values: exported, source};
  };
  const sources = {
    sleep: pick(readings.rows.sleep, 'sleepMinutes'),
    move: pick(readings.rows.steps, 'steps', readings.rows.stepSource),
    food: {values: foodTotals(nutrition)}
  };
  const highest = Object.fromEntries(ROWS.map(({id}) => [id, Math.max(0, ...dates.map(date => sources[id].values.get(date) ?? 0))]));
  return dates.map(date => {
    const entry = days[date];
    return {
      date,
      today: date === today,
      done: Boolean(typeof entry?.plan === 'string' && entry.plan.trim() && entry.done === true),
      cells: Object.fromEntries(ROWS.map(({id}) => {
        const value = sources[id].values.get(date);
        return [id, {value, source: value === undefined ? undefined : sources[id].source,
          width: value === undefined ? 0 : Math.max(8, highest[id] ? value / highest[id] * 100 : 0)}];
      }))
    };
  });
}

function dayName({date, today, done, cells}) {
  const day = new Intl.DateTimeFormat(undefined, {weekday: 'long', day: 'numeric', month: 'long'}).format(new Date(`${date}T12:00:00`));
  const values = ROWS.map(({id, title}) => `${title.toLowerCase()} ${cells[id].value === undefined ? 'no data' : spoken[id](cells[id].value)}`);
  return `${today ? 'Today, ' : ''}${day}${done ? ', plan done' : ''}: ${values.join(', ')}`;
}

function paint(button, day) {
  const date = new Date(`${day.date}T12:00:00`);
  const head = el('span', '', 'fold-head');
  if (day.done) head.dataset.done = '';
  if (day.today) head.append(el('span', 'Today'));
  else head.append(el('span', date.toLocaleDateString(undefined, {weekday: 'short'})), el('span', String(date.getDate())));
  const cells = ROWS.map(({id}) => {
    const {value, width} = day.cells[id];
    const cell = el('span', '', 'fold-cell');
    cell.dataset.row = id;
    if (value === undefined) cell.dataset.empty = '';
    else {
      const bar = el('span', '', 'fold-bar');
      bar.style.width = `${width}%`;
      const label = el('span', '', 'fold-value');
      const [first, second] = short[id](value);
      label.append(el('span', first), ' ', el('span', second));
      cell.append(bar, label);
    }
    return cell;
  });
  button.setAttribute('aria-label', dayName(day));
  button.replaceChildren(head, ...cells);
}

// One Tab stop: arrows, Home and End move between days, and the button's own Enter or Space opens one.
export function foldStrip(week, {selected, roving, onSelect, onRove, onEscape}) {
  const element = el('div', '', 'fold');
  const grid = el('div', '', 'fold-grid');
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Last seven days');
  const labels = el('div', '', 'fold-labels');
  labels.setAttribute('aria-hidden', 'true');
  labels.append(el('span', '', 'fold-head'), ...ROWS.map(row => el('span', row.title)));
  const buttons = week.map((day, index) => {
    const button = el('button', '', 'fold-day');
    button.type = 'button';
    button.style.setProperty('--day', index);
    button.dataset.date = day.date;
    button.dataset.focus = `day-${day.date}`;
    button.tabIndex = day.date === roving ? 0 : -1;
    button.setAttribute('aria-pressed', String(day.date === selected));
    button.setAttribute('aria-expanded', 'false');
    paint(button, day);
    button.addEventListener('click', () => onSelect(day.date, button));
    button.addEventListener('focus', () => {
      for (const other of buttons) other.tabIndex = other === button ? 0 : -1;
      onRove(day.date);
    });
    return button;
  });
  grid.addEventListener('keydown', event => {
    if (event.key === 'Escape') { if (onEscape()) event.preventDefault(); return; }
    const index = buttons.indexOf(event.target);
    const next = {ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1}[event.key];
    if (index < 0 || next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    buttons[Math.min(buttons.length - 1, Math.max(0, next))].focus();
  });
  grid.append(labels, ...buttons);
  const legend = el('div', '', 'fold-legend');
  const list = el('ul');
  for (const {id, title} of [...ROWS, {id: 'none', title: 'No data'}]) {
    const item = el('li');
    const swatch = el('span', '', 'fold-swatch');
    swatch.dataset.row = id;
    swatch.setAttribute('aria-hidden', 'true');
    item.append(swatch, el('span', title));
    list.append(item);
  }
  const done = el('li');
  const corner = el('span', '', 'fold-swatch');
  corner.dataset.done = '';
  corner.setAttribute('aria-hidden', 'true');
  done.append(corner, el('span', 'Plan done'));
  list.append(done);
  legend.append(el('span', 'Rows from the top:', 'fold-order'), list);
  element.append(grid, legend);
  if (!drawn) {
    drawn = true;
    element.dataset.draw = '';
    // Longer than the last bar's delay and growth, so a later repaint does not grow again.
    setTimeout(() => delete element.dataset.draw, 1000);
  }
  return {
    element,
    select(date) {
      for (const button of buttons) {
        button.setAttribute('aria-pressed', String(button.dataset.date === date));
        button.setAttribute('aria-expanded', 'false');
      }
    },
    update(next) { next.forEach((day, index) => paint(buttons[index], day)); },
    button: date => buttons.find(button => button.dataset.date === date)
  };
}
