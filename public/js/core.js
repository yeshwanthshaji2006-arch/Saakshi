// Shared by every screen: what is loaded, page building, server requests,
// short messages and pop-up sheets.

import { TEXT } from './text.js';

export const LANGS = { hi: 'हिंदी', ta: 'தமிழ்', en: 'English' };
const LANG_INDEX = { hi: 0, ta: 1, en: 2 };

export const state = {
  lang: null,
  user: null,
  homes: [],
  month: null, // this month in India, from the server
  canPhone: false,
  demo: null,
  isSwitching: false, // true while changing to another account
  status: { providers: { speech: 'Browser', understanding: 'Rules', phone: 'Simulated' }, supportOn: true, demoOn: false },
  view: 'home',
  recordHome: null,
  recordMonth: null,
};

// One name per open page, so a missed call rings back on the same screen.
export const device = Math.random().toString(36).slice(2);

// t('key', { name }) gives the text in the chosen language.
export function t(key, values = {}) {
  const line = TEXT[key];
  if (!line) throw new Error(`Missing text: ${key}`);
  return line[LANG_INDEX[state.lang || 'en']].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
}

export function saveLang(lang) {
  state.lang = lang;
  document.documentElement.lang = lang;
  try { localStorage.setItem('haazri-lang', lang); } catch { /* private mode: ask again next time */ }
}

export function savedLang() {
  try {
    const lang = localStorage.getItem('haazri-lang');
    return Object.hasOwn(LANGS, lang) ? lang : null;
  } catch {
    return null;
  }
}

// ---- High contrast ----

const root = document.documentElement;
export const isHighContrast = () => root.dataset.contrast === 'high';
export function setContrast(on) {
  root.dataset.contrast = on ? 'high' : 'normal';
  try { localStorage.setItem('saakshi-contrast', root.dataset.contrast); } catch { /* not remembered */ }
}
try { root.dataset.contrast = localStorage.getItem('saakshi-contrast') || 'normal'; } catch { /* use normal */ }

// ---- Loading and error screens ----

export const skeleton = () => el('div', { class: 'screen', 'aria-busy': 'true', 'aria-label': t('loading') },
  el('div', { class: 'skeleton title' }), el('div', { class: 'skeleton tall' }),
  el('div', { class: 'skeleton row-block' }), el('div', { class: 'skeleton row-block' }));

export function errorScreen(message, retry) {
  return el('div', { class: 'screen' }, el('div', { class: 'empty error-state', role: 'alert' }, icon('alert'),
    el('h2', {}, t('could_not_load')), el('p', {}, message), button(t('try_again'), 'primary', retry)));
}

// What each service is using now, and which ones have no key.
export function serviceList() {
  const fallback = { Browser: true, Rules: true };
  return Object.entries(state.status.providers).map(([key, value]) => el('li', { class: fallback[value] || /^Simulated/.test(value) ? '' : 'on' },
    el('i', {}), el('span', {}, el('strong', {}, `${t(`service_${key}`)}: ${value}`), fallback[value] && el('small', { lang: 'en' }, 'key not set, using fallback'))));
}

// ---- Building the page. Text is always added as text, never as HTML ----

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat(3).filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  use.setAttribute('href', `icons.svg#${name}`);
  svg.append(use);
  return svg;
}

export function button(label, style, onclick, iconName, props = {}) {
  return el('button', { type: 'button', class: `btn ${style}`, onclick, ...props }, iconName && icon(iconName), el('span', {}, label));
}

export function iconButton(label, iconName, onclick, style = '') {
  return el('button', { type: 'button', class: `icon-btn ${style}`, 'aria-label': label, title: label, onclick }, icon(iconName));
}

export const main = () => document.getElementById('main');

// ---- Numbers and dates ----

export const rupees = (amount) => `${amount < 0 ? '−' : ''}₹${Math.abs(amount).toLocaleString('en-IN')}`;
const dateFormat = (value, options) => new Intl.DateTimeFormat(`${state.lang || 'en'}-IN`, options).format(new Date(value));
export const monthName = (month) => dateFormat(`${month}-01T00:00:00Z`, { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const dayName = (date) => dateFormat(`${date}T00:00:00Z`, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const timeName = (value) => dateFormat(value, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

// ---- Server requests ----

let onSignedOut = () => {};
export const whenSignedOut = (fn) => { onSignedOut = fn; };

export async function api(url, body) {
  const askedBy = state.user?.id;
  let response;
  try {
    response = await fetch(`/api/${url}`, body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(t('offline'));
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  // A late reply for the previous account must not sign out the new one.
  const isCurrent = !state.isSwitching && state.user?.id === askedBy;
  if (response.status === 401 && state.user && isCurrent && !url.startsWith('auth/')) onSignedOut();
  throw new Error(data.error || t('error'));
}

export async function loadMe() {
  const { user, homes, month, canPhone, demo } = await api('me');
  Object.assign(state, { user, homes, month, canPhone, demo });
  if (!homes.some((h) => h.id === state.recordHome)) state.recordHome = homes[0]?.id || null;
}

// Says what is really wrong when listening fails.
const VOICE_PROBLEMS = ['denied', 'nomic', 'busy', 'insecure', 'unsupported', 'language', 'network', 'taken', 'silent', 'unheard', 'empty'];
export const voiceProblem = (reason) => t(`voice_${VOICE_PROBLEMS.includes(reason) ? reason : 'busy'}`);

// ---- Short messages ----

let toastTimer;
export function toast(message, kind = '') {
  const box = document.getElementById('toast');
  clearTimeout(toastTimer);
  box.className = `toast ${kind}`;
  box.textContent = message;
  // As a popover it sits above open calls and sheets, even when reused.
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  toastTimer = setTimeout(() => box.hidePopover(), 6000);
}

// Runs a button's action once at a time, and shows any problem.
export function action(fn) {
  return async (event) => {
    event.preventDefault?.();
    const form = event.currentTarget;
    const target = form.tagName === 'FORM' ? form.querySelector('[type=submit]') : form;
    if (target.disabled) return;
    target.disabled = true;
    try {
      await fn(event, form);
    } catch (error) {
      toast(error.message, 'bad');
    } finally {
      target.disabled = false;
    }
  };
}

// ---- Pop-up sheets ----

export function sheet(title, ...content) {
  const close = () => dialog.close();
  const dialog = el('dialog', { class: 'sheet', 'aria-label': title, tabIndex: -1 },
    el('header', {}, el('h2', {}, title), iconButton(t('close'), 'close', close)),
    el('div', { class: 'sheet-body' }, content));
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
  document.body.append(dialog);
  dialog.showModal();
  dialog.focus();
  return { dialog, close };
}

export function confirmSheet(title, message, yesLabel, onYes) {
  const { close } = sheet(title, el('p', {}, message), el('div', { class: 'actions' },
    button(yesLabel, 'danger', action(async () => {
      await onYes();
      close();
    })),
    button(t('cancel'), 'quiet', () => close())));
}

export function field(label, input, hint) {
  return el('label', { class: 'field' }, el('span', {}, label), input, hint && el('small', {}, hint));
}

const STATUS_ICONS = { confirmed: 'check', recorded: 'clock', disputed: 'alert', private: 'lock' };
export const statusIcon = (status) => icon(STATUS_ICONS[status]);
export function badge(status) {
  return el('span', { class: `badge ${status}` }, statusIcon(status), t(`status_${status}`));
}
