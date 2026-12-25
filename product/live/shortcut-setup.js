import {METRICS, formatMoment, formatReading} from './transfer/data.js';
import {closePanel, formatDay, initChecklist, openPanel} from './ui.js';

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
export const button = (text, variant = 'secondary', small = false) => {
  const node = element('button', text, `pf-btn pf-btn--${variant}${small ? ' pf-btn--sm' : ''}`);
  node.type = 'button';
  return node;
};

export function createPanel(title, name) {
  const panel = element('section', undefined, `pf-panel ${name}`);
  const heading = element('h3', title, 'pf-panel__title');
  heading.id = `${name}-title`; heading.tabIndex = -1;
  panel.setAttribute('aria-labelledby', heading.id);
  panel.hidden = true;
  panel.append(heading);
  return {panel, heading};
}

// Opening keeps the control that was used where it is, so the focus moves must not scroll the page.
export function openSteady(trigger, panel, target) {
  const {scrollX, scrollY} = window;
  openPanel(trigger, panel);
  target?.focus({preventScroll:true});
  window.scrollTo(scrollX, scrollY);
}

// An action that cannot be undone asks first, in a row in place of its control. Returns a way to withdraw the question.
export function askFirst(trigger, sentence, actionLabel, run, anchor = trigger) {
  let row;
  const withdraw = () => { row?.remove(); row = undefined; anchor.hidden = false; };
  trigger.addEventListener('click', () => {
    row = element('div', undefined, 'pf-confirm');
    const cancel = button('Cancel', 'quiet'), confirm = button(actionLabel, 'danger');
    cancel.onclick = () => { withdraw(); trigger.focus({preventScroll:true}); };
    confirm.onclick = () => { withdraw(); trigger.focus({preventScroll:true}); run(); };
    row.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); cancel.onclick();
    });
    row.append(element('p', sentence), cancel, confirm);
    anchor.hidden = true; anchor.after(row); cancel.focus({preventScroll:true});
  });
  return () => { if (row) withdraw(); };
}

function sessionPreview(sessions) {
  const wrap = element('div', undefined, 'shortcut-session-preview');
  const rows = [];
  for (const session of sessions) {
    for (const set of session.sets || []) rows.push({start: session.start, ...set});
  }
  const description = element('p', `${sessions.length.toLocaleString()} workouts, ${rows.length.toLocaleString()} sets`);
  const list = element('ol');
  const paging = element('div', undefined, 'shortcut-page-controls');
  const previous = button('Previous sets', 'secondary', true);
  const page = element('span');
  page.setAttribute('role', 'status');
  const next = button('Next sets', 'secondary', true);
  let offset = 0;
  function render() {
    list.replaceChildren();
    for (const row of rows.slice(offset, offset + 30)) {
      const reps = row.reps == null ? 'repetitions unknown' : `${row.reps} repetitions`;
      const load = row.load == null ? 'load unknown' : `load ${row.load} (unit unknown)`;
      list.append(element('li', `${formatMoment(row.start)}: ${row.exercise}, ${reps}, ${load}`));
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

const callout = () => {
  const node = element('div');
  node.style.cssText = 'padding:12px 14px;border-radius:var(--pf-radius);background:var(--pf-tint);font-size:var(--pf-text-sm)';
  return node;
};

const shortcutDownload = (text, path, file, label, updated) => {
  const link = element('a', text, 'pf-btn pf-btn--secondary shortcut-download');
  link.href = path; link.download = file;
  link.setAttribute('aria-label', label);
  if (updated) {
    const tag = element('span', 'Updated');
    tag.style.cssText = 'padding:1px 8px;border-radius:var(--pf-radius-pill);background:var(--pf-tint);color:var(--pf-accent-ink);font-size:var(--pf-text-xs);font-weight:600';
    link.append(tag);
  }
  return link;
};

// The full export comes first. Once a preset has a day to catch up from, the steps fold away.
function fillExportGuide(host, started) {
  const steps = element('ol');
  steps.append(...[
    'On your iPhone, open Health, tap your profile picture or initials, then choose Export All Health Data.',
    'AirDrop the ZIP privately to this Mac.',
    'Keep the ZIP intact. Unzip a separate copy and keep export.xml.',
    'Stop Pacefold, then open Choose Pacefold Exports.command and select export.xml for this session.',
    'Check that Imported history on this page shows your Apple Health dates.'
  ].map(text => element('li', text)));
  const box = started ? element('details', undefined, 'pf-disclosure') : callout();
  if (started) box.append(element('summary', 'How to start with a full Apple Health export'));
  box.append(element('strong', 'Before you set up Health sync'),
    element('p', 'Start with a full Apple Health export. Searching years of history in a Shortcut can take a very long time or make it appear stuck.'),
    steps,
    element('p', 'Pacefold reads supported daily summaries from export.xml and never changes the file. Don’t use Choose a JSON file for this export.', 'shortcut-note'));
  host.replaceChildren(box);
}

export function renderShortcutGuide() {
  const more = element('section', undefined, 'shortcut-guide');
  more.dataset.panelGroup = '';
  const exportGuide = element('div');
  exportGuide.dataset.exportGuide = '';
  fillExportGuide(exportGuide, false);
  more.append(element('h2', 'Sync with Apple Shortcuts'),
    element('p', 'Connect your iPhone to this Mac to share Health readings and Strong workouts.'), exportGuide);
  const links = element('div', undefined, 'shortcut-option-links');
  links.append(
    shortcutDownload('Health', '/sync-health.shortcut', 'Sync Pacefold Health.shortcut', 'Download Health shortcut, updated replacement, experimental', true),
    shortcutDownload('Activity', '/sync-activity.shortcut', 'Sync Pacefold Activity.shortcut', 'Download Activity shortcut, updated replacement', true),
    shortcutDownload('Strong', '/share-strong.shortcut', 'Share Strong to Pacefold.shortcut', 'Download Share Strong to Pacefold'),
    shortcutDownload('Steps', '/sync-pacefold.shortcut', 'Sync Pacefold.shortcut', 'Download Sync Pacefold for steps'));
  const downloads = element('h3', 'Download shortcuts');
  downloads.dataset.downloads = '';
  const replacement = callout();
  replacement.append(element('strong', 'Already using Pacefold shortcuts?'),
    element('p', 'Install the replacement Health or Activity shortcut on your iPhone once. Use your existing Mac name, account, port and SSH key. Reapply any custom list in the first Text action.'),
    element('p', 'Health and Activity shortcuts installed before this version, including the two-day version, can’t catch up. Download Health or Activity again.'));
  const steps = element('ol', undefined, 'shortcut-guide-steps');
  steps.append(
    element('li', 'Open Pacefold.app on your Mac, then choose Set up iPhone sync in Phone import to find your Mac Host and User. Keep Pacefold open, your Mac awake and both devices on a local connection.'),
    element('li', 'Download the shortcuts here and AirDrop them to your iPhone. Open each in Shortcuts, choose Add Shortcut and enter the Host and User shown in setup. Approve the iPhone public key in Pacefold.'),
    element('li', 'Run Activity or Health and allow Health access. Compare the first readings before saving. To share workouts, export the CSV in Strong and choose Share Strong to Pacefold.')
  );
  const readings = element('details', undefined, 'pf-disclosure');
  readings.append(element('summary', 'How Health and Activity read your iPhone data'),
    element('p', 'Health and Activity each resume from their own last saved day, or from a newer export.xml date, and run through today. The first day is checked again so late readings can be reviewed. A day counts as saved only after you accept its readings. A valid recorded zero stays zero. Adding a measurement later doesn’t fill in earlier days.'));
  const noSamples = element('details', undefined, 'pf-disclosure');
  noSamples.append(element('summary', 'If “No Samples Found” appears'),
    element('p', 'If iOS shows No Samples Found for a measurement your iPhone doesn’t record, remove that measurement, such as Exercise Minutes, from the first Text action and run again. The checklist here is for Sync Pacefold Health only.'));

  const {panel: picker, heading: pickerTitle} = createPanel('Choose Health measurements', 'shortcut-measurements');
  const openPicker = button('Choose Health measurements');
  openPicker.setAttribute('aria-expanded', 'false');
  openPicker.setAttribute('aria-controls', picker.id = 'shortcut-measurements');
  const sends = element('details', undefined, 'pf-disclosure');
  sends.append(element('summary', 'How Shortcuts sends data'),
    element('p', 'Each shortcut sends its readings from your iPhone to this Mac over your encrypted local connection, when you run it.'),
    element('p', 'The replacement Health shortcut includes the default measurements. To change them, tap … on Sync Pacefold Health in Shortcuts and replace the list in the first Text action. You can use your existing Mac connection.'),
    element('p', 'If a selected measurement shows No Samples Found, remove its name and the adjacent comma from the first Text action, or copy an updated selection here. Then run the shortcut again. Choices here reset when you reload this page.'));
  const pickerList = element('fieldset', undefined, 'pf-checklist');
  const options = element('div', undefined, 'pf-checklist__options');
  pickerList.append(element('legend', 'Measurements to include'), options);
  const defaults = ['Steps', 'Resting Heart Rate', 'Heart Rate Variability', 'Active Calories', 'Walking + Running Distance'];
  const names = [...Object.values(METRICS).filter(metric => metric.picker).map(metric => metric.picker), 'Sleep'];
  const selectionField = element('div', undefined, 'pf-field');
  const selection = element('textarea'); selection.readOnly = true; selection.rows = 3; selection.id = 'shortcut-selection';
  const selectionLabel = element('label', 'Selected Health measurements'); selectionLabel.htmlFor = selection.id;
  selectionField.append(selectionLabel, selection);
  const copySelection = button('Copy selection', 'primary');
  const choices = names.map(name => {
    const label = element('label', undefined, 'pf-checklist__option');
    const checkbox = element('input'); checkbox.type = 'checkbox'; checkbox.value = name; checkbox.checked = defaults.includes(name);
    label.append(checkbox, document.createTextNode(name)); options.append(label);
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
  initChecklist(pickerList, {defaults});
  updateSelection();
  const closePicker = button('Close', 'quiet');
  closePicker.onclick = () => closePanel(picker);
  const footer = element('div', undefined, 'pf-panel__footer');
  footer.append(closePicker, copySelection);
  picker.append(element('p', 'Select measurements, copy the list, then paste it into the first Text action of Sync Pacefold Health on your iPhone.'),
    sends, pickerList, selectionField, footer);
  openPicker.onclick = () => picker.hidden
    ? openSteady(openPicker, picker, picker.querySelector('input[type=search]') || pickerTitle)
    : closePanel(picker);

  const help = element('details', undefined, 'pf-disclosure shortcut-help');
  const helpSummary = element('summary', 'How to use these shortcuts');
  help.append(helpSummary,
    element('p', 'Install these shortcuts once on your iPhone. Use the same Mac name, account, port and SSH key as Sync Pacefold. If already connected, select Show setup details for the values.'),
    element('p', 'Sync Pacefold Health is experimental. Download the replacement and install it on your iPhone once. Allow the requested Health access. Each new measurement needs a first comparison before saving.'),
    element('p', 'To share Strong details, open Strong Settings, choose Export Strong Data and select Share Strong to Pacefold from the share sheet. This is a separate action.'),
    element('p', 'The Strong export travels over your encrypted local connection and is processed in memory. Pacefold retains session time, exercises, repetitions and load. Load units are not assumed. Your original export is not deleted.'));
  help.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !help.open) return;
    event.preventDefault(); event.stopPropagation();
    help.open = false; helpSummary.focus({preventScroll:true});
  });
  const actions = element('div', undefined, 'shortcut-guide-actions'); actions.append(openPicker);
  const catchUp = element('div');
  catchUp.dataset.catchUp = '';
  more.append(downloads, replacement, catchUp, links, steps, readings, noSamples, element('p', 'Health supports additional measurements and is experimental. Leave unavailable measurements out. Activity and the original steps shortcut remain available.', 'shortcut-note'), actions, picker, help);
  return more;
}

export function mountShortcutSetup(host, app) {
  const section = element('section', undefined, 'shortcut-setup');
  section.dataset.shortcuts = '';
  section.dataset.panelGroup = '';
  const title = element('h3', 'Sync from iPhone');
  const intro = element('p', 'Use Shortcuts to send health summaries from your iPhone. Keep Pacefold open and your Mac awake.');
  const status = element('p', '', 'shortcut-status');
  status.setAttribute('role', 'status');
  const omissions = element('p', '', 'shortcut-note');
  omissions.setAttribute('role', 'status');
  const start = button('Set up iPhone sync', 'primary');
  start.setAttribute('aria-expanded', 'false');
  const wizard = element('section', undefined, 'pf-panel shortcut-wizard');
  wizard.id = 'shortcut-wizard';
  wizard.setAttribute('aria-label', 'iPhone sync setup');
  wizard.hidden = true;
  start.setAttribute('aria-controls', wizard.id);
  const progress = element('p', '', 'shortcut-progress');
  const panels = [];
  const controls = element('div', undefined, 'pf-panel__footer shortcut-controls');
  const back = button('Back');
  const next = button('Continue', 'primary');
  const cancel = button('Close setup', 'quiet');
  controls.append(cancel, back, next);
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
  const retry = button('Try connection again');
  const showDetails = button('Show setup details');
  showDetails.setAttribute('aria-expanded', 'false');
  showDetails.setAttribute('aria-controls', wizard.id);
  const revoke = button('Remove iPhone connection', 'danger');
  retry.onclick = () => app.action('retry');
  const keepConnection = askFirst(revoke, 'Remove this iPhone connection? Your saved readings will stay on this Mac.', 'Remove connection', () => app.action('revoke'));
  const connectedActions = element('div', undefined, 'shortcut-connected-actions');
  connectedActions.append(showDetails, retry, revoke);
  connected.append(connection, connectedActions);
  // Reviews of an incoming reading sit outside the setup panel's group, so opening setup never hides one.
  const review = element('div', undefined, 'shortcut-review');
  review.setAttribute('aria-live', 'polite');
  review.dataset.panelGroup = '';
  const coverage = element('details', undefined, 'pf-disclosure shortcut-health-coverage');
  coverage.hidden = true;
  const coverageTitle = element('summary', 'Last Health transfer');
  const coverageContent = element('div');
  coverage.append(coverageTitle, coverageContent);
  section.append(title, intro, start, wizard, connected, status, omissions, coverage, review);
  const exportGuide = host.querySelector('[data-export-guide]');
  const catchUp = host.querySelector('[data-catch-up]');
  const original = host.querySelector('[data-shortcuts]');
  if (original) original.replaceWith(section); else host.prepend(section);

  panels[0].append(element('h4', 'Add the shortcut to your iPhone', 'pf-panel__title'),
    element('p', 'Download the latest Activity or Health shortcut on this Mac, then share it to your iPhone with AirDrop. On your iPhone, open it and tap Add Shortcut.'),
    element('p', 'On your iPhone, replace the example Host and User values with the ones below. Tap Next for each prompt and do not skip setup. This one-time transfer contains instructions only.'));
  const wizardDownloads = element('div', undefined, 'shortcut-option-links');
  const activityDownload = shortcutDownload('Activity', '/sync-activity.shortcut', 'Sync Pacefold Activity.shortcut', 'Download Activity shortcut, updated replacement', true);
  const healthDownload = shortcutDownload('Health', '/sync-health.shortcut', 'Sync Pacefold Health.shortcut', 'Download Health shortcut, updated replacement, experimental', true);
  wizardDownloads.append(activityDownload, healthDownload);
  panels[0].append(wizardDownloads,
    element('p', 'Activity covers activity and sleep. Health adds heart and recovery readings and is experimental. The steps-only Sync Pacefold shortcut stays available under Download shortcuts.', 'shortcut-note'));

  panels[1].append(element('h4', 'Connect the shortcut to this Mac', 'pf-panel__title'),
    element('p', 'AirDrop the downloaded shortcut to your iPhone and open it in Shortcuts. It asks for Host and User only. Replace the examples with the values below and tap Next for each. Port 8744 is already set. After installation, select Continue here to allow your iPhone to connect.'));
  const fields = {};
  function makeValues(panel, entries) {
    const values = element('dl', undefined, 'shortcut-values');
    for (const [id, label] of entries) {
      const row = element('div', undefined, 'shortcut-value');
      const dt = element('dt', label); const dd = element('dd');
      const output = element('span', 'Not available. Check Wi-Fi.');
      const copy = button('Copy', 'secondary', true); copy.disabled = true;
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

  panels[2].append(element('h4', 'Allow your iPhone to connect', 'pf-panel__title'),
    element('p', 'On your iPhone, open Shortcuts. Tap the three dots on the shortcut you added and scroll to Run Script over SSH. Choose Authentication, select SSH Key, then generate an Ed25519 key and tap Copy Public Key.'),
    element('p', 'Paste the public key below using Universal Clipboard, or share the public key text to this Mac with AirDrop. Do not paste a private key or your password.'));
  const keyField = element('div', undefined, 'pf-field');
  const label = element('label', 'Public key from your iPhone'); label.htmlFor = 'shortcut-public-key';
  const key = element('textarea'); key.id = 'shortcut-public-key'; key.rows = 3; key.spellcheck = false; key.autocomplete = 'off';
  key.placeholder = 'ssh-ed25519 …';
  const error = element('p', '', 'pf-field__error shortcut-error'); error.id = 'shortcut-key-error'; error.setAttribute('role', 'alert');
  keyField.append(label, key, error);
  function showError(message) {
    error.textContent = message;
    for (const [name, value] of [['aria-invalid', 'true'], ['aria-describedby', error.id]]) {
      if (message) key.setAttribute(name, value); else key.removeAttribute(name);
    }
  }
  key.addEventListener('input', () => showError(''));
  const authorize = button('Allow this iPhone', 'primary');
  authorize.onclick = () => {
    const value = key.value.trim();
    if (!/^ssh-ed25519\s+[A-Za-z0-9+/]+={0,3}(?:\s+[^\r\n]+)?$/.test(value) || /PRIVATE KEY/.test(value)) {
      showError('Paste one public key beginning with ssh-ed25519. Never paste a private key.'); key.focus({preventScroll:true}); return;
    }
    showError(''); app.action('authorize', {key: value});
  };
  panels[2].append(keyField, authorize, element('p', 'Keep your configured shortcut private. It can contain your connection key.', 'shortcut-note'));

  panels[3].append(element('h4', 'Check the connection', 'pf-panel__title'),
    element('p', 'On your iPhone, run the shortcut you added and allow Health access. If Shortcuts asks you to verify this Mac, compare the fingerprint with the one below before accepting.'),
    element('p', 'Check the first readings against Health on your iPhone. Watch and iPhone records can overlap. We will ask you to confirm that they match before adding them.'),
    element('p', 'If you use the steps-only Sync Pacefold shortcut and it says it needs one step total, check today’s Steps in Health and allow Shortcuts to read Steps. It needs one grouped result. The message does not mean your count is zero and does not test the connection.', 'shortcut-note'));
  const fingerprint = element('p', 'Mac fingerprint will appear when the connection is ready.', 'shortcut-fingerprint');
  panels[3].append(fingerprint, element('p', 'Your iPhone and Mac must be connected locally. Personal Hotspot support still needs testing.', 'shortcut-note'));
  const check = button('Check connection'); check.onclick = () => app.poll(); panels[3].append(check);

  // The examples are visual landmarks. The real controls remain in the instructions.
  const examples = [
    ['From this Mac', 'Pacefold shortcut', 'AirDrop to iPhone', 'On your iPhone', 'Add Shortcut'],
    ['On your iPhone', 'Connect to Mac', 'Mac name', 'Account name', 'Continue'],
    ['On your iPhone', 'Run Script over SSH', 'Authentication   SSH Key', 'Ed25519', 'Copy Public Key'],
    ['On your iPhone', 'Health', 'Today’s readings', 'Compare with Pacefold', 'Check before saving']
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

  let step = 0, current = {}, reviewSignature = '', coverageSignature = '', startSignature = '[]';
  function showStep() {
    progress.textContent = `Step ${step + 1} of 4`;
    segments.forEach((segment, i) => segment.classList.toggle('is-active', i <= step));
    panels.forEach((panel, i) => { panel.hidden = i !== step; });
    back.hidden = step === 0; next.hidden = step === 3 || (step === 2 && !current.paired); next.disabled = false;
    next.textContent = step === 2 ? 'Continue to check' : 'Continue';
  }
  const stepHeading = () => { const heading = panels[step].querySelector('h4'); heading.tabIndex = -1; return heading; };
  const focusHeading = () => stepHeading().focus({preventScroll:true});
  function toggleWizard(trigger, initialStep) {
    if (!wizard.hidden) { closePanel(wizard); return; }
    step = initialStep; showStep(); openSteady(trigger, wizard, stepHeading());
  }
  start.onclick = () => toggleWizard(start, 0);
  showDetails.onclick = () => toggleWizard(showDetails, 1);
  for (const link of [activityDownload, healthDownload]) {
    link.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      step = 1;
      showStep();
      focusHeading();
    });
  }
  back.onclick = () => { step = Math.max(0, step - 1); showStep(); focusHeading(); };
  next.onclick = () => { step = Math.min(3, step + 1); showStep(); focusHeading(); };
  wizard.addEventListener('close', () => {
    start.hidden = !!current.paired; key.value = ''; showError('');
    for (const trigger of [start, showDetails]) trigger.setAttribute('aria-expanded', 'false');
  });
  cancel.onclick = () => closePanel(wizard);
  showStep();

  return state => {
    if (!section.isConnected) return;
    const newlyPaired = !current.paired && state.paired;
    const newlySaved = !current.lastSync && state.lastSync;
    const newlyRevoked = current.paired && !state.paired && state.error !== 'revoke';
    current = {...state};
    const starts = [['Health', state.healthStart?.health], ['Activity', state.healthStart?.activity]]
      .filter(([, day]) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day));
    if (exportGuide && JSON.stringify(starts) !== startSignature) {
      // Refill the guide only when it changes form, so an opened disclosure stays open.
      if (!!starts.length !== (startSignature !== '[]')) fillExportGuide(exportGuide, !!starts.length);
      startSignature = JSON.stringify(starts);
      catchUp.replaceChildren(...starts.map(([name, day]) => element('p', `${name} catches up from ${formatDay(day)} through today.`)));
    }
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
    if (state.error === 'key') showError('This key could not be accepted. Copy the public key from your iPhone and try again.');
    else if (state.error) showError('');
    if (state.paired && !state.error) key.value = '';
    if (newlyRevoked) {
      const focusedInside = wizard.contains(document.activeElement) || connected.contains(document.activeElement);
      keepConnection();
      closePanel(wizard, {restoreFocus:false});
      step = 0; key.value = ''; start.hidden = false;
      if (focusedInside) start.focus({preventScroll:true});
    }
    if (wizard.hidden) start.hidden = !!state.paired || state.error === 'revoke';
    if (newlyPaired && !wizard.hidden && step === 2) {
      const focusedInside = wizard.contains(document.activeElement);
      step = 3; showStep(); if (focusedInside) focusHeading();
    }
    else showStep();
    if (newlySaved) {
      const focusedInside = wizard.contains(document.activeElement);
      closePanel(wizard, {restoreFocus:false});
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
    const lastSaved = date && !Number.isNaN(date.getTime()) ? formatMoment(state.lastSync) : '';
    connection.textContent = state.error === 'revoke' ? '' : state.running ? (lastSaved ? `Ready. Last saved transfer: ${lastSaved}` : 'Ready for the first transfer.') : 'Connection is not ready. Check Wi-Fi and try again.';
    retry.hidden = !!state.running || state.error === 'revoke';
    showDetails.hidden = state.error === 'revoke';
    const sig = JSON.stringify([state.firstReading, state.firstReadings, state.healthStart, state.knownFields, state.strongReview, state.skipped, state.changes, state.hasPending]);
    if (sig === reviewSignature) return;
    reviewSignature = sig; review.replaceChildren();
    // One review at a time, as a panel in the page. Nothing is saved until its primary button.
    const panel = element('div', undefined, 'pf-panel');
    const footer = element('div', undefined, 'pf-panel__footer');
    const heading = text => element('h4', text, 'pf-panel__title');
    const discardButton = (text, question) => {
      const discard = button(text, 'quiet');
      askFirst(discard, question, 'Discard', () => app.action('discard'), footer);
      return discard;
    };
    const days = Array.isArray(state.firstReadings) && state.firstReadings.length ? state.firstReadings : state.firstReading ? [state.firstReading] : [];
    if (state.strongReview?.length) {
      const accept = button('Add Strong workouts', 'primary'); accept.onclick = () => app.confirmFirst();
      footer.append(discardButton('Discard reading', 'Discard this pending transfer?'), accept);
      panel.append(heading('Review Strong workouts'), element('p', 'Check these sessions before adding them. Load units are unknown. Discard the reading to keep your saved journal unchanged.'),
        sessionPreview(state.strongReview), footer);
    } else if (days.length) {
      // Only the fields a day carries are listed, so a missing value never reads as zero.
      const readings = day => {
        const list = element('ul');
        for (const field of Object.keys(METRICS).filter(field => Object.hasOwn(day, field))) list.append(element('li', formatReading(field, day[field])));
        return list;
      };
      const several = days.length > 1;
      const accept = button('Matches Health', 'primary'); accept.onclick = () => app.confirmFirst();
      footer.append(several ? discardButton('Discard readings', 'Discard these pending readings?') : discardButton('Discard reading', 'Discard this pending reading?'), accept);
      panel.append(heading(several ? 'Check your first readings' : 'Check your first reading'), element('p', several
        ? 'Compare these readings with Health on your iPhone. Each date shows only the values Pacefold received.'
        : `Compare these readings for ${formatDay(days[0].date)} with Health on your iPhone. Watch and iPhone records can overlap. If a reading differs, discard this transfer so nothing is saved.`),
        ...(several ? days.map(day => {
          const group = element('div');
          group.dataset.day = day.date;
          group.append(element('strong', formatDay(day.date)), readings(day));
          return group;
        }) : [readings(days[0])]), footer);
    } else if (state.changes?.length) {
      const list = element('ul');
      for (const change of state.changes) {
        if (change.field === 'strongSessions') {
          const row = element('li', `${formatMoment(change.date)}: Strong workout changed`);
          row.append(element('p', 'Saved sets'), sessionPreview([{start: change.date, sets: change.saved}]),
            element('p', 'Incoming sets'), sessionPreview([{start: change.date, sets: change.phone}]));
          list.append(row);
        } else {
          list.append(element('li', `${formatDay(change.date)}: saved ${formatReading(change.field, change.saved)}; iPhone ${formatReading(change.field, change.phone)}`));
        }
      }
      const keep = button('Keep saved reading'); keep.onclick = () => app.choose('keep');
      const phone = button('Use iPhone reading', 'primary'); phone.onclick = () => app.choose('phone');
      footer.append(keep, phone);
      panel.append(heading('Choose which reading to keep'), list, footer);
    } else if (state.hasPending && (state.error || !state.paired)) {
      footer.append(discardButton('Discard pending reading', 'Discard this pending reading?'));
      panel.append(footer);
    } else return;
    review.append(panel);
  };
}
