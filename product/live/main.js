import {icon} from './icons.js';
import {createPalette, shortcutHint, shortcutKeys} from './palette.js';

const sections = [
  ['today', 'Today'], ['nutrition', 'Nutrition'], ['training', 'Training'], ['quit', 'Quit'],
  ['journey', 'Journey'], ['insights', 'Insights'], ['trends', 'Trends'], ['coach', 'Coach'], ['transfer', 'Phone import']
];
// Profile has its own page and address but is not one of the areas in the list.
const names = {...Object.fromEntries(sections), profile: 'Profile'};
const known = id => typeof id === 'string' && Object.hasOwn(names, id);
const nav = document.querySelector('#navigation');
const feature = document.querySelector('#feature');
const notice = document.querySelector('#notice');
const historyEmpty = document.querySelector('#history-empty');
const menuToggle = document.querySelector('#menu-toggle');
const railToggle = document.querySelector('#rail-toggle');
const sidebarMenu = document.querySelector('#sidebar-menu');
const searchButton = sidebarMenu.querySelector('.side-search');
const profileLink = sidebarMenu.querySelector('.side-profile');
const avatar = profileLink.querySelector('.avatar');
const heading = document.querySelector('#section-name');
let state, currentCleanup, generation = 0, routing = false, pending, cancelDeferredFood;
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
const navIcons = {transfer: 'phone'};
const groups = [['today'], ['nutrition', 'training', 'quit'], ['journey', 'insights', 'trends', 'coach'], ['transfer']];
const navDescriptions = {
  journey: 'Compare two periods',
  insights: 'Find patterns to try',
  trends: 'Chart daily readings',
  transfer: 'Sync steps or import a file'
};
for (const ids of groups) {
  const group = document.createElement('div');
  group.className = 'nav-section';
  for (const id of ids) {
    const link = document.createElement('a');
    link.href = '#' + id;
    const label = document.createElement('span'); label.className = 'side-label'; label.textContent = names[id];
    link.append(icon(navIcons[id] || id), label);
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
      group.append(item);
    } else {
      group.append(link);
    }
  }
  nav.append(group);
}
document.querySelector('.stored-note').prepend(icon('lock'));
for (const [value, name] of [['system', 'monitor'], ['light', 'sun'], ['dark', 'moon']]) {
  document.querySelector(`.appearance input[value="${value}"] + span`).append(icon(name));
}
function showAvatar() {
  const name = state?.modules.today?.data?.profile?.name;
  const initial = typeof name === 'string' ? Array.from(name.trim())[0] : undefined;
  avatar.replaceChildren(initial ? initial.toLocaleUpperCase() : icon('profile'));
}
showAvatar();
// Collapsed to an icon rail. Session only, like appearance: a reload shows the full sidebar.
function setRail(collapsed) {
  document.documentElement.classList.toggle('rail', collapsed);
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  railToggle.setAttribute('aria-expanded', String(!collapsed));
  railToggle.setAttribute('aria-label', label);
  railToggle.title = label;
  for (const link of sidebarMenu.querySelectorAll('a, .side-search')) {
    const name = link.querySelector('.side-label').textContent;
    if (collapsed) { link.title = name; link.setAttribute('aria-label', name); }
    else { link.removeAttribute('title'); link.removeAttribute('aria-label'); }
  }
}
railToggle.append(icon('sidebar'));
railToggle.addEventListener('click', () => setRail(!document.documentElement.classList.contains('rail')));
function selectedRoute() {
  const id = location.hash.slice(1);
  return known(id) ? id : 'today';
}
function closeMenu(restoreFocus = false) {
  sidebarMenu.classList.remove('is-open');
  menuToggle.setAttribute('aria-expanded', 'false');
  if (restoreFocus) menuToggle.focus();
}
menuToggle.addEventListener('click', () => {
  const open = sidebarMenu.classList.toggle('is-open');
  menuToggle.setAttribute('aria-expanded', String(open));
  if (open) (sidebarMenu.querySelector('[aria-current="page"]') || nav.querySelector('a'))?.focus();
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
  if (event.target.closest?.('a[href], button, input, select, textarea, summary, label')) return;
  // The click landed on nothing that takes focus, so focus would be lost with the menu.
  setTimeout(() => {
    const active = document.activeElement;
    if (active === document.body || active?.id === 'content' || sidebarMenu.contains(active)) menuToggle.focus({preventScroll:true});
  });
}, true);
window.matchMedia('(max-width: 720px)').addEventListener('change', () => closeMenu());
// The Matcha pools follow the local hour (base.css). Nothing is stored.
function syncDaypart() {
  const hour = new Date().getHours();
  document.documentElement.dataset.daypart = hour < 5 || hour >= 21 ? 'night' : hour < 11 ? 'morning' : hour < 17 ? 'day' : 'evening';
}
syncDaypart();
setInterval(syncDaypart, 15 * 60 * 1000);
// Appearance is CSS only (base.css), driven by the sidebar radios. Session only: nothing is stored, and focus, drafts and
// the feature stay in place. The Profile page shows the same choice.
function syncAppearance(value = document.querySelector('.appearance input:checked')?.value || 'system') {
  for (const radio of document.querySelectorAll(`input[name="appearance"][value="${value}"], input[name="profile-appearance"][value="${value}"]`)) radio.checked = true;
}
document.addEventListener('change', event => {
  if (event.target.name === 'appearance' || event.target.name === 'profile-appearance') syncAppearance(event.target.value);
});
sidebarMenu.addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link) return;
  const wasOpen = sidebarMenu.classList.contains('is-open');
  closeMenu();
  if (link.hash === location.hash || (link.hash === '#today' && !location.hash)) {
    event.preventDefault();
    if (wasOpen) document.querySelector('#content').focus();
  }
});
document.querySelector('.brand').addEventListener('click', () => closeMenu());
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
      if (id === 'today') showAvatar();
      ownerRevision = result.revision;
      notice.hidden = true;
    },
    go(id) { if (known(id)) location.hash = id; },
    importedSources,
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
function importedSources() {
  const apple = state.history.apple || {}, strong = state.history.strong || {};
  const appleDates = [ ...(apple.sleep || []), ...(apple.steps || []), ...(apple.mass || []), ...(apple.vitals || []) ].map(x => x.date);
  const strongDates = (strong.sessions || []).map(x => x.start);
  return [describeSource('apple', 'Apple Health', appleDates), describeSource('strong', 'Strong', strongDates)];
}
function syncHistoryEmpty() {
  const anyReady = state?.sources?.apple === 'ready' || state?.sources?.strong === 'ready';
  historyEmpty.hidden = anyReady || selectedRoute() === 'profile' ||
    [...feature.querySelectorAll('button[data-open-history]')].some(button => !button.closest('[hidden]'));
}
function renderHistoryEmpty() {
  const message = document.createElement('p'); message.textContent = 'Add health history whenever you like.';
  const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Add your history';
  open.addEventListener('click', showHistory);
  historyEmpty.replaceChildren(message, open);
  syncHistoryEmpty();
}
// Go to a page, then run a step on it once it has mounted.
function goTo(id, then) {
  closeMenu();
  if (selectedRoute() === id && !routing) {
    if (then) then();
    else document.querySelector('#content').focus();
    return;
  }
  pending = then && {id, then};
  if (selectedRoute() !== id) location.hash = id;
}
function focusHeading(title) {
  if (!title) return;
  title.tabIndex = -1;
  title.scrollIntoView({block:'start'});
  title.focus({preventScroll:true});
}
// Imported history is a section on the Phone import page: go there, then move to its heading.
function showHistory() {
  goTo('transfer', () => focusHeading(feature.querySelector('[data-imported-history] h2')));
}
// The same button a click would use, so the page keeps its own rules about unsaved food.
function addFood() {
  cancelDeferredFood?.();
  const turn = generation;
  function open() {
    if (selectedRoute() !== 'nutrition' || turn !== generation) { cancelDeferredFood?.(); return; }
    const add = feature.querySelector('.add-food');
    if (!add) return;
    cancelDeferredFood?.();
    if (add.getAttribute('aria-expanded') !== 'true') add.click();
    else feature.querySelector('.food-add input:not([type=hidden])')?.focus();
  }
  const observer = new MutationObserver(open);
  cancelDeferredFood = () => { observer.disconnect(); cancelDeferredFood = undefined; };
  observer.observe(feature, {childList:true, subtree:true});
  open();
}
const aliases = {
  today: ['home'], nutrition: ['food', 'meals', 'calories', 'weight'], training: ['workouts', 'exercise', 'strength'],
  quit: ['smoking', 'cigarettes', 'cravings'], journey: ['compare'], insights: ['patterns', 'ideas'], trends: ['charts'],
  coach: ['ask', 'chat'], transfer: ['iphone', 'sync', 'import'], profile: ['name', 'account']
};
const appearances = [['system', 'System', 'monitor'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']];
const narrow = window.matchMedia('(max-width: 720px)');
function paletteCommands() {
  const pages = Object.keys(names).map(id => ({
    group:'Pages', label:names[id], icon:navIcons[id] || id, hint:navDescriptions[id], aliases:aliases[id], run:() => goTo(id)
  }));
  const rail = document.documentElement.classList.contains('rail');
  const appearance = document.querySelector('.appearance input:checked')?.value || 'system';
  const actions = [
    {label:'Add food', icon:'plus', hint:names.nutrition, aliases:['meal', 'eat', 'log food'], run:() => goTo('nutrition', addFood)},
    {label:'Log a moment', icon:'quit', hint:names.quit, aliases:['smoking', 'smoked', 'craving', 'resisted'],
      run:() => goTo('quit', () => focusHeading(feature.querySelector('.quick h2')))},
    {label:'Import from phone', icon:'phone', hint:names.transfer, aliases:['iphone', 'file', 'json'],
      run:() => goTo('transfer', () => focusHeading(feature.querySelector('.file-import h2')))},
    // Narrow screens have a menu in place of the sidebar, so there is nothing to collapse.
    ...(narrow.matches ? [] : [{label:rail ? 'Expand sidebar' : 'Collapse sidebar', icon:'sidebar', aliases:['rail'], stays:true, run:() => setRail(!rail)}]),
    ...appearances.map(([value, name, symbol]) => ({
      label:`Appearance: ${name}`, icon:symbol, hint:value === appearance ? 'Current' : '', aliases:['theme', `${value} mode`], stays:true, run:() => syncAppearance(value)
    }))
  ];
  return [...pages, ...actions.map(action => ({group:'Actions', ...action}))];
}
// Focus returns to where it was. A control that is now hidden hands it to the nearest thing that opens the same place.
function returnFocus(opener) {
  if (!opener || opener === document.body) return;
  const visible = element => element.isConnected && element.getClientRects().length > 0;
  const fallback = !sidebarMenu.contains(opener) ? document.querySelector('#content') : visible(menuToggle) ? menuToggle : searchButton;
  (visible(opener) ? opener : fallback).focus({preventScroll:true});
}
const palette = createPalette({commands:paletteCommands, onOpen:() => closeMenu(), restoreFocus:returnFocus});
const searchKey = document.createElement('kbd');
searchKey.className = 'side-hint';
searchKey.setAttribute('aria-hidden', 'true');
searchKey.textContent = shortcutHint;
searchButton.prepend(icon('search'));
searchButton.append(searchKey);
searchButton.setAttribute('aria-keyshortcuts', shortcutKeys);
searchButton.addEventListener('click', () => palette.open(searchButton));
feature.addEventListener('click', event => {
  const opener = event.target.closest('button[data-open-history]');
  if (!opener || !feature.contains(opener)) return;
  showHistory();
});
// These feature messages sit above the page. Give each one a way to clear it.
const feedbackSelectors = [
  '.pf-today .status', '.pf-nutrition > .status',
  '.pf-insights .ins-status', '.pf-journey .journey-error',
  '.pf-trends .trends-error'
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
async function route(moveFocus = false) {
  cancelDeferredFood?.();
  const selected = selectedRoute();
  if (pending?.id !== selected) pending = undefined;
  const turn = ++generation;
  routing = true;
  try { currentCleanup?.(); } catch { /* A broken section must not block navigation. */ }
  currentCleanup = undefined;
  feature.replaceChildren(); feature.className = 'pf-' + selected;
  heading.textContent = names[selected];
  if (moveFocus) { window.scrollTo(0, 0); document.querySelector('#content').focus(); }
  for (const link of sidebarMenu.querySelectorAll('a')) {
    if (link.hash === '#' + selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const mod = loaded.get(selected);
  if (!mod || typeof mod.mount !== 'function') {
    if (turn === generation) { routing = false; pending = undefined; syncHistoryEmpty(); }
    const wrap = document.createElement('div'); wrap.className = 'unavailable';
    const title = document.createElement('h1'); title.textContent = names[selected];
    const p = document.createElement('p'); p.textContent = 'This section is currently unavailable. You can continue using the other sections.';
    wrap.append(title, p); feature.append(wrap); return;
  }
  try {
    // The Profile page edits the profile kept in the Today journal.
    const cleanup = await mod.mount(feature, context(selected === 'profile' ? 'today' : selected));
    if (turn !== generation) { if (typeof cleanup === 'function') cleanup(); return; }
    if (typeof cleanup === 'function') currentCleanup = cleanup;
    if (selected === 'transfer' && shortcutSync) shortcutView = shortcutSync.mount(feature);
    else shortcutView = null;
    if (selected === 'transfer' && phoneSync) syncView = phoneSync.mount(feature);
    else syncView = null;
    routing = false;
    syncHistoryEmpty();
    if (selected === 'profile') syncAppearance();
    const arrival = pending;
    pending = undefined;
    arrival?.then();
  } catch {
    if (turn !== generation) return;
    routing = false;
    pending = undefined;
    feature.replaceChildren();
    const title = document.createElement('h1'); title.textContent = names[selected];
    const p = document.createElement('p'); p.textContent = 'This section could not be opened. Your saved entries are unchanged. Try another section.';
    feature.append(title, p);
    syncHistoryEmpty();
  }
}
const motion = window.matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)');
let transition;
// A change of page crossfades the main column where the browser can (base.css). Otherwise it swaps at once.
function changePage() {
  if (!document.startViewTransition || !motion.matches || feature.className === 'pf-' + selectedRoute()) return route(true);
  // The browser calls back a frame later. Until then nothing may run against the page on screen.
  routing = true;
  const main = document.querySelector('#content'), root = document.documentElement;
  const top = main.getBoundingClientRect().top;
  root.dataset.routeChange = '';
  const current = transition = document.startViewTransition(async () => {
    await route(true);
    root.style.setProperty('--pf-vt-shift', `${top - main.getBoundingClientRect().top}px`);
  });
  // A newer change of page skips this one; that is not an error.
  current.ready.catch(() => {});
  const done = () => { if (transition === current) delete root.dataset.routeChange; };
  current.finished.then(done, done);
}
async function start() {
  try {
    const response = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    if (!response.ok) throw Error('bootstrap');
    state = await response.json();
    state.modules ||= {}; state.history = freeze(state.history || {apple:{},strong:{}});
    showAvatar();
    const assets = new Set(state.assets || []);
    if (assets.has('/transfer/data.js')) {
      try { ({mergeStrongHistory} = await import('/transfer/data.js')); } catch { /* Existing views remain available. */ }
    }
    // Creates the toast live region before any section needs it.
    if (assets.has('/ui.js')) { try { await import('/ui.js'); } catch { /* Sections that need it import it themselves. */ } }
    await Promise.all(Object.keys(names).map(async id => {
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
    renderHistoryEmpty(); window.addEventListener('hashchange', changePage); await route();
  } catch {
    showNotice('Pacefold could not connect to its local service. Check that it is running, then reload this page.');
  }
}
start();
