import { mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = resolve(fileURLToPath(new URL('../../live/nutrition/', import.meta.url)));
const temp = mkdtempSync(join(tmpdir(), 'pacefold-suggestion-test-'));
try {
  cpSync(source, join(temp, 'nutrition'), {recursive:true});
  for (const file of ['ui.js','icons.js']) cpSync(join(source, '..', file), join(temp, file));
  writeFileSync(join(temp, 'fixture.html'), `<!doctype html><meta charset="utf-8"><div id="host"></div><pre id="result">RUNNING</pre><script type="module">
import { mountSuggestions } from './nutrition/suggestions.js';
import { read } from './nutrition/model.js';
const host = document.querySelector('#host'), result = document.querySelector('#result');
let requests = [], applied = null, deferred = null;
const state = read({}), ctx = {today:()=> '2026-12-25', history:{apple:{mass:[]}}, get:()=>({}),
  suggestNutrition:async body=>{requests.push(body);if(deferred)return await deferred.promise;return {kcal:2200,proteinG:110,rationale:'Fictional estimate.',provider:'codex'}}};
const assert = (condition,message) => {if(!condition)throw Error(message)};
const click = text => {const node=[...host.querySelectorAll('button')].find(b=>b.textContent===text);assert(node,'missing '+text);node.click()};
const set = (name,value) => {const node=host.querySelector('[name='+name+']');node.value=value;node.dispatchEvent(new Event('input',{bubbles:true}))};
try {
  const cleanup=mountSuggestions(host,{ctx,state,onUse:value=>{applied=value}});
  // The review is no longer modal, so prove each way of leaving it sends nothing.
  const panel=host.querySelector('.suggestion-panel'), entry=host.querySelector('[data-suggest-entry]');
  const fill=()=>{set('ageYears','32'); set('sex','female'); set('heightCm','170'); set('weightKg','70'); set('activity','moderate'); set('goal','maintain');
    const box=host.querySelector('.suggestion-scope input');box.checked=true;box.dispatchEvent(new Event('change',{bubbles:true}));click('Review summary')};
  entry.click();fill();click('Cancel');
  assert(requests.length===0 && panel.hidden && document.activeElement===entry,'cancel sent data or lost focus');
  [...document.querySelectorAll('.pf-toast button')].find(b=>b.textContent==='Undo').click();
  assert(!panel.hidden && host.querySelector('[name=ageYears]').value==='32','discarded inputs not restored');
  assert(!host.querySelector('.suggestion-scope input').checked && !host.querySelector('.suggestion-preview pre') && requests.length===0,'undo restored consent or sent data');
  fill();host.querySelector('[name=ageYears]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert(requests.length===0 && panel.hidden && document.activeElement===entry,'Escape sent data or lost focus');
  click('Suggest goals'); set('ageYears','32'); set('sex','female'); set('heightCm','170');
  set('weightKg','70'); set('activity','moderate'); set('goal','maintain');
  const consent=host.querySelector('.suggestion-scope input');consent.checked=true;consent.dispatchEvent(new Event('change',{bubbles:true}));
  set('heightCm','190');set('weightKg','50');set('goal','lose');set('targetKg','');
  click('Review summary');
  assert(host.textContent.includes('individual guidance') && !host.querySelector('.suggestion-preview pre') &&
    ![...host.querySelectorAll('button')].some(b=>b.textContent==='Confirm and request suggestion') && requests.length===0,
    'low current BMI allowed a weight-loss confirmation');
  set('weightKg','67');click('Review summary');
  assert(host.querySelector('.suggestion-preview pre') && requests.length===0,'eligible weight-loss review was blocked');
  set('heightCm','170');set('weightKg','70');set('goal','maintain');
  click('Review summary');assert(requests.length===0,'review sent data');
  assert(document.activeElement===host.querySelector('.suggestion-preview h4'),'review skipped the sharing notice and values');
  const displayed=JSON.parse(host.querySelector('.suggestion-preview pre').textContent);
  assert(displayed.meanKcal===null && displayed.completeDays===0,'missing data became zero');
  assert(host.querySelector('.suggestion-summary').textContent.includes('Unavailable'),'missing value not described');
  set('heightCm','171');assert(!host.querySelector('.suggestion-preview pre'),'edit failed to invalidate confirmation');
  click('Review summary');const reviewed=JSON.parse(host.querySelector('.suggestion-preview pre').textContent);
  click('Confirm and request suggestion');await Promise.resolve();await Promise.resolve();
  assert(requests.length===1 && requests[0].confirmed===true,'explicit confirmation did not send once');
  assert(JSON.stringify(requests[0].summary)===JSON.stringify(reviewed),'preview differs from outgoing data');
  assert(applied===null,'estimate saved automatically');click('Use suggestion');
  assert(applied.kcal===2200 && applied.proteinG===110,'suggestion not transferred');
  assert(host.querySelector('.suggestion-panel').hidden && !host.querySelector('.suggestion-preview pre'),'use left a confirmed request visible');
  click('Suggest goals');
  set('ageYears','32'); set('sex','female'); set('heightCm','170');
  set('weightKg','70'); set('activity','moderate'); set('goal','maintain');
  consent.checked=true;consent.dispatchEvent(new Event('change',{bubbles:true}));
  deferred={};deferred.promise=new Promise(resolve=>deferred.resolve=resolve);
  click('Review summary');click('Confirm and request suggestion');
  set('heightCm','172');deferred.resolve({kcal:2100,proteinG:90,rationale:'Stale.',provider:'openai'});
  await Promise.resolve();await Promise.resolve();await Promise.resolve();
  assert(!host.textContent.includes('Suggested starting goals'),'a stale suggestion survived an edit');
  click('Cancel');cleanup();
  mountSuggestions(host,{ctx,state,onUse:()=>{}});
  const launches=[...host.querySelectorAll('[data-suggest-entry]')];launches.at(-1).click();
  assert([...host.querySelectorAll('[name=ageYears]')].at(-1).value==='','cancel restored a previous profile');
  const separate=document.createElement('div');document.body.append(separate);
  ctx.history.apple.mass=[{date:'2026-12-24',value:70,unit:'kg'}];
  let stop=mountSuggestions(separate,{ctx,state,onUse:()=>{}});
  assert(separate.querySelector('[name=weightKg]').value==='70','recent weight missing');
  stop();separate.replaceChildren();
  ctx.history.apple.mass=[{date:'2026-12-25',value:72,unit:'kg'}];
  stop=mountSuggestions(separate,{ctx,state,onUse:()=>{}});
  assert(separate.querySelector('[name=weightKg]').value==='72','saved latest weight did not refresh');
  stop();
  result.textContent='PASS suggestion review and explicit use';
} catch(error) {result.textContent='FAIL '+error.stack}
</script>`);
  const args = ['--headless=new','--disable-gpu','--no-first-run','--use-mock-keychain',
    `--user-data-dir=${join(temp,'profile')}`,'--allow-file-access-from-files','--virtual-time-budget=5000',
    '--dump-dom',pathToFileURL(join(temp,'fixture.html')).href];
  if (!args.includes('--use-mock-keychain') || !args.some(arg => arg.startsWith(`--user-data-dir=${temp}/`))) throw Error('Unsafe Chrome arguments');
  const run = spawnSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args,
    {encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
  const outcome = run.stdout?.match(/<pre id="result">([^<]*)<\/pre>/)?.[1];
  if (run.error || run.status !== 0 || !outcome?.startsWith('PASS')) {
    console.error(outcome || run.error?.message || `Chrome exit ${run.status}`); process.exitCode=1;
  } else console.log(outcome);
} finally { rmSync(temp, {recursive:true,force:true}); }
