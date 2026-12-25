import { estimate, proteinReference, shift } from './model.js';
import { toast, openPanel, closePanel, formatDay } from '../ui.js';

const rounded = value => Math.round(value * 100) / 100;
const within = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
let session = null;
// The mounted instance, so an Undo offered before a re-render still reaches the page.
let live = null;
let lastId = 0;

// The estimate already resolves conflicting weights and counts each date once.
export function recordedSummary(state, appleMass, today) {
  const report = estimate(state, appleMass, today);
  const days = report.completeDays;
  const average = key => days ? rounded(report.weeks.reduce((sum, week) =>
    sum + (week[key] ?? 0) * week.completeDays, 0) / days) : null;
  return {
    completeDays: days,
    meanKcal: average('meanKcal'),
    meanProteinG: average('meanProteinG'),
    weightDays: report.weeks.reduce((sum, week) => sum + week.weightDays, 0),
    kgPerWeek: report.trend ? rounded(report.trend.kgPerWeek) : null,
    maintenanceKcal: report.maintenanceKcal
  };
}

export function recentWeight(state, appleMass, phone, today) {
  const reference = proteinReference(state, appleMass, today);
  const candidates = Array.isArray(phone?.days) ? phone.days : [];
  const latest = candidates.filter(day => typeof day?.date === 'string' &&
    day.date >= shift(today, -6) && day.date <= today && within(day.weightKg, 35, 300))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (latest && (!reference || latest.date > reference.date)) return {date: latest.date, kg: latest.weightKg, source: 'Phone'};
  return reference ? {date: reference.date, kg: reference.kg, source: reference.source} : null;
}

const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
function button(label, action, variant = 'quiet') {
  const node = el('button', label, `pf-btn pf-btn--${variant}`);
  node.type = 'button';
  if (action) node.addEventListener('click', action);
  return node;
}
function field(parent, label, node, error) {
  const wrap = el('div', undefined, 'pf-field');
  const caption = el('label', label), note = el('span', error, 'pf-field__error');
  node.id = caption.htmlFor = `ns-${++lastId}`;
  note.id = `${node.id}-error`;
  wrap.append(caption, node, note); parent.append(wrap);
  return node;
}
function inputField(parent, label, name, options, error) {
  const node = el('input');
  Object.assign(node, {type:'number', name, required:true, step:'any', ...options});
  return field(parent, label, node, error);
}
function selectField(parent, label, name, values) {
  const node = el('select'); node.name = name; node.required = true;
  for (const [value, title] of [['', 'Choose one'], ...values]) {
    const option = el('option', title); option.value = value; node.append(option);
  }
  return field(parent, label, node, 'Choose one.');
}

export function mountSuggestions(host, {ctx, state, onUse, launchHost}) {
  let active = true, pending = null, reviewed = null, result = null, forget = false, using = false;
  let open = session?.open === true;
  const today = ctx.today(), apple = ctx.history?.apple?.mass;
  const phone = ctx.get?.('transfer') || {};
  const weight = recentWeight(state, apple, phone, today);
  const recorded = recordedSummary(state, apple, today);
  const storedTarget = Number(ctx.get?.('today')?.profile?.targetWeight);
  const draft = session?.values || {};
  const root = el('section', undefined, 'nutrition-suggestions');
  const panel = el('div', undefined, 'pf-panel suggestion-panel');
  panel.hidden = true;
  panel.id = `ns-${++lastId}`;
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', 'Personal goal suggestions');
  const launch = button('Suggest goals', () => {
    if (open) { closePanel(panel); return; }
    open = true; forget = false; session = {open, values: values(), autoWeight};
    openPanel(launch, panel);
  });
  launch.dataset.suggestEntry = '';
  launch.setAttribute('aria-controls', panel.id);
  launch.setAttribute('aria-expanded', 'false');
  // Cancel, Escape and the launch button all end here. Nothing is sent, and the inputs are forgotten.
  panel.addEventListener('close', () => {
    if (using) return;
    const discarded = edited() ? values() : null;
    open = false; session = null; forget = true;
    invalidate(); clearInputs();
    if (discarded) toast('Changes discarded.', {actionLabel: 'Undo', onAction: () => live?.restore(discarded)});
  });
  const heading = el('h3', 'Personal goal suggestions', 'pf-panel__title');
  const introduction = el('p', 'Use your measurements and goal to estimate a starting point. You can review the result before saving.', 'muted');
  const form = el('form', undefined, 'suggestion-form');
  const fields = el('div', undefined, 'suggestion-fields');
  const age = inputField(fields, 'Age in years', 'ageYears', {min:'18',max:'100',step:'1',inputMode:'numeric'}, 'Enter an age from 18 to 100.');
  const sex = selectField(fields, 'Sex used for estimation', 'sex', [['female','Female'],['male','Male']]);
  const height = inputField(fields, 'Height (cm)', 'heightCm', {min:'120',max:'230',inputMode:'decimal'}, 'Enter 120 to 230 cm.');
  const kg = inputField(fields, 'Weight (kg)', 'weightKg', {min:'35',max:'300',inputMode:'decimal'}, 'Enter 35 to 300 kg.');
  const activity = selectField(fields, 'Usual activity', 'activity', [['sedentary','Mostly sitting'],['light','Light activity'],['moderate','Moderate activity'],['high','High activity']]);
  const goal = selectField(fields, 'Your aim', 'goal', [['maintain','Maintain weight'],['lose','Lose weight'],['gain','Gain weight'],['muscle','Build muscle']]);
  const target = inputField(fields, 'Target weight (kg), optional', 'targetKg', {min:'35',max:'300',required:false,inputMode:'decimal'}, 'Enter 35 to 300 kg, or leave it blank.');
  age.value = draft.ageYears ?? ''; sex.value = draft.sex ?? ''; height.value = draft.heightCm ?? '';
  const autoWeight = weight ? String(rounded(weight.kg)) : '';
  kg.value = draft.weightKg !== undefined && draft.weightKg !== session?.autoWeight ? draft.weightKg : autoWeight;
  activity.value = draft.activity ?? ''; goal.value = draft.goal ?? '';
  target.value = draft.targetKg ?? (within(storedTarget,35,300) ? String(storedTarget) : '');
  const weightNote = el('p', weight ? `Latest weight: ${rounded(weight.kg)} kg, ${formatDay(weight.date)} (${weight.source}). You can change it for this estimate.` : 'No recent weight is available. Enter your current weight.', 'muted');
  const confirmScope = el('label', undefined, 'pf-checklist__option suggestion-scope');
  const eligible = el('input'); eligible.type = 'checkbox'; eligible.required = true; eligible.checked = draft.eligible === true;
  confirmScope.append(eligible, el('span', 'I am an adult, not pregnant or breastfeeding, and do not need medical nutrition guidance.'));
  const status = el('p', '', 'suggestion-status'); status.setAttribute('role','status');
  const actions = el('div', undefined, 'pf-panel__footer');
  const review = button('Review summary', null, 'primary'); review.type = 'submit';
  function clearInputs() {
    age.value = sex.value = height.value = activity.value = goal.value = '';
    kg.value = autoWeight; target.value = within(storedTarget,35,300) ? String(storedTarget) : '';
    eligible.checked = false;
  }
  actions.append(button('Cancel', () => closePanel(panel)), review);
  form.append(weightNote, fields, confirmScope, actions, status);
  const preview = el('div', undefined, 'suggestion-preview');
  const resultBox = el('div', undefined, 'suggestion-result');
  panel.append(heading, introduction, form, preview, resultBox);
  if (launchHost) launchHost.append(launch); else root.append(launch);
  root.append(panel); host.append(root);

  function values() {
    return {ageYears:age.value,sex:sex.value,heightCm:height.value,weightKg:kg.value,
      activity:activity.value,goal:goal.value,targetKg:target.value,eligible:eligible.checked};
  }
  // The eligibility box is not part of a draft: it is confirmed again each time.
  function edited() {
    const fallback = within(storedTarget,35,300) ? String(storedTarget) : '';
    return !!(age.value || sex.value || height.value || activity.value || goal.value) || kg.value !== autoWeight || target.value !== fallback;
  }
  function restore(saved) {
    age.value = saved.ageYears; sex.value = saved.sex; height.value = saved.heightCm; kg.value = saved.weightKg;
    activity.value = saved.activity; goal.value = saved.goal; target.value = saved.targetKg;
    eligible.checked = false;
    invalidate(); open = true; forget = false; session = {open, values:values(), autoWeight};
    openPanel(launch, panel);
  }
  const instance = {restore};
  live = instance;
  function invalidate() {
    reviewed = null; result = null;
    if (pending) pending.abort();
    pending = null; form.append(status); review.className = 'pf-btn pf-btn--primary'; preview.replaceChildren(); resultBox.replaceChildren(); status.textContent = '';
  }
  function summary() {
    return {ageYears:Number(age.value), sex:sex.value, heightCm:Number(height.value), weightKg:Number(kg.value),
      activity:activity.value, goal:goal.value, targetKg:target.value === '' ? null : Number(target.value), ...recorded};
  }
  form.addEventListener('input', () => { forget = false; invalidate(); session = {open, values:values(), autoWeight}; });
  form.addEventListener('change', () => { forget = false; invalidate(); session = {open, values:values(), autoWeight}; });
  form.addEventListener('submit', event => {
    event.preventDefault(); invalidate();
    if (!form.reportValidity()) return;
    const data = summary();
    if (data.goal === 'lose' && data.weightKg / (data.heightCm / 100) ** 2 < 18.5) {
      status.textContent = 'This goal needs individual guidance.'; return;
    }
    if (data.targetKg !== null && (data.targetKg / (data.heightCm / 100) ** 2 < 18.5 || data.targetKg / (data.heightCm / 100) ** 2 > 40)) {
      status.textContent = 'This target needs individual nutrition guidance.'; return;
    }
    reviewed = data;
    const reviewHeading = el('h4','Review the information to send');
    reviewHeading.tabIndex = -1;
    preview.append(reviewHeading,
      el('p','OpenAI is tried first when a key is available. If unavailable, the same summary goes to Codex. Both use Astra Medium.'));
    const descriptions = {
      ageYears:['Age','years'],sex:['Sex used for estimation',''],heightCm:['Height','cm'],
      weightKg:['Weight','kg'],activity:['Usual activity',''],goal:['Aim',''],
      targetKg:['Target weight','kg'],completeDays:['Completed food days','of 28 days'],
      meanKcal:['Average energy','kcal/day'],meanProteinG:['Average protein','g/day'],
      weightDays:['Recorded weight dates','of 28 days'],kgPerWeek:['Weight change','kg/week'],
      maintenanceKcal:['Maintenance estimate','kcal/day']
    };
    const options = {female:'Female',male:'Male',sedentary:'Mostly sitting',light:'Light activity',
      moderate:'Moderate activity',high:'High activity',maintain:'Maintain weight',
      lose:'Lose weight',gain:'Gain weight',muscle:'Build muscle'};
    const list = el('dl', undefined, 'suggestion-summary');
    for (const [key, value] of Object.entries(data)) {
      const [label, unit] = descriptions[key];
      const row = el('div');
      row.append(el('dt',label),el('dd',value === null ? 'Unavailable' : `${options[value] ?? value}${unit ? ' ' + unit : ''}`));
      list.append(row);
    }
    const details = el('details', undefined, 'pf-disclosure');
    details.append(el('summary','View request data'), el('pre',JSON.stringify(data, null, 2)));
    preview.append(el('p','Averages and coverage use the 28 days ending yesterday.'),list,details);
    const send = button('Confirm and request suggestion', async () => {
      if (!reviewed || pending) return;
      const approved = structuredClone(reviewed), controller = new AbortController();
      pending = controller; send.disabled = true; send.setAttribute('aria-busy', 'true'); result = null; resultBox.replaceChildren(); status.textContent = 'Preparing your suggestion…';
      try {
        if (typeof ctx.suggestNutrition !== 'function') throw new Error('Unavailable');
        const answer = await ctx.suggestNutrition({confirmed:true,summary:approved},controller.signal);
        if (!active || controller.signal.aborted || pending !== controller) return;
        result = answer; status.textContent = '';
        resultBox.replaceChildren(el('h4','Suggested starting goals'),
          el('p', `${answer.kcal} kcal and ${answer.proteinG} g protein per day`),
          el('p',answer.rationale),
          el('p', `Suggested with ${answer.provider === 'openai' ? 'OpenAI' : 'Codex'}. This is an estimate, not a medical recommendation.`, 'muted'),
          button('Use suggestion', () => {
            if (!result) return;
            const chosen = {kcal:result.kcal,proteinG:result.proteinG};
            using = true; closePanel(panel, {restoreFocus: false}); using = false;
            invalidate(); open = false; clearInputs(); session = null; forget = true; onUse(chosen);
          }, 'primary'));
        resultBox.tabIndex = -1; resultBox.focus();
      } catch {
        if (active && !controller.signal.aborted) {
          status.textContent = 'A suggestion could not be prepared. Check your inputs or try again later.';
          status.tabIndex = -1; status.focus();
        }
      } finally {
        send.removeAttribute('aria-busy');
        if (pending === controller) { pending = null; send.disabled = false; }
      }
    }, 'primary');
    const reviewActions = el('div', undefined, 'pf-panel__footer');
    reviewActions.append(button('Cancel review', () => { invalidate(); review.focus(); }), send);
    review.className = 'pf-btn pf-btn--secondary';
    preview.append(reviewActions, status);
    reviewHeading.focus({preventScroll:true});
    reviewHeading.scrollIntoView({block:'nearest'});
  });
  // A panel left open comes back open. Off the page, this moves neither focus nor scroll.
  if (open) openPanel(launch, panel);
  return () => { active = false; if (live === instance) live = null; if (pending) pending.abort(); if (!forget) session = {open, values:values(), autoWeight}; };
}
