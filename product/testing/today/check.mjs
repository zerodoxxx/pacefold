import {mkdtemp, cp, writeFile, rm, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'pacefold-today-'));
try {
  await cp(resolve('product/live/today'), join(dir, 'today'), {recursive: true});
  await mkdir(join(dir, 'transfer'));
  await cp(resolve('product/live/transfer/metrics.json'), join(dir, 'transfer', 'metrics.json'));
  await cp(resolve('product/live/profile'), join(dir, 'profile'), {recursive: true});
  for (const file of ['ui.js', 'icons.js']) await cp(resolve('product/live', file), join(dir, file));
  await writeFile(join(dir, 'check.html'), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./today/style.css"><div class="pf-today"></div><pre id="result">pending</pre><script type="module">
  import {mount} from './today/index.js';
  import {mount as mountProfile} from './profile/index.js';
  const host = document.querySelector('.pf-today');
  let stored = {}, fail = false, date = '2026-12-21';
  const ctx = {history:{apple:{sleep:[{date:'2026-12-18',minutes:420},{date:'2026-12-20',minutes:480}]},strong:{}},today:()=>date,get:id=>id==='today'?structuredClone(stored):{},save:async(id,value)=>{if(fail)throw Error('conflict');stored=structuredClone(value)},summary:id=>id==='nutrition'?{completeDays:0}:null,go:()=>{}};
  const click = text => [...host.querySelectorAll('button')].find(x=>x.textContent===text).click();
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const assert = (condition, message) => { if(!condition) throw Error(message) };
  try {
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
      const anchor = () => host.querySelector('.checkin-section').getBoundingClientRect().top;
      const before = anchor();
      click('Why this idea?');
      assert(host.querySelector('.plan-explanation-dialog')?.open, 'idea explanation is not in a dialog');
      assert(host.querySelector('.plan-explanation-dialog button')?.checkVisibility(), 'related view is not visible');
      assert(Math.abs(anchor() - before) < 1, 'opening idea explanation moved the check-in');
      click('Close explanation');
      click('Other ideas');
      assert(Math.abs(anchor() - before) < 1, 'opening plan editor moved the check-in');
      assert(host.querySelector('.plan-editor')?.open, 'plan editor is not open');
      click('Close editor');
      assert(Math.abs(anchor() - before) < 1, 'closing plan editor moved the check-in');
      host.querySelector('.week-day').click();
      assert(host.querySelector('.day-detail')?.open && Math.abs(anchor() - before) < 1, 'opening a day moved the check-in');
      click('Close day details');
      click('Apply plan'); await flush();
      assert(Math.abs(anchor() - before) < 1, 'saving a plan moved the check-in: ' + before + ' → ' + anchor());
      click('Mark done'); await flush();
      assert(Math.abs(anchor() - before) < 1, 'completing a plan moved the check-in');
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
    assert(host.querySelector('.briefing')?.textContent.includes('2026-12-20') && host.querySelector('.briefing')?.textContent.includes('8h 0m') && host.querySelector('.briefing')?.textContent.includes('7h 0m'), 'dated sleep and baseline missing from briefing');
    assert(!host.textContent.includes('recorded food context'), 'empty nutrition summary presented as recorded food');
    let went = '';
    ctx.go = id => { went = id; };
    click('Open profile');
    assert(went === 'profile', 'setup did not open the Profile page');
    ctx.go = () => {};
    click('Skip setup');
    assert(document.activeElement.textContent==='Other ideas', 'skip did not restore visible focus');
    assert(!stored.profile, 'skipping setup wrote profile');
    assert(!host.querySelector('[name=plan]'), 'editor competes with first idea');
    click('Other ideas');
    click('Save plan'); await flush();
    assert(!stored.days && !host.textContent.includes('Saved for today.'), 'blank plan claimed as saved');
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
    const weekButtons = [...host.querySelectorAll('.week-day')];
    assert(weekButtons.length===7 && weekButtons[0].getAttribute('aria-label').includes('no check-in'), 'blank week not described');
    weekButtons.at(-1).click();
    assert(host.querySelector('.day-detail').textContent.includes('Evening walk Yes'), 'selected day did not show recorded answer');
    click('Close day details');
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
    assert(document.querySelector('.pf-toast')?.textContent==='Profile saved', 'saving the profile showed no message');
    edit('focus',''); press('Cancel changes');
    assert(stored.profile.preferences.focus==='Routine' && field('focus').value==='Routine', 'cancel altered saved profile');
    [...document.querySelectorAll('.pf-toast button')].find(x=>x.textContent==='Undo').click();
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
    assert(host.querySelector('.week-review').textContent.includes('1 of 1 recorded plans marked done'), 'review lags completion');
    mount(host,ctx); assert(host.textContent.includes('Done for today'), 'completion missing after reload');
    assert(!host.querySelector('.daily-plan').getAnimations({subtree:true}).length, 'completion replayed on reload');
    date='2026-12-22'; click('Undo'); await flush();
    assert(host.textContent.includes('date has changed') && stored.days['2026-12-21'].done, 'rollover changed old day');
    ctx.history={apple:{sleep:[{date:'2026-12-20',minutes:480}]},strong:{}};
    ctx.get=id=>id==='today'?{profile:{training:'Swimming'}}:id==='transfer'?{days:[{date:'2026-12-21',steps:0,proteinG:0,walkingRunningKm:1.5}]}:{};
    ctx.summary=id=>id==='nutrition'?{todayProteinG:0,completeDays:0}:null;
    mount(host,ctx);
    assert(host.querySelector('.briefing').textContent.includes('2026-12-21') && host.querySelector('.briefing').textContent.includes('steps 0') && host.querySelector('.briefing').textContent.includes('separate'), 'dated iPhone zero missing from briefing');
    assert(host.querySelector('.briefing').textContent.includes('protein 0 g') && host.querySelector('.briefing').textContent.includes('walking and running distance 1.5 km'), 'new grouped readings absent');
    assert(host.textContent.includes('Training preference: Swimming'), 'saved preference missing from action');
    click('Why this idea?');
    assert(host.textContent.includes('Nutrition records 0 g protein for 2026-12-22'), 'recorded zero protein omitted');
    click('Close explanation');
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
  </script>`);
  const browser = spawnSync(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new','--disable-gpu','--no-first-run','--allow-file-access-from-files',...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),`--user-data-dir=${join(dir, 'profile')}`,'--virtual-time-budget=3000','--dump-dom',pathToFileURL(join(dir,'check.html')).href], {encoding:'utf8', timeout: 20000});
  assert.equal(browser.status, 0, browser.stderr.slice(-500));
  assert.match(browser.stdout, /<pre id="result">PASS synthetic daily journey<\/pre>/, browser.stdout.slice(-1200));
  console.log('PASS synthetic daily journey');
} finally { await rm(dir, {recursive:true, force:true}); }
