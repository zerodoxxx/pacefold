const sections = [
  ['today', 'Today'], ['nutrition', 'Nutrition'], ['training', 'Training'], ['quit', 'Quit'],
  ['journey', 'Journey'], ['insights', 'Insights'], ['trends', 'Trends'], ['coach', 'Coach'], ['transfer', 'Phone import']
];
const names = Object.fromEntries(sections);
const known = id => typeof id === 'string' && Object.hasOwn(names, id);
const nav = document.querySelector('#navigation');
const feature = document.querySelector('#feature');
const notice = document.querySelector('#notice');
const historyPanel = document.querySelector('#history-panel');
const historyEmpty = document.querySelector('#history-empty');
const historyToggle = document.querySelector('#history-toggle');
const profileToggle = document.querySelector('#profile-toggle');
const menuToggle = document.querySelector('#menu-toggle');
const sidebarMenu = document.querySelector('#sidebar-menu');
const heading = document.querySelector('#section-name');
const mobileHeading = document.querySelector('#mobile-section-name');
let state, currentCleanup, generation = 0, routing = false, pendingProfileOpen = false;
let phoneSync, syncView, shortcutSync, shortcutView;
let mergeStrongHistory;
const loaded = new Map();
const activeSummaries = new Set();
const clone = value => structuredClone(value);
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
function showNotice(message) {
  const text = document.createElement('span'); text.textContent = message;
  const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Dismiss';
  close.addEventListener('click', () => { notice.hidden = true; });
  notice.replaceChildren(text, close);
  notice.hidden = false;
}
const icons = {
  today: 'M3 4h12v11H3z M3 7h12 M6 2v4 M12 2v4',
  nutrition: 'M5 2v5 M3 2v3c0 2 4 2 4 0V2 M5 7v9 M12 2c-2 2-2 5 1 5v9 M13 2v5',
  training: 'M2 7v4 M4 5v8 M14 5v8 M16 7v4 M4 9h10',
  quit: 'M3 9c2-4 4-4 6 0s4 4 6 0 M3 13c2-4 4-4 6 0',
  insights: 'M3 14l4-4 3 2 5-7 M11 5h4v4',
  journey: 'M3 14V4 M3 14h12 M5 11l3-4 3 2 4-5',
  trends: 'M2 10h3l2-5 3 8 2-4h4',
  coach: 'M3 3h12v9H8l-4 3v-3H3z',
  transfer: 'M6 2h6v14H6z M8 13h2'
};
const groups = [
  ['', ['today']], ['Track', ['nutrition', 'training', 'quit']],
  ['Understand', ['journey', 'insights', 'trends', 'coach']], ['Data', ['transfer']]
];
const navDescriptions = {
  journey: 'Compare two periods',
  insights: 'Find patterns to try',
  trends: 'Chart daily readings',
  transfer: 'Sync steps or import a file'
};
for (const [group, ids] of groups) {
  if (group) { const label = document.createElement('p'); label.className = 'nav-group'; label.textContent = group; nav.append(label); }
  for (const id of ids) {
    const link = document.createElement('a');
    link.href = '#' + id;
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 18 18'); icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('fill', 'none'); icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '1.3'); icon.setAttribute('stroke-linecap', 'round'); icon.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', icons[id]); icon.append(path);
    link.append(icon, document.createTextNode(names[id]));
    const desc = navDescriptions[id];
    if (desc) {
      const descId = 'nav-desc-' + id;
      link.setAttribute('aria-describedby', descId);
      const hint = document.createElement('span');
      hint.className = 'nav-desc';
      hint.id = descId;
      hint.textContent = desc;
      const item = document.createElement('div');
      item.className = 'nav-item';
      item.append(link, hint);
      nav.append(item);
    } else {
      nav.append(link);
    }
  }
}
function selectedRoute() {
  const id = location.hash.slice(1);
  return known(id) ? id : 'today';
}
function closeMenu(restoreFocus = false) {
  sidebarMenu.classList.remove('is-open');
  menuToggle.setAttribute('aria-expanded', 'false');
  if (restoreFocus) menuToggle.focus();
}
function closeHistory(restoreFocus = false) {
  if (!historyPanel.open) return;
  historyPanel.close();
  historyToggle.setAttribute('aria-expanded', 'false');
  if (historyOpener !== menuToggle) historyOpener?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) {
    const fallback = menuToggle.getClientRects().length ? menuToggle : historyToggle;
    (historyOpener?.isConnected && historyOpener.getClientRects().length ? historyOpener : fallback).focus({preventScroll:true});
  }
}
historyPanel.addEventListener('cancel', event => { event.preventDefault(); closeHistory(true); });
function openProfileInToday() {
  const openDetails = feature.querySelector('details.profile[open]');
  if (openDetails) {
    (openDetails.querySelector('summary') || openDetails).focus({preventScroll:true});
    return true;
  }
  const trigger = feature.querySelector('[data-open-profile]');
  if (!trigger) return false;
  if (trigger.getAttribute('aria-expanded') === 'true') {
    trigger.focus({preventScroll:true});
    return true;
  }
  trigger.click();
  return true;
}
menuToggle.addEventListener('click', () => {
  const open = sidebarMenu.classList.toggle('is-open');
  menuToggle.setAttribute('aria-expanded', String(open));
  if (open) nav.querySelector('[aria-current="page"]')?.focus();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (sidebarMenu.classList.contains('is-open')) {
    event.preventDefault();
    closeMenu(true);
  }
});
document.addEventListener('click', event => {
  if (!sidebarMenu.classList.contains('is-open')) return;
  const path = event.composedPath();
  if (path.includes(sidebarMenu) || path.includes(menuToggle)) return;
  closeMenu(false);
}, true);
// Appearance: CSS applies the chosen dark theme. Picking any theme while the page is light switches to Dark.
// While light, a hidden "(in Dark)" option is selected so re-picking the current theme still fires change.
// Session only: nothing is stored, and focus, drafts and the feature stay in place.
const darkTheme = document.querySelector('#dark-theme');
if (darkTheme) {
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  const pending = new Option('', '', false, false);
  pending.hidden = true; pending.disabled = true;
  darkTheme.prepend(pending);
  const themes = [...darkTheme.options].filter(option => option.value);
  let theme = darkTheme.value || 'midnight';
  const isDark = () => {
    const choice = document.querySelector('.appearance input[name="appearance"]:checked')?.value;
    return choice === 'dark' || (choice !== 'light' && systemDark.matches);
  };
  const syncTheme = () => {
    if (isDark()) { darkTheme.value = theme; return; }
    pending.textContent = `${themes.find(option => option.value === theme)?.textContent || 'Midnight Fold'} (in Dark)`;
    pending.selected = true;
  };
  darkTheme.addEventListener('change', () => {
    theme = themes.some(option => option.value === darkTheme.value) ? darkTheme.value : 'midnight';
    if (!isDark()) document.querySelector('.appearance input[value="dark"]').checked = true;
    syncTheme();
  });
  document.querySelectorAll('.appearance input[name="appearance"]').forEach(input => input.addEventListener('change', syncTheme));
  systemDark.addEventListener('change', syncTheme);
  syncTheme();
}
nav.addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link) return;
  closeMenu();
  closeHistory();
  if (link.hash === location.hash || (link.hash === '#today' && !location.hash)) event.preventDefault();
});
profileToggle?.addEventListener('click', () => {
  closeMenu();
  closeHistory();
  const onToday = selectedRoute() === 'today';
  if (onToday && !routing) {
    if (!openProfileInToday()) document.querySelector('#content').focus();
  } else {
    pendingProfileOpen = true;
    if (!onToday) location.hash = 'today';
  }
});
document.querySelector('.brand').addEventListener('click', () => { closeMenu(); closeHistory(); });
function localToday() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
function validData(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return false;
  seen.add(value);
  const valid = Object.values(value).every(item => validData(item, seen));
  seen.delete(value);
  return valid;
}
function validSummary(value, depth = 0) {
  if (depth > 5) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (Array.isArray(value)) return value.length <= 100 && value.every(v => validSummary(v, depth + 1));
  return value && typeof value === 'object' && Object.keys(value).length <= 100 &&
    Object.entries(value).every(([key, item]) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) && validSummary(item, depth + 1));
}
async function askCliCoach(owner, available, route, payload, signal) {
  const fail = (code, requestId) => { const error = Error('Coach request failed.'); error.code = code; error.requestId = requestId; throw error; };
  if (owner !== 'coach' || !available) return fail('unavailable');
  if (payload?.confirmed !== true) return fail('invalid_input');
  let response;
  try {
    response = await fetch(route, {method:'POST', headers:{'Content-Type':'application/json','X-Pacefold-CSRF':state.csrf}, body:JSON.stringify(payload), signal});
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return fail('unavailable');
  }
  const id = response.headers.get('X-Pacefold-Request-Id');
  const requestId = /^[0-9a-f]{16}$/.test(id || '') ? id : undefined;
  if (!response.ok) {
    let code;
    try { code = (await response.json())?.error; } catch { /* Use a safe generic error. */ }
    return fail(['missing','login','timeout','busy','unavailable','invalid_response','invalid_input'].includes(code) ? code : 'unavailable', requestId);
  }
  return {...await response.json(), requestId};
}
function context(owner, withoutSharedTraining = false) {
  let ownerRevision = state.modules[owner]?.revision ?? 0;
  const coachBoundary = owner === 'coach' || withoutSharedTraining;
  return Object.freeze({
    get history() {
      if (coachBoundary || typeof mergeStrongHistory !== 'function') return state.history;
      return {...state.history, strong: mergeStrongHistory(state.history.strong, state.modules.transfer?.data)};
    },
    today: localToday,
    get(id) {
      const data = clone(state.modules[id]?.data ?? {});
      if (coachBoundary && id === 'transfer' && data.version === 3) {
        const allowed = ['date','steps','sleepMinutes','workouts','restingHeartRateBpm','hrvSDNNMs','activeEnergyKcal','weightKg'];
        return {version:2, days:(data.days || []).map(day => Object.fromEntries(Object.entries(day).filter(([key]) => allowed.includes(key)))), events:data.events || []};
      }
      return data;
    },
    previewTransfer() {
      if (owner !== 'transfer') throw Error('Not available');
      ownerRevision = state.modules.transfer?.revision ?? 0;
      return clone(state.modules.transfer?.data ?? {});
    },
    async save(id, data) {
      if (id !== owner || id === 'journey' || !known(id) || !data || Array.isArray(data) || typeof data !== 'object' || !validData(data)) {
        showNotice('The entry contains invalid data. Your edit is still here.');
        throw Error('Invalid save.');
      }
      const savedData = clone(data);
      const revision = id === 'transfer' ? ownerRevision : (state.modules[id]?.revision ?? 0);
      let response;
      try {
        response = await fetch('/api/save', {method:'POST', headers:{'Content-Type':'application/json','X-Pacefold-CSRF':state.csrf}, body: JSON.stringify({id, revision, data:savedData})});
      } catch {
        showNotice('The entry could not be saved. Your edit is still here. Check that Pacefold is running and try again.');
        throw Error('Save unavailable');
      }
      if (!response.ok) {
        showNotice(response.status === 409
          ? 'Another tab saved a newer entry. Your edit is still here. Copy your draft before reloading to see the latest version.'
          : 'The entry could not be saved. Your edit is still here. Review it and try again.');
        throw Error(response.status === 409 ? 'Save conflict' : 'Save failed');
      }
      const result = await response.json();
      state.modules[id] = {revision:result.revision, data:savedData};
      ownerRevision = result.revision;
      notice.hidden = true;
    },
    go(id) { if (known(id)) location.hash = id; },
    summary(id) {
      if (!known(id) || activeSummaries.has(id)) return null;
      const mod = loaded.get(id);
      if (typeof mod?.summarize !== 'function') return null;
      activeSummaries.add(id);
      try {
        const result = mod.summarize(context(id, withoutSharedTraining || owner === 'coach'));
        return result != null && validSummary(result) ? clone(result) : null;
      } catch { return null; } finally { activeSummaries.delete(id); }
    },
    async suggestNutrition(payload, signal) {
      if (owner !== 'nutrition' || payload?.confirmed !== true) throw Error('Review the nutrition summary first.');
      const response = await fetch('/api/nutrition/suggest', {
        method: 'POST', signal, headers: {'Content-Type':'application/json', 'X-Pacefold-CSRF':state.csrf},
        body: JSON.stringify(payload)
      });
      if (!response.ok) throw Error('Nutrition suggestion unavailable.');
      return response.json();
    },
    codexAvailable: state.codexAvailable === true,
    askCodex(payload, signal) { return askCliCoach(owner, state.codexAvailable, '/api/coach/codex', payload, signal); },
    claudeAvailable: state.claudeAvailable === true,
    askClaude(payload, signal) { return askCliCoach(owner, state.claudeAvailable, '/api/coach/claude', payload, signal); },
    aiAvailable: state.aiAvailable === true,
    async ask(payload) {
      if (owner !== 'coach' || !state.aiAvailable || payload?.confirmed !== true) throw Error('Online coach unavailable or not confirmed.');
      const response = await fetch('/api/coach', {method:'POST', headers:{'Content-Type':'application/json','X-Pacefold-CSRF':state.csrf}, body: JSON.stringify(payload)});
      const id = response.headers.get('X-Pacefold-Request-Id');
      const requestId = /^[0-9a-f]{16}$/.test(id || '') ? id : undefined;
      if (!response.ok) { const error = Error('Online coach request failed.'); error.requestId = requestId; throw error; }
      return {...await response.json(), requestId};
    }
  });
}
function describeSource(id, label, records) {
  const status = state.sources?.[id];
  if (status !== 'ready') return {label, description: ({missing:'File not found. Restart Pacefold with --apple or --strong to select a trusted file.', invalid:'Could not read the file. Check the file and restart Pacefold with --apple or --strong.', skipped:'Not loaded for this session. Restart Pacefold without --empty to load your sources.'})[status] || 'No source available.'};
  const dates = records.map(item => typeof item === 'string' ? item.slice(0,10) : '').filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort();
  return {label, description: dates.length ? `Recorded dates from ${dates[0]} to ${dates.at(-1)}.` : 'Source loaded. No dated observations found.'};
}
let historyOpener = historyToggle;
function hasHistoryTrigger() {
  for (const btn of feature.querySelectorAll('button[data-open-history]')) {
    if (!btn.closest('[hidden]')) return true;
  }
  return false;
}
function syncHistoryEmpty() {
  const anyReady = state?.sources?.apple === 'ready' || state?.sources?.strong === 'ready';
  historyEmpty.hidden = anyReady || hasHistoryTrigger();
}
function renderHistory() {
  historyPanel.replaceChildren();
  const title = document.createElement('h2'); title.id = 'history-heading'; title.textContent = 'Apple Health and Strong instructions';
  const intro = document.createElement('p'); intro.textContent = 'Trusted source files are read on this Mac and stay unchanged.';
  const apple = state.history.apple || {}, strong = state.history.strong || {};
  const appleDates = [ ...(apple.sleep || []), ...(apple.steps || []), ...(apple.mass || []), ...(apple.vitals || []) ].map(x => x.date);
  const strongDates = (strong.sessions || []).map(x => x.start);
  const dl = document.createElement('dl');
  for (const item of [describeSource('apple', 'Apple Health', appleDates), describeSource('strong', 'Strong', strongDates)]) {
    const dt = document.createElement('dt'); dt.textContent = item.label;
    const dd = document.createElement('dd'); dd.textContent = item.description; dl.append(dt, dd);
  }
  {
    const guidance = document.createElement('div');
    guidance.className = 'history-guidance';
    const guidanceHeading = document.createElement('h3'); guidanceHeading.textContent = 'Add your history';
    const launch = document.createElement('p');
    launch.textContent = 'Apple Health (export.xml) and Strong (CSV) are chosen when launching Pacefold: open Choose Pacefold Exports.command in Finder, or restart with --apple and --strong. Files can stay where they are.';
    const instructions = document.createElement('p');
    instructions.textContent = 'On iPhone, open Health, tap your picture and choose Export All Health Data. Unzip the export to get export.xml. In Strong, open Settings and choose Export Strong Data for a CSV.';
    guidance.append(guidanceHeading, launch, instructions);
    historyPanel.append(title, intro, guidance, dl);
  }
  const actions = document.createElement('div');
  actions.className = 'history-actions';
  const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Explore trends'; button.className = 'history-trends';
  button.addEventListener('click', () => {
    closeHistory();
    if (location.hash !== '#trends') location.hash = 'trends';
  });
  const phoneButton = document.createElement('button'); phoneButton.type = 'button'; phoneButton.textContent = 'Open Phone import';
  phoneButton.className = 'history-secondary';
  phoneButton.addEventListener('click', () => {
    closeHistory();
    if (location.hash !== '#transfer') location.hash = 'transfer';
  });
  const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Close';
  close.className = 'history-close';
  close.addEventListener('click', () => closeHistory(true));
  phoneButton.hidden = selectedRoute() === 'transfer';
  actions.append(button, phoneButton, close);
  historyPanel.append(actions);
  historyEmpty.replaceChildren();
  const anyReady = state.sources?.apple === 'ready' || state.sources?.strong === 'ready';
  if (!anyReady) {
    const message = document.createElement('p'); message.textContent = 'Add health history whenever you like.';
    const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Add your history';
    open.setAttribute('aria-controls', 'history-panel');
    open.addEventListener('click', () => openHistory(open));
    historyEmpty.append(message, open);
  }
  syncHistoryEmpty();
}
function openHistory(opener) {
  historyOpener = opener;
  historyPanel.querySelector('.history-secondary').hidden = selectedRoute() === 'transfer';
  historyPanel.querySelector('.history-trends').hidden = selectedRoute() === 'trends';
  if (historyOpener !== menuToggle) historyOpener?.setAttribute('aria-expanded', 'true');
  historyToggle.setAttribute('aria-expanded', 'true');
  closeMenu();
  if (!historyPanel.open) historyPanel.showModal();
  const title = historyPanel.querySelector('h2');
  title.setAttribute('tabindex', '-1');
  title.focus({preventScroll:true});
}
feature.addEventListener('click', event => {
  const opener = event.target.closest('button[data-open-history]');
  if (!opener || !feature.contains(opener)) return;
  openHistory(opener);
});
// These feature messages sit above the page. Give each one a way to clear it.
const feedbackSelectors = [
  '.pf-today .status', '.pf-nutrition > .status', '.pf-training-status',
  '.pf-insights .ins-status', '.pf-journey .journey-error',
  '.pf-trends .trends-error', '.pf-transfer > .status'
].join(', ');
const feedbackButtons = new WeakMap();
const feedbackMessages = new WeakMap();
function syncFeedback() {
  for (const button of feature.querySelectorAll('[data-feedback-dismiss]')) {
    if (!feedbackMessages.get(button)?.isConnected) button.remove();
  }
  for (const message of feature.querySelectorAll(feedbackSelectors)) {
    const visible = !message.closest('details:not([open]), dialog:not([open]), [hidden], [inert]') &&
      !!message.getClientRects().length;
    const inline = message.matches('.pf-insights .ins-periods > .ins-status') &&
      !!message.parentElement.querySelector('[data-open-history]');
    message.classList.toggle('feedback-inline', inline);
    let dismiss = feedbackButtons.get(message);
    if (!dismiss) {
      if (!message.textContent.trim() || inline || !visible) continue;
      dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.dataset.feedbackDismiss = '';
      dismiss.textContent = 'Dismiss';
      dismiss.setAttribute('aria-label', 'Dismiss message');
      let previousFocus = document.activeElement;
      dismiss.addEventListener('pointerdown', () => { previousFocus = document.activeElement; });
      dismiss.addEventListener('focus', event => {
        if (event.relatedTarget && event.relatedTarget !== dismiss) previousFocus = event.relatedTarget;
      });
      dismiss.addEventListener('click', () => {
        message.textContent = '';
        if (previousFocus?.isConnected) previousFocus.focus({preventScroll:true});
      });
      feedbackButtons.set(message, dismiss);
      feedbackMessages.set(dismiss, message);
      message.after(dismiss);
    } else if (dismiss.previousElementSibling !== message) {
      message.after(dismiss);
    }
    const hide = !message.textContent.trim() || inline || !visible;
    if (dismiss.hidden !== hide) dismiss.hidden = hide;
  }
}
new MutationObserver(() => {
  if (state) syncHistoryEmpty();
  syncFeedback();
}).observe(feature, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open', 'data-open-history'] });
document.querySelector('.skip').addEventListener('click', event => {
  event.preventDefault();
  closeMenu();
  document.querySelector('#content').focus();
});
historyToggle.addEventListener('click', () => {
  if (!historyPanel.open) openHistory(window.matchMedia('(max-width: 720px)').matches ? menuToggle : historyToggle);
  else closeHistory();
});
async function route(moveFocus = false) {
  const selected = selectedRoute();
  if (selected !== 'today') pendingProfileOpen = false;
  if (moveFocus) closeHistory();
  const turn = ++generation;
  routing = true;
  try { currentCleanup?.(); } catch { /* A broken section must not block navigation. */ }
  currentCleanup = undefined;
  feature.replaceChildren(); feature.className = 'pf-' + selected;
  heading.textContent = names[selected];
  if (mobileHeading) mobileHeading.textContent = names[selected];
  if (moveFocus) { window.scrollTo(0, 0); document.querySelector('#content').focus(); }
  for (const link of nav.querySelectorAll('a')) {
    if (link.hash === '#' + selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const mod = loaded.get(selected);
  if (!mod || typeof mod.mount !== 'function') {
    if (turn === generation) { routing = false; if (selected === 'today') pendingProfileOpen = false; syncHistoryEmpty(); }
    const wrap = document.createElement('div'); wrap.className = 'unavailable';
    const title = document.createElement('h1'); title.textContent = names[selected];
    const p = document.createElement('p'); p.textContent = 'This section is currently unavailable. You can continue using the other sections.';
    wrap.append(title, p); feature.append(wrap); return;
  }
  try {
    const cleanup = await mod.mount(feature, context(selected));
    if (turn !== generation) { if (typeof cleanup === 'function') cleanup(); return; }
    if (typeof cleanup === 'function') currentCleanup = cleanup;
    if (selected === 'transfer' && shortcutSync) shortcutView = shortcutSync.mount(feature);
    else shortcutView = null;
    if (selected === 'transfer' && phoneSync) syncView = phoneSync.mount(feature);
    else syncView = null;
    routing = false;
    syncHistoryEmpty();
    if (selected === 'today' && pendingProfileOpen) {
      pendingProfileOpen = false;
      openProfileInToday();
    }
  } catch {
    if (turn !== generation) return;
    routing = false;
    if (selected === 'today') pendingProfileOpen = false;
    feature.replaceChildren();
    const title = document.createElement('h1'); title.textContent = names[selected];
    const p = document.createElement('p'); p.textContent = 'This section could not be opened. Your saved entries are unchanged. Try another section.';
    feature.append(title, p);
    syncHistoryEmpty();
  }
}
async function start() {
  try {
    const response = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    if (!response.ok) throw Error('bootstrap');
    state = await response.json();
    state.modules ||= {}; state.history = freeze(state.history || {apple:{},strong:{}});
    const assets = new Set(state.assets || []);
    if (assets.has('/transfer/data.js')) {
      try { ({mergeStrongHistory} = await import('/transfer/data.js')); } catch { /* Existing views remain available. */ }
    }
    await Promise.all(sections.map(async ([id]) => {
      const css = '/' + id + '/style.css', js = '/' + id + '/index.js';
      if (assets.has(css)) { const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = css; document.head.append(link); }
      if (assets.has(js)) { try { loaded.set(id, await import(js)); } catch { /* Other sections remain available. */ } }
    }));
    if (assets.has('/finish.css')) {
      const finish = document.createElement('link');
      finish.rel = 'stylesheet';
      finish.href = '/finish.css';
      document.head.append(finish);
    }
    async function startSync(shortcut) {
      try {
        const {createSync, createShortcutSync, mountSync} = await import('/phone-sync.js');
        const mount = shortcut ? (await import('/shortcut-setup.js')).mountShortcutSetup : mountSync;
        let syncRevision = 0;
        const controller = (shortcut ? createShortcutSync : createSync)({
          async control(request) {
            const response = await fetch(shortcut ? '/api/shortcut-sync' : '/api/phone-sync', {method:'POST', headers:{'Content-Type':'application/json', 'X-Pacefold-CSRF':state.csrf}, body:JSON.stringify(request)});
            if (!response.ok) { const error = Error('Phone sync unavailable'); error.status = response.status; throw error; }
            return response.json();
          },
          async load() {
            const response = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
            if (!response.ok) throw Error('Journal unavailable');
            const latest = await response.json();
            const entry = latest.modules?.transfer;
            syncRevision = entry?.revision ?? 0;
            const previousRevision = state.modules.transfer?.revision ?? 0;
            if (syncRevision >= previousRevision) {
              if (entry) state.modules.transfer = entry;
              else delete state.modules.transfer;
              if (syncRevision !== previousRevision) window.dispatchEvent(new Event('pacefold-transfer-updated'));
            }
            return clone(entry?.data ?? {});
          },
          async save(data) {
            const response = await fetch('/api/save', {method:'POST', headers:{'Content-Type':'application/json','X-Pacefold-CSRF':state.csrf}, body:JSON.stringify({id:'transfer',revision:syncRevision,data})});
            if (!response.ok) throw Error('Phone save failed');
            const result = await response.json();
            if (result.revision >= (state.modules.transfer?.revision ?? 0)) {
              state.modules.transfer = {revision:result.revision,data:clone(data)};
              window.dispatchEvent(new Event('pacefold-transfer-updated'));
            }
          },
          update(value) { if (shortcut) shortcutView?.(value); else syncView?.(value); }
        });
        const mounted = {mount(host) { const render = mount(host, controller); render(controller.state); return render; }};
        if (shortcut) shortcutSync = mounted; else phoneSync = mounted;
        await controller.poll();
        setInterval(() => controller.poll(), shortcut ? 3000 : 15000);
      } catch { showNotice('Phone sync could not start. Manual import remains available.'); }
    }
    if (state.phoneSync === true) await startSync(false);
    if (state.shortcutSync === true) await startSync(true);
    renderHistory(); window.addEventListener('hashchange', () => route(true)); await route();
  } catch {
    showNotice('Pacefold could not connect to its local service. Check that it is running, then reload this page.');
  }
}
start();
