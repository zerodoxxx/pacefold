import {formatMoment, previewFile, resolvePreview, sessionSummary} from './transfer/data.js';
import {duration} from './transfer/index.js';
import {askFirst, button, createPanel, openSteady} from './shortcut-setup.js';
import {closePanel, formatDay} from './ui.js';

export function createSync({control, load, save, update}, shortcut = false) {
  const state = {paired:false, changes:[], message:'Checking phone sync…', qr:null, lastSync:null, hasPending:false, busy:false, firstReading:null, firstReadings:[], strongReview:null, skipped:0, knownFields:[], healthFields:null, healthStart:{}};
  let busy = false, pending = null, qrTimer, firstApproved = null, strongApproved = null;
  const assignStatus = result => {
    if (!shortcut) { state.paired = !!result.paired; state.lastSync = result.lastSync || null; return; }
    state.healthStart = result.healthStart && typeof result.healthStart === 'object' && !Array.isArray(result.healthStart) ? {...result.healthStart} : {};
    for (const field of ['paired','running','host','address','port','user','hostFingerprint','keyFingerprint','lastSync','error']) {
      state[field] = result[field] ?? (['paired','running'].includes(field) ? false : null);
    }
  };
  const notify = () => update(state);
  async function preview(data) {
    return previewFile(new File([JSON.stringify(data)], 'phone.json', {type:'application/json'}), await load());
  }
  async function process(item, choice) {
    const draft = await preview(item.data);
    if (choice && JSON.stringify(draft.changes) !== JSON.stringify(state.changes)) {
      state.changes = draft.changes;
      state.message = 'Saved readings changed. Review the updated differences before choosing.';
      return;
    }
    if (draft.changes.length && !choice) {
      if (draft.addedDays || draft.updatedDays || draft.addedEvents || draft.addedSessions) await save(resolvePreview(draft, 'keep'));
      state.changes = draft.changes;
      state.message = 'Choose which changed readings to keep.';
      return;
    }
    if (draft.addedDays || draft.updatedDays || draft.addedEvents || draft.addedSessions || (draft.changes.length && choice === 'phone')) {
      await save(resolvePreview(draft, choice || 'keep'));
    }
    const acknowledged = await control({action:'ack', id:item.id});
    if (shortcut && acknowledged && Object.hasOwn(acknowledged, 'healthStart')) {
      state.healthStart = acknowledged.healthStart && typeof acknowledged.healthStart === 'object' && !Array.isArray(acknowledged.healthStart) ? {...acknowledged.healthStart} : {};
    }
    pending = null;
    firstApproved = null;
    strongApproved = null;
    state.hasPending = false;
    state.firstReading = null;
    state.firstReadings = [];
    state.strongReview = null;
    state.changes = [];
    state.message = 'Phone data is up to date on this Mac.';
  }
  async function review(item) {
    const days = Array.isArray(item.data?.days) ? item.data.days.filter(day => Object.keys(day).some(field => field !== 'date')) : [];
    const firstNew = days.find(day => Object.keys(day).some(field => field !== 'date' && !state.knownFields.includes(field)));
    if (firstNew && firstApproved !== item.id) {
      state.firstReading = firstNew;
      state.firstReadings = days;
      state.strongReview = null;
      state.message = 'Compare these readings with Health before adding them.';
      return true;
    }
    const sessions = item.data?.strongSessions;
    if (Array.isArray(sessions) && sessions.length && strongApproved !== item.id) {
      const draft = await preview(item.data);
      if (draft.addedSessions || draft.changes.some(change => change.field === 'strongSessions')) {
        state.firstReading = null;
        state.firstReadings = [];
        state.strongReview = sessions;
        state.message = 'Review the Strong sessions before adding them.';
        return true;
      }
    }
    state.firstReading = null;
    state.firstReadings = [];
    state.strongReview = null;
    return false;
  }
  async function poll() {
    if (busy) return;
    busy = state.busy = true;
    try {
      const status = await control({action:'status'});
      if (shortcut && ((state.paired && !status.paired) ||
          (state.keyFingerprint && state.keyFingerprint !== status.keyFingerprint))) state.healthFields = null;
      if (shortcut && (!status.paired || (state.keyFingerprint && state.keyFingerprint !== status.keyFingerprint)
          || !status.pending || (pending && pending.id !== status.pending.id))) { firstApproved = null; strongApproved = null; }
      assignStatus(status);
      if (shortcut) state.knownFields = Array.isArray(status.knownFields) ? status.knownFields : (status.lastSync ? ['steps'] : []);
      if (status.paired) { clearTimeout(qrTimer); state.qr = null; }
      pending = status.pending || null;
      if (shortcut && pending?.data?.version === 3 && Array.isArray(pending.data.days) && pending.data.days.length) {
        state.healthFields = [...new Set(pending.data.days.flatMap(day => Object.keys(day).filter(field => field !== 'date')))];
      }
      state.hasPending = !!pending;
      state.skipped = Number.isSafeInteger(pending?.skipped) && pending.skipped >= 0 ? pending.skipped : 0;
      if (pending && shortcut && await review(pending)) { /* Wait for explicit review. */ }
      else if (pending) { state.firstReading = null; state.firstReadings = []; state.strongReview = null; await process(pending); }
      else {
        state.firstReading = null;
        state.firstReadings = [];
        state.strongReview = null;
        state.changes = [];
        state.message = shortcut ? '' : status.paired ? 'iPhone paired for local sync.' :
          state.qr ? 'Scan this code with Pacefold on your iPhone.' : 'No phone paired.';
      }
    } catch {
      if (shortcut) { firstApproved = null; strongApproved = null; }
      state.message = 'Phone sync could not finish. Data remains pending. Retry when ready.';
    } finally { busy = state.busy = false; notify(); }
  }
  async function choose(choice) {
    if (busy || !pending || state.firstReading || state.strongReview || !['keep','phone'].includes(choice)) return;
    busy = state.busy = true;
    try { await process(pending, choice); }
    catch { firstApproved = null; strongApproved = null; state.message = 'Phone sync could not finish. Data remains pending. Retry when ready.'; }
    finally { busy = state.busy = false; notify(); }
  }
  async function confirmFirst() {
    if (busy || !pending || (!state.firstReading && !state.strongReview)) return;
    busy = state.busy = true;
    try {
      if (state.firstReading) firstApproved = pending.id;
      if (state.strongReview) strongApproved = pending.id;
      state.firstReading = null; state.firstReadings = []; state.strongReview = null;
      if (!await review(pending)) await process(pending);
    }
    catch { firstApproved = null; strongApproved = null; state.message = 'Phone sync could not finish. Data remains pending. Retry when ready.'; }
    finally { busy = state.busy = false; notify(); }
  }
  async function action(action, extra = {}) {
    if (busy) return;
    busy = state.busy = true;
    if (shortcut && ['authorize','revoke','discard'].includes(action)) {
      firstApproved = null;
      strongApproved = null;
      state.firstReading = null;
      state.firstReadings = [];
      state.strongReview = null;
      state.changes = [];
    }
    try {
      const result = await control({action, ...extra, ...(action === 'discard' && pending ? {id:pending.id} : {})});
      if (shortcut && ['authorize','revoke','discard'].includes(action)) state.healthFields = null;
      if (shortcut) assignStatus(result);
      if (shortcut && ['authorize','revoke'].includes(action)) { pending = null; state.hasPending = false; }
      if (action === 'pair') {
        clearTimeout(qrTimer);
        state.qr = result.qr;
        state.message = 'Scan this code with Pacefold on your iPhone.';
        const seconds = Number(result.expiresIn);
        qrTimer = setTimeout(() => {
          state.qr = null;
          state.message = 'Pairing code expired. Select Pair your iPhone for a new code.';
          notify();
        }, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0);
      }
      if (action === 'revoke') { clearTimeout(qrTimer); state.paired = false; state.qr = null; state.message = 'Phone pairing removed.'; }
      if (action === 'discard') { pending = null; firstApproved = null; strongApproved = null; state.hasPending = false; state.firstReading = null; state.firstReadings = []; state.strongReview = null; state.changes = []; state.message = 'Pending phone transfer discarded.'; }
    } catch (error) { if (shortcut && action === 'authorize' && error.status === 400) state.error = 'key'; state.message = 'The request could not be completed. Try again.'; }
    finally { busy = state.busy = false; notify(); }
  }
  return {state, poll, choose, action, confirmFirst};
}

export function createShortcutSync(deps) { return createSync(deps, true); }

const labels = {
  sleepMinutes:['Sleep',' min'], steps:['Steps',' steps'], workouts:['Workouts',' workouts'],
  restingHeartRateBpm:['Resting heart rate',' bpm'], hrvSDNNMs:['HRV (SDNN)',' ms'],
  activeEnergyKcal:['Active energy',' kcal'], weightKg:['Weight',' kg']
};

export function mountSync(host, app) {
  const make = (tag, textContent = '', className = '') => Object.assign(document.createElement(tag), {textContent, className});
  const section = make('section', '', 'phone-pairing');
  section.dataset.panelGroup = '';
  const title = make('h2', 'Local phone sync with the Pacefold iPhone app');
  const intro = make('p', 'Connect the Pacefold iPhone app using local sync.');
  const message = make('p'); message.setAttribute('role','status');
  const status = make('p', '', 'shortcut-note');
  const actions = make('div', '', 'phone-actions');
  const pair = button('Pair your iPhone');
  const revoke = button('Remove pairing', 'danger');
  const retry = button('Check now');
  const discard = button('Discard pending transfer', 'quiet');
  const {panel, heading} = createPanel('Pair your iPhone', 'phone-setup-panel');
  panel.id = 'phone-setup';
  const steps = make('ol');
  steps.append(make('li', 'Install the Pacefold iPhone app first and connect the iPhone to the same local network as this Mac.'),
    make('li', 'On your iPhone, open Pacefold, then Local sync and select Scan Mac pairing code.'),
    make('li', 'Point it at the code below. The iPhone Camera and web search cannot pair devices.'));
  const qr = make('div');
  const cancel = button('Cancel', 'quiet'); cancel.onclick = () => closePanel(panel);
  const footer = make('div', '', 'pf-panel__footer'); footer.append(cancel);
  panel.append(steps, qr, footer);
  pair.setAttribute('aria-expanded', 'false');
  pair.setAttribute('aria-controls', panel.id);
  const review = make('div'); review.dataset.panelGroup = '';
  // A pairing code stays out of sight once its panel is closed, and so does the message about scanning it.
  const syncCodeMessage = () => { message.hidden = panel.hidden && !!qr.childElementCount; };
  panel.addEventListener('close', syncCodeMessage);
  pair.onclick = () => { openSteady(pair, panel, heading); app.action('pair'); syncCodeMessage(); };
  retry.onclick = () => app.poll();
  // Removing and discarding cannot be undone, so each control sits in a slot the question can stand in for.
  const slot = control => { const wrap = make('span'); wrap.append(control); return wrap; };
  const revokeSlot = slot(revoke), discardSlot = slot(discard);
  actions.append(pair, retry, revokeSlot, discardSlot);
  const keepPairing = askFirst(revoke, 'Remove this iPhone pairing? Your saved readings will stay on this Mac.', 'Remove pairing', () => app.action('revoke'), revokeSlot);
  const keepPending = askFirst(discard, 'Discard this pending transfer?', 'Discard', () => app.action('discard'), discardSlot);
  section.append(title, intro, message, status, actions, panel, review);
  const placeholder = host.querySelector('[data-phone-pairing]');
  const shortcuts = host.querySelector('[data-shortcuts]');
  if (placeholder) placeholder.replaceWith(section);
  else if (shortcuts) host.insertBefore(section, shortcuts.nextSibling);
  else host.prepend(section);
  let previousChanges = '';
  return state => {
    if (!section.isConnected) return;
    message.textContent = state.message;
    status.textContent = state.lastSync ? `Last successful transfer: ${formatMoment(state.lastSync)}` : 'No successful transfer recorded.';
    pair.hidden = state.paired; revoke.hidden = !state.paired && !state.qr;
    discard.hidden = !state.hasPending;
    if (revoke.hidden) keepPairing();
    if (discard.hidden) keepPending();
    qr.replaceChildren();
    if (typeof state.qr === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(state.qr)) {
      const image = make('img'); image.src = state.qr; image.alt = 'Pairing code for Pacefold on iPhone'; image.width = 240; image.height = 240;
      qr.append(image, make('p', 'Scan in the Pacefold iPhone app under Local sync. Keep this code private. It expires in five minutes. If shared, generate a fresh code.'));
    }
    if (state.paired && !panel.hidden) {
      const focusedInside = panel.contains(document.activeElement);
      closePanel(panel, {restoreFocus:false});
      if (focusedInside) retry.focus({preventScroll:true});
    }
    syncCodeMessage();
    const signature = JSON.stringify(state.changes);
    if (signature === previousChanges) return;
    previousChanges = signature;
    review.replaceChildren();
    if (state.changes.length) {
      const box = make('div', '', 'pf-panel');
      const list = make('ul');
      for (const change of state.changes) {
        const [label, unit] = labels[change.field] || [change.field,''];
        const value = reading => change.field === 'strongSessions' ? sessionSummary(reading) : change.field === 'sleepMinutes' ? duration(reading) : `${Number(reading).toLocaleString()}${unit}`;
        const date = change.field === 'strongSessions' ? formatMoment(change.date) : formatDay(change.date);
        list.append(make('li', `${date}, ${change.field === 'strongSessions' ? 'Strong session' : label}: saved ${value(change.saved)}, phone ${value(change.phone)}`));
      }
      const keep = button('Keep saved readings'); keep.onclick = () => app.choose('keep');
      const phone = button('Use phone updates', 'primary'); phone.onclick = () => app.choose('phone');
      const choices = make('div', '', 'pf-panel__footer'); choices.append(keep, phone);
      box.append(make('h3', 'Choose which readings to keep', 'pf-panel__title'), list, choices);
      review.append(box);
    }
  };
}
