import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// A temporary page and fictional records exercise the same module as the shell.
const root = await mkdtemp(join(tmpdir(), 'pacefold-trends-check-'));
let chrome, socket;
try {
  await cp(resolve('product/live/trends'), join(root, 'trends'), {recursive: true});
  for (const file of ['base.css', 'ui.css', 'ui.js', 'icons.js']) await cp(resolve('product/live', file), join(root, file));
  const vitals = [], sleep = [], sessions = [];
  for (let n = 1; n <= 28; n++) {
    const date = `2024-02-${String(n).padStart(2, '0')}`;
    if (n !== 20) vitals.push({date, metric:'restingHR', source:'Watch', value:(n <= 21 ? 60 : 70) + n % 3 - 1, unit:'count/min'});
    sleep.push({date, minutes:350 + n});
    if (n % 2) sessions.push({start:`${date} 08:00:00`});
  }
  // A recent source with only one period must not displace the balanced source.
  for (let n = 22; n <= 28; n++) vitals.push({date:`2024-02-${n}`, metric:'restingHR', source:'Lopsided', value:88, unit:'count/min'});
  vitals.push({date:'2024-02-28', metric:'restingHR', source:'<img src=x onerror=alert(1)>', value:90, unit:'count/min'});
  vitals.push({date:'2024-02-27', metric:'hrvSDNN', source:'Watch', value:35, unit:'ms'});
  const fixture = {apple:{vitals, sleep}, strong:{sessions}};
  const page = join(root, 'index.html');
  await writeFile(page, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./base.css"><link rel="stylesheet" href="./ui.css"><link rel="stylesheet" href="./trends/style.css"></head><body style="margin:0"><main class="pf-trends"></main><script type="module">import {mount,summarize} from './trends/index.js'; window.fixture=${JSON.stringify(fixture).replaceAll('<', '\\u003c')}; window.summary=summarize({history:window.fixture}); mount(document.querySelector('main'),{history:window.fixture,today:()=> '2024-03-01'}); window.ready=true;</script></body></html>`);
  const chromeArgs = [
    ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--allow-file-access-from-files', '--remote-debugging-port=0', `--user-data-dir=${join(root, 'profile')}`, 'about:blank'
  ];
  if (process.platform === 'darwin' && (!chromeArgs.includes('--use-mock-keychain') || !chromeArgs.includes(`--user-data-dir=${join(root, 'profile')}`))) throw Error('Chrome requires a disposable profile and mock keychain');
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', chromeArgs, {stdio:['ignore','ignore','pipe']});
  const endpoint = await new Promise((ok, fail) => {
    let output = ''; const timeout = setTimeout(() => fail(Error('Chrome did not announce DevTools')), 15000);
    chrome.on('error', fail); chrome.on('exit', code => fail(Error(`Chrome exited: ${code}`)));
    chrome.stderr.on('data', data => {output += data; const match = output.match(/DevTools listening on (ws:\/\/\S+)/); if (match) {clearTimeout(timeout); ok(match[1]);}});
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
  const command = (method, params = {}, sessionId) => new Promise((ok, fail) => {const n = ++id; pending.set(n, {resolve:ok, reject:fail}); socket.send(JSON.stringify({id:n, method, params, ...(sessionId ? {sessionId} : {})}));});
  const once = method => new Promise(ok => {const fn = params => {listeners.set(method, (listeners.get(method) || []).filter(f => f !== fn)); ok(params);}; listeners.set(method, [...(listeners.get(method) || []), fn]);});
  const target = await command('Target.createTarget', {url:'about:blank'});
  const {sessionId} = await command('Target.attachToTarget', {targetId:target.targetId, flatten:true});
  const send = (method, params) => command(method, params, sessionId);
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  const navigate = async path => {const loaded = once('Page.loadEventFired'); await send('Page.navigate', {url:pathToFileURL(path).href}); await loaded;};
  const evaluate = async fn => {const r = await send('Runtime.evaluate', {expression:`(${fn.toString()})()`, returnByValue:true, awaitPromise:true}); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value;};
  const check = async (name, fn) => {const value = await evaluate(fn); assert.equal(value, true, `${name}: ${JSON.stringify(value)}`); console.log(`PASS ${name}`);};
  await send('Emulation.setDeviceMetricsOverride', {width:360, height:800, deviceScaleFactor:1, mobile:true});
  await navigate(page);
  await check('Fictional Trends mounts at narrow width', () => window.ready && document.documentElement.scrollWidth <= innerWidth && !!document.querySelector('[data-trends="comparison"]') && !!document.querySelector('[data-trends="chart"] svg'));
  // A longer comparison must not pull someone back to the date controls.
  await evaluate(() => {
    const metric = document.querySelector('[data-trends="metric"]');
    metric.value = 'hrvSDNN'; metric.dispatchEvent(new Event('change', {bubbles:true}));
    const extra = document.createElement('div'); extra.style.height = '1000px'; document.body.append(extra);
    extra.id = 'scroll-test-space';
    const action = document.querySelector('.trends-expand');
    action.scrollIntoView({block:'center'}); action.focus({preventScroll:true});
    window.beforeTryPeriod = scrollY;
  });
  await send('Input.dispatchKeyEvent', {type:'keyDown', key:' ', code:'Space', windowsVirtualKeyCode:32});
  await send('Input.dispatchKeyEvent', {type:'keyUp', key:' ', code:'Space', windowsVirtualKeyCode:32});
  await check('Trying a longer period keeps the reading position', async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const stable = Math.abs(scrollY - window.beforeTryPeriod) < 2 && document.querySelector('[data-trends="period"]').value === '14' &&
      document.activeElement === document.querySelector('[data-trends="comparison"]');
    document.querySelector('#scroll-test-space').remove();
    const metric = document.querySelector('[data-trends="metric"]');
    metric.value = 'restingHR'; metric.dispatchEvent(new Event('change', {bubbles:true}));
    document.querySelector('[data-trends="reset"]').click();
    return stable;
  });
  await check('Invalid date feedback keeps the chart heading in place', async () => {
    scrollTo(0, 0);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const heading = document.querySelector('.trends-section-head');
    const before = heading.getBoundingClientRect().top;
    const end = document.querySelector('[data-trends="end"]');
    end.value = ''; end.dispatchEvent(new Event('change', {bubbles:true}));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const stable = Math.abs(heading.getBoundingClientRect().top - before) < 2 &&
      document.querySelector('.trends-error').textContent.includes('valid end date');
    document.querySelector('[data-trends="reset"]').click();
    return stable;
  });
  await check('Default comparison reflects recorded days and dates', () => {
    const text = document.querySelector('[data-trends="comparison"]').innerText;
    return document.querySelector('[data-trends="period"]').value === '7' && document.querySelector('[data-trends="end"]').value === '2024-02-28' && text.includes('70') && text.includes('59.5') && !!document.querySelector('time[datetime="2024-02-15"]') && !!document.querySelector('time[datetime="2024-02-28"]') && text.includes('6 of 7') && text.includes('7 of 7');
  });
  await check('Automatic source uses both periods', () => document.querySelector('[data-trends=source]').value === 'Watch' && document.querySelector('.trends-active').textContent.includes('Watch'));
  await check('Chart and table preserve gaps', () => {
    const rows = [...document.querySelectorAll('[data-trends="table"] tbody tr')];
    const missing = rows.find(row => row.cells[0].querySelector('time').dateTime === '2024-02-20');
    return rows.length === 14 && missing?.cells[2].textContent === 'No data' && document.querySelectorAll('[data-trends="chart"] circle').length === 13;
  });
  await check('Period and date navigation update view', () => {
    const period = document.querySelector('[data-trends="period"]'); period.value = '14'; period.dispatchEvent(new Event('change', {bubbles:true}));
    const end = document.querySelector('[data-trends="end"]'); const before = end.value;
    document.querySelector('[data-trends="earlier"]').click(); const earlier = end.value < before;
    document.querySelector('[data-trends="later"]').click(); const later = end.value === before;
    end.value = '2024-02-20'; end.dispatchEvent(new Event('change', {bubbles:true}));
    document.querySelector('[data-trends="latest"]').click();
    document.querySelector('[data-days="28"]').click();
    const pressed = document.querySelector('[data-days="28"]').getAttribute('aria-pressed') === 'true';
    document.querySelector('[data-days="14"]').click();
    return earlier && later && end.value === '2024-02-28' && period.value === '14' && pressed;
  });
  await check('Chosen end date survives measurement and source changes', () => {
    const end = document.querySelector('[data-trends="end"]');
    end.value = '2024-02-20'; end.dispatchEvent(new Event('change', {bubbles:true}));
    const metric = document.querySelector('[data-trends="metric"]');
    metric.value = 'hrvSDNN'; metric.dispatchEvent(new Event('change', {bubbles:true}));
    const retained = end.value === '2024-02-20' && document.querySelector('[data-trends=source]').parentElement.hidden && document.querySelector('[data-trends=comparison]').innerText.includes('At least 3');
    metric.value = 'restingHR'; metric.dispatchEvent(new Event('change', {bubbles:true}));
    const source = document.querySelector('[data-trends="source"]');
    source.value = '<img src=x onerror=alert(1)>'; source.dispatchEvent(new Event('change', {bubbles:true}));
    const result = retained && end.value === '2024-02-20';
    document.querySelector('[data-trends="reset"]').click();
    return result;
  });
  await check('Source and metric selections stay isolated', () => {
    const source = document.querySelector('[data-trends="source"]'); source.value = '<img src=x onerror=alert(1)>'; source.dispatchEvent(new Event('change', {bubbles:true}));
    const isolated = document.querySelector('[data-trends="comparison"]').innerText.includes('90') && !document.querySelector('img');
    const metric = document.querySelector('[data-trends="metric"]'); metric.value = 'hrvSDNN'; metric.dispatchEvent(new Event('change', {bubbles:true}));
    return isolated && document.querySelector('[data-trends="comparison"]').innerText.includes('35');
  });
  await check('Reset restores the default selections', () => {
    document.querySelector('[data-trends="reset"]').click();
    return document.querySelector('[data-trends="metric"]').value === 'restingHR' && document.querySelector('[data-trends="source"]').value === 'Watch' && document.querySelector('[data-trends="period"]').value === '7' && document.querySelector('[data-trends="end"]').value === '2024-02-28';
  });
  await check('Sleep and training comparisons include usable groups', () => document.querySelectorAll('[data-trends="sleep"] dd').length === 2 && document.querySelectorAll('[data-trends="training"] dd').length === 2);
  await check('Summary and storage have no source identifiers', () => !JSON.stringify(window.summary).includes('Watch') && !JSON.stringify(window.summary).includes('<img') && localStorage.length === 0 && sessionStorage.length === 0);
  await check('Date adjustment is keyboard reachable', () => { const details = document.querySelector('.trends-advanced'); details.open = true; const date = document.querySelector('[data-trends=end]'); date.focus(); return document.activeElement === date; });
  await check('Controls receive keyboard focus', () => {const control = document.querySelector('[data-trends="reset"]'); control.focus(); return document.activeElement === control;});
  await send('Input.dispatchKeyEvent', {type:'keyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
  await send('Input.dispatchKeyEvent', {type:'keyUp', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
  await check('Tab advances to another control', () => document.activeElement !== document.querySelector('[data-trends="reset"]'));
  await evaluate(() => {const period = document.querySelector('[data-trends="period"]'); period.value = '28'; period.dispatchEvent(new Event('change', {bubbles:true}));});
  await navigate(page);
  await check('Reload restores initial view', () => window.ready && document.querySelector('[data-trends="period"]').value === '7' && document.querySelector('[data-trends="end"]').value === '2024-02-28');
  await send('Emulation.setDeviceMetricsOverride', {width:320, height:800, deviceScaleFactor:1, mobile:true});
  await check('Narrow phone fits viewport', () => document.documentElement.scrollWidth <= innerWidth);
  await send('Emulation.setDeviceMetricsOverride', {width:1440, height:900, deviceScaleFactor:1, mobile:false});
  await check('Desktop fits viewport', () => document.documentElement.scrollWidth <= innerWidth);
  if (process.env.PACEFOLD_CHECK_SCREENSHOT === '1') {const shot = await send('Page.captureScreenshot', {format:'png'}); const path = join(tmpdir(), 'pacefold-trends-fictional.png'); await writeFile(path, Buffer.from(shot.data, 'base64')); console.log(`Fictional screenshot: ${path}`);}
  await evaluate(async () => {const {mount} = await import('./trends/index.js'); mount(document.querySelector('main'), {history:{apple:{vitals:[],sleep:[]},strong:{sessions:[]}},today:()=> '2024-03-01'});});
  await check('Empty history has a clear message', () => /no .*measurements|no .*data|no .*observations/i.test(document.querySelector('main').innerText));
  await send('Emulation.setDeviceMetricsOverride', {width:360, height:800, deviceScaleFactor:1, mobile:true});
  await navigate(resolve('docs/product/trends/index.html'));
  await check('Specification fits narrow viewport and links can receive focus', () => {const link = document.querySelector('a[href]'); link.focus(); return document.activeElement === link && document.documentElement.scrollWidth <= innerWidth;});
  assert(requests.every(url => url.startsWith('file:') || url.startsWith('data:') || url === 'about:blank'), 'Unexpected network request');
  console.log('PASS No network requests');
} finally {
  socket?.close(); chrome?.kill(); await rm(root, {recursive:true, force:true, maxRetries:5, retryDelay:100});
}
