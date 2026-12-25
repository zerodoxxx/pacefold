import { mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// A real browser catches lost edits, repeat duplication and failed journal saves.
const root = resolve(fileURLToPath(new URL('../../live/nutrition/', import.meta.url)));
const temp = mkdtempSync(join(tmpdir(), 'pacefold-nutrition-test-'));
try {
  cpSync(root, join(temp, 'nutrition'), {recursive:true});
  for (const file of ['base.css','ui.css','ui.js','icons.js']) cpSync(join(root, '..', file), join(temp, file));
  writeFileSync(join(temp, 'fixture.html'), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./base.css"><link rel="stylesheet" href="./ui.css"><link rel="stylesheet" href="./nutrition/style.css"><div class="pf-nutrition" style="width:360px;max-width:100%;box-sizing:border-box"></div><pre id="result">RUNNING</pre><script type="module">
import {mount} from './nutrition/index.js';
const host = document.querySelector('.pf-nutrition');
const result = document.querySelector('#result');
let journal = {}, reject = false, hold = null, release = null, saveCalls = 0;
const ctx = {today:()=> '2026-12-21', history:{apple:{mass:[]}}, get:()=>structuredClone(journal), save:async(id,next)=>{ saveCalls++; if(id!=='nutrition') throw Error('wrong module'); if(hold) await hold; if(reject) throw Error('fictional failure'); journal=structuredClone(next); }};
const assert = (condition, message) => {if(!condition) throw Error(message)};
const input = label => {const l=[...host.querySelectorAll('label')].find(x=>x.textContent===label); assert(l,'missing input '+label); return document.getElementById(l.htmlFor)};
const button = (label, container=host) => {const b=[...container.querySelectorAll('button')].find(x=>x.textContent===label); assert(b,'missing button '+label); return b};
const set = (label,value) => {const x=input(label); x.value=value; x.dispatchEvent(new Event('input',{bubbles:true}));};
const click = label => button(label).click();
const tick = async()=>{for(let i=0;i<8;i++) await Promise.resolve()};
const submit = async label => {click(label); await tick()};
const day = async value => {const x=input('Date'); x.value=value; x.dispatchEvent(new Event('change',{bubbles:true})); await tick()};
const addPanel = () => host.querySelector('.food-add');
const openFood = () => {if(addPanel().hidden) host.querySelector('.add-food').click(); host.querySelector('.food-add [data-mode=new]').click(); const x=input('Food name'), rect=x.getBoundingClientRect(); assert(x.checkVisibility() && rect.width>0 && rect.height>0,'Food name is visible');};
const openQuick = () => {if(addPanel().hidden) host.querySelector('.add-food').click(); host.querySelector('.food-add [data-mode=quick]').click();};
const undo = async () => {const b=[...document.querySelectorAll('.pf-toast:not([data-leaving]) button')].find(x=>x.textContent==='Undo'); assert(b,'missing Undo'); b.click(); await tick();};
const food = async(name,quantity='1') => {openFood(); set('Food name',name); set('Portion unit','cup'); set('Quantity',quantity); set('Calories per portion','100'); set('Protein per portion (g)','10'); await submit('Save food')};
try {
  let cleanup=mount(host,ctx);
  assert(host.textContent.includes('Not enough reliable information'),'empty estimate');
  // Weight and food entry are inline, so neither covers the page.
  assert(input('Weight (kg)').checkVisibility() && !document.querySelector('dialog'),'weight is logged in place');
  click('Add food');
  assert(document.activeElement===input('Food name'),'Add food focuses the food name');
  openFood();
  set('Weight (kg)','71'); set('Energy goal (kcal)','2300'); set('Food name','Draft oats');
  cleanup(); cleanup=mount(host,ctx);
  assert(input('Weight (kg)').value==='71' && input('Energy goal (kcal)').value==='2300' && input('Food name').value==='Draft oats','unsaved drafts lost on navigation');
  assert(input('Food name').checkVisibility() && input('Food name').getBoundingClientRect().width>0,'restored food draft is visible');
  click('Yesterday');
  assert(input('Date').value==='2026-12-20' && input('Weight (kg)').value==='', 'draft leaked to another date');
  click('Today');
  assert(input('Weight (kg)').value==='71' && input('Energy goal (kcal)').value==='2300' && input('Food name').value==='Draft oats', 'draft lost after date changes');
  // Closing the form drops the draft at once, so Undo is the only way back to typed food.
  click('Cancel'); assert(addPanel().hidden && document.activeElement===host.querySelector('.add-food'),'cancel did not return to Add food');
  await undo(); assert(!addPanel().hidden && input('Food name').value==='Draft oats','discarded food draft not restored');
  click('Cancel'); set('Weight (kg)',''); set('Energy goal (kcal)','');


  await submit('Mark day complete'); assert(Object.keys(journal).length===0,'empty day completed');
  await day('2026-12-22'); assert(input('Date').value==='2026-12-21','future date accepted');
  await food('Quarter portion', '0.25');
  assert(host.querySelector('.food-item').textContent.includes('0.25 cup'),'quarter portion was rounded in display');
  button('Delete',[...host.querySelectorAll('.food-item')].at(-1)).click(); await tick();
  await day('2026-12-20'); await food('<img src=x>', '1.5');
  assert(journal.days['2026-12-20'].foods[0].quantity===1.5,'fraction save');
  assert(!host.querySelector('img'),'food name injected HTML');
  click('Save favourite'); await tick();
  await day('2026-12-21'); await food('Oats');
  openQuick(); set('Food and portion','1 cup Oats'); await submit('Preview food');
  set('Oats (cup)','2'); cleanup(); cleanup=mount(host,ctx);
  assert(input('Oats (cup)').value==='2', 'quick preview draft lost on navigation');
  click('Cancel preview');
  await submit('Add favourite'); assert(journal.days['2026-12-21'].foods.length===2,'favourite not added');
  button('Delete',[...host.querySelectorAll('.food-item')].at(-1)).click(); await tick();
  await submit('Repeat yesterday'); await submit('Repeat yesterday');
  assert(journal.days['2026-12-21'].foods.length===2,'repeat duplicated or removed existing');
  let item=[...host.querySelectorAll('.food-item')].find(x=>x.textContent.includes('<img src=x>'));
  button('Edit',item).click(); set('Quantity','2'); await submit('Save food');
  assert(journal.days['2026-12-21'].foods[1].quantity===2,'repeated quantity edit');
  assert(host.textContent.includes('Add food'), 'saved edit did not return to add food');
  // Deletion has no confirmation: Undo must restore the same values, position and completion.
  await submit('Mark day complete');
  const beforeDelete=JSON.stringify(journal.days['2026-12-21']);
  button('Delete',host.querySelector('.food-item')).click(); await tick();
  assert(journal.days['2026-12-21'].foods.length===1,'delete did not remove one entry');
  await undo(); assert(JSON.stringify(journal.days['2026-12-21'])===beforeDelete,'undo did not restore the same entry');
  cleanup(); cleanup=mount(host,ctx);
  await submit('Undo repeated foods');
  assert(journal.days['2026-12-21'].foods.length===1 && journal.days['2026-12-21'].foods[0].name==='Oats','undo preserved other food');
  await submit('Mark day complete'); assert(journal.days['2026-12-21'].complete,'complete persisted');
  set('Weight (kg)','70'); await submit('Save weight');
  set('Energy goal (kcal)','2200'); set('Protein goal (g)','110'); await submit('Save goals');
  cleanup(); cleanup=mount(host,ctx);
  assert(input('Weight (kg)').value==='70' && input('Protein goal (g)').value==='110','goals and weight reload');
  const callsBeforeReturn = saveCalls;
  set('Weight (kg)','75'); hold=new Promise(r=>release=r); click('Save weight');
  cleanup(); cleanup=mount(host,ctx);
  assert(host.textContent.includes('Saving'), 'return during save should wait for fresh data');
  release(); hold=null; await tick();
  assert(input('Weight (kg)').value==='75','saved weight missing after returning');
  set('Energy goal (kcal)','2400'); await submit('Save goals');
  assert(journal.days['2026-12-21'].kg===75 && journal.goals.kcal===2400,'pending save lost after remount and subsequent save');
  assert(saveCalls===callsBeforeReturn+2,'remount caused an extra save');
  set('Weight (kg)','76'); reject=true; hold=new Promise(r=>release=r); click('Save weight');
  cleanup(); cleanup=mount(host,ctx); release(); hold=null; await tick();
  assert(input('Weight (kg)').value==='76' && host.textContent.includes('Could not save'), 'failed pending save lost draft or error');
  reject=false; await submit('Save weight');
  set('Weight (kg)','77'); hold=new Promise(r=>release=r); click('Save weight');
  cleanup(); cleanup=mount(host,ctx); cleanup(); host.textContent='Another section';
  release(); hold=null; await tick();
  assert(host.textContent==='Another section', 'settled save replaced another section');
  cleanup=mount(host,ctx); assert(input('Weight (kg)').value==='77', 'saved entry missing after leaving during wait');
  reject=true; await food('Failed'); assert(journal.days['2026-12-21'].foods.length===1,'failed save changed journal');
  assert(host.textContent.includes('Could not save'),'failed save missing message');
  assert(input('Food name').value==='Failed','failed save lost draft');
  reject=false; hold=new Promise(r=>release=r); click('Save food');
  assert([...host.querySelectorAll('button')].every(x=>x.disabled),'pending controls not disabled');
  release(); await tick(); assert(journal.days['2026-12-21'].foods.length===2,'pending save did not finish');
  // Undo must never attach an abandoned edit to a different food after a delayed deletion.
  cleanup(); journal={version:1,days:{'2026-12-21':{foods:[{name:'A',unit:'cup',quantity:1,kcal:10,proteinG:1},{name:'B',unit:'cup',quantity:1,kcal:20,proteinG:2}],complete:false}},goals:{},favourites:[]}; cleanup=mount(host,ctx);
  button('Edit',host.querySelector('.food-item')).click(); set('Quantity','3'); click('Cancel');
  hold=new Promise(r=>release=r); button('Delete',host.querySelector('.food-item')).click(); await undo(); release(); hold=null; await tick();
  assert(input('Quantity').value==='3','discarded edit not recovered'); await submit('Save food');
  assert(journal.days['2026-12-21'].foods.some(x=>x.name==='B' && x.quantity===1),'undo changed another food');
  assert(journal.days['2026-12-21'].foods.some(x=>x.name==='A' && x.quantity===3),'missing food draft was not preserved as new');
  // The second of two identical rows must keep its selection if the first is deleted.
  cleanup(); journal={version:1,days:{'2026-12-21':{foods:[{name:'Oats',unit:'cup',quantity:1,kcal:10,proteinG:1},{name:'Oats',unit:'cup',quantity:1,kcal:10,proteinG:1}],complete:false}},goals:{},favourites:[]}; cleanup=mount(host,ctx);
  openQuick(); click('Save foods as a template'); set('Template name','Selected');
  const checks=host.querySelectorAll('.template-form input[type=checkbox]'); checks[0].checked=false; checks[0].dispatchEvent(new Event('change',{bubbles:true}));
  addPanel().dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  hold=new Promise(r=>release=r); button('Delete',host.querySelector('.food-item')).click(); await undo(); release(); hold=null; await tick();
  assert(host.querySelectorAll('.template-form input[type=checkbox]').length===1 && host.querySelector('.template-form input[type=checkbox]').checked,'template selection moved to a different food');
  await submit('Save template'); assert(journal.templates.find(x=>x.name==='Selected').foods.length===1,'surviving selected food missing from template');
  cleanup(); journal={version:1,days:{'2026-12-21':{foods:[{name:'Oats',unit:'cup',quantity:1,kcal:10,proteinG:1},{name:'Oats',unit:'cup',quantity:1,kcal:10,proteinG:1}],complete:false}},goals:{},favourites:[]}; cleanup=mount(host,ctx);
  openQuick(); click('Save foods as a template'); set('Template name','Selection removed');
  const other=host.querySelectorAll('.template-form input[type=checkbox]')[1]; other.checked=false; other.dispatchEvent(new Event('change',{bubbles:true}));
  addPanel().dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  hold=new Promise(r=>release=r); button('Delete',host.querySelector('.food-item')).click(); await undo(); release(); hold=null; await tick();
  assert(!host.querySelector('.template-form input[type=checkbox]').checked,'deleted selection transferred to identical food');
  click('Cancel template');
  // A newer applied batch must never absorb a restored food from an older batch.
  cleanup(); journal={version:1,days:{'2026-12-21':{foods:[],complete:false}},goals:{},favourites:[],templates:[{name:'AB',foods:[{name:'A',unit:'cup',quantity:1,kcal:10,proteinG:1},{name:'B',unit:'cup',quantity:1,kcal:20,proteinG:2}]},{name:'C',foods:[{name:'C',unit:'cup',quantity:1,kcal:30,proteinG:3}]}]}; cleanup=mount(host,ctx);
  openQuick(); click('Preview AB'); await submit('Apply to this day');
  button('Delete',host.querySelector('.food-item')).click(); await tick();
  openQuick(); click('Preview C'); hold=new Promise(r=>release=r); click('Apply to this day'); await undo(); release(); hold=null; await tick();
  await submit('Undo last applied batch');
  assert(journal.days['2026-12-21'].foods.map(x=>x.name).join(',')==='A,B','undo of newer batch removed restored food');
  journal={version:1,days:{},goals:{},favourites:[]}; ctx.history.apple.mass=[];
  for(let n=1;n<=28;n++) {const d=new Date(Date.UTC(2026,11,21-n)).toISOString().slice(0,10); journal.days[d]={foods:[{name:'Fictional',unit:'portion',quantity:1,kcal:2000,proteinG:100}],complete:true}; if(n%7<=2) ctx.history.apple.mass.push({date:d,value:70,unit:'kg'});}
  cleanup(); cleanup=mount(host,ctx);
  assert(host.textContent.includes('2000 kcal / day') && host.textContent.includes('Illustrative range'),'adequate history estimate missing');
  journal={version:1,days:{},goals:{},favourites:[]}; ctx.history.apple.mass=[];
  for(let w=0;w<4;w++) for(let d=0;d<7;d++) {
    const date=new Date(Date.UTC(2026,11,21-28+w*7+d)).toISOString().slice(0,10);
    journal.days[date]={foods:[{name:'Fictional',unit:'portion',quantity:1,kcal:2100-w*50,proteinG:100}],complete:true};
    if(d<3) ctx.history.apple.mass.push({date,value:72-w*0.3,unit:'kg'});
  }
  cleanup(); cleanup=mount(host,ctx);
  assert(host.textContent.includes('-0.30 kg/week') && host.textContent.includes('-150 kcal/day'),'changing-weight observations missing');
  assert(!host.textContent.includes('Illustrative range'),'changing weight should withhold maintenance estimate');
  for (const width of [320,360,390]) { host.style.width=width+'px'; assert(host.scrollWidth<=host.clientWidth,'changing-weight view overflows '+width+'px'); }
  result.textContent='PASS browser food, repeat, undo, reload, goals, weight, failure and pending';
} catch (error) {result.textContent='FAIL '+error.stack}
</script>`);
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const run = spawnSync(chrome, ['--headless=new','--disable-gpu','--no-first-run',...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),`--user-data-dir=${join(temp,'profile')}`,'--allow-file-access-from-files','--virtual-time-budget=5000','--dump-dom',pathToFileURL(join(temp,'fixture.html')).href], {encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
  const result = run.stdout?.match(/<pre id="result">([^<]*)<\/pre>/)?.[1];
  if (run.error || run.status !== 0 || !result?.startsWith('PASS')) {
    console.error(result || run.error?.message || `Chrome exit ${run.status}`);
    process.exitCode=1;
  } else console.log(result);
} finally { rmSync(temp, {recursive:true, force:true}); }
