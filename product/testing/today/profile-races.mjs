import {mkdtemp, cp, writeFile, rm, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'pacefold-profile-'));
try {
  for (const feature of ['insights', 'training', 'trends']) {
    await cp(resolve('product/live', feature), join(dir, feature), {recursive:true});
  }
  await cp(resolve('product/live/today'), join(dir, 'today'), {recursive:true});
  await cp(resolve('product/live/profile'), join(dir, 'profile'), {recursive:true});
  await mkdir(join(dir, 'transfer'));
  await cp(resolve('product/live/transfer/metrics.json'), join(dir, 'transfer', 'metrics.json'));
  await mkdir(join(dir, 'nutrition'));
  await cp(resolve('product/live/nutrition/model.js'), join(dir, 'nutrition', 'model.js'));
  for (const file of ['ui.js', 'icons.js', 'base.css', 'ui.css']) await cp(resolve('product/live', file), join(dir, file));
  await writeFile(join(dir, 'check.html'), `<!doctype html><meta charset="utf-8"><div id="feature"></div><pre id="result">pending</pre><script type="module">
    // Resolve the optional graph before Chrome snapshots the offline fixture.
    import './today/rhythm.js';
    import {mount as profile} from './profile/index.js';
    import {mount as today} from './today/index.js';
    const host = document.querySelector('#feature'), errors = [];
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const run = async (name, fn) => { host.replaceChildren(); try { await fn(); } catch (e) { errors.push(name + ': ' + e.message); } };
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));
    const make = () => {
      let stored = {version:1, profile:{name:'Before', targetWeight:'70'}, days:{}}, release;
      const ctx = {history:{apple:{}, strong:{}}, today:()=> '2026-12-21', get:id=>id==='today'?structuredClone(stored):{}, summary:()=>null, go:()=>{},
        save:async(id, data)=>{ if (!release) await new Promise((resolve,reject)=>release={resolve,reject}); stored=structuredClone(data); }};
      return {ctx, get stored(){return stored}, finish(fail=false){if (fail) release.reject(Error('save failed')); else release.resolve();}};
    };
    const edit = (name, value) => { const control=host.querySelector('[name="'+name+'"]'); control.value=value; control.dispatchEvent(new Event('input',{bubbles:true})); };
    const press = name => [...host.querySelectorAll('button')].find(x=>x.textContent===name).click();
    const submit = () => host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    const undo = () => [...document.querySelectorAll('.pf-toast:not([data-leaving]) button')].find(x=>x.textContent==='Undo').click();
    await run('busy cancellation', async()=>{
      const s=make(); const leave=profile(host,s.ctx); edit('name','Saved'); submit();
      assert([...host.querySelectorAll('button')].find(x=>x.textContent==='Cancel changes').disabled, 'Cancel remains enabled during the save');
      s.finish(); await flush(); leave();
    });
    await run('newer draft', async()=>{
      const s=make(); let leave=profile(host,s.ctx); edit('name','Submitted'); submit(); edit('name','Later'); leave();
      s.finish(); await flush(); leave=profile(host,s.ctx);
      assert(host.querySelector('[name=name]').value==='Later' && host.textContent.includes('unsaved changes'), 'completion erased later draft');
      press('Cancel changes'); leave();
    });
    await run('change back while saving', async()=>{
      const s=make(); let leave=profile(host,s.ctx); edit('name','Submitted'); submit(); edit('name','Before'); leave();
      s.finish(); await flush(); leave=profile(host,s.ctx);
      assert(host.querySelector('[name=name]').value==='Before' && host.textContent.includes('unsaved changes'), 'draft matching prior saved value was lost');
      press('Cancel changes'); leave();
    });
    await run('failed save after navigation', async()=>{
      const s=make(); let leave=profile(host,s.ctx); edit('name','Submitted'); submit(); leave();
      s.finish(true); await flush(); leave=profile(host,s.ctx);
      assert(host.querySelector('[name=name]').value==='Submitted' && host.textContent.includes('unsaved changes'), 'failed submitted draft was lost');
      press('Cancel changes'); leave();
    });
    await run('today preserves profile', async()=>{
      const s=make(); const leave=profile(host,s.ctx); edit('name','Saved'); submit(); leave();
      const leaveToday=today(host,s.ctx); s.finish(); await flush(); press('Apply plan'); await flush();
      assert(s.stored.profile.name==='Saved' && s.stored.days['2026-12-21'].plan, 'plan replaced the saved profile'); leaveToday();
    });
    await run('validation after restoration', async()=>{
      const s=make(); const leave=profile(host,s.ctx); const control=host.querySelector('[name=targetWeight]'); edit('targetWeight','0'); control.checkValidity();
      assert(control.getAttribute('aria-invalid')==='true', 'invalid value is not marked'); press('Cancel changes');
      assert(control.value==='70' && !control.hasAttribute('aria-invalid'), 'cancel left valid value marked invalid');
      undo(); assert(control.value==='0' && control.getAttribute('aria-invalid')==='true', 'undo did not restore invalid state'); press('Cancel changes'); leave();
    });
    document.querySelector('#result').textContent = errors.length ? 'FAIL ' + errors.join(' | ') : 'PASS profile race journeys';
  </script>`);
  const browser = spawnSync(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new','--disable-gpu','--no-first-run','--allow-file-access-from-files',...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),`--user-data-dir=${join(dir, 'profile-data')}`,'--virtual-time-budget=3000','--dump-dom',pathToFileURL(join(dir,'check.html')).href], {encoding:'utf8', timeout:20000});
  assert.equal(browser.status, 0, browser.stderr.slice(-500));
  const result=browser.stdout.match(/<pre id="result">(.*?)<\/pre>/)?.[1];
  assert.equal(result, 'PASS profile race journeys', result);
  console.log(result);
} finally { await rm(dir, {recursive:true, force:true}); }
