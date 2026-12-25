import {previewFile, resolvePreview} from './transfer/data.js';

export function createSync({control, load, save, update}, shortcut = false) {
  const state = {paired:false, changes:[], message:'Checking phone sync…', qr:null, lastSync:null, hasPending:false, busy:false, firstReading:null, strongReview:null, skipped:0, knownFields:[], healthFields:null};
  let busy = false, pending = null, qrTimer, firstApproved = null, strongApproved = null;
  const assignStatus = result => {
    if (!shortcut) { state.paired = !!result.paired; state.lastSync = result.lastSync || null; return; }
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
    await control({action:'ack', id:item.id});
    pending = null;
    firstApproved = null;
    strongApproved = null;
    state.hasPending = false;
    state.firstReading = null;
    state.strongReview = null;
    state.changes = [];
    state.message = 'Phone data is up to date on this Mac.';
  }
  async function review(item) {
    const day = item.data?.days?.[0];
    const fields = day ? Object.keys(day).filter(field => field !== 'date') : [];
    if (fields.some(field => !state.knownFields.includes(field)) && firstApproved !== item.id) {
      state.firstReading = day;
      state.strongReview = null;
      state.message = 'Compare these readings with Health before adding them.';
      return true;
    }
    const sessions = item.data?.strongSessions;
    if (Array.isArray(sessions) && sessions.length && strongApproved !== item.id) {
      const draft = await preview(item.data);
      if (draft.addedSessions || draft.changes.some(change => change.field === 'strongSessions')) {
        state.firstReading = null;
        state.strongReview = sessions;
        state.message = 'Review the Strong sessions before adding them.';
        return true;
      }
    }
    state.firstReading = null;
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
      else if (pending) { state.firstReading = null; state.strongReview = null; await process(pending); }
      else {
        state.firstReading = null;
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
      state.firstReading = null; state.strongReview = null;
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
      if (action === 'discard') { pending = null; firstApproved = null; strongApproved = null; state.hasPending = false; state.firstReading = null; state.strongReview = null; state.changes = []; state.message = 'Pending phone transfer discarded.'; }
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
  const section = document.createElement('section');
  section.className = 'phone-pairing';
  const title = document.createElement('h2'); title.textContent = 'Local phone sync with the Pacefold iPhone app';
  const instructions = document.createElement('p');
  instructions.textContent = 'Install the Pacefold iPhone app first. In the app, open Local sync and select Scan Mac pairing code. The iPhone Camera and web search cannot pair devices.';
  const message = document.createElement('p'); message.setAttribute('role','status');
  const status = document.createElement('p');
  const actions = document.createElement('div');
  const qr = document.createElement('div');
  const review = document.createElement('div');
  const pair = document.createElement('button'); pair.type = 'button'; pair.textContent = 'Pair your iPhone'; pair.className = 'secondary';
  const revoke = document.createElement('button'); revoke.type = 'button'; revoke.textContent = 'Remove pairing';
  const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Check now';
  const discard = document.createElement('button'); discard.type = 'button'; discard.textContent = 'Discard pending transfer';
  pair.onclick = () => app.action('pair'); revoke.onclick = () => app.action('revoke');
  retry.onclick = () => app.poll(); discard.onclick = () => app.action('discard');
  actions.append(pair, revoke, retry, discard);
  section.append(title, instructions, message, status, actions, qr, review);
  const placeholder = host.querySelector('[data-phone-pairing]');
  const shortcuts = host.querySelector('[data-shortcuts]');
  if (placeholder) placeholder.replaceWith(section);
  else if (shortcuts) host.insertBefore(section, shortcuts.nextSibling);
  else host.prepend(section);
  let previousChanges = '';
  return state => {
    if (!section.isConnected) return;
    message.textContent = state.message;
    status.textContent = state.lastSync ? `Last successful transfer: ${state.lastSync}` : 'No successful transfer recorded.';
    pair.hidden = state.paired; revoke.hidden = !state.paired && !state.qr;
    discard.hidden = !state.hasPending;
    qr.replaceChildren();
    if (typeof state.qr === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(state.qr)) {
      const image = document.createElement('img'); image.src = state.qr; image.alt = 'Pairing code for Pacefold on iPhone'; image.width = 240; image.height = 240;
      const guidance = document.createElement('p'); guidance.textContent = 'Scan in the Pacefold iPhone app under Local sync. Keep this code private. It expires in five minutes. If shared, generate a fresh code.';
      qr.append(image, guidance);
    }
    const signature = JSON.stringify(state.changes);
    if (signature === previousChanges) return;
    previousChanges = signature;
    review.replaceChildren();
    if (state.changes.length) {
      const header = document.createElement('h3'); header.textContent = 'Choose which readings to keep';
      const list = document.createElement('ul');
      for (const change of state.changes) {
        const item = document.createElement('li'); const [label, unit] = labels[change.field] || [change.field,''];
        item.textContent = `${change.date} · ${label} · saved ${change.saved}${unit} · phone ${change.phone}${unit}`; list.append(item);
      }
      const keep = document.createElement('button'); keep.type = 'button'; keep.textContent = 'Keep saved readings'; keep.onclick = () => app.choose('keep');
      const phone = document.createElement('button'); phone.type = 'button'; phone.textContent = 'Use phone updates'; phone.onclick = () => app.choose('phone');
      review.append(header, list, keep, phone);
    }
  };
}
