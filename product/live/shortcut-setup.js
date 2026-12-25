import {METRICS, formatReading} from './transfer/data.js';

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

function sessionPreview(sessions) {
  const wrap = element('div', undefined, 'shortcut-session-preview');
  const rows = [];
  for (const session of sessions) {
    for (const set of session.sets || []) rows.push({start: session.start, ...set});
  }
  const description = element('p', `${sessions.length.toLocaleString()} workouts, ${rows.length.toLocaleString()} sets`);
  const list = element('ol');
  const paging = element('div', undefined, 'shortcut-page-controls');
  const previous = element('button', 'Previous sets'); previous.type = 'button';
  const page = element('span');
  page.setAttribute('role', 'status');
  const next = element('button', 'Next sets'); next.type = 'button';
  let offset = 0;
  function render() {
    list.replaceChildren();
    for (const row of rows.slice(offset, offset + 30)) {
      const reps = row.reps == null ? 'repetitions unknown' : `${row.reps} repetitions`;
      const load = row.load == null ? 'load unknown' : `load ${row.load} (unit unknown)`;
      list.append(element('li', `${row.start} · ${row.exercise} · ${reps} · ${load}`));
    }
    previous.disabled = offset === 0;
    next.disabled = offset + 30 >= rows.length;
    page.textContent = rows.length ? `Sets ${offset + 1}–${Math.min(offset + 30, rows.length)} of ${rows.length}` : 'No sets';
  }
  previous.onclick = () => { offset = Math.max(0, offset - 30); render(); if (previous.disabled) next.focus({preventScroll:true}); };
  next.onclick = () => { offset += 30; render(); if (next.disabled) previous.focus({preventScroll:true}); };
  paging.append(previous, page, next);
  paging.hidden = rows.length <= 30;
  wrap.append(description, list, paging);
  render();
  return wrap;
}

export function renderShortcutGuide() {
  const more = element('section', undefined, 'shortcut-guide');
  more.append(element('h2', 'Sync with Apple Shortcuts'),
    element('p', 'Connect your iPhone to this Mac to share Health readings and Strong workouts.'));
  const healthLink = element('a', 'Health', 'shortcut-download');
  healthLink.href = '/sync-health.shortcut'; healthLink.download = 'Sync Pacefold Health.shortcut';
  healthLink.setAttribute('aria-label', 'Download Sync Pacefold Health, experimental');
  const activityLink = element('a', 'Activity', 'shortcut-download');
  activityLink.href = '/sync-activity.shortcut'; activityLink.download = 'Sync Pacefold Activity.shortcut';
  activityLink.setAttribute('aria-label', 'Download Sync Pacefold Activity');
  const strongLink = element('a', 'Strong', 'shortcut-download');
  strongLink.href = '/share-strong.shortcut'; strongLink.download = 'Share Strong to Pacefold.shortcut';
  strongLink.setAttribute('aria-label', 'Download Share Strong to Pacefold');
  const stepsLink = element('a', 'Steps', 'shortcut-download');
  stepsLink.href = '/sync-pacefold.shortcut'; stepsLink.download = 'Sync Pacefold.shortcut';
  stepsLink.setAttribute('aria-label', 'Download Sync Pacefold for steps');
  const links = element('div', undefined, 'shortcut-option-links'); links.append(healthLink, activityLink, strongLink, stepsLink);
  const steps = element('ol', undefined, 'shortcut-guide-steps');
  steps.append(
    element('li', 'Open Pacefold.app on your Mac, then choose Set up iPhone sync in Phone import to find your Mac Host and User. Keep Pacefold open, your Mac awake and both devices on a local connection.'),
    element('li', 'Download the shortcuts here and AirDrop them to your iPhone. Open each in Shortcuts, choose Add Shortcut and enter the Host and User shown in setup. Approve the iPhone public key in Pacefold.'),
    element('li', 'Run Activity or Health and allow Health access. Compare the first readings before saving. To share workouts, export the CSV in Strong and choose Share Strong to Pacefold.')
  );
  const picker = element('dialog', undefined, 'shortcut-measurements');
  picker.setAttribute('aria-label', 'Choose Health measurements');
  const openPicker = element('button', 'Choose Health measurements'); openPicker.type = 'button';
  const closePicker = element('button', 'Close'); closePicker.type = 'button';
  openPicker.onclick = () => picker.showModal();
  closePicker.onclick = () => picker.close();
  picker.addEventListener('close', () => { if (!picker.open) openPicker.focus({preventScroll:true}); });
  const pickerList = element('fieldset', undefined, 'shortcut-measurements-list');
  pickerList.append(element('legend', 'Measurements to include'));
  const defaults = new Set(['Steps', 'Resting Heart Rate', 'Heart Rate Variability', 'Active Calories', 'Walking + Running Distance']);
  const names = [...Object.values(METRICS).filter(metric => metric.picker).map(metric => metric.picker), 'Sleep'];
  const selection = element('textarea'); selection.readOnly = true; selection.rows = 3;
  selection.setAttribute('aria-label', 'Selected Health measurements');
  const copySelection = element('button', 'Copy selection'); copySelection.type = 'button';
  const choices = names.map(name => {
    const label = element('label');
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = defaults.has(name);
    label.append(checkbox, document.createTextNode(name)); pickerList.append(label);
    return {name, checkbox};
  });
  function updateSelection() {
    selection.value = choices.filter(choice => choice.checkbox.checked).map(choice => choice.name).join(', ');
    copySelection.disabled = !selection.value;
    copySelection.textContent = 'Copy selection';
  }
  pickerList.addEventListener('change', updateSelection);
  copySelection.onclick = async () => {
    try { await navigator.clipboard.writeText(selection.value); copySelection.textContent = 'Copied'; }
    catch { selection.focus({preventScroll:true}); selection.select(); copySelection.textContent = 'Select text to copy'; }
  };
  updateSelection();
  picker.append(element('h3', 'Choose Health measurements'),
    element('p', 'The replacement Health shortcut includes the default measurements below. To change them, select your measurements and copy the list. On your iPhone, open Shortcuts, tap … on Sync Pacefold Health, and replace the list in the first Text action. You can use your existing Mac connection.'),
    element('p', 'If a selected measurement shows No Samples Found, remove its name and the adjacent comma from the first Text action, or copy an updated selection here. Then run the shortcut again. Choices here reset when you reload this page.'),
    pickerList, selection, copySelection, closePicker);
  const help = element('dialog', undefined, 'shortcut-help');
  help.setAttribute('aria-label', 'How to use these shortcuts');
  const openHelp = element('button', 'How to use these shortcuts'); openHelp.type = 'button';
  const closeHelp = element('button', 'Close'); closeHelp.type = 'button';
  openHelp.onclick = () => help.showModal();
  closeHelp.onclick = () => help.close();
  help.addEventListener('close', () => { if (!help.open) openHelp.focus({preventScroll:true}); });
  help.append(element('h3', 'How to use these shortcuts'),
    element('p', 'Install these shortcuts once on your iPhone. Use the same Mac name, account, port and SSH key as Sync Pacefold. If already connected, select Show setup details for the values.'),
    element('p', 'Sync Pacefold Health is experimental. Download the replacement and install it on your iPhone once. Allow the requested Health access. Each new measurement needs a first comparison before saving.'),
    element('p', 'To share Strong details, open Strong Settings, choose Export Strong Data and select Share Strong to Pacefold from the share sheet. This is a separate action.'),
    element('p', 'The Strong export travels over your encrypted local connection and is processed in memory. Pacefold retains session time, exercises, repetitions and load. Load units are not assumed. Your original export is not deleted.'), closeHelp);
  const actions = element('div', undefined, 'shortcut-guide-actions'); actions.append(openPicker, openHelp);
  more.append(element('h3', 'Download shortcuts'), links, steps, element('p', 'Health supports additional measurements and is experimental. Leave unavailable measurements out. Activity and the original steps shortcut remain available.', 'shortcut-note'), actions, picker, help);
  return more;
}

export function mountShortcutSetup(host, app) {
  const section = element('section', undefined, 'shortcut-setup');
  section.dataset.shortcuts = '';
  const title = element('h2', 'Sync from iPhone');
  const intro = element('p', 'Use Shortcuts to send health summaries from your iPhone. Keep Pacefold open and your Mac awake.');
  const status = element('p', '', 'shortcut-status');
  status.setAttribute('role', 'status');
  const omissions = element('p', '', 'shortcut-note');
  omissions.setAttribute('role', 'status');
  const start = element('button', 'Set up iPhone sync', 'primary');
  start.type = 'button';
  const dialog = element('dialog', undefined, 'shortcut-dialog');
  const wizard = element('div', undefined, 'shortcut-wizard');
  wizard.hidden = true;
  dialog.append(wizard);
  const progress = element('p', '', 'shortcut-progress');
  const panels = [];
  const controls = element('div', undefined, 'shortcut-controls');
  const back = element('button', 'Back'); back.type = 'button';
  const next = element('button', 'Continue'); next.type = 'button';
  const cancel = element('button', 'Close setup'); cancel.type = 'button';
  controls.append(back, next, cancel);
  const progressTrack = element('div', undefined, 'shortcut-progress-track');
  progressTrack.setAttribute('aria-hidden', 'true');
  const segments = Array.from({length: 4}, () => element('span'));
  progressTrack.append(...segments);
  wizard.append(progress, progressTrack);
  for (let i = 0; i < 4; i++) {
    const panel = element('div', undefined, 'shortcut-step');
    wizard.append(panel); panels.push(panel);
  }
  wizard.append(controls);
  const connected = element('div', undefined, 'shortcut-connected');
  const connection = element('p');
  const retry = element('button', 'Try connection again'); retry.type = 'button';
  const showDetails = element('button', 'Show setup details'); showDetails.type = 'button';
  const revoke = element('button', 'Remove iPhone connection'); revoke.type = 'button';
  retry.onclick = () => app.action('retry');
  revoke.onclick = () => { if (window.confirm('Remove this iPhone connection? Your saved readings will stay on this Mac.')) app.action('revoke'); };
  connected.append(connection, showDetails, retry, revoke);
  const review = element('div', undefined, 'shortcut-review');
  review.setAttribute('aria-live', 'polite');
  const coverage = element('details', undefined, 'shortcut-health-coverage');
  coverage.hidden = true;
  const coverageTitle = element('summary', 'Last Health transfer');
  const coverageContent = element('div');
  coverage.append(coverageTitle, coverageContent);
  section.append(title, intro, start, dialog, connected, status, omissions, coverage, review);
  const original = host.querySelector('[data-shortcuts]');
  if (original) original.replaceWith(section); else host.prepend(section);

  panels[0].append(element('h3', 'Add the shortcut to your iPhone'),
    element('p', 'Download on this Mac, then share the shortcut to your iPhone with AirDrop. On your iPhone, open it and tap Add Shortcut.'),
    element('p', 'On your iPhone, replace the example Host and User values with the ones below. Tap Next for each prompt and do not skip setup. This one-time transfer contains instructions only.'));
  const download = element('a', 'Download Sync Pacefold', 'shortcut-download');
  download.href = '/sync-pacefold.shortcut'; download.download = 'Sync Pacefold.shortcut';
  panels[0].append(download);

  panels[1].append(element('h3', 'Connect the shortcut to this Mac'),
    element('p', 'AirDrop the downloaded shortcut to your iPhone and open it in Shortcuts. It asks for Host and User only. Replace the examples with the values below and tap Next for each. Port 8744 is already set. After installation, select Continue here to allow your iPhone to connect.'));
  const fields = {};
  function makeValues(panel, entries) {
    const values = element('dl', undefined, 'shortcut-values');
    for (const [id, label] of entries) {
      const row = element('div', undefined, 'shortcut-value');
      const dt = element('dt', label); const dd = element('dd');
      const output = element('span', 'Not available. Check Wi-Fi.');
      const copy = element('button', 'Copy'); copy.type = 'button'; copy.disabled = true;
      copy.setAttribute('aria-label', `Copy ${label.toLowerCase()}`);
      const field = {output, copy, value: ''};
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(field.value); copy.textContent = 'Copied'; }
        catch { copy.textContent = 'Select text to copy'; }
      };
      (fields[id] ||= []).push(field); dd.append(output, copy); row.append(dt, dd); values.append(row);
    }
    panel.append(values);
  }
  const entries = [['host', 'Host (Mac local name)'], ['user', 'User (Mac account name)']];
  makeValues(panels[0], entries);
  makeValues(panels[1], entries);
  const customPort = element('p', '', 'shortcut-note'); customPort.hidden = true;
  panels[1].append(customPort);
  panels[1].append(element('p', 'If the Mac name does not connect, use the local address shown below. Both devices need a working local connection.', 'shortcut-note'));
  const address = element('p', '', 'shortcut-address'); panels[1].append(address);

  panels[2].append(element('h3', 'Allow your iPhone to connect'),
    element('p', 'On your iPhone, open Shortcuts. Tap the three dots on Sync Pacefold and scroll to Run Script over SSH. Choose Authentication, select SSH Key, then generate an Ed25519 key and tap Copy Public Key.'),
    element('p', 'Paste the public key below using Universal Clipboard, or share the public key text to this Mac with AirDrop. Do not paste a private key or your password.'));
  const label = element('label', 'Public key from your iPhone'); label.htmlFor = 'shortcut-public-key';
  const key = element('textarea'); key.id = 'shortcut-public-key'; key.rows = 3; key.spellcheck = false; key.autocomplete = 'off';
  key.placeholder = 'ssh-ed25519 …';
  const error = element('p', '', 'shortcut-error'); error.setAttribute('role', 'alert');
  const authorize = element('button', 'Allow this iPhone', 'primary'); authorize.type = 'button';
  authorize.onclick = () => {
    const value = key.value.trim();
    if (!/^ssh-ed25519\s+[A-Za-z0-9+/]+={0,3}(?:\s+[^\r\n]+)?$/.test(value) || /PRIVATE KEY/.test(value)) {
      error.textContent = 'Paste one public key beginning with ssh-ed25519. Never paste a private key.'; key.focus({preventScroll:true}); return;
    }
    error.textContent = ''; app.action('authorize', {key: value});
  };
  panels[2].append(label, key, error, authorize, element('p', 'Keep your configured shortcut private. It can contain your connection key.', 'shortcut-note'));

  panels[3].append(element('h3', 'Check the connection'),
    element('p', 'On your iPhone, run Sync Pacefold and allow access to Steps. If Shortcuts asks you to verify this Mac, compare the fingerprint with the one below before accepting.'),
    element('p', 'Check the first count against today’s total in Health. Watch and iPhone records can overlap. We will ask you to confirm that they match before adding it.'),
    element('p', 'If the shortcut says it needs one step total, check today’s Steps in Health and allow Shortcuts to read Steps. It needs one grouped result. The message does not mean your count is zero and does not test the connection.', 'shortcut-note'));
  const fingerprint = element('p', 'Mac fingerprint will appear when the connection is ready.', 'shortcut-fingerprint');
  panels[3].append(fingerprint, element('p', 'Your iPhone and Mac must be connected locally. Personal Hotspot support still needs testing.', 'shortcut-note'));
  const check = element('button', 'Check connection'); check.type = 'button'; check.onclick = () => app.poll(); panels[3].append(check);

  // The examples are visual landmarks. The real controls remain in the instructions.
  const examples = [
    ['From this Mac', 'Sync Pacefold', 'AirDrop to iPhone', 'On your iPhone', 'Add Shortcut'],
    ['On your iPhone', 'Connect to Mac', 'Mac name', 'Account name', 'Continue'],
    ['On your iPhone', 'Run Script over SSH', 'Authentication   SSH Key', 'Ed25519', 'Copy Public Key'],
    ['On your iPhone', 'Health', 'Today’s steps', 'Compare with Pacefold', 'Check before saving']
  ];
  panels.forEach((panel, index) => {
    const content = element('div', undefined, 'shortcut-step-content');
    while (panel.firstChild) content.append(panel.firstChild);
    const visual = element('div', undefined, 'shortcut-example');
    visual.setAttribute('aria-hidden', 'true');
    const [caption, heading, ...rows] = examples[index];
    const screen = element('div', undefined, 'shortcut-example-screen');
    screen.append(element('span', caption, 'shortcut-example-caption'), element('strong', heading, 'shortcut-example-heading'));
    for (const row of rows) screen.append(element('span', row, 'shortcut-example-row'));
    visual.append(screen);
    panel.append(content, visual);
  });

  let step = 0, current = {}, reviewSignature = '', coverageSignature = '', keyboard = false;
  section.addEventListener('keydown', event => { if (event.key === 'Tab' || event.key === 'Enter' || event.key === ' ') keyboard = true; });
  section.addEventListener('pointerdown', () => { keyboard = false; });
  function showStep() {
    progress.textContent = `Step ${step + 1} of 4`;
    segments.forEach((segment, i) => segment.classList.toggle('is-active', i <= step));
    panels.forEach((panel, i) => { panel.hidden = i !== step; });
    back.hidden = step === 0; next.hidden = step === 3 || (step === 2 && !current.paired); next.disabled = false;
    next.textContent = step === 2 ? 'Continue to check' : 'Continue';
  }
  let opener = start;
  function openWizard(trigger, initialStep) {
    opener = trigger; wizard.hidden = false; step = initialStep; showStep(); dialog.showModal(); focusHeading();
  }
  start.onclick = () => openWizard(start, 0);
  showDetails.onclick = () => openWizard(showDetails, 1);
  function focusHeading() { if (keyboard) { const heading = panels[step].querySelector('h3'); heading.tabIndex = -1; heading.focus({preventScroll:true}); } }
  download.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    step = 1;
    showStep();
    const heading = panels[step].querySelector('h3');
    heading.tabIndex = -1;
    heading.focus({preventScroll:true});
  });
  back.onclick = () => { step = Math.max(0, step - 1); showStep(); focusHeading(); };
  next.onclick = () => { step = Math.min(3, step + 1); showStep(); focusHeading(); };
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    wizard.hidden = true; start.hidden = !!current.paired; key.value = '';
    if (opener.isConnected && !opener.hidden) opener.focus({preventScroll:true});
  });
  cancel.onclick = () => dialog.close();
  showStep();

  return state => {
    if (!section.isConnected) return;
    const newlyPaired = !current.paired && state.paired;
    const newlySaved = !current.lastSync && state.lastSync;
    const newlyRevoked = current.paired && !state.paired && state.error !== 'revoke';
    current = {...state};
    const generic = ['No phone paired.', 'Phone connected for local sync.'];
    const errors = {
      revoke: 'Receiver stopped, but removal couldn’t be saved. Try Remove again before restarting.',
      network: 'Connect your Mac to Wi-Fi, then try the connection again.',
      start: 'The connection could not start. Check your Wi-Fi and try again.',
      locked: 'Another Pacefold window is using this connection. Close it, then try again.',
      busy: 'A reading is waiting for review. Review or discard it before connecting another iPhone.',
      unsupported: 'This Mac cannot start the iPhone connection. You can still import a file below.'
    };
    status.textContent = errors[state.error] || (generic.includes(state.message) ? '' : (state.message || ''));
    status.hidden = !status.textContent;
    omissions.hidden = !state.skipped;
    omissions.textContent = state.skipped ? `${state.skipped} ${state.skipped === 1 ? 'measurement' : 'measurements'} could not be read or used. Check Health access and units on your iPhone. Other available readings can still sync.` : '';
    coverage.hidden = !Array.isArray(state.healthFields);
    if (!coverage.hidden) {
      const signature = JSON.stringify(state.healthFields);
      if (signature !== coverageSignature) {
        coverageSignature = signature;
        const available = new Set(state.healthFields);
        const fields = Object.keys(METRICS).filter(field => METRICS[field].kind !== 'manual');
        const included = fields.filter(field => available.has(field)).map(field => METRICS[field].label);
        const missing = fields.filter(field => !available.has(field)).map(field => METRICS[field].label);
        coverageContent.replaceChildren(
          element('h4', 'Included'), element('p', included.length ? included.join(', ') : 'No catalog measurements included.'),
          element('h4', 'Unavailable or not requested'), element('p', missing.length ? missing.join(', ') : 'All catalog measurements were included.')
        );
      }
    }
    if (state.error === 'key') error.textContent = 'This key could not be accepted. Copy the public key from your iPhone and try again.';
    else if (state.error) error.textContent = '';
    if (state.paired && !state.error) key.value = '';
    if (newlyRevoked) {
      const focusedInside = wizard.contains(document.activeElement) || connected.contains(document.activeElement);
      if (dialog.open) dialog.close();
      wizard.hidden = true; step = 0; key.value = ''; start.hidden = false;
      if (focusedInside) start.focus({preventScroll:true});
    }
    if (wizard.hidden) start.hidden = !!state.paired || state.error === 'revoke';
    if (newlyPaired && !wizard.hidden && step === 2) { step = 3; showStep(); focusHeading(); }
    else showStep();
    if (newlySaved) {
      const focusedInside = wizard.contains(document.activeElement);
      if (dialog.open) dialog.close();
      wizard.hidden = true;
      if (focusedInside && state.paired) showDetails.focus({preventScroll:true});
    }
    authorize.disabled = !!state.busy || !!state.paired;
    for (const id of ['host', 'user']) {
      const value = state[id] == null ? '' : String(state[id]);
      for (const field of fields[id]) {
        field.value = value;
        field.output.textContent = value || 'Not available. Check Wi-Fi.'; field.copy.disabled = !value;
      }
    }
    customPort.hidden = !state.port || Number(state.port) === 8744;
    customPort.textContent = customPort.hidden ? '' : `This Mac uses port ${state.port}. After importing, edit Port in Run Script over SSH on your iPhone to match.`;
    address.textContent = state.address ? `Local address: ${state.address}` : 'Local address will appear when available.';
    fingerprint.textContent = state.hostFingerprint ? `Mac fingerprint: ${state.hostFingerprint}` : 'Mac fingerprint will appear when the connection is ready.';
    connected.hidden = !state.paired && state.error !== 'revoke';
    const date = state.lastSync ? new Date(state.lastSync) : null;
    const lastSaved = date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
    connection.textContent = state.error === 'revoke' ? '' : state.running ? (lastSaved ? `Ready. Last saved transfer: ${lastSaved}` : 'Ready for the first transfer.') : 'Connection is not ready. Check Wi-Fi and try again.';
    retry.hidden = !!state.running || state.error === 'revoke';
    showDetails.hidden = state.error === 'revoke';
    const sig = JSON.stringify([state.firstReading, state.knownFields, state.strongReview, state.skipped, state.changes, state.hasPending]);
    if (sig === reviewSignature) return;
    reviewSignature = sig; review.replaceChildren();
    if (state.strongReview?.length) {
      review.append(element('h3', 'Review Strong workouts'), element('p', 'Check these sessions before adding them. Load units are unknown. Cancel to keep your saved journal unchanged.'));
      review.append(sessionPreview(state.strongReview));
      const accept = element('button', 'Add Strong workouts', 'primary'); accept.type = 'button'; accept.onclick = () => app.confirmFirst();
      const discard = element('button', 'Discard reading'); discard.type = 'button'; discard.onclick = () => { if (window.confirm('Discard this pending transfer?')) app.action('discard'); };
      review.append(accept, discard);
    } else if (state.firstReading) {
      const readings = Object.keys(METRICS).filter(field => Object.hasOwn(state.firstReading, field));
      review.append(element('h3', 'Check your first reading'), element('p', `Compare these readings for ${state.firstReading.date} with Health on your iPhone. Watch and iPhone records can overlap. If a reading differs, discard this transfer so nothing is saved.`));
      const list = element('ul');
      for (const field of readings) list.append(element('li', formatReading(field, state.firstReading[field])));
      review.append(list);
      const accept = element('button', 'Matches Health', 'primary'); accept.type = 'button'; accept.onclick = () => app.confirmFirst();
      const discard = element('button', 'Discard reading'); discard.type = 'button'; discard.onclick = () => { if (window.confirm('Discard this pending reading?')) app.action('discard'); };
      review.append(accept, discard);
    } else if (state.changes?.length) {
      review.append(element('h3', 'Choose which reading to keep'));
      const list = element('ul');
      for (const change of state.changes) {
        if (change.field === 'strongSessions') {
          const row = element('li', `${change.date}: Strong workout changed`);
          row.append(element('p', 'Saved sets'), sessionPreview([{start: change.date, sets: change.saved}]),
            element('p', 'Incoming sets'), sessionPreview([{start: change.date, sets: change.phone}]));
          list.append(row);
        } else {
          list.append(element('li', `${change.date}: saved ${formatReading(change.field, change.saved)}; iPhone ${formatReading(change.field, change.phone)}`));
        }
      }
      const keep = element('button', 'Keep saved reading'); keep.type = 'button'; keep.onclick = () => app.choose('keep');
      const phone = element('button', 'Use iPhone reading', 'primary'); phone.type = 'button'; phone.onclick = () => app.choose('phone');
      review.append(list, keep, phone);
    } else if (state.hasPending && (state.error || !state.paired)) {
      const discard = element('button', 'Discard pending reading'); discard.type = 'button'; discard.onclick = () => { if (window.confirm('Discard this pending reading?')) app.action('discard'); }; review.append(discard);
    }
  };
}
