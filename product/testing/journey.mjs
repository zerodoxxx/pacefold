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
  await evaluate(() => document.querySelector('.pf-transfer button[data-open-history]').click());
  const openedHistory = await evaluate(() => {
    const section = document.querySelector('.pf-transfer [data-imported-history]');
    const title = section.querySelector('h2');
    return {dialog:!!section.closest('dialog'), focused:document.activeElement === title, top:title.getBoundingClientRect().top, height:innerHeight, text:section.textContent};
  });
  assert.equal(openedHistory.dialog, false, 'Imported history is part of the page');
  assert.equal(openedHistory.focused, true, 'Focus moves to the Imported history heading');
  assert.ok(openedHistory.top >= 48 && openedHistory.top < openedHistory.height, 'The heading is in view below the top bar');
  assert.match(openedHistory.text, /Export All Health Data/);
  assert.match(openedHistory.text, /Not loaded/);
  // From another area, the inline action opens Phone import at the same section.
  await clickText('Trends', 'a');
  await waitFor(() => !!document.querySelector('.pf-trends button[data-open-history]'), 'Trends history action');
  await evaluate(() => document.querySelector('.pf-trends button[data-open-history]').click());
  await waitFor(() => location.hash === '#transfer' && document.activeElement === document.querySelector('.pf-transfer [data-imported-history] h2'), 'history section from Trends');
  // A cancelled review that saved anyway would write health data the person turned down.
  const savedTransfer = () => evaluate(async () => (await (await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}})).json()).modules.transfer ?? null);
  const saves = () => requests.filter(url => url.endsWith('/api/save')).length;
  const savesBefore = saves();
  for (const leave of ['Escape', 'Cancel']) {
    await choosePhoneFile();
    assert.deepEqual(await evaluate(() => {
      const panel = document.querySelector('.pf-transfer .preview');
      return {dialogs:document.querySelectorAll('dialog').length, inPage:panel.checkVisibility(), focusInside:panel.contains(document.activeElement)};
    }), {dialogs:0, inPage:true, focusInside:true}, 'The review is part of the page and takes focus');
    if (leave === 'Cancel') await clickText('Cancel', '.pf-transfer .preview button');
    else {
      const key = {key:'Escape', code:'Escape', windowsVirtualKeyCode:27};
      await send('Input.dispatchKeyEvent', {type:'keyDown', ...key});
      await send('Input.dispatchKeyEvent', {type:'keyUp', ...key});
    }
    await waitFor(() => document.querySelector('.pf-transfer .preview').hidden, `review closed with ${leave}`);
    assert.equal(await evaluate(() => document.activeElement === document.querySelector('.pf-transfer input[type=file]')), true, `${leave} returns focus to the file choice`);
  }
  assert.equal(saves(), savesBefore, 'Leaving the review sends no save');
  assert.equal(await savedTransfer(), null, 'Leaving the review saves nothing');
  await choosePhoneFile();
  await clickText('Import');
  await waitFor(() => document.querySelector('.pf-transfer .status[role=status]')?.textContent.includes('Import saved on this Mac.'), 'import saved');
  await clickText('View quit log');
  await waitFor(() => document.querySelectorAll('.pf-quit [data-history] .history-item').length === 1, 'phone event in quit history');
  assert.equal(await evaluate(() => document.querySelector('.pf-quit [data-history]').textContent.includes('From phone')), true);
  await clickText('Phone import', 'button, a');
  await choosePhoneFile();
  await waitFor(() => document.querySelector('.pf-transfer .preview')?.textContent.includes('already imported'), 'duplicate identified');
  // A duplicate-only file must not allow another save.
  assert.equal(await evaluate(() => [...document.querySelectorAll('.pf-transfer button')]
    .find(el => el.textContent.trim() === 'Import')?.disabled), true);
  await clickText('View quit log');
  // The page arrives a frame later while the view transition starts.
  await waitFor(() => !!document.querySelector('.pf-quit [data-history] .history-item'), 'quit log after the duplicate review');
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
  await waitFor(() => !!document.querySelector('.pf-transfer [data-imported-history]'), 'history instructions with loaded sources');
  const loadedHistory = await evaluate(() => document.querySelector('.pf-transfer [data-imported-history]').textContent);
  assert.match(loadedHistory, /Export All Health Data/, 'Loaded sources still show export instructions');
  assert.match(loadedHistory, /Choose Pacefold Exports.command/, 'Loaded sources still show launcher instructions');
  assert.match(loadedHistory, /Source loaded/, 'Loaded sources are identified');

  // Reading files through the Mac service catches omitted modules and a broken handoff
  // between a dated Today observation and the evidence a person can check in Insights.
  const stamp = n => new Date(Date.UTC(2024,0,1+n)).toISOString().slice(0,10);
  const measurements = [], workouts = ['Date,Workout Name,Exercise Name,Weight,Reps'];
  const record = (kind,unit,value,offset) => {
    measurements.push(`<Record type="HKQuantityTypeIdentifier${kind}" sourceName="Fictional &lt;img&gt; Watch" unit="${unit}" value="${value}" startDate="${stamp(offset)} 10:00:00 +0000" endDate="${stamp(offset)} 10:30:00 +0000"/>`);
  };
  for (let week=0; week<=16; week++) {
    const monday=week*7;
    record('StepCount','count',5000,monday);
    if (week%2===0) workouts.push(stamp(monday)+' 10:00:00,Session,Press,20,5');
    if (week===16) continue;
    record('RestingHeartRate','count/min',week%2 ? 60 : 64,monday+1);
    record('HeartRateVariabilitySDNN','ms',week%2 ? 55 : 49,monday+1);
    record('RestingHeartRate','count/min',60,monday-1);
  }
  await stop(server);
  await writeFile(apple,'<HealthData>'+measurements.join('')+'</HealthData>');
  await writeFile(strong,workouts.join('\n')+'\n');
  started = await startServer(['--apple',apple,'--strong',strong]);
  server = started.child;
  allowedOrigins.add(new URL(started.url).origin);
  const beforeExplore = saves();
  // A still-running service can serve the new entry points while refusing a
  // newly added shared helper. That used to make both entire pages unavailable.
  await send('Network.setBlockedURLs',{urls:[started.url+'insights/signals.js']});
  await navigate(started.url);
  await waitFor(()=>!!document.querySelector('.pf-today h1'),'Today during an update');
  assert.equal(await evaluate(()=>!!document.querySelector('.daily-plan') && !!document.querySelector('.checkin')),true,
    'Today must keep its plan and check-in when a comparison helper is missing');
  assert.equal(await evaluate(()=>document.querySelector('[data-pattern-recovery] summary')?.checkVisibility()),true);
  await clickText('Today’s check-in','summary');
  assert.equal(await evaluate(()=>document.querySelector('.checkin [name=energy]')?.checkVisibility()),true);
  await clickText('Insights','a');
  await waitFor(()=>!!document.querySelector('.pf-insights h1'),'Insights during an update');
  assert.equal(await evaluate(()=>!!document.querySelector('.ins-idea') && !!document.querySelector('.ins-experiment')),true,
    'The original comparisons and experiment must still be available');
  await clickText('Explore an experiment');
  assert.equal(await evaluate(()=>document.querySelector('.ins-experiment')?.checkVisibility()),true);
  await clickText('Cancel','.ins-experiment button');
  await evaluate(()=>document.querySelector('[data-pattern-recovery] summary')?.click());
  assert.match(await evaluate(()=>document.querySelector('[data-pattern-recovery]')?.innerText || ''),/Stop Pacefold.command/);
  await send('Network.setBlockedURLs',{urls:[]});
  await navigate(started.url+'index.html');
  await waitFor(()=>!!document.querySelector('.day-story'),'matched observation from fictional imports');
  assert.equal(await evaluate(()=>!!document.querySelector('[data-pattern-recovery]')),false);
  const finding = await evaluate(()=>document.querySelector('.day-story h2').textContent);
  assert.match(finding,/4 bpm higher/);
  assert.equal(await evaluate(()=>document.querySelector('.day-story').textContent.includes('2024') && !document.querySelector('.day-story img')),true,'The year and source stay visible as text');
  await clickText('Workouts','.rhythm button');
  assert.equal(await evaluate(()=>document.querySelector('.workout-table')?.checkVisibility() && document.documentElement.scrollWidth<=innerWidth),true,'Inspect an actual training date at phone width');
  await clickText('28 days','.rhythm button');
  await clickText('Inspect the pairs');
  await waitFor(()=>!!document.querySelector('.match-headline'),'matched evidence in Insights');
  assert.equal(await evaluate(()=>!!document.querySelector('[data-pattern-recovery]')),false);
  assert.equal(await evaluate(()=>document.querySelector('.match-headline').textContent),finding);
  await evaluate(()=>document.querySelector('.pair-strip').focus());
  for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key:'Home',code:'Home',windowsVirtualKeyCode:36});
  assert.match(await evaluate(()=>document.activeElement.getAttribute('aria-valuetext')),/Pair 1 of 8.*64 bpm.*60 bpm/);
  await evaluate(()=>{
    const select=document.querySelector('.match-compact select');
    if (!select.checkVisibility()) throw Error('The next-day picker must fit the phone layout');
    select.focus(); select.value='hrvSDNN'; select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  assert.match(await evaluate(()=>document.querySelector('.match-headline').textContent),/6 ms lower/);
  await clickText('28 days','.ins-presets button');
  assert.equal(await evaluate(()=>!!document.querySelector('.pair-strip')),false,'No old pairs survive a range change');
  assert.equal(saves(),beforeExplore,'Looking at readings must never write to the journal');
  console.log('PASS missing comparison helper leaves both pages usable and reload restores the charts');
  console.log('PASS local Apple and Strong imports, joined evidence, keyboard inspection and read-only exploration');
  const unexpected = requests.filter(url => url !== 'about:blank' && !url.startsWith('data:') && !allowedOrigins.has(new URL(url).origin));
  assert.deepEqual(unexpected.map(url => new URL(url).protocol), [], 'unexpected external request protocols');
  console.log('PASS phone import, deduplication, quit logging, restart and offline navigation');
} finally {
  socket?.close();
  await stop(chrome);
  await stop(server);
  await rm(dir, {recursive:true, force:true, maxRetries:4});
}
