import {formatDay, formatRange} from '../ui.js';
import {prepareContext, shift} from '../insights/analysis.js';
import {discover} from '../insights/discovery.js';
import {briefHistory, findings, renderFindings} from '../insights/brief.js';
import {icon} from '../icons.js';
import {signalRecord, selectSignals, dayIndex, isoDay, dayReading, spread, workoutDates, workoutWindow,
  calendarWindows, calendarRows, WINDOW as COUNT} from '../insights/signals.js';
import {findPatterns, inspectPattern, jointPattern} from '../insights/matches.js';
import {headline, comparison, checkText, differenceText, readingText, jointText, pairedBars} from '../insights/pattern-display.js';

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg',tag);
  for (const [key,value] of Object.entries(attributes)) node.setAttribute(key,value);
  return node;
}
function button(label, key, click) {
  const node = el('button','pf-btn pf-btn--quiet pf-btn--sm',label);
  node.type = 'button';
  node.dataset.focus = key;
  node.addEventListener('click',click);
  return node;
}
function arrow(label, key, click) {
  const node = button('',key,click);
  node.classList.add('pf-btn--icon');
  node.title = label;
  node.setAttribute('aria-label',label);
  node.append(icon('chevron'));
  return node;
}

function story(ctx, record, recent, now, history, result) {
  const section = el('section','day-story');
  const label = el('div','story-source');
  const title = el('h2','story-title');
  const text = el('p','story-detail');
  const footer = el('div','story-footer');
  const range = (a,b) => formatRange(a,b,{now});
  let destination, action, dates, chart;
  if (result?.after.median != null) {
    const {after, factor, n, from, to} = result;
    const joint = jointPattern(result,history);
    label.append(icon('insights'),el('span',null,comparison[factor]));
    title.textContent = headline(result);
    const sources = new Set([history.rows.get(result.outcome).source]);
    chart = el('figure','story-chart');
    const caption = el('figcaption');
    caption.append(el('span',null,`${after.higher} higher`),el('span',null,`${after.lower} lower`),el('span',null,`${after.tied} tied`));
    const plot = el('div');
    plot.append(pairedBars(result.pairs.map(p=>p.firstValue-p.secondValue)));
    chart.append(plot,caption);
    chart.title='One bar per matched weekday pair, earliest first. Bars above the line are higher on the following day.';
    if (result.alreadyPresent || result.reversed) text.textContent = checkText(result);
    else if (after.median === 0) text.textContent = `The median gap across ${n} matched weekday pairs was zero. Individual days can still differ.`;
    else {
      const count = `That’s the median across ${n} matched weekday pairs.`;
      if (joint && !joint.sharedLead) {
        sources.add(joint.source);
        text.textContent = `${count} ${jointText(result,joint)}`;
      } else text.textContent = `${count} ${checkText(result)}`;
    }
    dates = `${[...sources].join(' and ')}, ${range(from,to)}`;
    destination = 'insights';
    action = 'Inspect the pairs';
  } else {
    // Even with no comparable weekdays, a dated reading can still have a personal reference.
    const rows = [...(recent?.rows.values() || [])];
    const typical = rows.map(row => ({row,reading:dayReading(row,row.last)}))
      .filter(({reading}) => reading.median !== null)
      .sort((a,b) => b.row.last.localeCompare(a.row.last) || b.reading.n-a.reading.n)[0];
    if (typical) {
      const {row,reading} = typical;
      const value = readingText(row.key,reading.value);
      label.append(icon('trends'),el('span',null,`${row.label} from ${row.source}`));
      title.textContent = `${value} on ${formatDay(row.last,{now})}, compared with your usual ${readingText(row.key,reading.median)}.`;
      text.textContent = `The middle half of your ${reading.n} readings in the prior 28 days ranged from ${readingText(row.key,reading.low)} to ${readingText(row.key,reading.high)}.`;
      dates = range(isoDay(dayIndex(row.last)-28),row.last);
      action = 'See weekday patterns';
      destination = 'insights';
    } else if (record.training.size >= 4) {
      const logged = [...record.training.keys()], gaps = logged.slice(1).map((day,i)=>dayIndex(day)-dayIndex(logged[i]));
      label.append(icon('training'),el('span',null,'Strong history'));
      const median = spread(gaps,3).median;
      title.textContent = `Your workout logs were typically ${median} ${median===1?'day':'days'} apart.`;
      text.textContent = `That’s the median gap across ${logged.length} days with a Strong log. A day without a log can still include a workout.`;
      dates = range(logged[0],logged.at(-1));
      action = 'Explore training';
      destination = 'training';
    } else return null;
  }
  const link = button(action,'inspect-story',()=>ctx.go(destination));
  link.append(icon('chevron'));
  footer.append(el('span',null,dates),link);
  section.append(label,title,text);
  if (chart) section.append(chart);
  section.append(footer);
  return section;
}

const WIDTH = 560, HEIGHT = 56;
const x = i => (i+.5)*WIDTH/COUNT;
const percent = i => (i+.5)*100/COUNT + '%';
const windowDates = end => Array.from({length:COUNT},(_,i)=>isoDay(end-COUNT+1+i));

// Each column has its own past-only reference. A gap breaks the line, including at both ends.
function trace(readings) {
  const plot = el('div','rhythm-plot');
  plot.setAttribute('aria-hidden','true');
  const chart = svg('svg',{viewBox:`0 0 ${WIDTH} ${HEIGHT}`,preserveAspectRatio:'none',focusable:false});
  const values = readings.flatMap(r=>[r.value,r.low,r.high]).filter(Number.isFinite);
  const min = Math.min(...values), max = Math.max(...values);
  const y = value => max === min ? HEIGHT/2 : 6 + (max-value)/(max-min)*(HEIGHT-12);
  let line = '', gaps = '', band = '', baseline = '';
  const points = [];
  for (const [i,item] of readings.entries()) {
    const prev = readings[i-1];
    if (item.low !== null) {
      const left = x(i)-WIDTH/COUNT/2;
      band += `M${left},${y(item.high)}h${WIDTH/COUNT}V${y(item.low)}H${left}Z`;
      baseline += `${prev?.median != null ? 'L' : 'M'}${x(i)},${y(item.median)}`;
    }
    if (item.value === null) {
      gaps += `M${x(i)-3},${HEIGHT/2}h6`;
    } else {
      line += `${prev?.value != null ? 'L' : 'M'}${x(i)},${y(item.value)}`;
      points.push(svg('circle',{cx:x(i),cy:y(item.value),r:2.35}));
    }
  }
  for (const [d,cls] of [[band,'rhythm-band'],[baseline,'rhythm-median'],[gaps,'rhythm-gaps'],[line,'rhythm-line']]) {
    if (d) chart.append(svg('path',{d,class:cls}));
  }
  chart.append(...points);
  const marker = el('i','rhythm-marker');
  plot.append(chart,marker);
  return {plot, mark(i) {
    const {value} = readings[i];
    marker.hidden = value === null;
    if (value !== null) marker.style.top = 100*y(value)/HEIGHT+'%';
  }};
}

function signalRow(row,dates) {
  const readings = dates.map(date=>dayReading(row,date));
  const element = el('div','rhythm-row');
  element.dataset.signal = row.key;
  const name = el('div','rhythm-name');
  name.append(el('strong',null,row.label),el('span',null,row.source));
  const value = el('strong','rhythm-value');
  const change = el('div','rhythm-change');
  const delta = el('strong'), coverage = el('span');
  change.append(delta,coverage);
  const {plot,mark} = trace(readings);
  element.append(name,value,plot,change);
  const detail = el('div','rhythm-baseline');
  const details = el('span');
  detail.append(el('strong',null,row.label),details);
  return {element,detail,display(index) {
    const r = readings[index];
    value.textContent = readingText(row.key,r.value,true);
    delta.textContent = r.difference === null ? r.value === null ? 'No reading' : 'Building range' :
      r.difference === 0 ? 'At median' : differenceText(row.key,r.difference);
    coverage.textContent = `${r.n} of 28 days`;
    const description = r.median === null ? 'Seven prior readings needed' :
      `Median ${readingText(row.key,r.median)}. Middle half from ${readingText(row.key,r.low)} to ${readingText(row.key,r.high)}`;
    const counts = r.position ? ` Of ${r.n} earlier readings, ${r.position.below} were lower, ${r.position.same} the same and ${r.position.above} higher.` : '';
    details.textContent = description + '.' + counts;
    change.title = description;
    mark(index);
    return `${row.label} ${value.textContent}, ${delta.textContent}, ${coverage.textContent}. ${description}.`;
  }};
}

function replayDays(window,now,expanded) {
  const {workout,dates,rows,from,to} = window;
  const view = el('div','workout-replay');
  const description = el('div','workout-description');
  const start = workout.first === null ? '' :
    ` First start at ${new Date(2026,0,1,0,workout.first).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}.`;
  const volume = workout.sets === null ? '' : ` with ${readingText('sets',workout.sets)}`;
  description.append(el('strong',null,`${workout.sessions} Strong ${workout.sessions===1?'session':'sessions'}${volume}.${start}`));
  if (workout.sets!==null) {
    const movements = ['Push','Pull','Legs','Other'].filter(key=>workout.groups[key]);
    description.append(el('span',null,'Estimated groups by set count. '+movements.map(key=>key+' '+workout.groups[key]).join(', ')+'.'));
  }
  view.append(description);
  const table = el('table','workout-table');
  const header = el('tr'), head = el('thead'), body = el('tbody');
  const topLeft = el('th',null,'Reading');
  topLeft.scope='col';
  header.append(topLeft);
  for (const [i,label] of ['Day before','Workout','Next day','2 days later'].entries()) {
    const day=dates[i], cell=el('th');
    cell.scope='col';
    cell.append(el('strong',null,label),el('span',null,formatDay(day.date,{now})));
    if (day.workout && i!==1) cell.append(el('small',null,'Also logged'));
    if (!day.complete) cell.append(el('small',null,'Pending'));
    header.append(cell);
  }
  const base = el('th',null,'Prior median'); base.scope='col';
  header.append(base);
  head.append(header);
  for (const row of expanded ? rows : rows.slice(0,4)) {
    const tr = el('tr'), name = el('th');
    name.scope='row';
    name.append(el('strong',null,row.label),el('span',null,row.source));
    tr.append(name);
    for (const [i,value] of row.values.entries()) {
      const cell = el('td');
      cell.append(el('strong',null,dates[i].complete ? readingText(row.key,value,true) : 'Pending'));
      if (row.median!==null && value!==null) cell.append(el('span',null,differenceText(row.key,value-row.median)));
      tr.append(cell);
    }
    const baseline = el('td');
    baseline.append(el('strong',null,readingText(row.key,row.median,true)),el('span',null,`${row.n} of 28 days`));
    tr.append(baseline);
    body.append(tr);
  }
  table.append(head,body);
  view.append(table,el('p','workout-caption',`Changes use the same earlier median from ${formatRange(from,to,{now})}. A median needs seven recorded days. A workout log alone can’t explain a change.`));
  return view;
}

function calendar(record,now,state) {
  const windows = calendarWindows(record);
  state.sources ??= new Map();
  // Follow new days only if the person was already looking at the latest reading.
  if (state.selectedDate && (state.page>0 || state.index!==COUNT-1)) {
    const selected = dayIndex(state.selectedDate);
    const page = windows.findIndex(end=>dayIndex(end)>=selected && dayIndex(end)-selected<COUNT);
    if (page>=0) {
      state.page=page;
      state.index=COUNT-1-(dayIndex(windows[page])-selected);
    }
  }
  const section = el('section','rhythm');
  section.setAttribute('aria-label','Your readings together');
  const header = el('div','rhythm-head');
  const heading = el('div'), period = el('p','rhythm-period');
  const jump = el('select','rhythm-jump');
  jump.dataset.focus='reading-period';
  jump.addEventListener('change',()=>{
    if (state.replay) state.replay=jump.value;
    else state.page=windows.indexOf(jump.value);
    draw();
  });
  heading.append(el('h2',null,'Your readings together'),period,jump);
  const controls = el('div','rhythm-controls');
  const logs = workoutDates(record);
  function dateChoices(replay) {
    const dates = replay ? logs : windows;
    const label = date => replay ? formatDay(date,{now}) : formatRange(isoDay(dayIndex(date)-COUNT+1),date,{now});
    const value = replay ? state.replay : windows[state.page];
    jump.hidden=dates.length<=1;
    period.hidden=!jump.hidden;
    if (jump.hidden) {period.textContent=label(value);return;}
    if (jump.dataset.mode!==String(replay)) {
      jump.dataset.mode=String(replay);
      jump.setAttribute('aria-label',replay?'Workout date':'Reading period');
      const all = document.createDocumentFragment();
      for (const date of replay ? [...logs].reverse() : dates) all.append(new Option(label(date),date));
      jump.replaceChildren(all);
    }
    jump.value=value;
  }
  const modes = el('div','pf-segmented rhythm-modes');
  modes.setAttribute('role','group');
  modes.setAttribute('aria-label','Reading view');
  const month = button('28 days','calendar-days',()=>{state.replay=null; draw();});
  const workouts = button('Workouts','calendar-workouts',()=>{
    state.replay=logs.includes(state.selectedDate) ? state.selectedDate : logs.at(-1);
    draw();
  });
  month.className=workouts.className='';
  modes.append(month,workouts);
  modes.hidden=!logs.length;
  if (!logs.includes(state.replay)) state.replay=null;
  const previous = arrow('Earlier 28 days','earlier-window',()=>move(1));
  const next = arrow('Later 28 days','later-window',()=>move(-1));
  const latest = button('Latest','latest-window',()=>{
    if (state.replay) state.replay=logs.at(-1);
    else {state.page=0; state.index=COUNT-1;}
    draw();
  });
  const paging=el('div','rhythm-paging');
  paging.append(previous,next,latest);
  controls.append(modes,paging);
  header.append(heading,controls);
  const body = el('div','rhythm-body');
  const footer = el('div','rhythm-foot');
  const more = button('','more-readings',()=>{state.more=!state.more; draw();});
  const sources = el('details','pf-explain rhythm-sources');
  const sourceFields=el('div','rhythm-fields');
  sources.append(el('summary',null,'Choose sources'),sourceFields);
  function sourceOptions(rows,end) {
    const optional = rows.filter(row=>row.choices.length>1);
    sources.hidden=!optional.length;
    const focus = sourceFields.contains(document.activeElement) && document.activeElement.dataset.focus;
    sourceFields.replaceChildren();
    for (const row of optional) {
      const field=el('label','pf-field'), choice=el('select');
      choice.dataset.focus='source-'+row.key;
      for (const item of row.choices) choice.append(new Option(`${item.source} (${item.n} of 28 days)`,item.source));
      choice.value=row.source;
      choice.addEventListener('change',()=>{
        state.sources.set(end,{...state.sources.get(end),[row.key]:choice.value});
        draw();
      });
      field.append(el('span','pf-field__label',row.label+' source'),choice);
      sourceFields.append(field);
      if (choice.dataset.focus===focus) choice.focus({preventScroll:true});
    }
  }
  const method = el('details','pf-explain rhythm-method');
  const summary = el('summary',null,'Your ranges and how to read them');
  const explanation = el('div','pf-explain__body');
  const reference = el('div','rhythm-reference'), referenceLabel = el('h3');
  explanation.append(referenceLabel, reference, el('p',null,'Select a date on the lines or use the arrow keys. Each line has its own scale. A gap means no reading. A mark on the training row means a Strong session was logged.'),
    el('p',null,'For every day, the shade covers the middle half of readings in the preceding 28 days. The dashed line is their median. Both need seven recorded days. The selected day stays out of its own range.'),
    el('p',null,'Each row uses one named source. Sleep includes naps in a window ending at 6 pm. HRV uses SDNN, a measure of variation between heartbeats. Daily values can reflect different times of day.'));
  method.append(summary,explanation);
  footer.addEventListener('keydown',event=>{
    const open=event.target.closest('details[open]');
    if (event.key==='Escape' && open) {event.preventDefault();open.open=false;open.querySelector('summary').focus();}
  });
  footer.append(method,sources,more);
  section.append(header,body,footer);
  function move(delta) {
    if (state.replay) {
      const date = logs[logs.indexOf(state.replay)-delta];
      if (date) {state.replay=date; draw();}
      return;
    }
    if (state.page+delta<0 || state.page+delta>=windows.length) return;
    state.page+=delta; draw();
  }
  function expandable(count) {
    more.hidden=count<=4;
    more.textContent=state.more ? 'Show fewer readings' : `Show ${Math.max(0,count-4)} more`;
    more.setAttribute('aria-expanded',String(state.more));
  }
  function draw() {
    const replay = Boolean(state.replay);
    month.setAttribute('aria-pressed',String(!replay));
    workouts.setAttribute('aria-pressed',String(replay));
    previous.title = replay ? 'Earlier workout' : 'Earlier 28 days';
    next.title = replay ? 'Later workout' : 'Later 28 days';
    previous.setAttribute('aria-label',previous.title);
    next.setAttribute('aria-label',next.title);
    method.hidden = replay;
    state.page = Math.max(0,Math.min(state.page,windows.length-1));
    dateChoices(replay);
    if (replay) {
      const window = workoutWindow(record,state.replay);
      heading.firstChild.textContent='Around your workout';
      sources.hidden=true;
      previous.setAttribute('aria-disabled',String(state.replay===logs[0]));
      next.setAttribute('aria-disabled',String(state.replay===logs.at(-1)));
      paging.hidden=logs.length===1;
      expandable(window.rows.length);
      body.replaceChildren(replayDays(window,now,state.more));
      footer.hidden=more.hidden;
      return;
    }
    heading.firstChild.textContent='Your readings together';
    footer.hidden=false;
    const end = windows[state.page];
    const dates = windowDates(dayIndex(end));
    previous.setAttribute('aria-disabled',String(state.page===windows.length-1));
    next.setAttribute('aria-disabled',String(state.page===0));
    paging.hidden = windows.length===1;
    const available = calendarRows(record,end,state.sources.get(end));
    sourceOptions(available,end);
    const visible = state.more ? available : available.slice(0,4);
    expandable(available.length);
    const rows = visible.map(row=>signalRow(row,dates));
    reference.replaceChildren(...rows.map(row=>row.detail));
    const axis = el('div','rhythm-axis');
    const picked = el('strong','rhythm-date'), ticks = el('div','rhythm-ticks');
    for (const i of [0,7,14,21,27]) {
      const label = el('span',null,new Date(dates[i]+'T12:00:00').toLocaleDateString(undefined,{month:'short',day:'numeric'}));
      label.style.left=percent(i);
      ticks.append(label);
    }
    axis.append(picked,ticks,el('span','rhythm-key','vs. prior 28 days'));
    const training = el('div','rhythm-row rhythm-training');
    const logged = el('div','rhythm-plot');
    const trainingText = el('span','rhythm-workout');
    const trainingName = el('div','rhythm-name');
    trainingName.append(icon('training'),el('strong',null,'Strong'));
    const logCount = dates.filter(date=>record.training.has(date)).length;
    for (const [i,date] of dates.entries()) if (record.training.has(date)) {
      const dot = el('i','rhythm-log'); dot.style.left=percent(i); logged.append(dot);
    }
    training.append(trainingName,trainingText,logged,el('span','rhythm-count',`${logCount} logged ${logCount===1?'day':'days'}`));
    const graph = el('div','rhythm-graph');
    graph.append(axis);
    if (logCount) graph.append(training);
    graph.append(...rows.map(row=>row.element));
    const cursor = el('div','rhythm-cursor');
    cursor.setAttribute('role','slider');
    cursor.setAttribute('aria-label','Inspect a day across readings');
    cursor.setAttribute('aria-valuemin','1');
    cursor.setAttribute('aria-valuemax',String(COUNT));
    cursor.dataset.focus='readings-cursor';
    cursor.tabIndex=0;
    graph.append(cursor);
    body.replaceChildren(graph);
    let displayed;
    const display = i => {
      if (i===displayed) return;
      displayed=i;
      graph.style.setProperty('--at',percent(i));
      const text = formatDay(dates[i],{now});
      picked.textContent=text;
      referenceLabel.textContent='The 28 days before '+text;
      const day = record.training.get(dates[i]);
      trainingText.textContent = day ? day.sets===null ? 'Logged' : `${day.sets} ${day.sets===1?'set':'sets'}` : 'No log';
      cursor.setAttribute('aria-valuenow',String(i+1));
      cursor.setAttribute('aria-valuetext',[text,logCount ? 'Strong '+trainingText.textContent : '',...rows.map(row=>row.display(i))].join(' '));
    };
    const choose = i => {
      state.index = Math.min(COUNT-1,Math.max(0,i));
      state.selectedDate=dates[state.index]; display(state.index);
    };
    function point(event) {
      const {left,width} = ticks.getBoundingClientRect();
      return Math.max(0,Math.min(COUNT-1,Math.floor((event.clientX-left)*COUNT/width)));
    }
    cursor.addEventListener('keydown',event=>{
      const index = state.index;
      const target = {Home:0,End:COUNT-1,ArrowLeft:index-1,ArrowRight:index+1,ArrowDown:index-1,ArrowUp:index+1,PageUp:index+7,PageDown:index-7}[event.key];
      if (target===undefined || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault(); choose(target);
    });
    cursor.addEventListener('pointerdown',event=>{
      if (event.button!==0) return;
      cursor.setPointerCapture(event.pointerId);
      choose(point(event));
    });
    cursor.addEventListener('pointermove',event=>{
      if (cursor.hasPointerCapture(event.pointerId)) choose(point(event));
      else if (event.pointerType==='mouse') display(point(event));
    });
    cursor.addEventListener('pointerleave',()=>display(state.index));
    choose(state.index);
  }
  draw();
  return section;
}

export function personalView(ctx, state) {
  const now = new Date(ctx.today()+'T12:00:00');
  const data = prepareContext(ctx);
  const record = signalRecord(ctx,data);
  const {from,to,protein} = briefHistory(ctx,data,record);
  const filters = {from,to,source:data.sources[0],sleepSource:data.sleepSources[0]};
  const summary = from ? renderFindings(findings(selectSignals(record,filters),protein,
    discover(data,filters,shift),filters,2),now) : null;
  const recent = selectSignals(record,{latest:true});
  const history = selectSignals(record);
  const result = inspectPattern(findPatterns(history));
  const matchedTraining = result?.after.median != null && ['training','sets','evening'].includes(result.factor)
    ? {date:[...record.training.keys()].at(-1), pairs:result.n} : null;
  return {summary,story:story(ctx,record,recent,now,history,result),matchedTraining,
    calendar:record.lastReading ? calendar(record,now,state) : null};
}
