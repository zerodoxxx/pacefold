import { DAY, parseDay, day, median, rounded, bounds, evidence, createConversation } from './context.js';
const safeQuestion = text => text.length > 0 && text.length <= 400 && !/[\x00-\x1f\x7f]/.test(text) && !/(https?:\/\/|www\.|\b\S+@\S+\.\S+|\bsk-[\w-]+|\b(?:api[ _-]?key|password|secret|token)\b|(?:\+?\d[\d ()-]{7,}\d))/i.test(text.replace(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g, ''));

export function summarize() { return null; }
export function mount(host, ctx) {
  let generation = 0, preview = null, activeRequest = null;
  const conversation = createConversation(ctx);
  const onlineAvailable = !!ctx.aiAvailable && typeof ctx.ask === 'function';
  const unavailableStatus = ctx.aiAvailable
    ? 'OpenAI is unavailable. Local answers still work.'
    : 'OpenAI is unavailable without a server key. Local answers still work.';
  const node = (tag, attrs = {}, text = '') => {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') element.className = value;
      else if (key === 'type') element.type = value;
      else element.setAttribute(key, value);
    }
    if (text) element.textContent = text;
    return element;
  };
  const field = (labelText, input) => {const label = node('label'); label.append(node('span', {}, labelText), input); return label;};
  const button = (label, action) => node('button', {'type':'button', 'data-action':action}, label);
  const title = node('h1', {}, 'Coach');
  const intro = node('p', {}, 'Ask about recorded history. Answers and conversation stay on this Mac unless you choose to share a question.');
  const dateGroup = node('div', {class:'dates'}), from = node('input', {type:'date', name:'from'}), to = node('input', {type:'date', name:'to'});
  dateGroup.append(field('From', from), field('To', to));
  const source = node('select', {name:'source'}), steps = Array.isArray(ctx.history?.apple?.steps) ? ctx.history.apple.steps : [];
  const sources = [...new Set(steps.map(x => x?.source).filter(x => typeof x === 'string' && x))].sort();
  source.append(node('option', {value:''}, 'Choose a source')); for (const name of sources) source.append(node('option', {value:name}, name));
  const log = node('div', {class:'conversation', 'aria-live':'polite'});
  const question = node('input', {type:'text', name:'question', maxlength:'500', autocomplete:'off', placeholder:'How was my sleep?'});
  const askLocal = button('Ask locally', 'local'), reset = button('Clear conversation', 'reset');
  const online = node('section', {class:'online'}), onlineTitle = node('h2', {}, 'Ask OpenAI');
  const onlineInfo = node('p', {}, 'Write a separate question to share. Leave out names, notes and personal details. The filter cannot catch every detail. OpenAI may retain some data even with storage disabled.');
  const onlineQuestion = node('input', {type:'text',name:'onlineQuestion',maxlength:'400',autocomplete:'off',placeholder:'Write a question for OpenAI'});
  const options = node('fieldset'), legend = node('legend', {}, 'Choose dated summaries'); options.append(legend);
  const share = {};
  for (const [key, label] of [['Sleep','Sleep'], ['Steps','Steps from selected source'], ['Workouts','Workouts']]) {
    share[key] = node('input', {type:'checkbox',name:`share${key}`}); options.append(field(label, share[key]));
  }
  const previewButton = button('Preview what will be shared','preview');
  const previewArea = node('div', {class:'preview',hidden:''});
  const previewText = node('pre'), consent = node('input', {type:'checkbox',name:'consent'}), send = button('Send to OpenAI','send'), cancel = button('Cancel','cancel');
  send.disabled = true; previewArea.append(node('h3', {}, 'Review what will be shared'), previewText, field('I intend to share this question and these summaries with OpenAI', consent), send, cancel);
  const status = node('p', {role:'status'});
  const onlineForm = node('div');
  onlineForm.append(onlineInfo, field('Question for OpenAI', onlineQuestion), options, previewButton, previewArea);
  online.append(onlineTitle, status, onlineForm);
  const examples = node('div', {class:'examples', 'aria-label':'Example questions'});
  examples.append(node('p', {}, 'Choose a starting question, then edit it if you like.'));
  for (const [label, prompt] of [
    ['Morning plan', 'What should I focus on this morning?'],
    ['Weekly recap', 'Give me a weekly recap'],
    ['Transformation', 'How is my transformation going?'],
    ['Strength', 'Am I getting stronger?'],
    ['Sleep and energy', 'How are my sleep and energy?'],
    ['Cravings', 'What helped with cravings?'],
    ['Food', 'How is my protein intake?']
  ]) {
    const example = button(label, 'example');
    example.addEventListener('click', () => {question.value = prompt; question.focus();});
    examples.append(example);
  }
  const hint = node('p', {class:'hint'}, 'Try a follow-up such as “Why?” or “What about last week?”');
  host.replaceChildren(title, intro, dateGroup, field('Step source', source), examples, log, hint, field('Your question', question), askLocal, reset, online);
  const invalidate = () => {preview = null; consent.checked = false; send.disabled = true; previewText.textContent = ''; previewArea.hidden = true;};
  const setDefaults = () => {const today = parseDay(ctx.today()); to.value = today === null ? '' : day(today); from.value = today === null ? '' : day(today - 6 * DAY);};
  setDefaults();
  const append = (who, text) => {const p = node('p'); p.append(node('strong', {}, `${who} `), document.createTextNode(text)); log.append(p);};
  const sayLocal = () => {
    const q = question.value.trim();
    invalidate();
    if (q) {append('You', q); question.value = ''; }
    const answer = conversation.ask({question:q, from:from.value, to:to.value, source:source.value});
    if (typeof answer.source === 'string' && sources.includes(answer.source)) source.value = answer.source;
    append('Local coach', answer.text);
    if (answer.action) log.append(node('p', {class:'next-action'}, answer.action));
    const targets = {today:'Today', journey:'Journey', training:'Training', nutrition:'Nutrition', quit:'Quit', insights:'Insights', trends:'Trends'};
    if (targets[answer.target] && typeof ctx.go === 'function') {
      const link = button(`Open ${targets[answer.target]}`, 'go');
      link.addEventListener('click', () => ctx.go(answer.target));
      log.append(link);
    }
    if (onlineAvailable && answer.share && answer.range) {
      const fixed = button('Use a rephrased question for OpenAI', 'fixed');
      const selectedSource = source.value;
      fixed.addEventListener('click', () => {
        from.value = answer.range.from;
        to.value = answer.range.to;
        source.value = selectedSource;
        conversation.setDates();
        onlineQuestion.value = answer.share.question;
        for (const key of Object.keys(share)) share[key].checked = answer.share.keys.includes(key);
        invalidate();
        onlineQuestion.focus();
      });
      log.append(fixed);
    }
    log.lastElementChild?.scrollIntoView({block:'nearest'});
    question.focus({preventScroll:true});
  };
  const makePreview = () => {
    invalidate();
    status.textContent = '';
    if (!onlineAvailable) {
      status.textContent = 'OpenAI is unavailable. Local answers still work.';
      return;
    }
    const q = onlineQuestion.value.trim(), range = bounds('', from.value, to.value, ctx.today());
    if (!safeQuestion(q)) {
      status.textContent = 'Enter a short question without contact details, links, credentials or line breaks.';
      return;
    }
    if (!range) { status.textContent = 'Choose valid dates in order.'; return; }
    const e = evidence(ctx.history, range, source.value), summary = {from: range.from, to: range.to};
    if (share.Sleep.checked) {
      if (e.sleepDays < 2) { status.textContent = 'Sleep needs at least two recorded days.'; return; }
      summary.sleepDays = e.sleepDays;
      summary.medianSleepMinutes = rounded(median(e.sleep.map(x => x.minutes)));
    }
    if (share.Steps.checked) {
      if (e.stepDays < 2) { status.textContent = 'Choose a source with at least two recorded step days.'; return; }
      summary.stepDays = e.stepDays;
      summary.medianSteps = rounded(median(e.steps.map(x => x.count)));
    }
    if (share.Workouts.checked) {
      if (e.workoutDays < 2 || e.workouts.length > 100 * range.span) {
        status.textContent = 'Workouts need at least two recorded days and a valid count.';
        return;
      }
      summary.workoutDays = e.workoutDays;
      summary.sessions = e.workouts.length;
    }
    if (Object.keys(summary).length === 2) { status.textContent = 'Choose at least one summary to share.'; return; }
    preview = {question: q, summary, confirmed: true};
    previewText.textContent = JSON.stringify({question: q, summary}, null, 2);
    previewArea.hidden = false;
  };
  for (const input of [from, to, source, onlineQuestion, ...Object.values(share)]) input.addEventListener('input', invalidate);
  for (const input of [from, to]) input.addEventListener('input', () => conversation.setDates());
  const updateSend = () => { send.disabled = !consent.checked || !preview || !!activeRequest; };
  consent.addEventListener('change', updateSend);
  askLocal.addEventListener('click', sayLocal);
  question.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); sayLocal(); } });
  previewButton.addEventListener('click', makePreview);
  cancel.addEventListener('click', invalidate);
  send.addEventListener('click', async () => {
    if (!preview || !consent.checked || activeRequest) return;
    const payload = preview, turn = generation;
    const request = {};
    activeRequest = request;
    invalidate();
    status.textContent = 'Waiting for OpenAI…';
    try {
      const result = await ctx.ask(payload);
      if (turn === generation) {
        append('You shared', `${payload.question} (${payload.summary.from} to ${payload.summary.to})`);
        append('OpenAI', typeof result?.answer === 'string' ? result.answer : 'No answer was available.');
        const last = log.lastElementChild;
        last.tabIndex = -1;
        last.focus();
        last.scrollIntoView({block: 'nearest'});
        status.textContent = '';
      }
    } catch {
      if (turn === generation) status.textContent = 'The request could not be completed. You can continue locally.';
    } finally {
      if (activeRequest === request) {
        activeRequest = null;
        updateSend();
      }
    }
  });
  reset.addEventListener('click', () => {
    generation++;
    conversation.reset();
    activeRequest = null;
    invalidate();
    log.replaceChildren();
    question.value = '';
    onlineQuestion.value = '';
    for (const item of Object.values(share)) item.checked = false;
    source.value = '';
    setDefaults();
    status.textContent = onlineAvailable ? '' : unavailableStatus;
  });
  if (!onlineAvailable) {
    status.textContent = unavailableStatus;
    onlineForm.hidden = true;
  }
  return () => {generation++; conversation.reset(); host.replaceChildren();};
}
