import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'pacefold-shell-'));
let server, chrome, socket;
try {
  await mkdir(join(dir, 'product/live/today'), {recursive:true});
  await cp(resolve('product/live/nutrition'), join(dir, 'product/live/nutrition'), {recursive:true});
  await cp(resolve('product/live/ui.js'), join(dir, 'product/live/ui.js'));
  for (const file of ['serve.py', 'apple.py', 'strong.py', 'coach_diagnostics.py']) await cp(resolve('product', file), join(dir, 'product', file));
  for (const file of ['index.html', 'main.js', 'base.css', 'ui.css', 'icons.js', 'palette.js']) await cp(resolve('product/live', file), join(dir, 'product/live', file));
  await writeFile(join(dir, 'product/live/today/index.js'), `
export function mount(host, ctx) {
 const input = document.createElement('input'); input.value = ctx.get('today').value || '';
 const button = document.createElement('button'); button.textContent = 'Save fictional entry';
 button.onclick = async () => { try { await ctx.save('today', {value:input.value}); host.dataset.result='saved'; } catch { host.dataset.result='failed'; } };
 const invalid = document.createElement('button'); invalid.textContent = 'Send invalid entry';
 invalid.onclick = async () => { try { await ctx.save('today', {version:99}); host.dataset.result='saved'; } catch { host.dataset.result='failed'; } };
 const nonfinite = document.createElement('button'); nonfinite.textContent = 'Send nonfinite entry';
 nonfinite.onclick = async () => { try { await ctx.save('today', {value:NaN}); host.dataset.result='saved'; } catch { host.dataset.result='failed'; } };
 host.append(input, button, invalid, nonfinite);
}`);
  server = spawn('python3', ['-B', join(dir, 'product/serve.py'), '--empty', '--state', join(dir, 'journal.sqlite3'), '--port', '0'], {env:{...process.env, OPENAI_API_KEY:''}, stdio:['ignore','pipe','pipe']});
  const url = await new Promise((ok, fail) => {
    let text = '';
    const timer = setTimeout(() => fail(Error('Server did not start')), 10000);
    server.on('exit', code => fail(Error('Server exited ' + code)));
    server.stdout.on('data', data => {text += data; const match = text.match(/http:\/\/127\.0\.0\.1:\d+\//); if (match) {clearTimeout(timer); ok(match[0]);}});
  });
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), '--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${join(dir,'profile')}`, 'about:blank'], {stdio:['ignore','ignore','pipe']});
  const endpoint = await new Promise((ok, fail) => {
    let text = ''; const timer = setTimeout(() => fail(Error('Chrome did not start')), 15000);
    chrome.on('error',fail); chrome.on('exit',code => fail(Error('Chrome exited ' + code)));
    chrome.stderr.on('data',data => {text += data; const match = text.match(/DevTools listening on (ws:\/\/\S+)/); if (match) {clearTimeout(timer); ok(match[1]);}});
  });
  socket = new WebSocket(endpoint);
  await new Promise((ok,fail) => {socket.onopen=ok; socket.onerror=fail;});
  let serial = 0; const pending = new Map(), requests = [];
  socket.onmessage = ({data}) => {const msg=JSON.parse(data); if (msg.id) {const p=pending.get(msg.id); pending.delete(msg.id); msg.error ? p.reject(Error(msg.error.message)) : p.resolve(msg.result);} else if(msg.method==='Network.requestWillBeSent') requests.push(msg.params.request.url);};
  const command = (method,params={},sessionId) => new Promise((resolveCommand,reject) => {const id=++serial; pending.set(id,{resolve:resolveCommand,reject}); socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});
  async function tab() {
    const {targetId}=await command('Target.createTarget',{url:'about:blank'}); const {sessionId}=await command('Target.attachToTarget',{targetId,flatten:true});
    const send=(method,params={}) => command(method,params,sessionId);
    await send('Runtime.enable'); await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await send('Page.navigate',{url});
    const evaluate=async expression => {const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw Error(r.exceptionDetails.text); return r.result.value;};
    await evaluate(`new Promise((ok,fail)=>{const host=document.querySelector('#feature');if(host.querySelector('input')) return ok();new MutationObserver((_,observer)=>{if(host.querySelector('input')){observer.disconnect();ok()}}).observe(host,{childList:true,subtree:true})})`);
    return {send,evaluate};
  }
  const first=await tab(), second=await tab();
  const save=async (t,value) => t.evaluate(`(async()=>{const e=document.querySelector('#feature input');e.value=${JSON.stringify(value)};const host=document.querySelector('#feature'); delete host.dataset.result;host.querySelector('button').click();await new Promise((ok,fail)=>{if(host.dataset.result)return ok();new MutationObserver((_,observer)=>{if(host.dataset.result){observer.disconnect();ok()}}).observe(host,{attributes:true})});return e.value})()`);
  await save(first,'newer');
  await save(second,'unsaved');
  assert.equal(await second.evaluate(`document.querySelector('#feature input').value`),'unsaved');
  assert.match(await second.evaluate(`document.querySelector('#notice').innerText`),/Another tab/);
  const third=await tab();
  assert.equal(await third.evaluate(`document.querySelector('#feature input').value`),'newer');
  assert.equal(await third.evaluate(`document.documentElement.scrollWidth <= innerWidth`),true);
  assert.equal(await third.evaluate(`(async()=>{const host=document.querySelector('#feature');delete host.dataset.result;host.querySelectorAll('button')[1].click();await new Promise((ok,fail)=>{if(host.dataset.result)return ok();new MutationObserver((_,observer)=>{if(host.dataset.result){observer.disconnect();ok()}}).observe(host,{attributes:true})});return host.dataset.result})()`),'failed');
  await third.evaluate(`document.querySelector('#feature input').value='draft'; document.querySelector('.skip').click()`);
  assert.equal(await third.evaluate(`document.querySelector('#feature input')?.value`),'draft','skip preserves draft');
  assert.equal(await third.evaluate(`document.activeElement.id`),'content','skip focuses main');
  assert.equal(await third.evaluate(`(async()=>{const host=document.querySelector('#feature');delete host.dataset.result;host.querySelectorAll('button')[2].click();await new Promise(ok=>{if(host.dataset.result)return ok();new MutationObserver((_,observer)=>{if(host.dataset.result){observer.disconnect();ok()}}).observe(host,{attributes:true})});return host.dataset.result})()`),'failed');
  const fourth=await tab();
  assert.equal(await fourth.evaluate(`document.querySelector('#feature input').value`),'newer');
  await third.evaluate(`document.querySelector('#menu-toggle').click()`);
  assert.equal(await third.evaluate(`document.querySelector('.side-profile').focus();document.activeElement.getAttribute('href')`),'#profile','menu reaches Profile');
  await third.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
  await third.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
  assert.deepEqual(await third.evaluate(`[document.activeElement.id, document.querySelector('#menu-toggle').getAttribute('aria-expanded')]`),['menu-toggle','false'],'Escape closes the menu and returns focus');
  await third.evaluate(`location.hash='quit'`);
  assert.match(await third.evaluate(`new Promise(ok=>{const host=document.querySelector('#feature');if(host.innerText.includes('unavailable'))return ok(host.innerText);new MutationObserver((_,o)=>{if(host.innerText.includes('unavailable')){o.disconnect();ok(host.innerText)}}).observe(host,{childList:true,subtree:true})})`),/unavailable/i);
  const press = async (key, code, windowsVirtualKeyCode, extra = {}) => {
    await fourth.send('Input.dispatchKeyEvent', {type:'keyDown', key, code, windowsVirtualKeyCode, ...extra});
    await fourth.send('Input.dispatchKeyEvent', {type:'keyUp', key, code, windowsVirtualKeyCode, ...extra});
  };
  const commandK = () => press('k', 'KeyK', 75, {modifiers:process.platform === 'darwin' ? 4 : 2});
  const enter = () => press('Enter', 'Enter', 13, {text:'\r'});
  const palette = () => fourth.evaluate(`(()=>{const input=document.querySelector('[role=dialog][aria-label="Command palette"] [role=combobox]');if(!input)return null;const active=document.getElementById(input.getAttribute('aria-activedescendant'));return {focused:document.activeElement===input,named:!!input.getAttribute('aria-label'),option:active?.getAttribute('role'),selected:active?.getAttribute('aria-selected')}})()`);
  const open = {focused:true, named:true, option:'option', selected:'true'};
  await fourth.evaluate(`document.querySelector('#feature input').focus()`);
  await commandK();
  assert.deepEqual(await palette(), open, 'the shortcut opens the palette');
  await press('ArrowUp', 'ArrowUp', 38);
  assert.deepEqual(await palette(), open, 'arrows keep pointing at a listed option');
  await press('Escape', 'Escape', 27);
  assert.equal(await palette(), null, 'Escape closes the palette');
  assert.equal(await fourth.evaluate(`document.activeElement === document.querySelector('#feature input')`), true, 'focus returns to where it was');
  await commandK();
  for (const type of ['mousePressed', 'mouseReleased']) await fourth.send('Input.dispatchMouseEvent', {type, x:5, y:800, button:'left', clickCount:1});
  assert.equal(await palette(), null, 'an outside click closes the palette');
  await commandK();
  await fourth.send('Input.insertText', {text:'dark'});
  await enter();
  assert.deepEqual(await fourth.evaluate(`[getComputedStyle(document.documentElement).colorScheme, document.querySelector('.appearance input:checked').value, location.hash]`), ['dark', 'dark', ''], 'Dark applies in place');
  // A real Nutrition save can outlive the mounted page. Hold it at the network boundary.
  const waitFor = expression => fourth.evaluate(`new Promise(ok=>{const check=()=>{if(${expression}){observer.disconnect();ok()}};const observer=new MutationObserver(check);observer.observe(document.querySelector('#feature'),{childList:true,subtree:true,attributes:true});check()})`);
  const navigate = async hash => {await fourth.evaluate(`location.hash=${JSON.stringify(hash)}`); await waitFor(hash === 'nutrition' ? `document.querySelector('#section-name').textContent==='Nutrition' && document.querySelector('.weight-form')` : `document.querySelector('#section-name').textContent==='Today' && document.querySelector('#feature input')`);};
  const holdSave = async value => fourth.evaluate(`(()=>{const oldFetch=window.fetch;window.fetch=(...args)=>args[0]==='/api/save'?new Promise(resolve=>{window.releaseNutrition=()=>{window.fetch=oldFetch;const response=oldFetch(...args);resolve(response);return response.then(()=>{})}}):oldFetch(...args);const label=[...document.querySelectorAll('label')].find(x=>x.textContent==='Weight (kg)');const input=document.getElementById(label.htmlFor);input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}));[...document.querySelectorAll('#feature button')].find(x=>x.textContent==='Save weight').click()})()`);
  const addFoodFromPalette = async () => {await commandK();await fourth.send('Input.insertText',{text:'Add food'});await enter();await waitFor(`document.querySelector('#feature').textContent.includes('Saving your previous entry')`);};
  await navigate('nutrition');
  await holdSave('70');
  await navigate('today');
  await addFoodFromPalette();
  await fourth.evaluate(`window.releaseNutrition()`);
  await waitFor(`document.querySelector('.add-food')`);
  assert.equal(await fourth.evaluate(`document.querySelector('.add-food').getAttribute('aria-expanded')`), 'true', 'Add food opens after the pending save');
  assert.equal(await fourth.evaluate(`document.activeElement === document.querySelector('.food-add input:not([type=hidden])')`), true, 'the food field receives focus after the pending save');
  await fourth.evaluate(`document.querySelector('.food-add button.pf-btn--quiet').click()`);
  await holdSave('71');
  await navigate('today');
  await addFoodFromPalette();
  await navigate('today');
  await fourth.evaluate(`window.releaseNutrition()`);
  assert.equal(await fourth.evaluate(`location.hash`), '#today', 'navigation cancels the pending action');
  await navigate('nutrition');
  assert.equal(await fourth.evaluate(`document.querySelector('.add-food').getAttribute('aria-expanded')`), 'false', 'cancelled action does not run on a later visit');
  await navigate('today');
  await commandK();
  await fourth.send('Input.insertText', {text:'tre'});
  await enter();
  // The route changes on the hashchange event that follows the key press.
  await fourth.evaluate(`new Promise(ok=>{const name=document.querySelector('#section-name');if(name.textContent!=='Today')return ok();new MutationObserver((_,o)=>{o.disconnect();ok()}).observe(name,{childList:true})})`);
  assert.deepEqual(await fourth.evaluate(`[location.hash, document.querySelector('#section-name').textContent, document.activeElement.id]`), ['#trends', 'Trends', 'content'], 'a page command goes there');
  assert.equal(await palette(), null, 'running a command closes the palette');
  assert(requests.every(request => request.startsWith(url) || request === 'about:blank' || request.startsWith('data:')), 'Unexpected external request');
  console.log('PASS fictional browser save, conflict, reload, invalid input, missing section, keyboard, command palette, narrow layout and local requests');
} finally {
  socket?.close(); chrome?.kill(); server?.kill(); await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
