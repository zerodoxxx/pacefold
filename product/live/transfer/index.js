import {previewFile, resolvePreview} from './data.js';
import {renderShortcutGuide} from '../shortcut-setup.js';
import metrics from './metrics.json' with {type:'json'};
export {summarize} from './data.js';

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const button = text => {
  const node = element('button', text);
  node.type = 'button';
  return node;
};
const dayLabel = n => `${n} recorded ${n === 1 ? 'day' : 'days'}`;
const number = n => Number(n).toLocaleString();
const dateLabel = value => {
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
};
const timeLabel = value => {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString(undefined, {day:'numeric', month:'short', year:'numeric', hour:'numeric', minute:'2-digit'});
};

export function readingGroups(day) {
  const groups = new Map();
  for (const [field, definition] of Object.entries(metrics)) {
    if (!Object.hasOwn(day, field) || !Number.isFinite(day[field])) continue;
    if (!groups.has(definition.group)) groups.set(definition.group, []);
    const unit = definition.unit === 'count' ? '' : ` ${definition.unit}`;
    groups.get(definition.group).push(`${definition.label.toLowerCase()} ${number(day[field])}${unit}`);
  }
  return groups;
}

export function sessionSummary(sets) {
  return sets.map(set => {
    const reps = set.reps == null ? 'reps not recorded' : `${number(set.reps)} reps`;
    const load = set.load == null ? 'load not recorded' : `load ${number(set.load)} (unit not recorded)`;
    return `${set.exercise} · ${reps} · ${load}`;
  }).join('; ');
}

function sessionDetails(parent, sessions) {
  if (!sessions?.length) return;
  const details = element('details');
  details.append(element('summary', `Strong sessions (${sessions.length})`));
  for (const session of sessions) {
    const item = element('details');
    item.append(element('summary', `${session.start} · ${session.sets.length} ${session.sets.length === 1 ? 'set' : 'sets'}`));
    const list = element('ul', undefined, 'samples');
    for (const set of session.sets) list.append(element('li', sessionSummary([set])));
    item.append(list); details.append(item);
  }
  parent.append(details);
}

function readingRow(list, label, records, units = '') {
  const valid = records.filter(record => typeof record.date === 'string' && Number.isFinite(record.value));
  if (!valid.length) return;
  const dates = new Set(valid.map(record => record.date));
  const newest = valid.reduce((latest, record) => !latest || record.date > latest.date ? record : latest, null);
  const row = element('div', undefined, 'reading');
  const title = element('dt', label);
  const detail = element('dd', newest
    ? `${number(newest.value)}${units} on ${dateLabel(newest.date)} · ${dayLabel(dates.size)}`
    : 'No recorded readings');
  row.append(title, detail);
  list.append(row);
}

function coverage(ctx) {
  const section = element('section', undefined, 'coverage');
  section.append(element('h2', 'Readings and coverage'), element('p', 'Sources are shown separately. Missing readings remain unknown.'));
  const phone = element('dl');
  const days = ctx.get('transfer')?.days || [];
  const metricGroups = new Map();
  for (const [field, definition] of Object.entries(metrics)) {
    const records = days.filter(day => day[field] !== undefined).map(day => ({date:day.date, value:day[field]}));
    if (!records.length) continue;
    if (!metricGroups.has(definition.group)) metricGroups.set(definition.group, element('dl'));
    readingRow(metricGroups.get(definition.group), definition.label, records, definition.unit === 'count' ? '' : ` ${definition.unit}`);
  }
  const events = ctx.get('transfer')?.events || [];
  const newestEvent = events.reduce((latest, event) => !latest || Date.parse(event.at) > Date.parse(latest) ? event.at : latest, null);
  const eventRow = element('div', undefined, 'reading');
  eventRow.append(element('dt', 'Quit events'), element('dd', events.length ? `${events.length} ${events.length === 1 ? 'event' : 'events'} · latest ${timeLabel(newestEvent)}` : 'No recorded events'));
  if (events.length) phone.append(eventRow);
  if (phone.childElementCount || metricGroups.size) {
    section.append(element('h3', 'Phone transfer'));
    for (const [group, list] of metricGroups) { const details = element('details'); details.append(element('summary', group), list); section.append(details); }
    if (phone.childElementCount) section.append(phone);
  }
  sessionDetails(section, ctx.get('transfer')?.strongSessions || []);
  const history = ctx.history || {};
  const historical = element('dl');
  readingRow(historical, 'Apple sleep', (history.apple?.sleep || []).map(day => ({date: day.date, value: day.minutes})), ' min');
  const steps = history.apple?.steps || [];
  const sources = [...new Set(steps.map(day => day.source))].sort();
  if (!sources.length) readingRow(historical, 'Apple steps', []);
  for (const source of sources) readingRow(historical, `Apple steps · ${source}`, steps.filter(day => day.source === source).map(day => ({date: day.date, value: day.count})));
  const sessions = history.strong?.sessions || [];
  const byDay = new Map();
  for (const session of sessions) {
    const date = session.start?.slice(0, 10);
    if (date) byDay.set(date, (byDay.get(date) || 0) + 1);
  }
  readingRow(historical, 'Strong workouts', [...byDay].map(([date, value]) => ({date, value})));
  if (historical.childElementCount) section.append(element('h3', 'Apple Health and Strong readings'), historical);
  if (!phone.childElementCount && !historical.childElementCount) section.append(element('p', 'No readings yet. Choose a phone export above or open the history instructions to add Apple Health or Strong data.'));
  return section;
}

function importedHistory(ctx) {
  const section = element('section', undefined, 'imported-history');
  section.dataset.importedHistory = '';
  const title = element('h2', 'Imported history');
  title.tabIndex = -1;
  const sources = element('dl');
  for (const item of ctx.importedSources?.() || []) sources.append(element('dt', item.label), element('dd', item.description));
  const trends = button('Explore trends');
  trends.addEventListener('click', () => ctx.go('trends'));
  section.append(title,
    element('p', 'Trusted source files are read on this Mac and stay unchanged. Online Coach and goal suggestions share selected details when you ask.'),
    element('h3', 'Add your history'),
    element('p', 'Apple Health (export.xml) and Strong (CSV) are chosen when launching Pacefold: open Choose Pacefold Exports.command in Finder, or restart with --apple and --strong. Files can stay where they are.'),
    element('p', 'On iPhone, open Health, tap your picture and choose Export All Health Data. Unzip the export to get export.xml. In Strong, open Settings and choose Export Strong Data for a CSV.'),
    sources, trends);
  return section;
}

export function mount(host, ctx) {
  let alive = true, generation = 0, draft = null, saving = false;
  const heading = element('h1', 'Phone import');
  const pairing = element('section', undefined, 'phone-pairing');
  pairing.dataset.phonePairing = '';
  const pair = button('Pair your iPhone');
  pair.className = 'secondary';
  pair.setAttribute('aria-expanded', 'false');
  pair.setAttribute('aria-controls', 'phone-setup');
  const setup = element('dialog', undefined, 'phone-setup-dialog');
  setup.id = 'phone-setup'; setup.dataset.phoneSetup = '';
  setup.append(element('p', 'Local pairing is off. Install the Pacefold iPhone app with Xcode and your Apple signing team using the Apple companion instructions in the Pacefold documentation. Connect your Mac and iPhone to the same local network.'),
    element('p', 'Find your Mac’s private IPv4 address in Wi-Fi settings. In Terminal, open the Pacefold project folder and run this command with your address:'));
  setup.append(element('code', 'python3 -B product/serve.py --open --sync-address 192.168.1.20 --sync-port 8743'));
  setup.append(element('p', 'Replace 192.168.1.20 with your Mac’s address. Open Phone import in the new app window and choose Pair your iPhone. On your iPhone, open Pacefold, then Local sync and Scan Mac pairing code.'),
    element('p', 'Shortcuts works without pairing the Pacefold iPhone app.'));
  const closeSetup = button('Close');
  closeSetup.addEventListener('click', () => setup.close());
  setup.append(closeSetup);
  setup.addEventListener('close', () => {
    if (!setup.open) { pair.setAttribute('aria-expanded', 'false'); pair.focus({preventScroll:true}); }
  });
  pair.addEventListener('click', () => { setup.showModal(); pair.setAttribute('aria-expanded', 'true'); });
  pairing.append(element('h2', 'Pacefold iPhone app'), element('p', 'Connect the Pacefold iPhone app using local sync.'), pair, setup);
  const manualHeading = element('h2', 'Import a file instead');
  const intro = element('p', 'Choose a JSON export from your iPhone. You can review it before importing.');
  const guide = renderShortcutGuide();
  const shortcuts = element('section', undefined, 'shortcut-setup');
  shortcuts.dataset.shortcuts = '';
  shortcuts.append(element('h2', 'Connect to this Mac'),
    element('p', 'The Shortcuts receiver is unavailable in this session. Open Pacefold.app on your Mac, then open Phone import in the new window and choose Set up iPhone sync.'));
  guide.insertBefore(shortcuts, guide.querySelector('h3'));
  const other = button('Apple Health and Strong instructions');
  other.dataset.openHistory = '';
  const label = element('label', 'Choose a JSON file', 'file-label');
  const input = element('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  label.append(input);
  const hint = element('p', 'The file stays on this Mac. Maximum size is 2 MiB.', 'hint');
  const status = element('p', '', 'status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.tabIndex = -1;
  const preview = element('dialog', undefined, 'preview');
  preview.setAttribute('aria-label', 'Review this import');
  const current = element('div');
  const links = element('div', undefined, 'links');
  const insights = button('View insights');
  const quit = button('View quit log');
  insights.addEventListener('click', () => ctx.go('insights'));
  quit.addEventListener('click', () => ctx.go('quit'));
  links.append(insights, quit);
  host.replaceChildren(heading, guide, pairing, manualHeading, intro, label, hint, other, status, preview, current, links, importedHistory(ctx));
  const refresh = () => current.replaceChildren(coverage(ctx));
  const clear = () => { draft = null; if (preview.open) preview.close(); preview.replaceChildren(); input.value = ''; };
  const message = text => {status.textContent = text;};
  preview.addEventListener('cancel', event => {
    event.preventDefault();
    if (!saving) { ++generation; clear(); message('Import cancelled.'); input.focus({preventScroll:true}); }
  });
  refresh();
  window.addEventListener('pacefold-transfer-updated', refresh);

  input.addEventListener('change', async () => {
    const selected = input.files?.[0];
    input.value = '';
    const token = ++generation;
    draft = null;
    preview.replaceChildren();
    if (!selected) { message(''); return; }
    message('Checking the selected file…');
    try {
      const result = await previewFile(selected, ctx.previewTransfer ? ctx.previewTransfer() : ctx.get('transfer'));
      if (!alive || token !== generation) return;
      draft = result;
      const incoming = result.incoming;
      const dates = incoming.days.map(day => day.date).sort();
      const title = element('h2', 'Review this import');
      title.tabIndex = -1;
      const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
      const counts = element('p', `${plural(result.addedDays, 'new day')}, ${plural(result.updatedDays, 'day')} with added readings, ${plural(result.addedEvents, 'new event')}, ${plural(result.addedSessions || 0, 'new Strong session')}, ${plural(result.duplicates, 'unchanged record')}.`);
      const range = element('p', dates.length ? `Phone day range ${dateLabel(dates[0])} to ${dateLabel(dates.at(-1))}.` : 'No daily readings in this file.');
      const list = element('ul', undefined, 'samples');
      for (const day of incoming.days.slice(0, 3)) {
        const fields = [...readingGroups(day)].flatMap(([, values]) => values);
        list.append(element('li', `${dateLabel(day.date)} · ${fields.join(', ') || 'no readings'}`));
      }
      for (const event of incoming.events.slice(0, 3)) {
        const trigger = event.trigger === undefined ? '' : ` · trigger ${event.trigger.slice(0, 200)}${event.trigger.length > 200 ? '…' : ''}`;
        const intensity = event.intensity === undefined ? '' : ` · intensity ${event.intensity}`;
        const count = event.count === undefined ? '' : ` · count ${event.count}`;
        list.append(element('li', `${timeLabel(event.at)} · ${event.kind}${trigger}${intensity}${count}`));
      }
      const confirm = button('Import to this Mac');
      confirm.className = 'primary';
      const hasAdditions = !!(result.addedDays || result.updatedDays || result.addedEvents || result.addedSessions);
      let choice;
      confirm.disabled = !hasAdditions || result.changes.length > 0;
      const cancel = button('Cancel');
      const actions = element('div', undefined, 'actions');
      actions.append(confirm, cancel);
      preview.append(title, counts, range, list);
      sessionDetails(preview, incoming.strongSessions || []);
      const noChange = element('p', 'Keeping the saved readings would make no changes.');
      noChange.hidden = true;
      if (result.changes.length) {
        const changes = element('ul', undefined, 'samples');
        for (const change of result.changes) {
          if (change.field === 'strongSessions') {
            const item = element('li', `${change.date} · Strong session`);
            item.append(element('p', `Saved: ${sessionSummary(change.saved)}`), element('p', `Phone: ${sessionSummary(change.phone)}`));
            changes.append(item);
          } else {
            const definition = metrics[change.field];
            const unit = definition.unit === 'count' ? '' : ` ${definition.unit}`;
            changes.append(element('li', `${dateLabel(change.date)} · ${definition.label} · saved ${number(change.saved)}${unit} · phone ${number(change.phone)}${unit}`));
          }
        }
        const fieldset = element('fieldset', undefined, 'changes');
        fieldset.append(element('legend', 'Choose which readings to keep'), changes,
          element('p', 'Both choices include new events, new days, added readings and new Strong sessions.'));
        for (const [value, text] of [['keep', 'Keep saved readings'], ['phone', 'Use phone updates']]) {
          const label = element('label');
          const radio = element('input');
          radio.type = 'radio';
          radio.name = 'transfer-reading-choice';
          radio.value = value;
          radio.addEventListener('change', () => {
            choice = value;
            confirm.disabled = value === 'keep' && !hasAdditions;
            noChange.hidden = !confirm.disabled;
          });
          label.append(radio, document.createTextNode(` ${text}`));
          fieldset.append(label);
        }
        preview.append(fieldset);
      }
      preview.append(actions, noChange);
      if (incoming.days.length > 3 || incoming.events.length > 3) preview.insertBefore(element('p', 'Showing up to three days and three events from the file.'), list);
      if (!hasAdditions && !result.changes.length) preview.append(element('p', 'Everything in this file is already imported.'));
      message('Review the preview before importing.');
      preview.showModal();
      title.focus({preventScroll:true});
      cancel.addEventListener('click', () => { ++generation; clear(); message('Import cancelled.'); input.focus({preventScroll:true}); });
      confirm.addEventListener('click', async () => {
        if (saving || !draft || !alive) return;
        saving = true;
        confirm.disabled = true;
        cancel.disabled = true;
        input.disabled = true;
        const options = preview.querySelector('fieldset');
        if (options) options.disabled = true;
        message('Saving the import…');
        try {
          const toSave = resolvePreview(draft, choice);
          await ctx.save('transfer', toSave);
          if (!alive) return;
          ++generation;
          clear();
          refresh();
          message('Import saved on this Mac.');
        } catch {
          if (!alive) return;
          ++generation;
          clear();
          message('Could not save the import. Reload the app, then choose the original file again to check it against the latest journal.');
        } finally {
          saving = false;
          input.disabled = false;
          if (alive) input.focus({preventScroll:true});
        }
      });
    } catch (error) {
      if (!alive || token !== generation) return;
      clear();
      message(error instanceof Error ? error.message : 'Could not read this file. Choose another JSON file.');
      status.focus({preventScroll:true});
    }
  });
  return () => { window.removeEventListener('pacefold-transfer-updated', refresh); alive = false; ++generation; draft = null; };
}
