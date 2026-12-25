// A phone entry must appear once in the quit log after reimport and restart.
import {spawn} from 'node:child_process';
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import assert from 'node:assert/strict';

const dir = await realpath(await mkdtemp(join(tmpdir(), 'pacefold-journey-')));
const profile = join(dir, 'chrome');
const journal = join(dir, 'journal.sqlite3');
const phoneFile = resolve('apple/Tests/fictional.json');
const env = {...process.env};
delete env.OPENAI_API_KEY;

let server, chrome, socket;
const stopped = child => !child || child.exitCode !== null || child.signalCode !== null;
async function stop(child) {
  if (stopped(child)) return;
  const exit = new Promise(resolveExit => child.once('exit', resolveExit));
  child.kill('SIGTERM');
  await exit;
}
function outputMatch(child, stream, expression, description) {
  return new Promise((resolveOutput, reject) => {
    let output = '';
    const timeout = setTimeout(() => done(new Error(`Timed out waiting for ${description}`)), 20000);
    const done = (error, value) => {
      clearTimeout(timeout);
      child[stream].off('data', onData);
      child.off('error', onError);
      child.off('exit', onExit);
      if (error) reject(error); else resolveOutput(value);
    };
    const onData = chunk => {
      output += chunk.toString();
      const match = output.match(expression);
      if (match) done(null, match[0]);
    };
    const onError = error => done(error);
    const onExit = code => done(new Error(`${description} exited before ready (${code})`));
    child[stream].on('data', onData);
    child.once('error', onError);
    child.once('exit', onExit);
  });
}
async function startServer(sources = ['--empty']) {
  const child = spawn('python3', ['-B', resolve('product/serve.py'), '--port', '0', ...sources, '--state', journal], {env, stdio:['ignore','pipe','pipe']});
  const url = await outputMatch(child, 'stdout', /http:\/\/127\.0\.0\.1:\d+\//, 'local app');
  return {child, url};
}

try {
  let started = await startServer();
  server = started.child;
  const allowedOrigins = new Set([new URL(started.url).origin]);
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check',...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),'--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],
    {env,stdio:['ignore','ignore','pipe']});
  const endpoint = await outputMatch(chrome, 'stderr', /ws:\/\/\S+/, 'Chrome');
  socket = new WebSocket(endpoint);
  await new Promise((resolveOpen, reject) => { socket.onopen = resolveOpen; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map(), listeners = new Map(), requests = [];
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result);
    } else {
      if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url);
      for (const listener of listeners.get(message.method) || []) listener(message.params);
    }
  };
  const command = (method, params = {}, sessionId) => new Promise((resolveCommand, reject) => {
    const id = ++sequence;
    pending.set(id, {resolve:resolveCommand, reject});
    socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
  });
  const once = method => new Promise(resolveEvent => {
    const listener = params => { listeners.set(method, (listeners.get(method) || []).filter(fn => fn !== listener)); resolveEvent(params); };
    listeners.set(method, [...(listeners.get(method) || []), listener]);
  });
  const {targetId} = await command('Target.createTarget', {url:'about:blank'});
  const {sessionId} = await command('Target.attachToTarget', {targetId, flatten:true});
  const send = (method, params) => command(method, params, sessionId);
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:1, mobile:true});
  async function evaluate(fn, ...args) {
    const result = await send('Runtime.evaluate', {expression:`(${fn.toString()})(...${JSON.stringify(args)})`, returnByValue:true, awaitPromise:true});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async function waitFor(fn, description, ...args) {
    const result = await evaluate((source, inputs, label) => new Promise((resolveWait, reject) => {
      const test = Function('return (' + source + ')')();
      let observer, timeout;
      const check = () => {
        try {
          if (test(...inputs)) { observer?.disconnect(); clearTimeout(timeout); resolveWait(true); }
        } catch (error) { observer?.disconnect(); clearTimeout(timeout); reject(error); }
      };
      observer = new MutationObserver(check);
      observer.observe(document.documentElement, {subtree:true, childList:true, attributes:true, characterData:true});
      timeout = setTimeout(() => {observer.disconnect(); reject(new Error('Timed out: ' + label));}, 10000);
      check();
    }), fn.toString(), args, description);
    assert.equal(result, true, description);
  }
  async function navigate(url) {
    const loaded = once('Page.loadEventFired');
    await send('Page.navigate', {url});
    await loaded;
    await waitFor(() => document.querySelector('main') !== null, 'application shell');
  }
  const clickText = (text, tag = 'button') => evaluate((label, kind) => {
    const target = [...document.querySelectorAll(kind)].find(el => el.textContent.trim() === label);
    if (!target) throw new Error('Control not found: ' + label);
    target.click();
  }, text, tag);
  async function choosePhoneFile() {
    await waitFor(() => !!document.querySelector('.pf-transfer input[type=file]'), 'phone file picker');
    const {root} = await send('DOM.getDocument', {depth:-1, pierce:true});
    const {nodeId} = await send('DOM.querySelector', {nodeId:root.nodeId, selector:'.pf-transfer input[type=file]'});
    await send('DOM.setFileInputFiles', {nodeId, files:[phoneFile]});
    await waitFor(() => document.querySelector('.pf-transfer .preview')?.textContent.includes('Review this import'), 'import preview');
  }
  await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:'dark'}]});
  await navigate(started.url);
  await waitFor(() => [...document.querySelectorAll('button,a')].some(el => el.textContent.trim() === 'Phone import'), 'navigation');
  await waitFor(() => !!document.querySelector('.pf-today input[name=energy][value=Steady]'), 'Today check-in');
  await clickText('Today’s check-in', 'summary');
  assert.equal(await evaluate(() => { const input = document.querySelector('.pf-today input[name=energy][value=Steady]'); return input.checkVisibility() && input.getBoundingClientRect().width > 0 && input.getBoundingClientRect().height > 0; }), true, 'Check-in input is visible');
  await evaluate(() => document.querySelector('.pf-today input[name=energy][value=Steady]').click());
  await evaluate(() => document.querySelector('#menu-toggle').click());
  assert.equal(await evaluate(() => document.querySelector('#menu-toggle').getAttribute('aria-expanded')), 'true');
  assert.equal(await evaluate(() => document.querySelector('input[name=appearance][value=system]')?.checked), true, 'System appearance starts selected');
  const background = () => evaluate(() => getComputedStyle(document.body).backgroundColor);
  const darkBackground = await background();
  const chooseAppearance = value => evaluate(choice => {
    const radio = document.querySelector(`input[name=appearance][value=${choice}]`);
    if (!radio || !radio.labels.length) throw new Error(`Labelled appearance choice missing: ${choice}`);
    radio.focus(); radio.click();
  }, value);
  await chooseAppearance('light');
  const lightBackground = await background();
  assert.notEqual(lightBackground, darkBackground, 'Light and dark backgrounds differ');
  await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:'light'}]});
  await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:'dark'}]});
  assert.equal(await background(), lightBackground, 'Light choice overrides system changes');
  await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:'light'}]});
  await chooseAppearance('dark');
  assert.equal(await background(), darkBackground, 'Dark choice overrides the light system preference');
  await chooseAppearance('system');
  await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:'light'}]});
  await waitFor(color => getComputedStyle(document.body).backgroundColor === color, 'system light appearance', lightBackground);
  assert.equal(await background(), lightBackground, 'System follows the light system preference');
  await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:'dark'}]});
  await waitFor(color => getComputedStyle(document.body).backgroundColor === color, 'system dark appearance', darkBackground);
  assert.equal(await background(), darkBackground, 'System follows the dark system preference');
  assert.equal(await evaluate(() => document.querySelector('.pf-today input[name=energy][value=Steady]')?.checked), true, 'Appearance changes preserve the unsaved check-in');
  await clickText('Phone import', 'button, a');
  await waitFor(() => !!document.querySelector('.pf-transfer button[data-open-history]'), 'history instructions');
  const beforeHistory = await evaluate(() => {
    const trigger = document.querySelector('.pf-transfer button[data-open-history]');
    trigger.scrollIntoView({block:'center'}); trigger.focus({preventScroll:true});
    return {scroll:window.scrollY, title:document.querySelector('.pf-transfer h1').getBoundingClientRect().top, trigger:trigger.getBoundingClientRect().top};
  });
  await evaluate(() => document.querySelector('.pf-transfer button[data-open-history]').click());
  const openedHistory = await evaluate(() => ({
    modal:document.querySelector('#history-panel').matches(':modal'),
    scroll:window.scrollY, title:document.querySelector('.pf-transfer h1').getBoundingClientRect().top,
    trigger:document.querySelector('.pf-transfer button[data-open-history]').getBoundingClientRect().top,
    text:document.querySelector('#history-panel').textContent
  }));
  assert.equal(openedHistory.modal, true, 'History instructions open as a dialog');
  assert.equal(openedHistory.scroll, beforeHistory.scroll, 'Opening instructions preserves scroll');
  assert.equal(openedHistory.title, beforeHistory.title, 'Opening instructions preserves page position');
  assert.equal(openedHistory.trigger, beforeHistory.trigger, 'Opening instructions preserves the triggering button position');
  assert.match(openedHistory.text, /Export All Health Data/);
  await send('Input.dispatchKeyEvent', {type:'keyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
  await send('Input.dispatchKeyEvent', {type:'keyUp', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
  assert.equal(await evaluate(() => document.querySelector('#history-panel').contains(document.activeElement)), true, 'Keyboard focus stays in the instructions');
  await send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
  assert.deepEqual(await evaluate(() => ({
    open:document.querySelector('#history-panel').open, scroll:window.scrollY,
    trigger:document.querySelector('.pf-transfer button[data-open-history]').getBoundingClientRect().top,
    focused:document.activeElement === document.querySelector('.pf-transfer button[data-open-history]')
  })), {open:false, scroll:beforeHistory.scroll, trigger:beforeHistory.trigger, focused:true}, 'Escape closes instructions and restores focus without moving the page');
  await evaluate(() => document.querySelector('.pf-transfer button[data-open-history]').click());
  await clickText('Close');
  assert.deepEqual(await evaluate(() => ({
    open:document.querySelector('#history-panel').open, scroll:window.scrollY,
    focused:document.activeElement === document.querySelector('.pf-transfer button[data-open-history]')
  })), {open:false, scroll:beforeHistory.scroll, focused:true}, 'Close preserves the page and restores focus');
  await choosePhoneFile();
  await clickText('Import to this Mac');
  await waitFor(() => document.querySelector('.pf-transfer .status[role=status]')?.textContent.includes('Import saved on this Mac.'), 'import saved');
  await clickText('View quit log');
  await waitFor(() => document.querySelectorAll('.pf-quit [data-history] .history-item').length === 1, 'phone event in quit history');
  assert.equal(await evaluate(() => document.querySelector('.pf-quit [data-history]').textContent.includes('From phone')), true);
  await clickText('Phone import', 'button, a');
  await choosePhoneFile();
  await waitFor(() => document.querySelector('.pf-transfer .preview')?.textContent.includes('already imported'), 'duplicate identified');
  // A duplicate-only file must not allow another save.
  assert.equal(await evaluate(() => [...document.querySelectorAll('.pf-transfer button')]
    .find(el => el.textContent.trim() === 'Import to this Mac')?.disabled), true);
  await clickText('View quit log');
  assert.equal(await evaluate(() => document.querySelectorAll('.pf-quit [data-history] .history-item').length), 1);
  await clickText('Craving');
  await waitFor(() => document.querySelectorAll('.pf-quit [data-history] .history-item').length === 2, 'local craving saved');
  await stop(server);
  started = await startServer();
  server = started.child;
  allowedOrigins.add(new URL(started.url).origin);
  await navigate(started.url);
  await waitFor(() => [...document.querySelectorAll('button,a')].some(el => el.textContent.trim() === 'Quit'), 'navigation after restart');
  await clickText('Quit', 'button, a');
  await waitFor(() => document.querySelectorAll('.pf-quit [data-history] .history-item').length === 2, 'both entries after restart');
  const saved = await evaluate(() => document.querySelector('.pf-quit [data-history]').textContent);
  assert.ok(saved.includes('From phone') && saved.includes('On this Mac'));
  await clickText('Today', 'button, a');
  await waitFor(() => !!document.querySelector('.pf-today h1'), 'Today after restart');
  const apple = join(dir, 'fictional-health.xml'), strong = join(dir, 'fictional-strong.csv');
  await writeFile(apple, '<HealthData></HealthData>');
  await writeFile(strong, 'Date,Workout Name,Exercise Name,Weight,Reps\n');
  await stop(server);
  started = await startServer(['--apple', apple, '--strong', strong]);
  server = started.child;
  allowedOrigins.add(new URL(started.url).origin);
  await navigate(started.url);
  await waitFor(() => !!document.querySelector('.pf-today h1'), 'Today with loaded sources');
  await clickText('Phone import', 'button, a');
  await waitFor(() => !!document.querySelector('.pf-transfer button[data-open-history]'), 'history instructions with loaded sources');
  await evaluate(() => document.querySelector('.pf-transfer button[data-open-history]').click());
  assert.match(await evaluate(() => document.querySelector('#history-panel').textContent), /Export All Health Data/, 'Loaded sources still show export instructions');
  assert.match(await evaluate(() => document.querySelector('#history-panel').textContent), /Choose Pacefold Exports.command/, 'Loaded sources still show launcher instructions');
  assert.equal(await evaluate(() => document.querySelector('#history-panel .history-secondary').hidden), true, 'Phone import is not repeated on its own page');
  await clickText('Close');
  const unexpected = requests.filter(url => url !== 'about:blank' && !url.startsWith('data:') && !allowedOrigins.has(new URL(url).origin));
  assert.deepEqual(unexpected.map(url => new URL(url).protocol), [], 'unexpected external request protocols');
  console.log('PASS phone import, deduplication, quit logging, restart and offline navigation');
} finally {
  socket?.close();
  await stop(chrome);
  await stop(server);
  await rm(dir, {recursive:true, force:true, maxRetries:4});
}
