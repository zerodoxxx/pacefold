// Shared behaviours for the components in ui.css. Importable without a DOM so the date helpers can be tested.
import {icon} from './icons.js';

// Keep the recovery instructions in an existing shell resource. An older
// service may refuse every newly added file until the person restarts it.
export function patternRecovery() {
  const details = document.createElement('details');
  details.className = 'pf-explain';
  details.dataset.patternRecovery = '';
  const title = document.createElement('summary');
  title.textContent = 'Extra comparisons couldn’t load. How to restore them';
  const body = document.createElement('div');
  body.className = 'pf-explain__body';
  body.textContent = 'An older service may still be running. Save open edits first. Open Stop Pacefold.command, then reopen Pacefold.app. If you started a foreground session in Terminal, stop it with Control-C and start it again. Use the new address.';
  details.append(title,body);
  details.addEventListener('keydown',event=>{
    if (event.key==='Escape' && details.open) {
      event.preventDefault();
      details.open=false;
      title.focus();
    }
  });
  return details;
}

// Toast: one at a time. A visually hidden live region, present before the first message, carries the announcement.
let region, announcer, current;
const route = () => location.hash.slice(1) || 'today';
function toastRegion() {
  if (region?.isConnected) return region;
  region = document.createElement('div');
  region.className = 'pf-toast-region';
  announcer = document.createElement('span');
  announcer.className = 'pf-visually-hidden';
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');
  region.append(announcer);
  document.body.append(region);
  return region;
}

// With an action the toast stays until dismissed, replaced or the route changes. Without one it times out.
export function toast(message, {actionLabel, onAction, timeout} = {}) {
  current?.dismiss(true);
  const box = document.createElement('div');
  box.className = 'pf-toast';
  const text = document.createElement('span');
  text.textContent = message;
  box.append(text);
  let remaining = actionLabel ? Infinity : timeout ?? 4000;
  let timer, started, returnTo, hovered = false, focused = false, done = false;
  const pause = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    remaining = Math.max(0, remaining - (Date.now() - started));
  };
  const resume = () => {
    if (done || hovered || focused || timer !== undefined || !Number.isFinite(remaining)) return;
    started = Date.now();
    timer = setTimeout(() => dismiss(), remaining);
  };
  const dismiss = (now = false) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (current?.dismiss === dismiss) current = undefined;
    announcer.textContent = '';
    const hadFocus = box.contains(document.activeElement);
    if (!now) box.dataset.leaving = '';
    // Read after the attribute, so this is the leaving duration.
    const leave = now ? 0 : parseFloat(getComputedStyle(box).transitionDuration) * 1000 || 0;
    if (leave) setTimeout(() => box.remove(), leave);
    else box.remove();
    if (hadFocus && returnTo?.isConnected) returnTo.focus();
  };
  if (actionLabel) {
    const action = document.createElement('button');
    action.type = 'button';
    action.textContent = actionLabel;
    // A second click during the leave transition must not run the action twice.
    action.addEventListener('click', () => { if (done) return; dismiss(); onAction?.(); });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'pf-toast__close';
    close.title = 'Dismiss';
    close.setAttribute('aria-label', 'Dismiss');
    close.append(icon('close'));
    close.addEventListener('click', () => dismiss());
    box.append(action, close);
  }
  box.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });
  box.addEventListener('pointerenter', () => { hovered = true; pause(); });
  box.addEventListener('pointerleave', () => { hovered = false; resume(); });
  box.addEventListener('focusin', event => {
    if (!box.contains(event.relatedTarget)) returnTo = event.relatedTarget;
    focused = true;
    pause();
  });
  box.addEventListener('focusout', event => {
    if (box.contains(event.relatedTarget)) return;
    focused = false;
    resume();
  });
  toastRegion().append(box);
  announcer.textContent = actionLabel ? `${message.replace(/[.\s]+$/, '')}. ${actionLabel} available.` : message;
  current = {dismiss, action: !!actionLabel, route: route()};
  resume();
  return dismiss;
}

// Inline panel: rendered in flow, one open per [data-panel-group].
const panels = new WeakMap();
const firstVisible = (root, selector) => [...root.querySelectorAll(selector)].find(element => element.getClientRects().length);
// Open panels. A page that redraws itself reopens its panel on a new element in the same task, before the observer
// forgets the old one. That is not an opening, so it does not animate.
const shown = new Set();
let watch;
// Dropped once it has run, so showing the panel's surroundings again does not replay it.
const entered = ({target, currentTarget}) => { if (target === currentTarget) delete currentTarget.dataset.enter; };
function enter(panel) {
  const redrawn = [...shown].some(other => !other.isConnected && other.className === panel.className);
  shown.add(panel);
  watch ??= new MutationObserver(() => {
    for (const other of shown) if (!other.isConnected) shown.delete(other);
    if (!shown.size) watch.disconnect();
  });
  watch.observe(document.body, {childList: true, subtree: true});
  if (redrawn) return;
  panel.addEventListener('animationend', entered);
  panel.dataset.enter = '';
}

export function openPanel(trigger, panel) {
  const group = panel.closest('[data-panel-group]');
  for (const other of group?.querySelectorAll('.pf-panel') ?? []) {
    if (other !== panel && !other.hidden && other.closest('[data-panel-group]') === group) closePanel(other, {restoreFocus: false});
  }
  let entry = panels.get(panel);
  const opening = !entry;
  if (!entry) {
    entry = {onKey(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closePanel(panel);
    }};
    panel.addEventListener('keydown', entry.onKey);
    panels.set(panel, entry);
  }
  entry.trigger = trigger;
  panel.hidden = false;
  if (opening) enter(panel);
  trigger?.setAttribute('aria-expanded', 'true');
  const target = firstVisible(panel, 'input:not([type=hidden], :disabled), select:not(:disabled), textarea:not(:disabled)')
    ?? firstVisible(panel, 'button:not(:disabled), a[href], summary, [tabindex]:not([tabindex="-1"])');
  if (target) target.focus();
  else { panel.tabIndex = -1; panel.focus(); }
}

// Fires "close" on the panel before focus returns, so a caller can restore a row the panel replaced.
export function closePanel(panel, {restoreFocus = true} = {}) {
  if (panel.hidden) return;
  const entry = panels.get(panel);
  if (entry) panel.removeEventListener('keydown', entry.onKey);
  panels.delete(panel);
  shown.delete(panel);
  delete panel.dataset.enter;
  panel.hidden = true;
  entry?.trigger?.setAttribute('aria-expanded', 'false');
  panel.dispatchEvent(new Event('close'));
  if (restoreFocus && entry?.trigger?.isConnected) entry.trigger.focus();
}

// Checklist: adds the count, bulk actions and a filter above the options already in root.
// Select all and Clear act on the options the filter shows; the count covers every option.
const checklists = new WeakMap();
export function initChecklist(root, {defaults = []} = {}) {
  checklists.get(root)?.abort();
  const listeners = new AbortController(), {signal} = listeners;
  checklists.set(root, listeners);
  root.querySelectorAll('[data-pf-checklist]').forEach(element => element.remove());
  const boxes = () => [...root.querySelectorAll('input[type=checkbox]')];
  const make = (tag, className, textContent = '') => {
    const element = Object.assign(document.createElement(tag), {className, textContent});
    element.dataset.pfChecklist = '';
    return element;
  };
  const header = make('div', 'pf-checklist__header');
  const count = make('p', 'pf-checklist__count');
  count.setAttribute('aria-live', 'polite');
  const update = () => { count.textContent = `${boxes().filter(box => box.checked).length} of ${boxes().length} selected`; };
  const optionOf = box => box.closest('label') ?? box;
  const bulk = (label, wanted, shownOnly) => {
    const button = make('button', 'pf-btn pf-btn--quiet pf-btn--sm', label);
    button.type = 'button';
    button.addEventListener('click', () => {
      for (const box of boxes()) if (!box.disabled && !(shownOnly && optionOf(box).hidden)) box.checked = wanted(box);
      root.dispatchEvent(new Event('change', {bubbles: true}));
    });
    return button;
  };
  header.append(count, bulk('Select all', () => true, true), bulk('Clear', () => false, true));
  if (defaults.length) header.append(bulk('Defaults', box => defaults.includes(box.value)));
  for (const box of boxes()) optionOf(box).hidden = false;
  root.querySelectorAll('.pf-checklist__group').forEach(group => { group.hidden = false; });
  const added = [header];
  if (boxes().length > 12) {
    const filter = make('input', 'pf-checklist__filter');
    Object.assign(filter, {type: 'search', placeholder: 'Filter', autocomplete: 'off'});
    filter.setAttribute('aria-label', 'Filter options');
    const empty = make('p', 'pf-checklist__empty', 'No matches');
    empty.hidden = true;
    const apply = () => {
      const query = filter.value.trim().toLocaleLowerCase();
      let shown = 0;
      for (const box of boxes()) {
        const item = optionOf(box);
        item.hidden = !!query && !item.textContent.toLocaleLowerCase().includes(query);
        if (!item.hidden) shown++;
      }
      for (const group of root.querySelectorAll('.pf-checklist__group')) group.hidden = !group.querySelector('label:not([hidden])');
      empty.hidden = shown > 0;
    };
    // Typing a filter is not a change to the selection.
    filter.addEventListener('input', event => { event.stopPropagation(); apply(); });
    filter.addEventListener('change', event => event.stopPropagation());
    filter.addEventListener('keydown', event => {
      if (event.key === 'Enter') event.preventDefault();
      if (event.key !== 'Escape' || !filter.value) return;
      event.preventDefault();
      event.stopPropagation();
      filter.value = '';
      apply();
    });
    added.push(filter, empty);
  }
  const legend = root.querySelector(':scope > legend');
  if (legend) legend.after(...added); else root.prepend(...added);
  root.addEventListener('change', update, {signal});
  update();
}

// Human dates. 'YYYY-MM-DD' is a local calendar day; noon keeps it clear of daylight-saving gaps.
function localDay(iso) {
  const match = typeof iso === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day, 12);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}
const dayFormat = withYear => new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', ...(withYear ? {year: 'numeric'} : {})});

export function formatDay(iso, {now = new Date()} = {}) {
  const date = localDay(iso);
  return date ? dayFormat(date.getFullYear() !== now.getFullYear()).format(date) : iso;
}

export function formatRange(isoStart, isoEnd, {now = new Date()} = {}) {
  const start = localDay(isoStart), end = localDay(isoEnd);
  if (!start || !end) return `${isoStart} – ${isoEnd}`;
  return dayFormat([start, end].some(date => date.getFullYear() !== now.getFullYear())).formatRange(start, end);
}

function flag(control, invalid) {
  const id = control.closest?.('.pf-field')?.querySelector('.pf-field__error')?.id;
  if (invalid === ('pfInvalid' in control.dataset)) return;
  const described = (control.getAttribute('aria-describedby') || '').split(' ').filter(item => item && item !== id);
  if (invalid) {
    control.dataset.pfInvalid = '';
    control.setAttribute('aria-invalid', 'true');
    if (id) described.push(id);
  } else {
    delete control.dataset.pfInvalid;
    control.removeAttribute('aria-invalid');
  }
  if (described.length) control.setAttribute('aria-describedby', described.join(' '));
  else control.removeAttribute('aria-describedby');
}

export function refreshFieldValidity(control) {
  flag(control, !control.validity.valid);
}

if (typeof document !== 'undefined') {
  toastRegion();
  // Escape reaches a message without buttons from anywhere; one with an action only from inside it.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !current || current.action) return;
    event.preventDefault();
    current.dismiss();
  });
  window.addEventListener('hashchange', () => { if (current?.action && current.route !== route()) current.dismiss(true); });
  document.addEventListener('click', event => {
    if (!event.target.closest?.('.pf-btn[aria-busy="true"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  // Field errors appear after blur or a submit attempt, and are linked to the control only while shown.
  const inField = control => control.validity && control.closest?.('.pf-field');
  document.addEventListener('focusout', ({target}) => { if (inField(target) && target.matches(':user-invalid')) flag(target, true); });
  document.addEventListener('invalid', ({target}) => { if (inField(target)) flag(target, true); }, true);
  document.addEventListener('input', ({target}) => { if (inField(target) && target.validity.valid) flag(target, false); });
}
