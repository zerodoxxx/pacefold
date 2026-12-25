import { DAY, parseDay, day, median, rounded, bounds, evidence, createConversation } from './context.js';
import { openPanel, closePanel, formatRange } from '../ui.js';
const safeQuestion = text => text.length > 0 && text.length <= 400 && !/[\x00-\x1f\x7f]/.test(text) && !/(https?:\/\/|www\.|\b\S+@\S+\.\S+|\bsk-[\w-]+|\b(?:api[ _-]?key|password|secret|token)\b|(?:\+?\d[\d ()-]{7,}\d))/i.test(text.replace(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g, ''));

export function summarize() { return null; }
export function mount(host, ctx) {
  const requestLabel = id => /^[0-9a-f]{16}$/.test(id || '') ? `Request ID ${id}` : '';
  let generation = 0, preview = null, activeRequest = null;
  const conversation = createConversation(ctx, {includeDatePrefix: false});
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
  const field = (labelText, input) => {const label = node('label', {class:'pf-field'}); label.append(node('span', {class:'pf-field__label'}, labelText), input); return label;};
  const option = (labelText, input) => {const label = node('label', {class:'pf-checklist__option'}); label.append(input, node('span', {}, labelText)); return label;};
  const button = (label, action, variant = 'secondary') => node('button', {type:'button', class:`pf-btn pf-btn--${variant}`, 'data-action':action}, label);
  const group = (cls, ...children) => {const element = node('div', {class:cls}); element.append(...children); return element;};
  const setBusy = (control, busy) => {if (busy) control.setAttribute('aria-busy', 'true'); else control.removeAttribute('aria-busy');};
  const title = node('h1', {}, 'Coach');
  const intro = node('p', {}, 'Ask about recorded history. Answers and conversation stay on this Mac unless you choose to share a question.');
  const header = node('header', {class:'pf-page-header'}); header.append(title, intro);
  const dateGroup = node('div', {class:'dates'}), from = node('input', {type:'date', name:'from'}), to = node('input', {type:'date', name:'to'});
  dateGroup.append(field('From', from), field('To', to));
  const source = node('select', {name:'source'}), steps = Array.isArray(ctx.history?.apple?.steps) ? ctx.history.apple.steps : [];
  const sources = [...new Set(steps.map(x => x?.source).filter(x => typeof x === 'string' && x))].sort();
  source.append(node('option', {value:''}, 'Automatic source')); for (const name of sources) source.append(node('option', {value:name}, name));
  const log = node('div', {class:'conversation', 'aria-live':'polite'});
  const question = node('input', {type:'text', name:'question', maxlength:'500', autocomplete:'off', placeholder:'How was my sleep?'});
  const askLocal = button('Ask locally', 'local', 'primary'), reset = button('Clear conversation', 'reset', 'quiet');
  const localActions = group('actions', askLocal, reset);
  const localStatus = node('p', {class:'local-status', 'aria-live':'polite'});
  const online = node('section', {class:'online'}), onlineTitle = node('h2', {}, 'Ask OpenAI');
  const onlineInfo = node('p', {}, 'Write a separate question to share. Leave out names, notes and personal details. The filter cannot catch every detail. OpenAI may retain some data even with storage disabled.');
  const onlineQuestion = node('input', {type:'text',name:'onlineQuestion',maxlength:'400',autocomplete:'off',placeholder:'Write a question for OpenAI'});
  const options = node('fieldset', {class:'pf-checklist'}), legend = node('legend', {}, 'Choose dated summaries'), choices = node('div', {class:'pf-checklist__options'});
  options.append(legend, choices);
  const share = {};
  for (const [key, label] of [['Sleep','Sleep'], ['Steps','Steps'], ['Workouts','Workouts']]) {
    share[key] = node('input', {type:'checkbox',name:`share${key}`}); choices.append(option(label, share[key]));
  }
  const previewButton = button('Preview what will be shared','preview');
  previewButton.setAttribute('aria-controls', 'coach-preview');
  previewButton.setAttribute('aria-expanded', 'false');
  const previewArea = node('div', {class:'preview pf-panel', id:'coach-preview', role:'region', 'aria-labelledby':'coach-preview-title', hidden:''});
  const previewText = node('pre', {hidden:''}), previewSummary = node('div', {class:'preview-summary'}), consent = node('input', {type:'checkbox',name:'consent'}), send = button('Send to OpenAI','send','primary'), cancel = button('Cancel','cancel','quiet');
  send.disabled = true; previewArea.append(node('h3', {id:'coach-preview-title', class:'pf-panel__title'}, 'Review what will be shared'), previewSummary, previewText, option('I intend to share this question and these summaries with OpenAI', consent), group('pf-panel__footer', cancel, send));
  const status = node('p', {class:'online-status', role:'status'});
  const onlineForm = node('div');
  onlineForm.append(onlineInfo, field('Question for OpenAI', onlineQuestion), options, group('online-actions', previewButton, previewArea));
  online.append(onlineTitle, onlineForm, status);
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
    example.addEventListener('click', () => {question.value = prompt; localStatus.textContent = ''; question.focus({preventScroll:true});});
    examples.append(example);
  }
  const hint = node('p', {class:'hint'}, 'Try a follow-up such as “Why?” or “What about last week?”');
  const dateHelp = node('p', {class:'date-help'}, 'New questions use these dates. Follow-ups keep their previous dates until you change them.');
  const adjustments = node('details', {class:'adjustments pf-disclosure'});
  const quickDates = node('div', {class:'quick-dates'});
  for (const days of [7, 28]) {
    const choice = button(`Last ${days} days`, 'quick-date');
    choice.addEventListener('click', () => { const today = parseDay(ctx.today()); if (today === null) return; from.value = day(today - (days - 1) * DAY); to.value = day(today); from.dispatchEvent(new Event('input', {bubbles:true})); to.dispatchEvent(new Event('input', {bubbles:true})); });
    quickDates.append(choice);
  }
  adjustments.append(node('summary', {}, 'Adjust dates and source'), quickDates, dateGroup, dateHelp, ...(sources.length > 1 ? [field('Step source', source)] : [source]));
  if (sources.length <= 1) source.hidden = true;
  host.replaceChildren(header, field('Your question', question), localActions, localStatus, examples, hint, adjustments, online, log);
  let clearCodex = () => {};
  if (typeof ctx.codexAvailable === 'boolean') {
    const available = ctx.codexAvailable && typeof ctx.askCodex === 'function';
    const claudeAvailable = ctx.claudeAvailable === true && typeof ctx.askClaude === 'function';
    intro.textContent = 'Ask about your history and ask follow-up questions.';
    const legacy = node('details', {class:'legacy pf-disclosure'});
    const summary = node('summary', {}, available ? 'Other ways to ask' : (onlineAvailable ? 'Local answers and OpenAI' : 'Local answers'));
    legacy.append(summary, field('Your question', question), localActions, localStatus, examples, hint, adjustments, online, log);
    const codex = node('section', {class:'codex'});
    const input = node('textarea', {name:'codexQuestion', maxlength:'1000', rows:'3', placeholder:'What would you like to understand?'});
    const ask = button('Ask Codex', 'codex', 'primary'), clear = button('Clear conversation', 'codex-reset', 'quiet'), stop = button('Stop waiting', 'codex-stop');
    const askClaude = button('Ask Claude', 'claude');
    clear.hidden = true; stop.hidden = true;
    const composer = node('div', {class:'codex-composer'});
    const inputLabel = field('Your question', input);
    inputLabel.classList.add('codex-input-label');
    const composerActions = node('div', {class:'codex-composer-actions'});
    composerActions.append(ask, askClaude);
    const extraActions = node('div', {class:'codex-extra-actions'});
    extraActions.append(stop, clear);
    composerActions.append(extraActions);
    composer.append(inputLabel, composerActions);
    const notice = node('p', {class:'codex-notice'}, 'Ask Codex and Ask Claude send your question, calculated summaries and structured follow-up context (topics and dates) to the selected online provider through your signed-in command. Raw records and notes stay on this Mac. Leave out personal details. Enter sends to Codex.');
    const claudeAvailability = node('p', {class:'codex-notice'}, claudeAvailable ? '' : 'Claude CLI is unavailable. Install Claude Code and sign in, then restart Pacefold.');
    const feedback = node('p', {class:'codex-status', 'aria-live':'polite'});
    const history = node('div', {class:'conversation codex-conversation', 'aria-live':'polite'});
    const suggestions = node('div', {class:'examples', 'aria-label':'Example Codex questions'});
    for (const [label, prompt] of [
      ['Workout frequency', 'How often am I training?'],
      ['Push, pull and legs', 'How are push, pull and legs progressing?'],
      ['Compare months', 'Compare my sleep and workouts last month with the month before.']
    ]) {
      const example = button(label, 'codex-example');
      example.addEventListener('click', () => { input.value = prompt; if (feedback.dataset.state === 'error') { feedback.textContent = ''; delete feedback.dataset.state; } input.focus({preventScroll:true}); });
      suggestions.append(example);
    }
    let codexContext = null, pending = null, turn = 0;
    const unavailableText = 'Codex CLI is unavailable. Install Codex and sign in, then restart Pacefold. Use the local composer above.';
    if (!available) { feedback.textContent = unavailableText; feedback.dataset.state = 'unavailable'; legacy.open = true; }
    ask.disabled = !available; askClaude.disabled = !claudeAvailable;
    const idle = () => { ask.disabled = !available; askClaude.disabled = !claudeAvailable; setBusy(ask, false); setBusy(askClaude, false); stop.hidden = true; composer.classList.remove('is-pending'); };
    const addMessage = (container, who, text, cls) => {
      const item = node('p', cls ? {class:cls} : {});
      item.append(node('strong', {}, who), document.createTextNode(text));
      container.append(item);
      return item;
    };
    const sendProvider = async provider => {
      const isClaude = provider === 'Claude';
      if (!(isClaude ? claudeAvailable : available) || pending) return;
      const draft = input.value;
      const value = draft.replace(/[\r\n\t]+/g, ' ').trim();
      if (!value) { feedback.textContent = 'Enter a question to get started.'; feedback.dataset.state = 'error'; input.focus({preventScroll:true}); return; }
      const request = new AbortController(), current = turn;
      pending = request; ask.disabled = true; askClaude.disabled = true; stop.hidden = false;
      setBusy(isClaude ? askClaude : ask, true);
      composer.classList.add('is-pending');
      feedback.textContent = `Asking ${provider} about your history…`;
      feedback.dataset.state = 'pending';
      try {
        const result = await (isClaude ? ctx.askClaude : ctx.askCodex)({question:value, confirmed:true, context:codexContext}, request.signal);
        if (current !== turn) return;
        if (typeof result?.answer !== 'string' || !result.answer.trim() || !Array.isArray(result.evidence)) throw Error('Invalid response');
        const entry = node('div', {class:'codex-turn'});
        addMessage(entry, 'You', value, 'codex-msg codex-msg-user');
        addMessage(entry, provider, result.answer, 'codex-msg codex-msg-assistant');
        if (requestLabel(result.requestId)) entry.append(node('p', {class:'request-id'}, requestLabel(result.requestId)));
        if (result.evidence.length) {
          const details = node('details', {class:'codex-evidence pf-disclosure'});
          details.append(node('summary', {}, 'View local evidence'));
          const list = node('ul');
          for (const line of result.evidence) if (typeof line === 'string') list.append(node('li', {}, line));
          details.append(list); entry.append(details);
        }
        history.append(entry);
        history.scrollTop = history.scrollHeight;
        clear.hidden = false; suggestions.hidden = true;
        codexContext = result.context ?? null;
        if (input.value === draft) {
          input.value = '';
        }
        feedback.textContent = 'Latest answer added below.';
        feedback.dataset.state = 'ready';
      } catch (error) {
        if (current !== turn) return;
        const messages = {
          invalid_input:'Check your question and remove contact details, links or credentials, then try again.',
          missing:`${provider} CLI was not found. Install it and restart Pacefold.`,
          login:`Please sign in to ${provider} CLI, then try again.`,
          timeout:`${provider} took too long. Please try again.`,
          busy:`${provider} is already handling a question. Please try again shortly.`,
          invalid_response:`${provider} returned an unreadable response. Please try again.`,
          unavailable:`${provider} is unavailable. Check your connection and sign-in, then try again.`
        };
        feedback.textContent = [messages[error?.code] || messages.unavailable, requestLabel(error?.requestId)].filter(Boolean).join(' ');
        feedback.dataset.state = 'error';
      } finally {
        if (pending === request) { pending = null; idle(); }
      }
    };
    ask.addEventListener('click', () => sendProvider('Codex'));
    askClaude.addEventListener('click', () => sendProvider('Claude'));
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendProvider('Codex'); } });
    clearCodex = () => { turn++; pending?.abort(); pending = null; codexContext = null; history.replaceChildren(); input.value = ''; idle(); clear.hidden = true; suggestions.hidden = false; feedback.textContent = available ? '' : unavailableText; if (available) delete feedback.dataset.state; else feedback.dataset.state = 'unavailable'; };
    stop.addEventListener('click', () => { turn++; pending?.abort(); pending = null; idle(); feedback.textContent = 'Stopped waiting. Your question is still here.'; feedback.dataset.state = 'idle'; input.focus({preventScroll:true}); });
    clear.addEventListener('click', () => { clearCodex(); input.focus({preventScroll:true}); });
    codex.append(composer, feedback, notice, claudeAvailability, suggestions);
    if (available) host.replaceChildren(header, codex, legacy, history);
    else { intro.textContent = 'Ask about your history on this Mac. You can also use Codex when it is available.'; host.replaceChildren(header, legacy, codex, history); }
  }
  // Closing the review by any route drops the preview and its consent, so the next one starts unchecked.
  const clearPreview = () => {preview = null; consent.checked = false; send.disabled = true; previewText.textContent = ''; previewSummary.replaceChildren();};
  const invalidate = () => {closePanel(previewArea, {restoreFocus:false}); clearPreview();};
  previewArea.addEventListener('close', clearPreview);
  const setDefaults = () => {const today = parseDay(ctx.today()); to.value = today === null ? '' : day(today); from.value = today === null ? '' : day(today - 6 * DAY);};
  setDefaults();
  const append = (who, text, range) => {
    const p = node('p'); p.append(node('strong', {}, `${who} `), document.createTextNode(text));
    if (range) p.append(node('span', {class:'question-range', 'data-from':range.from, 'data-to':range.to}, `${formatRange(range.from, range.to)}, ${range.span} ${range.span === 1 ? 'day' : 'days'}`));
    log.append(p);
  };
  const sayLocal = () => {
    const q = question.value.trim();
    invalidate();
    localStatus.textContent = '';
    const answer = conversation.ask({question:q, from:from.value, to:to.value, source:source.value});
    if (q && !answer.needsClarification) {append('You', q, answer.range); question.value = ''; }
    localStatus.textContent = 'Local answer added to the conversation below.';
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
      const selectedSource = answer.source || source.value;
      fixed.addEventListener('click', () => {
        from.value = answer.range.from;
        to.value = answer.range.to;
        source.value = selectedSource;
        conversation.setDates();
        onlineQuestion.value = answer.share.question;
        for (const key of Object.keys(share)) share[key].checked = answer.share.keys.includes(key);
        invalidate();
        onlineQuestion.focus({preventScroll:true});
      });
      log.append(fixed);
    }
    log.scrollTop = log.scrollHeight;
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
      if (e.stepDays < 2) { status.textContent = 'At least two recorded step days are needed.'; return; }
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
    previewSummary.append(node('p', {}, `Question: ${q}`), node('p', {}, `Dates: ${formatRange(summary.from, summary.to)}`));
    if (summary.sleepDays !== undefined) previewSummary.append(node('p', {}, `Sleep: median ${summary.medianSleepMinutes} minutes across ${summary.sleepDays} recorded days`));
    if (summary.stepDays !== undefined) previewSummary.append(node('p', {}, `Steps: median ${summary.medianSteps} across ${summary.stepDays} recorded days`));
    if (summary.workoutDays !== undefined) previewSummary.append(node('p', {}, `Workouts: ${summary.sessions} sessions across ${summary.workoutDays} recorded days`));
    openPanel(previewButton, previewArea);
  };
  for (const input of [from, to, source, onlineQuestion, ...Object.values(share)]) input.addEventListener('input', invalidate);
  for (const input of [from, to]) input.addEventListener('input', () => conversation.setDates());
  const updateSend = () => { send.disabled = !consent.checked || !preview || !!activeRequest; };
  consent.addEventListener('change', updateSend);
  askLocal.addEventListener('click', sayLocal);
  question.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); sayLocal(); } });
  previewButton.addEventListener('click', makePreview);
  cancel.addEventListener('click', () => closePanel(previewArea));
  send.addEventListener('click', async () => {
    if (!preview || !consent.checked || activeRequest) return;
    const payload = preview, turn = generation;
    const request = {};
    activeRequest = request;
    previewButton.focus({preventScroll:true});
    invalidate();
    setBusy(send, true);
    status.textContent = 'Waiting for OpenAI…';
    try {
      const result = await ctx.ask(payload);
      if (turn === generation) {
        append('You shared', `${payload.question} (${formatRange(payload.summary.from, payload.summary.to)})`);
        append('OpenAI', typeof result?.answer === 'string' ? result.answer : 'No answer was available.');
        const answer = log.lastElementChild;
        if (requestLabel(result?.requestId)) log.append(node('p', {class:'request-id'}, requestLabel(result.requestId)));
        log.scrollTop = log.scrollHeight;
        answer.tabIndex = -1;
        answer.focus({preventScroll:true});
        status.textContent = '';
      }
    } catch (error) {
      if (turn === generation) status.textContent = ['The request could not be completed. You can continue locally.', requestLabel(error?.requestId)].filter(Boolean).join(' ');
    } finally {
      if (activeRequest === request) {
        activeRequest = null;
        setBusy(send, false);
        updateSend();
      }
    }
  });
  reset.addEventListener('click', () => {
    generation++;
    conversation.reset();
    activeRequest = null;
    setBusy(send, false);
    invalidate();
    log.replaceChildren();
    question.value = '';
    localStatus.textContent = '';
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
  return () => {generation++; invalidate(); clearCodex(); conversation.reset(); host.replaceChildren();};
}
