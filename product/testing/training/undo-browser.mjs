import { mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// A real browser catches an Undo action being lost during another write or a rejected restore.
const root = resolve(fileURLToPath(new URL('../../live/', import.meta.url)));
const temp = mkdtempSync(join(tmpdir(), 'pacefold-training-test-'));
try {
  cpSync(join(root, 'training'), join(temp, 'training'), {recursive:true});
  for (const file of ['ui.js', 'icons.js']) cpSync(join(root, file), join(temp, file));
  writeFileSync(join(temp, 'fixture.html'), `<!doctype html><meta charset="utf-8"><div id="host"></div><pre id="result">RUNNING</pre><script type="module">
import {mount} from './training/index.js';
const host = document.querySelector('#host');
const ranges = [{from:'2026-10-27',to:'2026-11-23'},{from:'2026-11-24',to:'2026-12-21'}];
const entry = {exercise:'Squat',unit:'kg',ranges,future:'keep'};
let journal = {version:1,waist:{},preferences:{keyLifts:[],units:[entry]}}, hold = null, release, reject = false;
const ctx = {today:()=> '2026-12-21', history:{strong:{sessions:[{start:'2026-12-01 10:00:00',sets:[{exercise:'Squat',reps:5,load:50}]}]}}, get:id=>structuredClone(id==='training'?journal:{}), save:async(id,next)=>{if(hold) await hold; if(reject) throw Error('fictional rejection'); journal=structuredClone(next)}};
const assert = (ok,message)=>{if(!ok) throw Error(message)};
const tick = async()=>{for(let i=0;i<30;i++) await Promise.resolve()};
const btn = (label,root=host)=>{const b=[...root.querySelectorAll('button')].find(x=>x.textContent===label); assert(b,'missing '+label); return b};
const undo = ()=>btn('Undo',document.querySelector('.pf-toast:not([data-leaving])')).click();
const waist = value=>{const x=[...host.querySelectorAll('label')].find(x=>x.textContent==='Waist in cm').querySelector('input'); x.value=value; x.dispatchEvent(new Event('input',{bubbles:true}))};
try {
  mount(host,ctx);
  btn('Clear unit confirmation').click(); await tick();
  assert(journal.preferences.units.length===0,'clear failed');
  waist('81'); hold=new Promise(r=>release=r); btn('Save waist measurement').click();
  undo(); await tick(); assert(journal.preferences.units.length===0,'restore ran during pending save');
  release(); hold=null; await tick();
  assert(JSON.stringify(journal.preferences.units)==JSON.stringify([entry]),'Undo during save was lost');
  assert(journal.waist['2026-12-21']===81,'pending waist edit lost');
  btn('Clear unit confirmation').click(); await tick();
  reject=true; undo(); await tick();
  assert(journal.preferences.units.length===0,'failed restore changed journal');
  assert(document.querySelector('.pf-toast:not([data-leaving])')?.textContent.includes('Undo'),'failed restore did not offer retry');
  reject=false; undo(); await tick();
  assert(JSON.stringify(journal.preferences.units)==JSON.stringify([entry]),'retry did not restore original entry');
  btn('Clear unit confirmation').click(); await tick();
  const unit=[...host.querySelectorAll('label')].find(x=>x.textContent.startsWith('Unit for unlabelled loads')).querySelector('select');
  unit.value='lb'; unit.dispatchEvent(new Event('change',{bubbles:true}));
  hold=new Promise(r=>release=r); btn('Save unit confirmation').click(); undo(); release(); hold=null; await tick();
  assert(journal.preferences.units.length===1 && journal.preferences.units[0].unit==='lb','Undo overwrote a newer confirmation');
  assert(document.querySelector('.pf-toast:not([data-leaving])')?.textContent.includes('newer confirmation'),'conflict was not explained');
  document.querySelector('#result').textContent='PASS pending, failed and conflicting Undo';
} catch(e) {document.querySelector('#result').textContent='FAIL '+e.stack}
</script>`);
  const args = ['--headless=new','--disable-gpu','--no-first-run','--use-mock-keychain',`--user-data-dir=${join(temp,'profile')}`,'--allow-file-access-from-files','--virtual-time-budget=5000','--dump-dom',pathToFileURL(join(temp,'fixture.html')).href];
  if (!args.includes('--use-mock-keychain') || !args.includes(`--user-data-dir=${join(temp,'profile')}`)) throw Error('Unsafe Chrome arguments');
  const run = spawnSync(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args, {encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
  if (/keychain.*(?:prompt|dialog)/i.test(run.stderr || '')) throw Error('Chrome reported a Keychain prompt');
  const result = run.stdout?.match(/<pre id="result">([^<]*)<\/pre>/)?.[1];
  if (run.error || run.status !== 0 || !result?.startsWith('PASS')) { console.error(result || run.error?.message || `Chrome exit ${run.status}`); process.exitCode=1; }
  else console.log(result);
} finally {rmSync(temp, {recursive:true,force:true});}
