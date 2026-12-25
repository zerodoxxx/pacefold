import {formatMoment, previewFile, resolvePreview, sessionSummary} from './data.js';
import {button, createPanel, openSteady, renderShortcutGuide} from '../shortcut-setup.js';
import {closePanel, formatDay, formatRange} from '../ui.js';
import metrics from './metrics.json' with {type:'json'};
export {sessionSummary, summarize} from './data.js';

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const dayLabel = n => `${n} recorded ${n === 1 ? 'day' : 'days'}`;
const number = n => Number(n).toLocaleString();
// Apple Health totals can be fractional minutes, which would otherwise show as "20.4 m"
export const duration = value => {
  const minutes = Math.round(value);
  if (minutes < 60) return `${minutes} m`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} m` : `${Math.floor(minutes / 60)} h`;
};

export function readingGroups(day) {
  const groups = new Map();
  for (const [field, definition] of Object.entries(metrics)) {
    if (!Object.hasOwn(day, field) || !Number.isFinite(day[field])) continue;
    if (!groups.has(definition.group)) groups.set(definition.group, []);
    const unit = definition.unit === 'count' ? '' : ` ${definition.unit}`;
    const value = definition.unit === 'min' ? duration(day[field]) : `${number(day[field])}${unit}`;
    groups.get(definition.group).push(`${definition.label.toLowerCase()} ${value}`);
  }
  return groups;
}

function sessionDetails(parent, sessions) {
  if (!sessions?.length) return;
  const details = element('details', undefined, 'pf-disclosure');
  details.append(element('summary', `Strong sessions (${sessions.length})`));
  for (const session of sessions) {
    const item = element('details', undefined, 'pf-disclosure');
    item.append(element('summary', `${formatMoment(session.start)}, ${session.sets.length} ${session.sets.length === 1 ? 'set' : 'sets'}`));
    const list = element('ul', undefined, 'samples');
    for (const set of session.sets) list.append(element('li', sessionSummary([set])));
    item.append(list); details.append(item);
  }
  parent.append(details);
}

function readingRow(list, label, records, units = '', format = value => `${number(value)}${units}`) {
  const valid = records.filter(record => typeof record.date === 'string' && Number.isFinite(record.value));
  if (!valid.length) return;
  const dates = new Set(valid.map(record => record.date));
  const newest = valid.reduce((latest, record) => !latest || record.date > latest.date ? record : latest, null);
  const row = element('div', undefined, 'reading');
  const title = element('dt', label);
  const detail = element('dd', `${format(newest.value)} on ${formatDay(newest.date)}`);
  detail.append(element('span', dayLabel(dates.size), 'reading-count'));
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
    readingRow(metricGroups.get(definition.group), definition.label, records, definition.unit === 'count' ? '' : ` ${definition.unit}`, definition.unit === 'min' ? duration : undefined);
  }
  const events = ctx.get('transfer')?.events || [];
  const newestEvent = events.reduce((latest, event) => !latest || Date.parse(event.at) > Date.parse(latest) ? event.at : latest, null);
  const eventRow = element('div', undefined, 'reading');
  eventRow.append(element('dt', 'Quit events'), element('dd', events.length ? `${events.length} ${events.length === 1 ? 'event' : 'events'}, latest ${formatMoment(newestEvent)}` : 'No recorded events'));
  if (events.length) phone.append(eventRow);
  if (phone.childElementCount || metricGroups.size) {
    section.append(element('h3', 'Phone transfer'));
    for (const [group, list] of metricGroups) { const details = element('details', undefined, 'pf-disclosure'); details.append(element('summary', group), list); section.append(details); }
    if (phone.childElementCount) section.append(phone);
  }
  sessionDetails(section, ctx.get('transfer')?.strongSessions || []);
  const history = ctx.history || {};
  const historical = element('dl');
  readingRow(historical, 'Apple sleep', (history.apple?.sleep || []).map(day => ({date: day.date, value: day.minutes})), ' min', duration);
  const steps = history.apple?.steps || [];
  const sources = [...new Set(steps.map(day => day.source))].sort();
  if (!sources.length) readingRow(historical, 'Apple steps', []);
  for (const source of sources) readingRow(historical, `Apple steps (${source})`, steps.filter(day => day.source === source).map(day => ({date: day.date, value: day.count})));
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
  for (const item of ctx.importedSources?.() || []) {
    const description = item.description.replace(/\d{4}-\d{2}-\d{2}/g, day => formatDay(day));
    sources.append(element('dt', item.label), element('dd', description));
  }
  const trends = button('Explore trends');
  trends.addEventListener('click', () => ctx.go('trends'));
  section.append(title,
    element('p', 'Trusted source files are read on this Mac and stay unchanged. Online Coach and goal suggestions share selected details when you ask.'),
    element('h3', 'Add your history'),
    element('p', 'Apple Health (export.xml) and Strong (CSV) are chosen when launching Pacefold: open Choose Pacefold Exports.command in Finder, or restart with --apple and --strong. Files can stay where they are.'),
    element('p', 'On iPhone, open Health, tap your profile picture or initials and choose Export All Health Data. Keep the ZIP intact and unzip a separate copy to get export.xml. In Strong, open Settings and choose Export Strong Data for a CSV.'),
    sources, trends);
  return section;
}

// The steps for the iPhone app when the optional receiver is off.
function pairingSetup(pair) {
  const {panel, heading} = createPanel('Pair your iPhone', 'phone-setup-panel');
  panel.dataset.phoneSetup = '';
  panel.id = 'phone-setup';
  const steps = element('ol');
  const command = element('li', 'Find your Mac’s private IPv4 address in Wi-Fi settings. In Terminal, open the Pacefold project folder and run this command with your address:');
  command.append(element('code', 'python3 -B product/serve.py --open --sync-address 192.168.1.20 --sync-port 8743'));
  steps.append(
    element('li', 'Install the Pacefold iPhone app with Xcode and your Apple signing team using the Apple companion instructions in the Pacefold documentation.'),
    element('li', 'Connect your Mac and iPhone to the same local network.'),
    command,
    element('li', 'Replace 192.168.1.20 with your Mac’s address. Open Phone import in the new app window and choose Pair your iPhone. On your iPhone, open Pacefold, then Local sync and Scan Mac pairing code.'));
  const cancel = button('Cancel', 'quiet');
  cancel.onclick = () => closePanel(panel);
  const footer = element('div', undefined, 'pf-panel__footer');
  footer.append(cancel);
  panel.append(element('p', 'Local pairing is off. Shortcuts works without pairing the Pacefold iPhone app.'), steps, footer);
  pair.setAttribute('aria-expanded', 'false');
  pair.setAttribute('aria-controls', panel.id);
  pair.onclick = () => panel.hidden ? openSteady(pair, panel, heading) : closePanel(panel);
  return panel;
}

export function mount(host, ctx) {
  let alive = true, generation = 0, draft = null, saving = false;
  const header = element('div', undefined, 'pf-page-header');
  header.append(element('h1', 'Phone import'), element('p', 'Bring readings from your iPhone to this Mac.'));
  const pairing = element('section', undefined, 'phone-pairing');
  pairing.dataset.phonePairing = '';
  pairing.dataset.panelGroup = '';
  const pair = button('Pair your iPhone');
  pairing.append(element('h2', 'Pacefold iPhone app'), element('p', 'Connect the Pacefold iPhone app using local sync.'), pair, pairingSetup(pair));
  const guide = renderShortcutGuide();
  const shortcuts = element('section', undefined, 'shortcut-setup');
  shortcuts.dataset.shortcuts = '';
  shortcuts.append(element('h3', 'Connect to this Mac'),
    element('p', 'The Shortcuts receiver is unavailable in this session. Open Pacefold.app on your Mac, then open Phone import in the new window and choose Set up iPhone sync.'));
  guide.insertBefore(shortcuts, guide.querySelector('[data-downloads]'));

  const manual = element('section', undefined, 'file-import');
  manual.dataset.panelGroup = '';
  const field = element('div', undefined, 'pf-field');
  const label = element('label', 'Choose a JSON file');
  const input = element('input');
  input.type = 'file';
  input.id = 'transfer-file';
  input.accept = '.json,application/json';
  label.htmlFor = input.id;
  const hint = element('p', 'The file stays on this Mac. Maximum size is 2 MiB.', 'pf-field__hint');
  hint.id = 'transfer-file-hint';
  const status = element('p', '', 'status');
  status.id = 'transfer-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.tabIndex = -1;
  input.setAttribute('aria-describedby', `${hint.id} ${status.id}`);
  field.append(label, input, hint);
  const preview = element('section', undefined, 'pf-panel preview');
  preview.id = 'transfer-preview';
  preview.setAttribute('aria-labelledby', 'transfer-preview-title');
  preview.hidden = true;
  input.setAttribute('aria-controls', preview.id);
  const other = button('Apple Health and Strong instructions', 'quiet');
  other.dataset.openHistory = '';
  manual.append(element('h2', 'Import a file instead'), element('p', 'Choose a JSON export from your iPhone. You can review it before importing.'),
    field, status, preview, other);

  const current = element('div');
  const links = element('div', undefined, 'links');
  const insights = button('View insights');
  const quit = button('View quit log');
  insights.addEventListener('click', () => ctx.go('insights'));
  quit.addEventListener('click', () => ctx.go('quit'));
  links.append(insights, quit);
  host.replaceChildren(header, guide, pairing, manual, current, links, importedHistory(ctx));
  const refresh = () => current.replaceChildren(coverage(ctx));
  const message = text => {status.textContent = text;};
  // Closes the review without reporting a cancellation: the file was saved, replaced or rejected.
  const clear = () => {
    draft = null;
    closePanel(preview, {restoreFocus:false});
    preview.replaceChildren();
    input.value = '';
  };
  // Cancel and Escape discard the preview. ui.js returns focus to the file choice.
  preview.addEventListener('close', () => {
    preview.replaceChildren();
    if (!draft) return;
    ++generation;
    draft = null;
    message('Import cancelled.');
  });
  // Registered before openPanel's own Escape handler, so a save in progress keeps the review open.
  preview.addEventListener('keydown', event => { if (saving && event.key === 'Escape') event.preventDefault(); });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || preview.hidden || saving) return;
    event.preventDefault();
    closePanel(preview);
  });
  refresh();
  window.addEventListener('pacefold-transfer-updated', refresh);

  input.addEventListener('change', async () => {
    const selected = input.files?.[0];
    const token = ++generation;
    clear();
    if (!selected) { message(''); return; }
    message('Checking the selected file…');
    try {
      const result = await previewFile(selected, ctx.previewTransfer ? ctx.previewTransfer() : ctx.get('transfer'));
      if (!alive || token !== generation) return;
      draft = result;
      const incoming = result.incoming;
      const dates = incoming.days.map(day => day.date).sort();
      const title = element('h3', 'Review this import', 'pf-panel__title');
      title.id = 'transfer-preview-title';
      title.tabIndex = -1;
      const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
      const counts = element('p', `${plural(result.addedDays, 'new day')}, ${plural(result.updatedDays, 'day')} with added readings, ${plural(result.addedEvents, 'new event')}, ${plural(result.addedSessions || 0, 'new Strong session')}, ${plural(result.duplicates, 'unchanged record')}.`);
      const range = element('p', dates.length ? `Phone day range ${formatRange(dates[0], dates.at(-1))}.` : 'No daily readings in this file.');
      const list = element('ul', undefined, 'samples');
      for (const day of incoming.days.slice(0, 3)) {
        const fields = [...readingGroups(day)].flatMap(([, values]) => values);
        list.append(element('li', `${formatDay(day.date)}: ${fields.join(', ') || 'no readings'}`));
      }
      for (const event of incoming.events.slice(0, 3)) {
        const trigger = event.trigger === undefined ? '' : `, trigger ${event.trigger.slice(0, 200)}${event.trigger.length > 200 ? '…' : ''}`;
        const intensity = event.intensity === undefined ? '' : `, intensity ${event.intensity}`;
        const count = event.count === undefined ? '' : `, count ${event.count}`;
        list.append(element('li', `${formatMoment(event.at)}: ${event.kind}${trigger}${intensity}${count}`));
      }
      const confirm = button('Import', 'primary');
      const hasAdditions = !!(result.addedDays || result.updatedDays || result.addedEvents || result.addedSessions);
      let choice;
      confirm.disabled = !hasAdditions || result.changes.length > 0;
      const cancel = button('Cancel', 'quiet');
      const actions = element('div', undefined, 'pf-panel__footer');
      actions.append(cancel, confirm);
      preview.append(title, counts);
      preview.append(range);
      if (incoming.days.length > 3 || incoming.events.length > 3) preview.append(element('p', 'Showing up to three days and three events from the file.'));
      preview.append(list);
      sessionDetails(preview, incoming.strongSessions || []);
      const noChange = element('p', 'Keeping the saved readings would make no changes.');
      noChange.hidden = true;
      if (result.changes.length) {
        const changes = element('ul', undefined, 'samples');
        for (const change of result.changes) {
          if (change.field === 'strongSessions') {
            const item = element('li', `${formatMoment(change.date)}, Strong session`);
            item.append(element('p', `Saved: ${sessionSummary(change.saved)}`), element('p', `Phone: ${sessionSummary(change.phone)}`));
            changes.append(item);
          } else {
            const definition = metrics[change.field];
            const unit = definition.unit === 'count' ? '' : ` ${definition.unit}`;
            changes.append(element('li', `${formatDay(change.date)}, ${definition.label}: saved ${number(change.saved)}${unit}, phone ${number(change.phone)}${unit}`));
          }
        }
        const fieldset = element('fieldset', undefined, 'changes');
        fieldset.append(element('legend', 'Choose which readings to keep'), changes,
          element('p', 'Both choices include new events, new days, added readings and new Strong sessions.'));
        for (const [value, text] of [['keep', 'Keep saved readings'], ['phone', 'Use phone updates']]) {
          const option = element('label', undefined, 'pf-checklist__option');
          const radio = element('input');
          radio.type = 'radio';
          radio.name = 'transfer-reading-choice';
          radio.value = value;
          radio.addEventListener('change', () => {
            choice = value;
            confirm.disabled = value === 'keep' && !hasAdditions;
            noChange.hidden = !confirm.disabled;
          });
          option.append(radio, document.createTextNode(text));
          fieldset.append(option);
        }
        preview.append(fieldset);
      }
      if (!hasAdditions && !result.changes.length) preview.append(element('p', 'Everything in this file is already imported.'));
      preview.append(noChange, actions);
      message('Review the preview before importing.');
      openSteady(input, preview, preview.querySelector('input[type=radio]') || title);
      cancel.addEventListener('click', () => closePanel(preview));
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
