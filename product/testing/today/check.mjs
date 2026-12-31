import {mkdtemp, cp, writeFile, rm, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'pacefold-today-'));
try {
  for (const feature of ['insights', 'training', 'trends']) {
    await cp(resolve('product/live', feature), join(dir, feature), {recursive:true});
  }
  await cp(resolve('product/live/today'), join(dir, 'today'), {recursive: true});
  await mkdir(join(dir, 'transfer'));
  await cp(resolve('product/live/transfer/metrics.json'), join(dir, 'transfer', 'metrics.json'));
  await cp(resolve('product/live/profile'), join(dir, 'profile'), {recursive: true});
  for (const file of ['ui.js', 'icons.js', 'base.css', 'ui.css']) await cp(resolve('product/live', file), join(dir, file));
  await mkdir(join(dir, 'nutrition'));
  await cp(resolve('product/live/nutrition/model.js'), join(dir, 'nutrition', 'model.js'));
  // Two devices record one night, 23:00 to 05:00 and 01:00 to 07:00. The real export parser feeds the strip.
  const night = (source, start, end) => `<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="${source}" value="HKCategoryValueSleepAnalysisAsleepCore" startDate="${start} +0000" endDate="${end} +0000"/>`;
  await writeFile(join(dir, 'sleep.xml'), `<HealthData>${night('Fictional Watch', '2026-12-19 23:00:00', '2026-12-20 05:00:00')}${night('Fictional Phone', '2026-12-20 01:00:00', '2026-12-20 07:00:00')}</HealthData>`);
  const parsed = spawnSync('python3', ['-B', '-c', 'import json, sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); from apple import read_apple; print(json.dumps(read_apple(Path(sys.argv[2]))["sleep"]))', resolve('product'), join(dir, 'sleep.xml')], {encoding:'utf8'});
  assert.equal(parsed.status, 0, parsed.stderr);
  await writeFile(join(dir, 'check.html'), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./base.css"><link rel="stylesheet" href="./ui.css"><link rel="stylesheet" href="./today/style.css"><div id="feature" class="pf-today"></div><pre id="result">pending</pre><script type="module">
  // Make the full comparison graph a load dependency of this offline fixture.
  // Otherwise Chrome can dump the document while the optional import is pending.
  import './today/rhythm.js';
  import {mount} from './today/index.js';
  import {mount as mountProfile} from './profile/index.js';
  import {formatDay} from './ui.js';
  const host = document.querySelector('.pf-today');
  let stored = {}, fail = false, date = '2026-12-21';
  const ctx = {history:{apple:{sleep:[{date:'2026-12-18',minutes:420},{date:'2026-12-20',minutes:480}]},strong:{}},today:()=>date,get:id=>id==='today'?structuredClone(stored):{},save:async(id,value)=>{if(fail)throw Error('conflict');stored=structuredClone(value)},summary:id=>id==='nutrition'?{completeDays:0}:null,go:()=>{}};
  const click = text => [...host.querySelectorAll('button')].find(x=>x.textContent===text).click();
  const key = (node, name) => node.dispatchEvent(new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));
  const why = () => host.querySelector('.plan-explanation > summary').click();
  const day = date => host.querySelector('.fold-day[data-date="'+date+'"]');
  const toasted = () => document.querySelector('.pf-toast:not([data-leaving])')?.textContent || '';
  const undoToast = () => [...document.querySelectorAll('.pf-toast:not([data-leaving]) button')].find(x=>x.textContent==='Undo').click();
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const assert = (condition, message) => { if(!condition) throw Error(message) };
  try {
    // A short phone sync must not take away the rest of a long Watch export.
    {
      const when = n => new Date(Date.UTC(2026,11,20-n)).toISOString().slice(0,10);
      const vitals = Array.from({length:65},(_,i)=>({date:when(i+1),source:'Watch',metric:'restingHR',value:55,unit:'count/min'}));
      const local = {...ctx,history:{apple:{vitals}},get:id=>id==='transfer'?{days:[{date:when(0),restingHeartRateBpm:70}]}:{}};
      const leave = mount(host,local);
      const view = () => host.querySelector('[data-signal=restingHR]');
      assert(view().textContent.includes('70 bpm') && view().textContent.includes('0 of 28 days'),'phone used earlier Watch readings');
      const control=host.querySelector('[data-focus=source-restingHR]');
      control.value='Watch';
      control.dispatchEvent(new Event('change',{bubbles:true}));
      assert(view().textContent.includes('No data'),'source override filled a missing day');
      key(host.querySelector('.rhythm-cursor'),'ArrowLeft');
      assert(view().textContent.includes('55 bpm') && view().textContent.includes('28 of 28 days'),'calendar date and reference did not move together');
      host.querySelector('[data-focus=earlier-window]').click();
      assert(view().textContent.includes('55 bpm'),'earlier Watch window missing');
      leave();
    }
    // A confirmed Strong transfer can change which action the visible evidence supports.
    {
      const when = n => new Date(Date.UTC(2026,11,20+n)).toISOString().slice(0,10);
      const weeks=Array.from({length:17},(_,i)=>7*(i-16));
      const transferCtx={...ctx,get:id=>id==='today'?{days:{[date]:{energy:'High'}}}:{},history:{apple:{
        steps:weeks.map(n=>({date:when(n),source:'Watch',count:4000})),
        vitals:weeks.slice(0,-1).map((n,i)=>({date:when(n+1),source:'Watch',metric:'restingHR',value:i%2?60:64,unit:'count/min'}))
      },strong:{sessions:[]}}};
      const leave=mount(host,transferCtx);
      assert(!host.querySelector('.day-story .story-chart'),'workouts inferred from the Watch');
      const energy=host.querySelector('[name=energy][value=Steady]');energy.click();
      transferCtx.history.strong.sessions=weeks.filter((n,i)=>i%2===0).map(n=>({start:when(n)+' 09:00:00',sets:[{exercise:'Press'}]}));
      window.dispatchEvent(new Event('pacefold-transfer-updated'));
      assert(host.querySelector('.day-story .story-chart') && host.querySelector('.plan-title').textContent.includes('energy'),'the action still describes the old history after transfer');
      assert(host.querySelector('[name=energy][value=Steady]').checked,'live history update lost a check-in draft');
      host.querySelector('[name=energy][value=High]').click();
      leave();
    }
    {
      const days = Object.fromEntries(Array.from({length:13},(_,i)=>['2026-12-'+String(i+1).padStart(2,'0'),{
        energy:i%2?'High':'Low', habits:{eveningWalk:i%2===0}
      }]));
      const leave = mount(host,{...ctx,history:{},get:id=>id==='today'?{days,profile:{preferences:{focus:'Training'}}}:{}});
      const findings = host.querySelector('.pf-findings')?.innerText || '';
      assert(findings.includes('evening walk') && findings.includes('6 of 6'), 'Today hid a supported habit behind profile focus or topic selection');
      leave();
    }
    for (const [days, expected] of [
      [{'2026-12-01':{plan:'Walk'}}, true],
      [{'2026-12-01':{habits:{eveningWalk:false}}}, true],
      [{}, false],
      [{'2026-12-22':{plan:'Future'}}, false],
      [{'2026-02-30':{plan:'Invalid date'}}, false],
      [{'2026-12-01':{energy:'Invalid', habits:{other:false}}}, false]
    ]) {
      let destination = '';
      const testCtx = {...ctx, get:id=>id==='today'?{days}:{}, go:id=>{destination=id}};
      const cleanup = mount(host, testCtx);
      const link = [...host.querySelectorAll('button')].find(button=>button.textContent==='Explore patterns');
      assert(Boolean(link)===expected, 'older journal link eligibility');
      assert(host.querySelector('.week-review').textContent.includes('No plans recorded'), 'older entries changed the weekly review');
      if (link) { link.click(); assert(destination==='insights', 'older journal link did not open Insights'); }
      cleanup();
    }
    {
      let local = {};
      const testCtx = {...ctx, get:id=>id==='today'?structuredClone(local):{},
        summary:id=>id==='nutrition'?{templateCount:1}:null,
        save:async(id,value)=>{local=structuredClone(value)}};
      const cleanup = mount(host,testCtx);
      const anchor = () => host.querySelector('.checkin-section').getBoundingClientRect().top + scrollY;
      const before = anchor();
      why();
      assert(host.querySelector('.daily-plan .plan-explanation').open, 'idea explanation does not open inside the plan card');
      assert([...host.querySelectorAll('.plan-explanation button')].at(-1).checkVisibility(), 'related view is not visible');
      why();
      click('Other ideas');
      assert(host.querySelector('.plan-editor').checkVisibility() && !host.querySelector('.daily-plan').checkVisibility(), 'plan card did not switch to the editor');
      assert(document.activeElement.name === 'plan', 'editor did not take focus');
      click('Cancel');
      assert(document.activeElement.textContent === 'Other ideas' && !host.querySelector('.plan-editor').checkVisibility(), 'cancel did not return to the plan card');
      assert(!toasted().includes('Changes discarded'), 'an unedited editor offered Undo');
      assert(Math.abs(anchor() - before) < 1, 'closing the editor moved the check-in');
      click('Apply plan'); await flush();
      // The card fits its content, so choosing an idea may resize it. Completing it must not shift the page.
      const chosenAt = anchor();
      click('Mark done'); await flush();
      assert(Math.abs(anchor() - chosenAt) < 1, 'completing a plan moved the check-in');
      cleanup();
      local.days[date].plan = 'A longer action that still needs its controls. '.repeat(20);
      const cleanupLong = mount(host,testCtx);
      const card = host.querySelector('.daily-plan');
      assert(card.scrollHeight <= card.clientHeight + 1, 'long action is trapped in a nested scroll area');
      assert(host.querySelector('[data-focus=completion]')?.checkVisibility(), 'long action hides completion');
      cleanupLong();
    }
    mount(host,ctx);
    assert(host.textContent.includes('starting idea'), 'no action on first screen');
    assert(host.querySelector('.briefing')?.textContent.includes(formatDay('2026-12-20',{now:new Date('2026-12-21T12:00:00')})) && host.querySelector('.briefing')?.textContent.includes('8h 0m') && host.querySelector('.briefing')?.textContent.includes('7h 0m'), 'dated sleep and baseline missing from briefing');
    assert(!host.textContent.includes('recorded food context'), 'empty nutrition summary presented as recorded food');
    assert([...host.querySelectorAll('a')].find(x=>x.textContent==='Set up profile')?.getAttribute('href') === '#profile', 'setup does not link to the Profile page');
    assert(!host.querySelector('[name=plan]'), 'editor competes with first idea');
    click('Other ideas');
    click('Save plan'); await flush();
    assert(!stored.days && !toasted().includes('Saved for today.'), 'blank plan claimed as saved');
    assert(!stored.profile, 'planning without a profile wrote one');
    click('Save check-in'); await flush();
    assert(!stored.days[date].plan, 'untouched suggestion saved as plan');
    const change = (name, value) => { const radio=host.querySelector('[name='+name+'][type=radio][value="'+value+'"]'); const node=radio || host.querySelector('[name='+name+']'); if (radio) radio.checked=true; else node.value=value; node.dispatchEvent(new Event('change',{bubbles:true})); };
    change('morningCaffeine', 'no'); change('eveningWalk', 'yes');
    click('Save check-in'); await flush();
    assert(stored.days[date].habits.morningCaffeine===false && stored.days[date].habits.eveningWalk===true && !('lateMeal' in stored.days[date].habits), 'habits lost false or invented an answer');
    mount(host,ctx);
    assert(host.querySelector('[name=morningCaffeine]:checked').value==='no', 'habit missing on reload');
    change('morningCaffeine', 'unknown'); click('Save check-in'); await flush();
    assert(!('morningCaffeine' in stored.days[date].habits) && stored.days[date].habits.eveningWalk===true, 'cleared habit or other answer not preserved');
    const unmountDraft = mount(host,ctx);
    change('lateMeal', 'no');
    unmountDraft(); mount(host,ctx);
    assert(host.textContent.includes('unsaved changes') && host.querySelector('[name=lateMeal]:checked').value==='no', 'unsaved answer did not survive navigation');
    click('Discard draft');
    assert(host.querySelector('[name=lateMeal]:checked').value==='unknown', 'discard did not restore saved answer');
    const weekButtons = [...host.querySelectorAll('.fold-day')];
    assert(weekButtons.length===7 && weekButtons[0].getAttribute('aria-label').includes('sleep no data, movement no data, food no data'), 'blank day not described');
    weekButtons.at(-1).click();
    assert(host.querySelector('.day-detail').textContent.includes('Evening walk Yes'), 'selected day did not show recorded answer');
    host.querySelector('[aria-label="Close day details"]').click();
    // Arrows move between days, the day button opens its detail inline, Escape returns to it.
    day('2026-12-21').focus(); key(document.activeElement,'ArrowLeft'); key(document.activeElement,'ArrowLeft');
    assert(document.activeElement===day('2026-12-19') && document.activeElement.tagName==='BUTTON' && document.activeElement.tabIndex===0 && host.querySelectorAll('.fold-day[tabindex="0"]').length===1, 'arrows did not move the single tab stop');
    document.activeElement.click();
    const panel = host.querySelector('.day-detail');
    assert(panel.checkVisibility() && panel.closest('.week-review') && panel.textContent.includes(formatDay('2026-12-19',{now:new Date('2026-12-21T12:00:00')})), 'keyboard did not open that day inline');
    assert(panel.contains(document.activeElement) && day('2026-12-19').getAttribute('aria-expanded')==='true', 'day detail did not take focus');
    key(document.activeElement,'Escape');
    assert(!panel.checkVisibility() && document.activeElement===day('2026-12-19'), 'Escape did not return to the day');
    // Closing an edited plan keeps the saved plan and can bring the draft back.
    const savedBefore = JSON.stringify(stored);
    for (const close of [() => click('Cancel'), () => key(host.querySelector('[name=plan]'),'Escape')]) {
      click('Other ideas');
      const action = host.querySelector('[name=plan]'); action.value='Draft action'; action.dispatchEvent(new Event('input',{bubbles:true}));
      close();
      assert(!host.querySelector('.plan-editor').checkVisibility() && host.querySelector('.daily-plan').checkVisibility() && toasted().includes('Changes discarded.'), 'closing an edited plan offered no Undo');
      undoToast();
      assert(host.querySelector('.plan-editor').checkVisibility() && host.querySelector('[name=plan]').value==='Draft action', 'Undo did not restore the draft');
      close();
    }
    assert(JSON.stringify(stored)===savedBefore, 'cancelled plan edits were saved');
    // A night recorded by two devices counts once; a day without sleep is missing, never zero.
    const cleanupNight = mount(host, {...ctx, history:{apple:{sleep:__SLEEP__, steps:[{date:'2026-12-19',source:'Watch',count:4000}]},strong:{}}});
    assert(day('2026-12-20').querySelector('[data-row=sleep]').textContent==='8 h 0 m' && day('2026-12-20').getAttribute('aria-label').includes('sleep 8 h 0 min'), 'overlapping sleep was not counted once');
    const missing = day('2026-12-19').querySelector('[data-row=sleep]');
    assert('empty' in missing.dataset && missing.textContent==='' && getComputedStyle(missing).borderTopStyle==='dashed' && day('2026-12-19').getAttribute('aria-label').includes('sleep no data'), 'a night without records is not shown as no data');
    cleanupNight();
    // Profile edits happen on the Profile page, in the same stored shape.
    const page = document.body.appendChild(document.createElement('div'));
    const field = name => page.querySelector('[name='+name+']');
    const edit = (name, value) => { field(name).value = value; field(name).dispatchEvent(new Event(field(name).tagName === 'SELECT' ? 'change' : 'input', {bubbles:true})); };
    const press = text => [...page.querySelectorAll('button')].find(x=>x.textContent===text).click();
    const saveProfile = async () => { page.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); await flush(); };
    let leave = mountProfile(page, ctx);
    edit('availability','5 minutes'); edit('focus','Routine'); edit('name','<b>Example</b>');
    assert(!stored.profile?.name, 'profile changed before Save');
    leave(); leave = mountProfile(page, ctx);
    assert(field('name').value==='<b>Example</b>' && page.textContent.includes('unsaved changes'), 'unsaved profile draft was lost on navigation');
    await saveProfile();
    assert(stored.profile.preferences.availability==='5 minutes' && stored.profile.name==='<b>Example</b>', 'profile save lost values');
    assert(stored.days[date].habits.eveningWalk===true, 'profile save lost dated entries');
    assert(toasted()==='Profile saved', 'saving the profile showed no message');
    edit('focus',''); press('Cancel changes');
    assert(stored.profile.preferences.focus==='Routine' && field('focus').value==='Routine', 'cancel altered saved profile');
    undoToast();
    assert(field('focus').value==='', 'undo did not restore the discarded draft');
    press('Cancel changes');
    edit('name',''); await saveProfile();
    assert(!('name' in stored.profile) && stored.profile.preferences.focus==='Routine', 'clearing a field did not remove it or lost another field');
    edit('name','<b>Example</b>'); await saveProfile();
    leave(); page.remove();
    mount(host,ctx);
    assert(!host.querySelector('h1 b') && host.querySelector('h1').textContent.includes('<b>Example</b>'), 'profile text rendered as markup');
    click('Other ideas');
    let input=host.querySelector('[name=plan]'); input.value='Walk'; input.dispatchEvent(new Event('input',{bubbles:true}));
    click('Save check-in'); await flush();
    assert(!stored.days[date].plan && host.querySelector('[name=plan]').value==='Walk', 'check-in saved or lost an action draft');
    fail=true; click('Mark done'); await flush();
    assert(host.textContent.includes('Could not save') && !host.textContent.includes('Done for today'), 'failure must retain unsaved status');
    assert(host.querySelector('.plan-editor [data-status].error')?.checkVisibility(), 'failed save is hidden behind the editor');
    assert(host.querySelector('[name=plan]').value==='Walk', 'failure lost draft');
    assert(!host.querySelector('.daily-plan').getAnimations({subtree:true}).length, 'failed completion animated');
    fail=false; click('Mark done'); await flush();
    assert(stored.days[date].done && stored.days[date].plan==='Walk', 'completion was not saved');
    const motionEnabled = matchMedia('(prefers-reduced-motion: no-preference)').matches && matchMedia('(forced-colors: none)').matches;
    assert(host.textContent.includes('Done for today'), 'editor completion label missing');
    assert(host.querySelector('.daily-plan').getAnimations({subtree:true}).length === (motionEnabled ? 1 : 0), 'editor completion animation does not match motion preferences');
    assert(host.querySelector('.week-review').textContent.includes('1 of 1 recorded plan done.'), 'review lags completion');
    mount(host,ctx); assert(host.textContent.includes('Done for today'), 'completion missing after reload');
    assert(!host.querySelector('.daily-plan').getAnimations({subtree:true}).length, 'completion replayed on reload');
    date='2026-12-22'; click('Undo'); await flush();
    assert(host.textContent.includes('date has changed') && stored.days['2026-12-21'].done, 'rollover changed old day');
    ctx.history={apple:{sleep:[{date:'2026-12-20',minutes:480}]},strong:{}};
    ctx.get=id=>id==='today'?{profile:{training:'Swimming'}}:id==='transfer'?{days:[{date:'2026-12-21',steps:0,proteinG:0,walkingRunningKm:1.5}]}:{};
    ctx.summary=id=>id==='nutrition'?{todayProteinG:0,completeDays:0}:null;
    mount(host,ctx);
    assert(host.querySelector('.briefing').textContent.includes(formatDay('2026-12-21',{now:new Date('2026-12-22T12:00:00')})) && host.querySelector('.briefing').textContent.includes('steps 0') && host.querySelector('.briefing').textContent.includes('separate'), 'dated iPhone zero missing from briefing');
    assert(host.querySelector('.briefing').textContent.includes('protein 0 g') && host.querySelector('.briefing').textContent.includes('walking and running distance 1.5 km'), 'new grouped readings absent');
    assert(host.textContent.includes('Training preference: Swimming'), 'saved preference missing from action');
    why();
    assert(host.textContent.includes('Nutrition records 0 g protein for today'), 'recorded zero protein omitted');
    why();
    assert(day('2026-12-21').querySelector('[data-row=move]').textContent==='0 steps', 'a recorded zero is shown as missing');
    click('Other ideas'); click('Use fallback');
    assert(host.querySelector('[name=plan]').value==='Spend five minutes on a chosen task', 'fallback did not fill custom editor');
    input=host.querySelector('[name=plan]'); input.value='My own action'; input.dispatchEvent(new Event('input',{bubbles:true}));
    assert(host.querySelector('[name=plan]').value==='My own action' && !host.querySelector('[name=planChoice]'), 'custom action leaves the previous idea selected');
    ctx.get=id=>id==='today'?{profile:{training:'Swimming'}}:id==='transfer'?{days:[{date:'2026-12-22',steps:1234}]}:{};
    window.dispatchEvent(new Event('pacefold-transfer-updated'));
    assert(host.querySelector('.briefing').textContent.includes('1,234') && host.querySelector('[name=plan]').value==='My own action', 'phone update did not refresh evidence while preserving draft');
    assert([...host.querySelectorAll('button')].some(node=>node.textContent==='Compare periods'), 'phone update removed comparison control');
    change('morningCaffeine', 'no');
    click('Apply plan'); await flush();
    assert(!stored.days['2026-12-22'].habits && host.querySelector('[name=morningCaffeine]:checked').value==='no', 'saving the action saved or lost a check-in draft');
    assert(stored.days['2026-12-22']?.plan, 'apply did not save the plan');
    assert(!host.querySelector('[name=plan]') && host.querySelector('.plan-title').textContent===stored.days[date].plan, 'chosen action did not take priority');
    click('Mark done'); await flush();
    click('Change plan');
    click('Apply plan'); await flush();
    assert(stored.days['2026-12-22'].done===true, 'reapplying identical plan reset completion');
    document.querySelector('#result').textContent='PASS synthetic daily journey';
  } catch(error) { document.querySelector('#result').textContent='FAIL '+error.message; }
  </script>`.replace('__SLEEP__', parsed.stdout.trim()));
  const browser = spawnSync(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new','--disable-gpu','--no-first-run','--allow-file-access-from-files',...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),`--user-data-dir=${join(dir, 'profile')}`,'--virtual-time-budget=3000','--dump-dom',pathToFileURL(join(dir,'check.html')).href], {encoding:'utf8', timeout: 20000});
  assert.equal(browser.status, 0, browser.stderr.slice(-500));
  assert.equal(browser.stdout.match(/<pre id="result">([^<]*)<\/pre>/)?.[1], 'PASS synthetic daily journey');
  console.log('PASS synthetic daily journey');
} finally { await rm(dir, {recursive:true, force:true}); }
