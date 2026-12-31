import {formatDay, formatRange} from '../ui.js';
import {icon} from '../icons.js';
import {dayIndex, isoDay, selectSignals, SIGNALS, spread, weekdayProfile} from './signals.js';
import {choosePattern, findPatterns, inspectPattern, jointPattern, MIN_PAIRS, QUESTIONS} from './matches.js';
import {headline, checkText, readingText, differenceText, comparison, jointText, pairedBars} from './pattern-display.js';

function el(tag, cls, value) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (value != null) node.textContent = value;
  return node;
}
function button(label, action, cls='') {
  const node = el('button',cls,label);
  node.type = 'button';
  node.addEventListener('click',action);
  return node;
}
function options(select, items, value) {
  select.replaceChildren(...items.map(([id,name])=>new Option(name,id,false,id===value)));
}
function note(value) { return el('p','ins-note',value); }
function time(minutes) { return [Math.floor(minutes/60),minutes%60].map(x=>String(x).padStart(2,'0')).join(':'); }

function jointReadings(result, joint) {
  const details = el('details','pf-explain match-joint');
  const title = el('summary',null,`Compare with ${SIGNALS[joint.key].label} on the same dates`);
  const body = el('div','match-joint-body');
  const explanation = el('div');
  explanation.append(el('p',null,jointText(result,joint)),
    note(`Both readings were present on both sides of ${joint.n} of the ${result.n} pairs. ${SIGNALS[joint.key].label} comes from ${joint.source}.`));
  const table = el('table'), header = el('tr');
  const names = {higher:'Higher',tied:'Same',lower:'Lower'};
  table.append(el('caption',null,`Rows show ${SIGNALS[result.outcome].label}. Columns show ${SIGNALS[joint.key].label}.`));
  header.append(el('td'));
  for (const {second} of joint.cells[0]) {
    const cell = el('th',null,names[second]); cell.scope='col'; header.append(cell);
  }
  table.append(header);
  for (const line of joint.cells) {
    const row = el('tr'), label = el('th',null,names[line[0].first]);
    label.scope='row'; row.append(label);
    for (const {n} of line) {
      const cell = el('td',null,n);
      cell.style.setProperty('--share',Math.round(30*n/joint.common.n)+'%');
      row.append(cell);
    }
    table.append(row);
  }
  body.append(explanation,table);
  details.append(title,body);
  return details;
}

// A real result is still possible when no comparison has eight matching dates.
function weekdays(now) {
  const element = el('details','pf-disclosure weekday-view');
  const summary = el('summary',null,'Your week by day');
  const field = el('label','pf-field'), input = el('select');
  field.append(el('span','pf-field__label','Reading by weekday'),input);
  const body = el('div','weekday-body');
  const latest = el('div','weekday-latest');
  element.append(summary,latest,field,body);
  let series;
  function draw() {
    const profile = weekdayProfile(series,input.value);
    body.replaceChildren();
    if (!profile) return;
    const {key,days,source,last,n} = profile;
    const fmt = value=>readingText(key,value);
    const intro = el('p','weekday-summary',`${profile.label} · Latest reading of ${fmt(last.value)} on ${formatDay(last.date,{now})}. `+
      (profile.median===null ? '' : `The median was ${fmt(profile.median)} across ${n} recorded days.`));
    latest.replaceChildren(intro,note(`${source} from ${formatRange(profile.first,last.date,{now})}.`));
    const graph = el('div','weekday-chart');
    const max = Math.max(...days.map(day=>day.high ?? 0),1);
    for (const [i,stats] of days.entries()) {
      const label = new Date(2026,0,5+i).toLocaleDateString(undefined,{weekday:'short'});
      const column = el('div','weekday-column');
      column.append(el('strong',null,label));
      const track = el('div','weekday-track');
      if (stats.median!==null) {
        const fill = el('i');
        fill.style.setProperty('--ratio',100*stats.median/max+'%');
        track.append(fill);
        column.append(track,el('span',null,fmt(stats.median)));
      } else {
        track.classList.add('weekday-missing');
        column.append(track,el('span',null,stats.n?'Too few':'No data'));
      }
      column.append(el('small',null,`${stats.n} ${stats.n===1?'day':'days'}`));
      graph.append(column);
    }
    const supported = days.filter(day=>day.median!==null);
    if (supported.length) body.append(graph);
    else {
      const counts = days.flatMap((day,i)=>day.n ? [new Date(2026,0,5+i).toLocaleDateString(undefined,{weekday:'short'})+' '+day.n] : []);
      body.append(note(`Recorded days by weekday. ${counts.join(', ')}. Each weekday needs three readings to show a median.`));
    }
    if (supported.length) {
      const details = el('details','pf-explain');
      details.append(el('summary',null,'See the middle half of each weekday'));
      const list = el('div','pf-explain__body');
      for (const [i,day] of days.entries()) if (day.median!==null) {
        const name = new Date(2026,0,5+i).toLocaleDateString(undefined,{weekday:'long'});
        list.append(el('p',null,`${name} readings ranged from ${fmt(day.low)} to ${fmt(day.high)} in the middle half.`));
      }
      details.append(list); body.append(details);
    }
  }
  input.addEventListener('change',draw);
  return {element, update(next,open) {
    series=next;
    const choices = [...(series?.rows.values()||[])].map(row=>[row.key,row.label]);
    if (series && weekdayProfile(series,'sets')) choices.push(['sets','Strong sets']);
    const key = input.value;
    options(input,choices,key);
    element.hidden = !choices.length;
    if (element.hidden) {latest.replaceChildren();body.replaceChildren();return;}
    element.open=open;
    field.hidden=choices.length<2;
    draw();
  },reset() {input.replaceChildren();}};
}

// A common, symmetric zero axis keeps the preceding day as prominent as the following one.
function offsets(result) {
  const figure = el('figure','match-offsets');
  const labels = ['Day before','Same day','Next day','2 days later'];
  const values = [result.before,result.day,result.after,result.later];
  const limit = Math.max(...values.flatMap(v=>[Math.abs(v.high),Math.abs(v.low)])) || 1;
  const y = value => 50 - value * 43/limit;
  const chart = el('div','match-profile');
  const fmt = value => differenceText(result.outcome,value);
  for (const [i,s] of values.entries()) {
    const column = el('div','match-column');
    const scale = el('div','match-scale');
    scale.setAttribute('aria-hidden','true');
    if (s.median !== null) {
      const band = el('i','match-band');
      band.style.top = y(s.high)+'%';
      band.style.height = y(s.low)-y(s.high)+'%';
      const mid = el('i','match-diamond');
      mid.style.top = y(s.median)+'%';
      scale.append(band,mid);
      column.append(el('span','pf-visually-hidden',`Middle half from ${fmt(s.low)} to ${fmt(s.high)}. `));
      column.title = `${labels[i]} · middle half from ${fmt(s.low)} to ${fmt(s.high)}`;
    } else scale.classList.add('match-missing');
    column.append(el('span','match-label',labels[i]),scale,el('strong',null,fmt(s.median)),el('span','match-n',`${s.n} ${s.n===1?'pair':'pairs'}`));
    if (i===2) column.classList.add('match-target');
    chart.append(column);
  }
  const legend = el('figcaption');
  for (const [key,label] of [['median','Median gap'],['middle','Middle half'],['zero','No difference']]) {
    const item = el('span','match-symbol');
    item.append(el('i','match-'+key),document.createTextNode(label));
    legend.append(item);
  }
  figure.append(chart,legend);
  return figure;
}

function pairInspector(result, series, now) {
  const {pairs,outcome,factor} = result;
  const section = el('div','pair-inspector');
  const heading = el('div','pair-heading');
  const info = el('div','pair-position');
  let selected = pairs.length-1;
  const prev = button('',()=>choose(selected-1),'pf-btn pf-btn--sm pf-btn--quiet pf-btn--icon');
  const next = button('',()=>choose(selected+1),'pf-btn pf-btn--sm pf-btn--quiet pf-btn--icon');
  for (const [node,label] of [[prev,'Earlier pair'],[next,'Later pair']]) {
    node.append(icon('chevron'));
    node.setAttribute('aria-label',label);
    node.title = label;
  }
  const count = el('strong');
  info.append(prev,count,next);
  heading.append(el('h3',null,'Inside the comparison'),info);
  const strip = el('div','pair-strip');
  strip.tabIndex=0;
  for (const [name,value] of Object.entries({role:'slider','aria-label':'Inspect matched pairs','aria-valuemin':1,'aria-valuemax':pairs.length})) {
    strip.setAttribute(name,value);
  }
  const values = pairs.map(pair=>pair.firstValue-pair.secondValue);
  strip.append(pairedBars(values));
  const dates = el('div','pair-dates');
  const selectedGap = el('strong','pair-delta');
  const groups = [QUESTIONS[factor].first,QUESTIONS[factor].second].map(label=>{
    const row = el('div','pair-side'), anchor = el('span'), reading = el('span'), value = el('strong');
    row.append(el('strong','pair-tag',label),anchor,reading,value);
    dates.append(row);
    return {anchor,reading,value};
  });
  dates.append(selectedGap);

  const day = date=>formatDay(date,{now});
  function describe(date) {
    const session = series.training.get(date);
    const stats = [];
    if (factor==='sleep' || factor==='steps') stats.push(readingText(factor,series.rows.get(factor).values.get(date)));
    else if (session) {
      if (session.first !== null) stats.push(time(session.first));
      if (session.sets !== null) stats.push(`${session.sets} ${session.sets===1?'set':'sets'}`);
    }
    return [day(date), ...stats].join(', ');
  }
  function choose(index) {
    selected = Math.max(0,Math.min(index,pairs.length-1));
    const pair = pairs[selected];
    for (const [i,side] of ['first','second'].entries()) {
      const date = pair[side];
      groups[i].anchor.textContent = describe(date);
      groups[i].reading.textContent = day(isoDay(dayIndex(date)+1));
      groups[i].value.textContent = readingText(outcome,pair[side+'Value']);
    }
    selectedGap.textContent = differenceText(outcome,values[selected]);
    count.textContent = `Pair ${selected+1} of ${pairs.length}`;
    prev.setAttribute('aria-disabled',String(selected===0));
    next.setAttribute('aria-disabled',String(selected===pairs.length-1));
    strip.style.setProperty('--pair',100*(selected+.5)/pairs.length+'%');
    strip.setAttribute('aria-valuenow',String(selected+1));
    strip.setAttribute('aria-valuetext',[count.textContent,...groups.map(group=>[...group.anchor.parentElement.children].map(el=>el.textContent).join(', ')),selectedGap.textContent].join('. '));
  }
  strip.addEventListener('keydown',event=>{
    const index = {ArrowLeft:selected-1,ArrowRight:selected+1,ArrowUp:selected+1,ArrowDown:selected-1,Home:0,End:pairs.length-1}[event.key];
    if (index === undefined || event.metaKey || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    choose(index);
  });
  function selectBar(event) {
    const {left,width} = strip.getBoundingClientRect();
    choose(Math.floor((event.clientX-left)*pairs.length/width));
  }
  strip.addEventListener('pointerdown',event=>{
    if (event.button !== 0) return;
    strip.setPointerCapture(event.pointerId);
    selectBar(event);
  });
  strip.addEventListener('pointermove',event=>{if (strip.hasPointerCapture(event.pointerId)) selectBar(event);});
  const legend = el('div','pair-legend');
  legend.append(el('span',null,`${result.after.higher} higher`),el('span',null,`${result.after.lower} lower`),el('span',null,`${result.after.tied} tied`));
  const instruction = el('div','pair-hint');
  instruction.append(note('Select a bar or use the arrow keys. Earlier pairs are on the left.'),legend);
  section.append(heading,instruction,strip,dates);
  choose(selected);
  return section;
}

function explanation(result, patterns, series) {
  const {factor,outcome,after,early,late,before,withPrior,day,later} = result;
  const details = el('details','pf-explain match-explain');
  const title = el('summary',null,'How we matched these days');
  const body = el('div','pf-explain__body');
  const enough = patterns.items.filter(item=>item.pairs.length>=MIN_PAIRS).length;
  const fmt = value=>differenceText(outcome,value);
  const paragraph = text=>body.append(el('p',null,text));
  paragraph(`We checked ${patterns.items.length} ${patterns.items.length===1?'comparison':'comparisons'}. ${enough} had at least ${MIN_PAIRS} pairs. The opening question follows a fixed order. It uses the heart, breathing or sleep measure with the most eligible pairs, then steps if needed. The size of the gap never decides.`);
  paragraph(`${result.eligible} of ${result.observed} candidate days had a reading on the following date. We match the same weekday one week apart first, then two, three and four weeks apart. Earlier dates go first. A date can only be used once in each comparison.`);
  if (factor==='training') paragraph('Both dates need a recorded observation. A day without a Strong log must fall between logs within seven days on either side. It might still include training.');
  if (factor==='sets') paragraph('We count named set entries across all sessions that day. Counts can include warm-ups and repeated entries. They tell us neither how heavy a load was nor how hard it felt.');
  if (factor==='evening') paragraph('This compares the first recorded Strong start on each date using local clock time. A start time does not tell us when the session ended.');
  if (result.similarSleep) paragraph(`Both days need sleep readings on the preceding dates from ${series.rows.get('sleep').source}, within 45 minutes of each other.`);
  if (factor==='sleep' || outcome==='sleep' || result.similarSleep) paragraph('Each sleep day ends at 6 pm and includes naps. That window may begin before an evening workout ends.');
  if (outcome==='hrvSDNN') paragraph('HRV is the variation between heartbeats measured as SDNN. Sampling times can vary across days.');
  if (['restingHR','hrvSDNN','respiratoryRate'].includes(outcome)) paragraph('These are daily summaries. They do not identify a morning or an overnight reading.');
  if (after.median !== null) {
    if (result.weekly.median!==null) paragraph(`For context, your typical change over seven days was ${readingText(outcome,result.weekly.median)}. That’s the median absolute change across ${result.weekly.n} readings with an observation exactly a week earlier.`);
    paragraph(`For each pair, subtract the second reading from the first. The next-day median gap is ${fmt(after.median)}. In the earlier ${early.n} pairs it was ${fmt(early.median)}, and in the later ${late.n} it was ${fmt(late.median)}. An odd middle pair is left out of the halves.`);
    for (const [label,stats] of [['Day before',before],['Same day',day],['Next day',after],['Two days later',later]]) {
      if (stats.median!==null) paragraph(`${label} readings have ${stats.n} paired differences. The middle half spans ${fmt(stats.low)} to ${fmt(stats.high)}.`);
    }
    if (before.median !== null) paragraph(`The same ${before.n} pairs had a median gap of ${fmt(before.median)} before and ${fmt(withPrior.median)} after. We call out a prior gap when it has the same sign and is at least half as large.`);
  }
  paragraph('Each column uses the original pairs with both readings available at that offset. Different outcomes can have different pairs. Repeated observations can be related. Other workouts, routines, gaps and chance can explain a difference.');
  details.append(title,body);
  return details;
}

export function matchedView(now) {
  const root = el('div','pattern-views');
  const element = el('section','matched-view');
  const week = weekdays(now);
  root.append(element,week.element);
  root.addEventListener('keydown',event=>{
    const open=event.target.closest('details[open]');
    if (event.key==='Escape' && open && !event.defaultPrevented) {
      event.preventDefault(); open.open=false; open.querySelector('summary').focus();
    }
  });
  const heading = el('div','match-heading');
  const field = el('label','pf-field');
  const question = el('select');
  field.append(el('span','pf-field__label','Compare'),question);
  const compact = el('label','pf-field match-compact');
  const reading = el('select');
  compact.append(el('span','pf-field__label','Next day'),reading);
  const strict = el('label','match-filter'), checkbox = el('input');
  checkbox.type = 'checkbox';
  strict.append(checkbox,el('span',null,'Match prior sleep within 45 min'));
  heading.append(field,compact,strict);
  const signals = el('div','match-choices');
  signals.setAttribute('role','group');
  signals.setAttribute('aria-label','Next-day reading');
  const result = el('div','match-result');
  const announcement = el('span','pf-visually-hidden');
  announcement.setAttribute('role','status');
  const overview = el('div','match-overview');
  element.append(overview,heading,signals,result,announcement);
  let series, factor, outcome, catalog;
  function render(refresh = false) {
    if (!catalog || refresh) catalog=findPatterns(series,{similarSleep:checkbox.checked});
    const patterns = choosePattern(catalog,factor,outcome);
    const detail = inspectPattern(patterns);
    if (refresh) {
      const sparse = !patterns.lead && !factor;
      week.update(series,sparse);
      if (sparse) root.prepend(week.element);
      else root.append(week.element);
    }
    element.hidden = !detail;
    overview.replaceChildren();
    result.replaceChildren();
    signals.replaceChildren();
    if (!detail) { announcement.textContent=''; return; }
    const topics = [...new Set(patterns.items.map(item=>item.factor))];
    options(question,topics.map(id=>[id,QUESTIONS[id].label]),detail.factor);
    strict.hidden = !series.rows.has('sleep');
    const order = Object.keys(SIGNALS);
    const current = patterns.items.filter(item=>item.factor===detail.factor)
      .sort((a,b)=>order.indexOf(a.outcome)-order.indexOf(b.outcome));
    compact.hidden=current.length<2;
    options(reading,current.map(item=>[item.outcome,SIGNALS[item.outcome].label]),detail.outcome);
    for (const item of current) {
      const key = item.outcome, n = item.pairs.length;
      const delta = spread(item.pairs.map(pair=>pair.firstValue-pair.secondValue),MIN_PAIRS).median;
      const select = button(null,()=>{
        factor=detail.factor;
        outcome=key;
        render();
        signals.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
      },'match-choice');
      select.setAttribute('aria-pressed',String(key===detail.outcome));
      select.dataset.outcome=key;
      select.append(el('span',null,SIGNALS[key].label),el('strong',null,delta===null ? `${n}/${MIN_PAIRS} pairs` : differenceText(key,delta)));
      signals.append(select);
    }
    const {n,after} = detail;
    const lead = el('div','match-lead');
    const copy = el('div','match-copy');
    const header = el('h2','match-headline',headline(detail));
    const source = series.rows.get(detail.outcome).source;
    copy.append(el('p','match-contrast',comparison[detail.factor]),header);
    if (after.median !== null) {
      const weekly = detail.weekly.median === null ? '' : ` Your typical change a week apart was ${readingText(detail.outcome,detail.weekly.median)}.`;
      copy.append(el('p','match-count',`The median gap was ${differenceText(detail.outcome,after.median)} across ${n} matched weekday pairs.${weekly}`),el('p','match-check',checkText(detail)));
      copy.append(note(`${source} from ${formatRange(detail.from,detail.to,{now})}. This comparison cannot show cause.`));
      lead.append(copy,offsets(detail));
      overview.append(lead);
      const joint = jointPattern(detail,series);
      if (joint) result.append(jointReadings(detail,joint));
      result.append(pairInspector(detail,series,now));
    } else {
      copy.append(el('p','match-count',`${n} of ${MIN_PAIRS} pairs needed for ${SIGNALS[detail.outcome].label.toLowerCase()} from ${source}.`),
        note(checkbox.checked ? 'Try including days with different amounts of prior sleep.' : 'Try a longer period or another question. A missing day stays out of the comparison.'));
      result.append(copy);
    }
    result.append(explanation(detail,patterns,series));
    announcement.textContent = header.textContent+' '+copy.querySelector('.match-count').textContent;
  }
  question.addEventListener('change',()=>{factor=question.value;outcome=undefined;render();});
  reading.addEventListener('change',()=>{factor=question.value;outcome=reading.value;render();});
  checkbox.addEventListener('change',()=>{
    factor=question.value; outcome=reading.value; catalog=null; render();
  });
  return {element:root,reset() {factor=outcome=undefined; checkbox.checked=false;week.reset();},
    update(record,filters) {
      series = filters && selectSignals(record,filters);
      if (!series?.rows.has('sleep')) checkbox.checked=false;
      render(true);
      return series;
    }};
}
