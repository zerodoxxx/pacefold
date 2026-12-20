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
const historyToggle = document.querySelector('#history-toggle');
const heading = document.querySelector('#section-name');
let state, currentCleanup, generation = 0;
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
  notice.textContent = message;
  notice.hidden = false;
}
for (const [id, name] of sections) {
  const link = document.createElement('a');
  link.href = '#' + id;
  link.textContent = name;
  nav.append(link);
}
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
function context(owner) {
  return Object.freeze({
    history: state.history,
    today: localToday,
    get(id) { return clone(state.modules[id]?.data ?? {}); },
    async save(id, data) {
      if (id !== owner || id === 'journey' || !known(id) || !data || Array.isArray(data) || typeof data !== 'object' || !validData(data)) {
        showNotice('The entry contains invalid data. Your edit is still here.');
        throw Error('Invalid save.');
      }
      const savedData = clone(data);
      const revision = state.modules[id]?.revision ?? 0;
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
      notice.hidden = true;
    },
    go(id) { if (known(id)) location.hash = id; },
    summary(id) {
      if (!known(id) || activeSummaries.has(id)) return null;
      const mod = loaded.get(id);
      if (typeof mod?.summarize !== 'function') return null;
      activeSummaries.add(id);
      try {
        const result = mod.summarize(context(id));
        return result != null && validSummary(result) ? clone(result) : null;
      } catch { return null; } finally { activeSummaries.delete(id); }
    },
    aiAvailable: state.aiAvailable === true,
    async ask(payload) {
      if (owner !== 'coach' || !state.aiAvailable || payload?.confirmed !== true) throw Error('Online coach unavailable or not confirmed.');
      const response = await fetch('/api/coach', {method:'POST', headers:{'Content-Type':'application/json','X-Pacefold-CSRF':state.csrf}, body: JSON.stringify(payload)});
      if (!response.ok) throw Error('Online coach request failed.');
      return response.json();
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
function renderHistory() {
  historyPanel.replaceChildren();
  const title = document.createElement('h2'); title.id = 'history-heading'; title.textContent = 'Imported history';
  const intro = document.createElement('p'); intro.textContent = 'Trusted source files are read on this Mac and stay unchanged.';
  const apple = state.history.apple || {}, strong = state.history.strong || {};
  const appleDates = [ ...(apple.sleep || []), ...(apple.steps || []), ...(apple.mass || []), ...(apple.vitals || []) ].map(x => x.date);
  const strongDates = (strong.sessions || []).map(x => x.start);
  const dl = document.createElement('dl');
  for (const item of [describeSource('apple', 'Apple Health', appleDates), describeSource('strong', 'Strong', strongDates)]) {
    const dt = document.createElement('dt'); dt.textContent = item.label;
    const dd = document.createElement('dd'); dd.textContent = item.description; dl.append(dt, dd);
  }
  if (state.sources?.apple !== 'ready' || state.sources?.strong !== 'ready') {
    const guidance = document.createElement('div');
    guidance.className = 'history-guidance';
    const heading = document.createElement('h3'); heading.textContent = 'Add your history';
    const instructions = document.createElement('p');
    instructions.textContent = 'On iPhone, open Health, tap your picture and choose Export All Health Data. Unzip the export and select export.xml. In Strong, open Settings and choose Export Strong Data to get a CSV.';
    const launch = document.createElement('p');
    launch.textContent = 'Open Choose Pacefold Exports.command in Finder to choose either file for this launch, or restart with --apple and --strong. You can keep using the journal without exports. Files can stay where they are.';
    guidance.append(heading, instructions, launch);
    historyPanel.append(title, intro, dl, guidance);
  } else historyPanel.append(title, intro, dl);
  const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Explore trends';
  button.addEventListener('click', () => { historyPanel.hidden = true; historyToggle.setAttribute('aria-expanded', 'false'); location.hash = 'trends'; });
  const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Close';
  close.className = 'history-close';
  close.addEventListener('click', () => {
    historyPanel.hidden = true;
    historyToggle.setAttribute('aria-expanded', 'false');
    (historyOpener?.isConnected && historyOpener.getClientRects().length ? historyOpener : historyToggle).focus();
  });
  historyPanel.append(button, close);
  if (state.sources?.apple !== 'ready' && state.sources?.strong !== 'ready') {
    const prompt = document.createElement('div'); prompt.className = 'history-empty';
    const text = document.createElement('p'); text.textContent = 'Your journal is ready. Add health history whenever you like.';
    const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Add your history';
    open.addEventListener('click', () => { historyOpener = open; historyPanel.hidden = false; historyToggle.setAttribute('aria-expanded', 'true'); close.focus(); });
    prompt.append(text, open);
    historyPanel.before(prompt);
  }
}
document.querySelector('.skip').addEventListener('click', event => {
  event.preventDefault();
  document.querySelector('#content').focus();
});
historyToggle.addEventListener('click', () => {
  historyPanel.hidden = !historyPanel.hidden;
  if (!historyPanel.hidden) historyOpener = historyToggle;
  historyToggle.setAttribute('aria-expanded', String(!historyPanel.hidden));
});
async function route(moveFocus = false) {
  const id = location.hash.slice(1);
  const selected = known(id) ? id : 'today';
  const turn = ++generation;
  try { currentCleanup?.(); } catch { /* A broken section must not block navigation. */ }
  currentCleanup = undefined;
  feature.replaceChildren(); feature.className = 'pf-' + selected;
  heading.textContent = names[selected];
  if (moveFocus) { window.scrollTo(0, 0); document.querySelector('#content').focus(); }
  for (const link of nav.querySelectorAll('a')) {
    if (link.hash === '#' + selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const mod = loaded.get(selected);
  if (!mod || typeof mod.mount !== 'function') {
    const wrap = document.createElement('div'); wrap.className = 'unavailable';
    const title = document.createElement('h1'); title.textContent = names[selected];
    const p = document.createElement('p'); p.textContent = 'This section is currently unavailable. You can continue using the other sections.';
    wrap.append(title, p); feature.append(wrap); return;
  }
  try {
    const cleanup = await mod.mount(feature, context(selected));
    if (turn !== generation) { if (typeof cleanup === 'function') cleanup(); return; }
    if (typeof cleanup === 'function') currentCleanup = cleanup;
  } catch {
    if (turn !== generation) return;
    feature.replaceChildren();
    const title = document.createElement('h1'); title.textContent = names[selected];
    const p = document.createElement('p'); p.textContent = 'This section could not be opened. Your saved entries are unchanged. Try another section.';
    feature.append(title,p);
  }
}
async function start() {
  try {
    const response = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    if (!response.ok) throw Error('bootstrap');
    state = await response.json();
    state.modules ||= {}; state.history = freeze(state.history || {apple:{},strong:{}});
    const assets = new Set(state.assets || []);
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
    renderHistory(); window.addEventListener('hashchange', () => route(true)); await route();
  } catch {
    showNotice('Pacefold could not connect to its local service. Check that it is running, then reload this page.');
  }
}
start();
