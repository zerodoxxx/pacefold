import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// Build only fictional records in an isolated copy. No local exports are read.
const root = await mkdtemp(join(tmpdir(), 'pacefold-check-'));
let chrome, socket;
try {
  await cp(resolve('product'), join(root, 'product'), {recursive: true});
  const xml = `<HealthData>
<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Watch" value="HKCategoryValueSleepAnalysisAsleepCore" startDate="2024-02-01 22:00:00 +0000" endDate="2024-02-02 06:00:00 +0000"/>
<Record type="HKQuantityTypeIdentifierStepCount" sourceName="Watch" unit="count" value="0" startDate="2024-02-02 09:00:00 +0000" endDate="2024-02-02 10:00:00 +0000"/>
<Record type="HKQuantityTypeIdentifierStepCount" sourceName="Phone" unit="count" value="250" startDate="2024-02-02 09:00:00 +0000" endDate="2024-02-02 10:00:00 +0000"/>
<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;" unit="kg" value="70" startDate="2024-02-02 12:00:00 +0000" endDate="2024-02-02 12:00:00 +0000"/>
</HealthData>`;
  const csv = 'Date,Workout Name,Exercise Name,Weight,Reps,Notes\n2024-02-02 12:00:00,Private workout,Squat,40,5,secret-note\n2024-01-02 12:00:00,Other workout,Press,20,5,secret-note\n2024-01-02 12:00:00,Other workout,Press,30,8,secret-note\n';
  const apple = join(root, 'fiction.xml'), strong = join(root, 'fiction.csv');
  await writeFile(apple, xml); await writeFile(strong, csv);
  const build = spawnSync('python3', ['-B', join(root, 'product/build.py'), '--apple', apple, '--strong', strong], {cwd: root, encoding: 'utf8'});
  assert.equal(build.status, 0, `Fictional build failed: ${build.stderr}`);
  const report = join(root, 'private/product/index.html');
  assert.deepEqual([await readFile(apple, 'utf8'), await readFile(strong, 'utf8')], [xml, csv]);
  const html = await readFile(report, 'utf8');
  assert(!html.includes('secret-note') && !html.includes('Private workout'));
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    '--remote-debugging-port=0', `--user-data-dir=${join(root, 'profile')}`, 'about:blank'
  ], {stdio: ['ignore', 'ignore', 'pipe']});
  const endpoint = await new Promise((ok, fail) => {
    let output = '';
    const timeout = setTimeout(() => fail(Error('Chrome did not announce DevTools')), 15000);
    chrome.on('error', fail); chrome.on('exit', code => fail(Error(`Chrome exited: ${code}`)));
    chrome.stderr.on('data', data => { output += data; const match = output.match(/DevTools listening on (ws:\/\/\S+)/); if (match) {clearTimeout(timeout); ok(match[1]);} });
  });
  socket = new WebSocket(endpoint);
  await new Promise((ok, fail) => {socket.onopen = ok; socket.onerror = fail;});
  let id = 0;
  const pending = new Map(), listeners = new Map(), requests = [];
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.id) {const item = pending.get(message.id); pending.delete(message.id); message.error ? item.reject(Error(message.error.message)) : item.resolve(message.result);}
    else {if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url); for (const fn of listeners.get(message.method) || []) fn(message.params);}
  };
  const command = (method, params = {}, sessionId) => new Promise((resolveCommand, reject) => {const n = ++id; pending.set(n, {resolve: resolveCommand, reject}); socket.send(JSON.stringify({id: n, method, params, ...(sessionId ? {sessionId} : {})}));});
  const once = method => new Promise(ok => {const fn = params => {listeners.set(method, (listeners.get(method) || []).filter(f => f !== fn)); ok(params);}; listeners.set(method, [...(listeners.get(method) || []), fn]);});
  const target = await command('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await command('Target.attachToTarget', {targetId: target.targetId, flatten: true});
  const send = (method, params) => command(method, params, sessionId);
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  const navigate = async path => {const loaded = once('Page.loadEventFired'); await send('Page.navigate', {url: pathToFileURL(path).href}); await loaded;};
  const evaluate = async fn => {const r = await send('Runtime.evaluate', {expression: `(${fn.toString()})()`, returnByValue: true, awaitPromise: true}); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value;};
  const check = async (name, fn) => {const result = await evaluate(fn); assert.equal(result, true, `${name}: ${JSON.stringify(result)}`); console.log(`PASS ${name}`);};
  await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
  await navigate(report);
  await check('Fictional report renders on narrow screen', () => document.documentElement.scrollWidth <= innerWidth && !!document.querySelector('#comparison table') && !!document.querySelector('#monthly table') && !!document.querySelector('#trend svg') && document.querySelector('#brief').innerText.includes('2024'));
  await check('Inclusive windows distinguish recorded and missing values', () => {
    for (const [id, value] of Object.entries({'a-from':'2024-02-02', 'a-to':'2024-02-02', 'b-from':'2024-01-01', 'b-to':'2024-01-01'})) {const el = document.getElementById(id); el.value = value; el.dispatchEvent(new Event('change', {bubbles:true}));}
    const text = document.querySelector('#comparison').innerText;
    return text.includes('0') && /no data|unknown|—/i.test(text) && /1/.test(text);
  });
  await check('Daily drill-down combines overlapping windows and preserves missing data', () => {
    const source = document.getElementById('source'); source.value = 'Watch'; source.dispatchEvent(new Event('change', {bubbles:true}));
    for (const id of ['b-from', 'b-to']) {const el = document.getElementById(id); el.value = '2024-02-02'; el.dispatchEvent(new Event('change', {bubbles:true}));}
    const rows = [...document.querySelectorAll('#daily tbody tr')];
    return rows.length === 1 && rows[0].cells[0].textContent === '2024-02-02' && /A\s*\+\s*B/.test(rows[0].cells[1].textContent) && rows[0].cells[3].textContent === '0';
  });
  await check('Source, exercise, repetitions and chart controls update', () => {
    const change = (id, value) => {const el = document.getElementById(id); el.value = value; el.dispatchEvent(new Event('change', {bubbles:true}));};
    change('source', 'Watch');
    const before = document.querySelector('#comparison').innerText;
    change('source', 'Phone');
    const sourceChanged = document.querySelector('#comparison').innerText !== before && document.querySelector('#comparison').innerText.includes('250');
    change('b-from', '2024-01-02'); change('b-to', '2024-01-02');
    const dailyRows = [...document.querySelectorAll('#daily tbody tr')];
    const january = dailyRows.find(row => row.innerText.includes('2024-01-02'));
    const missingDaily = january && (january.innerText.match(/no data/gi) || []).length >= 2;
    change('exercise', 'Press'); const exerciseChanged = document.querySelector('#sets').innerText.includes('20');
    change('reps', '5'); const beforeReps = document.querySelector('#comparison').innerText;
    change('reps', '8'); const repsChanged = beforeReps !== document.querySelector('#comparison').innerText && document.querySelector('#comparison').innerText.includes('30');
    const beforeChart = document.querySelector('#trend svg title').textContent; change('metric', 'steps');
    return sourceChanged && missingDaily && exerciseChanged && repsChanged && document.querySelector('#trend svg title').textContent !== beforeChart;
  });
  await check('Invalid windows report a problem', () => {const el = document.querySelector('#a-from'); el.value = '2024-03-01'; el.dispatchEvent(new Event('change', {bubbles:true})); return document.querySelector('#error').innerText.trim().length > 0;});
  await check('Reset restores defaults', () => {
    document.querySelector('#reset').click();
    const expected = {'a-from':'2024-01-06', 'a-to':'2024-02-02', 'b-from':'2023-12-09', 'b-to':'2024-01-05', metric:'sleepMinutes', reps:'5'};
    return !document.querySelector('#error').innerText.trim() && Object.entries(expected).every(([id, value]) => document.getElementById(id).value === value);
  });
  await check('Injection is inert and storage is empty', () => !document.querySelector('#quality img') && !document.querySelector('img') && localStorage.length === 0 && sessionStorage.length === 0 && document.querySelector('#quality').textContent.includes('</script>'));
  await check('Controls accept keyboard focus', () => {const input = document.querySelector('#reset'); input.focus(); return document.activeElement === input;});
  await send('Input.dispatchKeyEvent', {type:'keyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
  await send('Input.dispatchKeyEvent', {type:'keyUp', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
  await check('Tab advances from reset button', () => document.activeElement !== document.querySelector('#reset'));
  await navigate(report);
  await check('Reload restores the initial view', () => document.querySelector('#a-to').value === '2024-02-02' && !document.querySelector('#error').innerText.trim());
  await send('Emulation.setDeviceMetricsOverride', {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
  await check('Desktop fits viewport', () => document.documentElement.scrollWidth <= innerWidth);
  if (process.env.PACEFOLD_CHECK_SCREENSHOT === '1') {const shot = await send('Page.captureScreenshot', {format:'png'}); const path = join(tmpdir(), 'pacefold-fictional-check.png'); await writeFile(path, Buffer.from(shot.data, 'base64')); console.log(`Fictional screenshot: ${path}`);}
  await writeFile(apple, '<HealthData/>');
  await writeFile(strong, 'Date,Workout Name,Exercise Name,Weight,Reps\n');
  const emptyBuild = spawnSync('python3', ['-B', join(root, 'product/build.py'), '--apple', apple, '--strong', strong], {cwd: root, encoding: 'utf8'});
  assert.equal(emptyBuild.status, 0, `Empty fictional build failed: ${emptyBuild.stderr}`);
  await navigate(report);
  await check('Empty exports show an empty state without a date error', () => {
    const text = document.querySelector('main').innerText;
    return /no data|no observations|no records/i.test(text) && !document.querySelector('#error').innerText.trim() && !document.querySelector('#a-from').value && !document.querySelector('#a-to').value;
  });
  await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
  for (const name of ['../index.html', 'index.html', 'history.html', '0001-local-snapshot.html', 'checks.html']) {
    await navigate(resolve('docs/product', name));
    await check(`Documentation ${name} fits and links are keyboard reachable`, () => {const link = document.querySelector('a[href]'); link.focus(); return document.activeElement === link && document.documentElement.scrollWidth <= innerWidth;});
  }
  assert(requests.every(url => url.startsWith('file:') || url.startsWith('data:') || url === 'about:blank'), `Unexpected network request: ${JSON.stringify(requests.filter(url => !url.startsWith('file:') && !url.startsWith('data:') && url !== 'about:blank'))}`);
  console.log('PASS No network requests');
} finally {
  socket?.close(); chrome?.kill(); await rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
}
