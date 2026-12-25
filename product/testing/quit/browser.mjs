import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// Exercise a real module and DOM with fictional journal entries in an isolated profile.
const root = await mkdtemp(join(tmpdir(), 'pacefold-quit-'));
let chrome, socket;
try {
  await mkdir(join(root, 'quit'));
  for (const name of ['base.css', 'ui.css', 'ui.js', 'icons.js', 'quit/index.js', 'quit/model.js', 'quit/style.css']) await cp(resolve('product/live', name), join(root, name));
  await writeFile(join(root, 'index.html'), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="base.css"><link rel="stylesheet" href="ui.css"><link rel="stylesheet" href="quit/style.css"></head><body><main class="pf-quit"></main><script type="module">
    import {mount, summarize} from './quit/index.js';
    const host = document.querySelector('.pf-quit');
    const duplicate = {id:'shared', at:'2020-01-01T10:00:00Z', kind:'smoked', count:2};
    let state = {quit:{events:[duplicate], retained:'kept'}, transfer:{events:[{...duplicate, count:9}, {id:'phone', at:'2020-01-02T10:00:00Z', kind:'craving', intensity:10, trigger:'<img src=x onerror=alert(1)>'}]}};
    window.failSave = false;
    const ctx = {today:()=>{const d=new Date(); return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}, get:id=>structuredClone(state[id] || {}), save:async(id,value)=>{if(window.holdSave) await new Promise(resolve=>window.releaseSave=resolve); if(window.failSave) throw Error('fictional failure'); state[id]=structuredClone(value);}};
    let cleanup = mount(host,ctx);
    window.fixture = {setCheckIns:days=>{state.quit.smokeFreeDates=days;}, insert:event=>{state.quit.events.push(event);}, remove:id=>{state.quit.events=state.quit.events.filter(event=>event.id!==id);}, read:()=>structuredClone(state), summary:()=>summarize(ctx), remount:()=>{cleanup?.(); cleanup=mount(host,ctx);}};
    window.ready = true;
  </script></body></html>`);
  const chromeArgs = [
    ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--allow-file-access-from-files',
    '--remote-debugging-port=0', `--user-data-dir=${join(root, 'profile')}`, 'about:blank'
  ];
  if (!chromeArgs.includes(`--user-data-dir=${join(root, 'profile')}`) ||
      (process.platform === 'darwin' && !chromeArgs.includes('--use-mock-keychain'))) throw Error('Unsafe Chrome arguments');
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', chromeArgs, {stdio:['ignore','ignore','pipe']});
  const endpoint = await new Promise((ok, fail) => {
    let output = '';
    const timeout = setTimeout(() => fail(Error('Chrome did not announce DevTools')), 15000);
    chrome.on('error', fail); chrome.on('exit', code => fail(Error(`Chrome exited: ${code}`)));
    chrome.stderr.on('data', data => {output += data; const match = output.match(/DevTools listening on (ws:\/\/\S+)/); if (match) {clearTimeout(timeout); ok(match[1]);}});
  });
  socket = new WebSocket(endpoint);
  await new Promise((ok, fail) => {socket.onopen = ok; socket.onerror = fail;});
  let id = 0;
  const pending = new Map(), listeners = new Map(), requests = [];
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.id) {const entry = pending.get(message.id); pending.delete(message.id); message.error ? entry.reject(Error(message.error.message)) : entry.resolve(message.result);}
    else {if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url); for (const listener of listeners.get(message.method) || []) listener(message.params);}
  };
  const command = (method, params = {}, sessionId) => new Promise((ok, fail) => {const n = ++id; pending.set(n, {resolve:ok, reject:fail}); socket.send(JSON.stringify({id:n, method, params, ...(sessionId ? {sessionId} : {})}));});
  const once = method => new Promise(ok => {const listener = params => {listeners.set(method, (listeners.get(method) || []).filter(item => item !== listener)); ok(params);}; listeners.set(method, [...(listeners.get(method) || []), listener]);});
  const target = await command('Target.createTarget', {url:'about:blank'});
  const {sessionId} = await command('Target.attachToTarget', {targetId:target.targetId, flatten:true});
  const send = (method, params) => command(method, params, sessionId);
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:1, mobile:true});
  const loaded = once('Page.loadEventFired');
  await send('Page.navigate', {url:pathToFileURL(join(root, 'index.html')).href}); await loaded;
  const check = async (name, fn) => {
    const result = await send('Runtime.evaluate', {expression:`(${fn.toString()})()`, returnByValue:true, awaitPromise:true});
    if (result.exceptionDetails) throw Error(`${name}: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
    assert.equal(result.result.value, true, `${name}: ${JSON.stringify(result.result.value)}`);
    console.log(`PASS ${name}`);
  };
  for (const width of [390, 1400]) {
    await send('Emulation.setDeviceMetricsOverride', {width, height:600, deviceScaleFactor:1, mobile:width === 390});
    await check(`Timer and logging leave the workspace in place at ${width}px`, async () => {
      window.scrollTo(0, 180);
      const quick = document.querySelector('.quick-buttons button');
      const timer = document.querySelector('[data-timer-button]');
      const snap = () => ({quick:document.querySelector('.quick-buttons').getBoundingClientRect().top,
        support:document.querySelector('.support').getBoundingClientRect().top,
        check:document.querySelector('.check-in').getBoundingClientRect().top, scroll:window.scrollY});
      const same = (a,b) => Math.abs(a.quick-b.quick)<1 && Math.abs(a.support-b.support)<1 &&
        Math.abs(a.check-b.check)<1 && a.scroll===b.scroll;
      timer.focus({preventScroll:true});
      const before = snap(); timer.click(); const started = snap();
      timer.click(); const stopped = snap();
      quick.focus({preventScroll:true}); quick.click();
      await Promise.resolve(); await Promise.resolve();
      const logged = snap();
      const focusRetained = document.activeElement?.textContent.trim() === 'Craving';
      const row = [...document.querySelectorAll('.history-item')].find(item => item.textContent.includes('Craving') && item.textContent.includes('On this Mac'));
      const edit = row?.querySelector('button[aria-label^="Edit"]');
      edit?.focus({preventScroll:true}); edit?.click();
      const editing = snap(), panelInRow = !!document.querySelector('.history-item .pf-panel .edit-form') && !document.querySelector('dialog');
      [...document.querySelectorAll('.history-item .pf-panel button')].find(item => item.textContent.trim() === 'Cancel')?.click();
      const closed = snap(), editFocus = document.activeElement?.getAttribute('aria-label')?.startsWith('Edit Craving');
      const updated = [...document.querySelectorAll('.history-item')].find(item => item.textContent.includes('Craving') && item.textContent.includes('On this Mac'));
      updated?.querySelector('button[aria-label^="Remove"]')?.click();
      await Promise.resolve(); await Promise.resolve();
      const checkButton = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Add check-in');
      checkButton.focus({preventScroll:true});
      const beforeCheck = snap(); checkButton.form.requestSubmit();
      await Promise.resolve(); await Promise.resolve();
      const afterCheck = snap();
      const checkFocus = document.activeElement?.textContent.trim() === 'Add check-in';
      document.querySelector('[aria-label^="Remove check-in for"]')?.click();
      await Promise.resolve(); await Promise.resolve();
      return same(before, started) && same(before, stopped) && same(before, logged) &&
        same(logged, editing) && same(logged, closed) && panelInRow && editFocus &&
        same(beforeCheck, afterCheck) && focusRetained && checkFocus || JSON.stringify({before,started,stopped,logged,editing,closed,beforeCheck,afterCheck,focusRetained,checkFocus,panelInRow,editFocus});
    });
  }
  await send('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:1, mobile:true});
  await check('Smoke-free check-in is visible and optional before interaction', () => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Add check-in');
    const form = button?.closest('form');
    const field = form?.querySelector('input[type=date]');
    const visible = node => node && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
    const today = new Date();
    const date = [today.getFullYear(), String(today.getMonth()+1).padStart(2,'0'), String(today.getDate()).padStart(2,'0')].join('-');
    if (!visible(button) || !visible(field) || field.value !== date || form.closest('details:not([open])')) return false;
    field.value = '2020-01-04'; field.dispatchEvent(new Event('input', {bubbles:true}));
    return !(fixture.read().quit.smokeFreeDates || []).length;
  });
  await check('An unfinished check-in date survives logging', async () => {
    document.querySelector('.quick-buttons button').click();
    await Promise.resolve(); await Promise.resolve();
    const form = [...document.querySelectorAll('form')].find(item => item.querySelector('button')?.textContent === 'Add check-in');
    const kept = form?.querySelector('input[type=date]')?.value === '2020-01-04';
    const row = [...document.querySelectorAll('.history-item')].find(item => item.textContent.includes('Craving') && item.textContent.includes('On this Mac'));
    [...row.querySelectorAll('button')].find(item => item.textContent.trim() === 'Remove').click();
    await Promise.resolve(); await Promise.resolve();
    return kept && !(fixture.read().quit.smokeFreeDates || []).length;
  });
  await check('A dated check-in saves once and can be removed', async () => {
    const form = [...document.querySelectorAll('form')].find(item => item.querySelector('button')?.textContent === 'Add check-in');
    form.requestSubmit(); await Promise.resolve(); await Promise.resolve();
    if (fixture.read().quit.smokeFreeDates?.join() !== '2020-01-04') return false;
    const next = [...document.querySelectorAll('form')].find(item => item.querySelector('button')?.textContent === 'Add check-in');
    const date = next.querySelector('input[type=date]'); date.value = '2020-01-04';
    date.dispatchEvent(new Event('input', {bubbles:true})); next.requestSubmit();
    await Promise.resolve(); await Promise.resolve();
    if (fixture.read().quit.smokeFreeDates?.length !== 1) return false;
    // Check-ins share the immediate removal, so Undo must bring back the same date.
    const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    const press = button => { button.focus(); button.click(); };
    const remove = async () => { press(document.querySelector('[data-check-in="2020-01-04"]')); await tick(); };
    await remove();
    if (fixture.read().quit.smokeFreeDates.length) return false;
    press([...document.querySelectorAll('.pf-toast:not([data-leaving]) button')].find(item => item.textContent === 'Undo')); await tick();
    if (fixture.read().quit.smokeFreeDates.join() !== '2020-01-04' || document.activeElement?.dataset.checkIn !== '2020-01-04') return false;
    await remove();
    return fixture.read().quit.smokeFreeDates.length === 0;
  });
  await check('Phone entries, deduplication and text safety', () => {
    const rows = [...document.querySelectorAll('.history-item')];
    const phone = rows.find(row => row.textContent.includes('From phone'));
    return window.ready && rows.length === 2 && phone?.textContent.includes('Intensity 10/10') && !phone.querySelector('button') && !document.querySelector('img') && document.body.textContent.includes('<img src=x onerror=alert(1)>') && fixture.summary().loggedDays === 2;
  });
  await check('Recent week shows recorded coverage without inventing outcomes', () => {
    const empty = document.querySelector('[data-week-summary]')?.textContent;
    fixture.insert({id:'week-example', at:new Date().toISOString(), kind:'craving', count:1});
    fixture.remount();
    const partial = document.querySelector('[data-week-summary]')?.textContent;
    fixture.remove('week-example'); fixture.remount();
    return empty?.includes('No moments or check-ins recorded in the last 7 days') && partial?.includes('1 of 7 days') && partial?.includes('1 craving') && !partial?.includes('0 smoked');
  });
  await check('A smoking entry takes precedence over a same-day check-in', () => {
    const d = new Date();
    const today = [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
    fixture.setCheckIns([today]);
    fixture.insert({id:'week-smoke', at:d.toISOString(), kind:'smoked', count:1});
    fixture.remount();
    const text = document.querySelector('[data-week-summary]').textContent;
    fixture.setCheckIns([]); fixture.remove('week-smoke'); fixture.remount();
    return text.includes('1 of 7 days') && text.includes('1 smoked') && !text.includes('smoke-free check-in');
  });
  await check('Failed quick save restores every action', async () => {
    const before = fixture.read().quit.events.length;
    window.failSave = true;
    document.querySelector('.quick-buttons button').click();
    await Promise.resolve(); await Promise.resolve();
    window.failSave = false;
    return [...document.querySelectorAll('.quick-buttons button')].every(button => !button.disabled) && document.querySelector('[data-error=log]').textContent.includes('Could not save') && fixture.read().quit.events.length === before;
  });
  await check('Quick actions show a pending save', async () => {
    const before = fixture.read().quit.events.length;
    window.holdSave = true;
    document.querySelector('.quick-buttons button').click();
    const disabled = [...document.querySelectorAll('.quick-buttons button')].every(button => button.disabled);
    const saving = document.querySelector('[role=status]').textContent.includes('Saving');
    window.holdSave = false; window.releaseSave(); await Promise.resolve(); await Promise.resolve();
    const restored = [...document.querySelectorAll('.quick-buttons button')].every(button => !button.disabled);
    const added = [...document.querySelectorAll('.history-item')].find(row => row.textContent.includes('Craving') && row.textContent.includes('On this Mac'));
    [...added.querySelectorAll('button')].find(button => button.textContent.trim() === 'Remove').click();
    await Promise.resolve(); await Promise.resolve();
    return disabled && saving && restored && fixture.read().quit.events.length === before;
  });
  await check('Log, edit and remount preserve fields', async () => {
    const click = text => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === text)?.click();
    click('Craving'); await Promise.resolve(); await Promise.resolve();
    const row = [...document.querySelectorAll('.history-item')].find(item => item.textContent.includes('Craving') && item.textContent.includes('On this Mac'));
    if (!row) return false;
    row.querySelector('button').click();
    const form = document.querySelector('.edit-form');
    if (!form) return false;
    form.querySelector('input[type="datetime-local"]').value = '2020-01-03T10:00';
    form.querySelector('input[type="number"]').value = '3';
    form.querySelector('input[type="text"]').value = 'Unsure';
    form.querySelector('select').value = '10';
    form.requestSubmit(); await Promise.resolve(); await Promise.resolve();
    fixture.remount();
    const entry = fixture.read().quit.events.find(item => item.kind === 'craving');
    return entry?.count === 3 && entry.trigger === 'Unsure' && entry.intensity === 10 && entry.at.startsWith('2020-01-03') && fixture.read().quit.retained === 'kept' && document.body.textContent.includes('Intensity 10/10');
  });
  await check('Failed save keeps the draft, Undo restores a discarded draft, and removal survives remount', async () => {
    const find = () => [...document.querySelectorAll('.history-item')].find(item => item.textContent.includes('Craving') && item.textContent.includes('On this Mac'));
    const click = (root, text) => [...root.querySelectorAll('button')].find(button => button.textContent.trim() === text).click();
    click(find(), 'Edit');
    let form = document.querySelector('.edit-form');
    form.querySelector('input[type="number"]').value = '4';
    window.failSave = true; form.requestSubmit(); await Promise.resolve(); await Promise.resolve();
    const error = form.querySelector('[data-error=edit]');
    const unchanged = fixture.read().quit.events.find(item => item.kind === 'craving')?.count === 3 &&
      error.textContent.includes('Could not save') && error.checkVisibility() && error.getBoundingClientRect().height > 0;
    const draft = document.querySelector('.edit-form input[type="number"]')?.value === '4';
    window.failSave = false;
    // Escape is a key press on the field, as a person would send it.
    form.querySelector('input[type="number"]').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}));
    const discarded = !document.querySelector('.edit-form') && document.activeElement?.hasAttribute('data-edit') &&
      document.querySelector('.pf-toast:not([data-leaving])')?.textContent.includes('Changes discarded');
    click(document.querySelector('.pf-toast:not([data-leaving])'), 'Undo');
    form = document.querySelector('.edit-form');
    const restored = form?.querySelector('input[type="number"]').value === '4';
    click(form, 'Cancel');
    click(find(), 'Remove'); await Promise.resolve(); await Promise.resolve(); fixture.remount();
    return unchanged && draft && discarded && restored && !fixture.read().quit.events.some(item => item.kind === 'craving') || JSON.stringify({unchanged, draft, discarded, restored});
  });
  // Removal is immediate, so a lossy or reordering Undo would silently damage the journal.
  await check('Remove then Undo restores the same entry', async () => {
    const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    const kept = {id:'keep-me', at:'2019-05-01T09:00:00Z', kind:'craving', count:2, trigger:'Coffee', intensity:7, intervention:'walk', outcome:'helped', extra:{note:'fictional'}};
    fixture.insert(kept);
    fixture.insert({id:'keep-after', at:'2019-05-02T09:00:00Z', kind:'resisted'});
    fixture.remount();
    const before = JSON.stringify(fixture.read().quit);
    document.querySelector('[data-event-id="keep-me"] [data-remove]').click(); await tick();
    const removed = !fixture.read().quit.events.some(item => item.id === 'keep-me') && document.querySelector('.pf-toast:not([data-leaving])').textContent.includes('Moment removed.');
    [...document.querySelectorAll('.pf-toast:not([data-leaving]) button')].find(item => item.textContent === 'Undo').click(); await tick();
    const same = JSON.stringify(fixture.read().quit) === before;
    const focused = document.activeElement?.closest('[data-event-id]')?.dataset.eventId === 'keep-me';
    fixture.remove('keep-me'); fixture.remove('keep-after'); fixture.remount();
    return removed && same && focused || JSON.stringify({removed, same, focused});
  });
  // The chip replaced a text shortcut; the journal must keep the value older entries use.
  await check('Unsure saves the same stored value and opens with the chip on', async () => {
    const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    const open = id => { document.querySelector(`[data-event-id="${id}"] [data-edit]`).click(); return document.querySelector('.edit-form'); };
    const stored = id => fixture.read().quit.events.find(item => item.id === id).trigger;
    fixture.insert({id:'chip', at:'2019-05-01T09:00:00Z', kind:'craving', trigger:'Coffee'});
    fixture.insert({id:'legacy', at:'2019-04-01T09:00:00Z', kind:'craving', trigger:'unsure'});
    fixture.remount();
    let form = open('chip'), chip = form.querySelector('[data-unsure]'), field = form.elements.trigger;
    const off = chip.getAttribute('aria-pressed') === 'false' && !field.disabled;
    chip.click();
    const on = chip.getAttribute('aria-pressed') === 'true' && field.disabled && field.value === '';
    chip.click();
    const editable = !field.disabled;
    chip.click(); form.requestSubmit(); await tick(); fixture.remount();
    const saved = stored('chip') === 'Unsure';
    form = open('chip');
    const reopened = form.querySelector('[data-unsure]').getAttribute('aria-pressed') === 'true' && form.elements.trigger.disabled;
    form.requestSubmit(); await tick();
    const again = stored('chip') === 'Unsure';
    open('legacy').requestSubmit(); await tick();
    const legacy = stored('legacy') === 'unsure';
    fixture.remove('chip'); fixture.remove('legacy'); fixture.remount();
    return off && on && editable && saved && reopened && again && legacy || JSON.stringify({off, on, editable, saved, reopened, again, legacy});
  });
  await check('Timer follows the captured craving and a failed follow-up can be retried and cleared', async () => {
    const click = text => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === text)?.click();
    const OriginalDate = Date, originalInterval = window.setInterval, originalClear = window.clearInterval;
    let now = new OriginalDate().setHours(12, 0, 0, 0), tick;
    window.Date = class extends OriginalDate { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } };
    window.setInterval = fn => { tick = fn; return 123; };
    window.clearInterval = () => {};
    try {
      click('Craving'); await Promise.resolve(); await Promise.resolve();
      const target = fixture.read().quit.events.find(item => item.kind === 'craving');
      click('Drink water'); click('Start timer');
      now += 1000; click('Craving'); await Promise.resolve(); await Promise.resolve();
      click('Resisted'); await Promise.resolve(); await Promise.resolve();
      now += 120000; tick();
      document.querySelector(`[data-event-id="${target.id}"] button`).click();
      let ordinary = document.querySelector('.edit-form');
      if (ordinary.querySelector('[name=intervention]').value !== '') return false;
      [...ordinary.querySelectorAll('button')].find(button => button.textContent === 'Cancel').click();
      click('Add follow-up');
      let form = document.querySelector('.edit-form');
      if (!form || form.querySelector('[name=intervention]').value !== 'water') return false;
      form.querySelector('[name=outcome]').value = 'helped';
      window.failSave = true; form.requestSubmit(); await Promise.resolve(); await Promise.resolve();
      if (fixture.read().quit.events.find(item => item.id === target.id).outcome || form.querySelector('[name=outcome]').value !== 'helped') return false;
      window.failSave = false; form.requestSubmit(); await Promise.resolve(); await Promise.resolve();
      let state = fixture.read().quit.events;
      if (state.length !== 4 || state.find(item => item.id === target.id).outcome !== 'helped' || state.find(item => item.kind === 'resisted').outcome || fixture.summary().helpedOutcomes !== 1) return false;
      const row = document.querySelector(`[data-event-id="${target.id}"]`);
      row.querySelector('button').click(); form = document.querySelector('.edit-form');
      form.querySelector('[name=intervention]').value = ''; form.querySelector('[name=outcome]').value = '';
      form.requestSubmit(); await Promise.resolve(); await Promise.resolve(); fixture.remount();
      state = fixture.read().quit.events;
      const cleared = state.find(item => item.id === target.id);
      if (state.length !== 4 || 'intervention' in cleared || 'outcome' in cleared || fixture.summary().interventionAttempts !== undefined) return false;
      fixture.insert({id:'malformed', at:new Date().toISOString(), kind:'craving', intervention:{toString:null}, outcome:[]});
      fixture.remount();
      const malformed = document.querySelector('[data-event-id="malformed"]');
      if (!malformed?.textContent.includes('Unsupported action answer') || !malformed.textContent.includes('Unsupported outcome answer')) return false;
      malformed.querySelector('button').click(); form = document.querySelector('.edit-form');
      if (form.querySelector('[name=intervention]').value !== '__unchanged' || form.querySelector('[name=outcome]').value !== '__unchanged') return false;
      form.requestSubmit(); await Promise.resolve(); await Promise.resolve();
      const saved = fixture.read().quit.events.find(item => item.id === 'malformed');
      return saved.intervention.toString === null && Array.isArray(saved.outcome);
    } finally { window.Date = OriginalDate; window.setInterval = originalInterval; window.clearInterval = originalClear; window.failSave = false; }
  });
  await check('Narrow page fits and a control receives keyboard focus', () => {
    const control = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Craving'); control.focus();
    return document.documentElement.scrollWidth <= innerWidth && document.activeElement === control;
  });
  assert(requests.every(url => url.startsWith('file:') || url.startsWith('data:')), `Unexpected request: ${JSON.stringify(requests)}`);
  console.log('PASS no network requests');
} finally {
  socket?.close();
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    const stopped = new Promise(ok => chrome.once('exit', ok));
    chrome.kill();
    await stopped;
  }
  await rm(root, {recursive:true, force:true, maxRetries:3, retryDelay:100});
}
