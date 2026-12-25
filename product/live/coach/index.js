import { DAY, parseDay, day, median, rounded, bounds, evidence, createConversation } from './context.js';
import { openPanel, closePanel, formatRange } from '../ui.js';
const safeQuestion = text => text.length > 0 && text.length <= 400 && !/[\x00-\x1f\x7f]/.test(text) && !/(https?:\/\/|www\.|\b\S+@\S+\.\S+|\bsk-[\w-]+|\b(?:api[ _-]?key|password|secret|token)\b|(?:\+?\d[\d ()-]{7,}\d))/i.test(text.replace(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g, ''));

// The chosen destination lasts for this page session only. It is never stored.
let chosenDestination = null;

export function summarize() { return null; }
export function mount(host, ctx) {
  const requestLabel = id => /^[0-9a-f]{16}$/.test(id || '') ? `Request ID ${id}` : '';
  let generation = 0, preview = null, activeRequest = null;
  let codexContext = null, pending = null, turn = 0;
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
  const header = node('header', {class:'pf-page-header'});
  header.append(node('h1', {}, 'Coach'), node('p', {}, 'Ask about your history. Choose where each question goes.'));

  const codexAvailable = typeof ctx.codexAvailable === 'boolean' && ctx.codexAvailable && typeof ctx.askCodex === 'function';
  const claudeAvailable = typeof ctx.codexAvailable === 'boolean' && ctx.claudeAvailable === true && typeof ctx.askClaude === 'function';
  const destinations = [
    ...(codexAvailable ? [['codex', 'Codex']] : []), ...(claudeAvailable ? [['claude', 'Claude']] : []),
    ['local', 'On this Mac'], ['openai', 'OpenAI']
  ];
  let destination = destinations.some(([id]) => id === chosenDestination) ? chosenDestination : codexAvailable ? 'codex' : 'local';

  // Conversation.
  const log = node('div', {class:'thread', 'aria-live':'polite'});
  const emptyText = node('p'), emptyChips = node('div');
  const empty = group('empty', emptyText, emptyChips);
  const reset = button('Clear conversation', 'reset', 'quiet');
  reset.classList.add('pf-btn--sm');
  const conversationArea = group('conversation', group('thread-bar', reset), log, empty);

  // Composer.
  const radios = {}, switcher = node('fieldset', {class:'pf-segmented'});
  switcher.append(node('legend', {class:'pf-visually-hidden'}, 'Ask with'));
  for (const [id, label] of destinations) {
    radios[id] = node('input', {type:'radio', name:'destination', value:id, autocomplete:'off'});
    const choice = node('label'); choice.append(radios[id], node('span', {}, label)); switcher.append(choice);
  }
  const askWith = group('ask-with', node('span', {class:'ask-with-label', 'aria-hidden':'true'}, 'Ask with'), switcher);
  const unavailable = [
    ...(typeof ctx.codexAvailable === 'boolean' && !codexAvailable ? [['Codex', 'Codex CLI is unavailable. Install Codex and sign in, then restart Pacefold. On this Mac still works.']] : []),
    ...(typeof ctx.codexAvailable === 'boolean' && !claudeAvailable ? [['Claude', 'Claude CLI is unavailable. Install Claude Code and sign in, then restart Pacefold.']] : [])
  ];
  const missing = node('details', {class:'pf-explain'});
  if (unavailable.length) missing.append(
    node('summary', {}, `Why ${unavailable.length > 1 ? 'are' : 'is'} ${unavailable.map(([name]) => name).join(' and ')} not listed?`),
    group('', ...unavailable.map(([, text]) => node('p', {}, text))));
  else missing.hidden = true;

  // Separate fields keep the drafts apart: an online destination never reads what was typed for this Mac.
  const textField = (name, maxlength, placeholder) => {
    const input = node('textarea', {name, maxlength, placeholder, rows:'2', autocomplete:'off'});
    const label = field('Your question', input);
    label.firstChild.className = 'pf-visually-hidden';
    return [input, label];
  };
  const [localQuestion, localLabel] = textField('question', '500', 'How was my sleep?');
  const [onlineDraft, onlineDraftLabel] = textField('codexQuestion', '1000', 'What would you like to understand?');
  const note = node('p', {class:'share-note'});
  const askLocal = button('Ask locally', 'local', 'primary');
  const askCodex = button('Ask Codex', 'codex', 'primary'), askClaude = button('Ask Claude', 'claude', 'primary');
  const askPanel = group('ask-panel', localLabel, onlineDraftLabel, group('composer-actions', note, askLocal, askCodex, askClaude));
  // Records how tall a draft needs to be. The stylesheet decides where the field grows with it.
  const fit = input => {
    input.style.removeProperty('--draft-height');
    input.style.setProperty('--draft-height', `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`);
  };
  for (const input of [localQuestion, onlineDraft]) input.addEventListener('input', () => fit(input));

  const feedback = node('p', {class:'coach-status', 'aria-live':'polite'}), stop = button('Stop waiting', 'codex-stop');
  stop.classList.add('pf-btn--sm'); stop.hidden = true;
  const say = (text, state) => {feedback.textContent = text; if (state) feedback.dataset.state = state; else delete feedback.dataset.state;};

  const onlineInfo = node('p', {class:'share-note'}, 'Write a separate question to share. Leave out names, notes and personal details. The filter cannot catch every detail. OpenAI may retain some data even with storage disabled.');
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
  send.disabled = true; previewArea.append(node('h2', {id:'coach-preview-title', class:'pf-panel__title'}, 'Review what will be shared'), previewSummary, previewText, option('I intend to share this question and these summaries with OpenAI', consent), group('pf-panel__footer', cancel, send));
  const status = node('p', {class:'online-status', role:'status'});
  const onlineForm = node('div', {class:'online-form'});
  onlineForm.append(onlineInfo, field('Question for OpenAI', onlineQuestion), options);
  const onlineActions = group('online-actions', previewArea, previewButton);
  const online = group('online', onlineForm, status);

  const dateGroup = node('div', {class:'dates'}), from = node('input', {type:'date', name:'from'}), to = node('input', {type:'date', name:'to'});
  dateGroup.append(field('From', from), field('To', to));
  const source = node('select', {name:'source'}), steps = Array.isArray(ctx.history?.apple?.steps) ? ctx.history.apple.steps : [];
  const sources = [...new Set(steps.map(x => x?.source).filter(x => typeof x === 'string' && x))].sort();
  source.append(node('option', {value:''}, 'Automatic source')); for (const name of sources) source.append(node('option', {value:name}, name));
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

  const composer = group('composer', askWith, missing, askPanel, online, adjustments, onlineActions);
  const dock = group('dock', group('status-row', feedback, stop), composer);
  host.replaceChildren(header, conversationArea, dock);

  const chip = (label, prompt, action, input) => {
    const example = button(label, action);
    example.classList.add('pf-btn--sm');
    example.addEventListener('click', () => {input.value = prompt; fit(input); if (!pending) say(''); input.focus({preventScroll:true});});
    return example;
  };
  const chips = (label, action, input, prompts) => {
    const list = group('examples', ...prompts.map(([name, prompt]) => chip(name, prompt, action, input)));
    list.setAttribute('role', 'group'); list.setAttribute('aria-label', label);
    return list;
  };
  const localExamples = chips('Example questions', 'example', localQuestion, [
    ['Morning plan', 'What should I focus on this morning?'],
    ['Weekly recap', 'Give me a weekly recap'],
    ['Transformation', 'How is my transformation going?'],
    ['Strength', 'Am I getting stronger?'],
    ['Sleep and energy', 'How are my sleep and energy?'],
    ['Cravings', 'What helped with cravings?'],
    ['Food', 'How is my protein intake?']
  ]);
  const cliExamples = chips('Example questions', 'codex-example', onlineDraft, [
    ['Workout frequency', 'How often am I training?'],
    ['Push, pull and legs', 'How are push, pull and legs progressing?'],
    ['Compare months', 'Compare my sleep and workouts last month with the month before.']
  ]);

  const providers = {codex:'Codex', claude:'Claude'};
  // Starting questions belong to the empty state only.
  const renderConversation = () => {
    const isEmpty = !log.childElementCount, list = destination === 'local' ? localExamples : providers[destination] ? cliExamples : null;
    empty.hidden = !isEmpty;
    reset.hidden = isEmpty && !pending && !activeRequest;
    emptyChips.replaceChildren(...(isEmpty && list ? [list] : []));
    fit(localQuestion); fit(onlineDraft);
  };
  const render = () => {
    const provider = providers[destination];
    radios[destination].checked = true;
    host.dataset.destination = destination;
    localLabel.hidden = destination !== 'local'; onlineDraftLabel.hidden = !provider;
    askPanel.hidden = destination === 'openai';
    online.hidden = onlineActions.hidden = destination !== 'openai';
    onlineActions.hidden ||= !onlineAvailable;
    adjustments.hidden = !!provider || (destination === 'openai' && !onlineAvailable);
    askLocal.hidden = destination !== 'local'; askCodex.hidden = destination !== 'codex'; askClaude.hidden = destination !== 'claude';
    note.textContent = provider
      ? `Ask ${provider} sends your question, calculated summaries and structured follow-up context (topics and dates) to online ${provider} through your signed-in command. Raw records and notes stay on this Mac. Leave out personal details. Enter sends to ${provider}.`
      : 'Nothing leaves this Mac. Try a follow-up such as “Why?” or “What about last week?”';
    emptyText.textContent = provider ? 'Ask about your training, sleep and habits, then ask follow-up questions.'
      : destination === 'local' ? 'Answers here are worked out on this Mac.'
      : 'Nothing goes to OpenAI until you review it and tick the box.';
    renderConversation();
  };
  // Changing destination keeps each draft where it was typed and drops any open review with its consent.
  const select = id => {
    destination = chosenDestination = id;
    invalidate();
    if (!pending) say('');
    render();
    // On a phone the OpenAI composer sits in the page instead of sticking, so bring it into view.
    if (getComputedStyle(dock).position !== 'sticky') composer.scrollIntoView({block:'nearest', behavior:'instant'});
  };
  for (const [id, radio] of Object.entries(radios)) radio.addEventListener('change', () => select(id));

  const rangeLabel = text => node('span', {class:'range'}, text);
  const addTurn = (who, asked, provider, text, range) => {
    const entry = node('div', {class:'turn'});
    if (asked) entry.append(group('msg msg-user', node('span', {class:who === 'You' ? 'pf-visually-hidden' : 'msg-who'}, `${who} `), node('p', {class:'msg-text'}, asked)));
    const meta = group('msg-meta', node('span', {class:'msg-provider'}, `${provider} `));
    if (range) meta.append(range);
    const answer = group('msg msg-answer', meta, node('p', {class:'msg-text'}, text));
    entry.append(answer); log.append(entry);
    renderConversation();
    return answer;
  };
  // A new answer moves the page only for someone already at the bottom of it. Measure before adding the turn.
  const atBottom = () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY <= 80;
  const reveal = (answer, follow) => { if (follow) answer.parentElement.scrollIntoView({block:'start', behavior:'instant'}); };
  // The sticky composer must not hide what the keyboard has just focused.
  log.addEventListener('focusin', event => {
    if (getComputedStyle(dock).position !== 'sticky') return;
    const hidden = event.target.getBoundingClientRect().bottom - dock.getBoundingClientRect().top;
    if (hidden > 0) window.scrollBy({top:hidden, behavior:'instant'});
  });
  // Dates the provider says it used. Clarifications carry no evidence and get no dates.
  const usedRange = result => {
    const periods = result.context?.periods;
    if (!result.evidence.length || !Array.isArray(periods) || !periods.length) return null;
    if (periods.every(period => period?.from && period?.to)) return rangeLabel(periods.map(period => formatRange(period.from, period.to)).join(' and '));
    return periods.every(period => !period?.from && !period?.to) ? rangeLabel('All recorded history') : null;
  };

  const idle = () => {
    askCodex.disabled = !codexAvailable; askClaude.disabled = !claudeAvailable;
    setBusy(askCodex, false); setBusy(askClaude, false); stop.hidden = true;
  };
  idle();
  // Focus goes back to the question unless the person has moved to another control outside the composer.
  const refocus = input => {
    const active = document.activeElement;
    if (input.getClientRects().length && (!active || active === document.body || composer.contains(active) && active.matches('button, textarea, [name=onlineQuestion]') || active === stop)) input.focus({preventScroll:true});
  };
  const selectedQuestion = () => destination === 'openai' ? onlineQuestion : destination === 'local' ? localQuestion : onlineDraft;
  const sendProvider = async provider => {
    const isClaude = provider === 'Claude';
    if (!(isClaude ? claudeAvailable : codexAvailable) || pending) return;
    const draft = onlineDraft.value;
    const value = draft.replace(/[\r\n\t]+/g, ' ').trim();
    if (!value) { say('Enter a question to get started.', 'error'); onlineDraft.focus({preventScroll:true}); return; }
    const request = new AbortController(), current = turn;
    pending = request; askCodex.disabled = true; askClaude.disabled = true; stop.hidden = false;
    setBusy(isClaude ? askClaude : askCodex, true);
    say(`Asking ${provider} about your history…`, 'pending');
    renderConversation();
    try {
      const result = await (isClaude ? ctx.askClaude : ctx.askCodex)({question:value, confirmed:true, context:codexContext}, request.signal);
      if (current !== turn) return;
      if (typeof result?.answer !== 'string' || !result.answer.trim() || !Array.isArray(result.evidence)) throw Error('Invalid response');
      const follow = atBottom();
      const answer = addTurn('You', value, provider, result.answer, usedRange(result));
      if (requestLabel(result.requestId)) answer.append(node('p', {class:'request-id'}, requestLabel(result.requestId)));
      if (result.evidence.length) {
        const details = node('details', {class:'codex-evidence pf-disclosure'});
        details.append(node('summary', {}, 'View local evidence'));
        const list = node('ul');
        for (const line of result.evidence) if (typeof line === 'string') list.append(node('li', {}, line));
        details.append(list); answer.append(details);
      }
      codexContext = result.context ?? null;
      if (onlineDraft.value === draft) onlineDraft.value = '';
      say('');
      reveal(answer, follow);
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
      say([messages[error?.code] || messages.unavailable, requestLabel(error?.requestId)].filter(Boolean).join(' '), 'error');
    } finally {
      if (pending === request) { pending = null; idle(); renderConversation(); refocus(selectedQuestion()); }
    }
  };
  askCodex.addEventListener('click', () => sendProvider('Codex'));
  askClaude.addEventListener('click', () => sendProvider('Claude'));
  const stopWaiting = () => { turn++; pending?.abort(); pending = null; idle(); renderConversation(); };
  stop.addEventListener('click', () => { stopWaiting(); say('Stopped waiting. Your question is still here.'); selectedQuestion().focus({preventScroll:true}); });
  // Closing the review by any route drops the preview and its consent, so the next one starts unchecked.
  const clearPreview = () => {preview = null; consent.checked = false; send.disabled = true; previewText.textContent = ''; previewSummary.replaceChildren();};
  const invalidate = () => {closePanel(previewArea, {restoreFocus:false}); clearPreview();};
  previewArea.addEventListener('close', clearPreview);
  const setDefaults = () => {const today = parseDay(ctx.today()); to.value = today === null ? '' : day(today); from.value = today === null ? '' : day(today - 6 * DAY);};
  setDefaults();
  const sayLocal = () => {
    const q = localQuestion.value.replace(/[\r\n\t]+/g, ' ').trim();
    invalidate();
    if (!pending) say('');
    const answer = conversation.ask({question:q, from:from.value, to:to.value, source:source.value});
    if (!q) { say(answer.text, 'error'); localQuestion.focus({preventScroll:true}); return; }
    const asked = !answer.needsClarification;
    if (asked) localQuestion.value = '';
    let range = null;
    if (asked && answer.range) {
      const {from: start, to: end, span} = answer.range;
      range = rangeLabel(`${formatRange(start, end)}, ${span} ${span === 1 ? 'day' : 'days'}`);
      range.classList.add('question-range');
      range.dataset.from = start; range.dataset.to = end;
    }
    const follow = atBottom();
    const card = addTurn('You', asked ? q : '', 'On this Mac', answer.text, range);
    if (answer.action) card.append(node('p', {class:'next-action'}, answer.action));
    const links = group('msg-actions');
    const targets = {today:'Today', journey:'Journey', training:'Training', nutrition:'Nutrition', quit:'Quit', insights:'Insights', trends:'Trends'};
    if (targets[answer.target] && typeof ctx.go === 'function') {
      const link = button(`Open ${targets[answer.target]}`, 'go');
      link.addEventListener('click', () => ctx.go(answer.target));
      links.append(link);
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
        select('openai');
        onlineQuestion.focus({preventScroll:true});
      });
      links.append(fixed);
    }
    if (links.childElementCount) card.append(links);
    reveal(card, follow);
    localQuestion.focus({preventScroll:true});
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
    // Above the trigger in the sticky composer, below it in the page, so the trigger stays put either way.
    previewButton[getComputedStyle(dock).position === 'sticky' ? 'before' : 'after'](previewArea);
    openPanel(previewButton, previewArea);
    // A review taller than the window scrolls inside the composer, with its trigger kept in place.
    composer.scrollTop = composer.scrollHeight;
  };
  for (const input of [from, to, source, onlineQuestion, ...Object.values(share)]) input.addEventListener('input', invalidate);
  for (const input of [from, to]) input.addEventListener('input', () => conversation.setDates());
  const updateSend = () => { send.disabled = !consent.checked || !preview || !!activeRequest; };
  consent.addEventListener('change', updateSend);
  askLocal.addEventListener('click', sayLocal);
  // Enter goes to the selected destination. The OpenAI field is separate and has no Enter action.
  const onEnter = (input, action) => input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    action();
  });
  onEnter(localQuestion, sayLocal);
  onEnter(onlineDraft, () => { if (providers[destination]) sendProvider(providers[destination]); });
  previewButton.addEventListener('click', makePreview);
  cancel.addEventListener('click', () => closePanel(previewArea));
  send.addEventListener('click', async () => {
    if (!preview || !consent.checked || activeRequest) return;
    const payload = preview, current = generation;
    const request = {};
    activeRequest = request;
    previewButton.focus({preventScroll:true});
    invalidate();
    setBusy(send, true);
    status.textContent = 'Waiting for OpenAI…';
    renderConversation();
    try {
      const result = await ctx.ask(payload);
      if (current === generation) {
        const follow = atBottom();
        const answer = addTurn('You shared', payload.question, 'OpenAI', typeof result?.answer === 'string' ? result.answer : 'No answer was available.',
          rangeLabel(formatRange(payload.summary.from, payload.summary.to)));
        if (requestLabel(result?.requestId)) answer.append(node('p', {class:'request-id'}, requestLabel(result.requestId)));
        status.textContent = '';
        reveal(answer, follow);
        refocus(onlineQuestion);
      }
    } catch (error) {
      if (current === generation) status.textContent = ['The request could not be completed. You can continue locally.', requestLabel(error?.requestId)].filter(Boolean).join(' ');
    } finally {
      if (activeRequest === request) {
        activeRequest = null;
        setBusy(send, false);
        updateSend();
        renderConversation();
      }
    }
  });
  reset.addEventListener('click', () => {
    generation++;
    stopWaiting();
    codexContext = null;
    conversation.reset();
    activeRequest = null;
    setBusy(send, false);
    invalidate();
    log.replaceChildren();
    localQuestion.value = onlineDraft.value = '';
    say('');
    onlineQuestion.value = '';
    for (const item of Object.values(share)) item.checked = false;
    source.value = '';
    setDefaults();
    status.textContent = onlineAvailable ? '' : unavailableStatus;
    renderConversation();
    selectedQuestion().focus({preventScroll:true});
  });
  if (!onlineAvailable) {
    status.textContent = unavailableStatus;
    onlineForm.hidden = true;
  }
  render();
  return () => {generation++; turn++; pending?.abort(); pending = null; invalidate(); conversation.reset(); delete host.dataset.destination; host.replaceChildren();};
}
