// Starts the app, shows the right screen, and handles live updates.

import { Voice } from './voice.js';
import { state, device, t, el, icon, api, toast, loadMe, saveLang, savedLang, whenSignedOut } from './core.js';
import { setupWelcome, showLanding, showLanguages, readInviteLink } from './welcome.js';
import { drawScreen, setRefresh, startWorkerCall, answerEntry, forgetScreen } from './screens.js';
import { setupDemo } from './demo.js';
import { ring, isBusy, closeCall } from './call.js';

const TABS = {
  worker: [['home', 'phone', 'tab_call'], ['record', 'calendar', 'tab_record'], ['homes', 'home', 'tab_homes'], ['me', 'person', 'tab_me']],
  employer: [['home', 'bell', 'tab_inbox'], ['record', 'calendar', 'tab_record'], ['homes', 'person', 'tab_workers'], ['me', 'settings', 'tab_me']],
};

let events = null;
const shownNotices = new Set();

function drawTabs() {
  document.body.className = 'signed-in';
  const waiting = state.user.role === 'employer' ? state.homes.reduce((sum, home) => sum + home.waiting, 0) : 0;
  document.getElementById('tabs').replaceChildren(
    el('div', { class: 'brand' }, el('img', { src: 'icon.svg', alt: '', width: 40, height: 40 }), el('div', {}, el('strong', {}, 'Saakshi'), el('small', { lang: 'hi' }, 'साक्षी'))),
    ...TABS[state.user.role].map(([view, iconName, label]) => el('button', {
      type: 'button',
      class: 'tab',
      'aria-current': view === state.view ? 'page' : null,
      onclick: () => {
        state.view = view;
        Voice.stopAll();
        refresh();
        window.scrollTo(0, 0);
      },
    }, icon(iconName), el('span', {}, t(label)), view === 'home' && waiting > 0 && el('b', { class: 'count' }, String(waiting)))),
    el('p', { class: 'live', id: 'live', role: 'status' }, el('i', {}), t('connecting')),
    el('p', { class: 'services' }, ...Object.entries(state.status.providers).map(([key, value]) => el('span', {}, `${t(`service_${key}`)}: ${value}`))));
  document.body.classList.toggle('is-demo', Boolean(state.user.demo));
  showLive();
}

function showLive() {
  const node = document.getElementById('live');
  if (!node) return;
  const on = events?.readyState === EventSource.OPEN;
  node.className = `live ${on ? 'on' : ''}`;
  node.replaceChildren(el('i', {}), t(on ? 'live' : 'connecting'));
}

// Loads fresh data, then redraws. Updates that arrive together share one load.
let refreshing = null;
let refreshAgain = false;
function refresh() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = (async () => {
    do {
      refreshAgain = false;
      if (state.isSwitching) break;
      const userId = state.user?.id;
      try {
        await loadMe();
        drawTabs();
        await drawScreen();
      } catch (error) {
        if (state.user?.id === userId && !state.isSwitching) toast(error.message, 'bad');
      }
    } while (refreshAgain && state.user);
    refreshing = null;
  })();
}

async function ringForEntry(entryId) {
  if (isBusy()) {
    toast(t('new_entry_waiting'));
    return;
  }
  const entry = (await api(`inbox?lang=${state.lang}`)).find((item) => item.entryId === entryId);
  if (!entry || isBusy()) return;
  ring({ title: entry.workerName, subtitle: t('ring_employer'), onAnswer: () => answerEntry(entryId, entry.workerName) });
}

// If the live link drops for a moment, the call back still rings.
let callTimer = null;
let isCheck = false; // the two-day check-in, not a normal call
function ringForWorker() {
  clearTimeout(callTimer);
  callTimer = null;
  if (!isBusy()) ring({ title: 'Saakshi', subtitle: t('ring_worker'), onAnswer: () => startWorkerCall(undefined, isCheck) });
}
function expectCall({ check = false } = {}) {
  isCheck = check;
  clearTimeout(callTimer);
  callTimer = setTimeout(ringForWorker, 5000);
}

function onMessage(message) {
  if (message.type === 'incoming') {
    if (message.device === device && callTimer) ringForWorker();
    return;
  }
  if (message.type === 'phone') {
    toast(t('phone_failed'), 'bad');
    return;
  }
  refresh();
  if (message.type === 'ring') ringForEntry(message.entryId).catch((error) => toast(error.message, 'bad'));
  if (message.type === 'terms' && message.by !== state.user.role) toast(t('new_terms'));
  if (message.type === 'reply') {
    toast(message.line.text, message.status === 'confirmed' ? 'good' : 'bad');
    if (!isBusy()) Voice.speak(message.line.text, state.user.lang);
  }
}

function connect() {
  if (events) events.close();
  events = new EventSource('/api/events');
  events.onmessage = (event) => onMessage(JSON.parse(event.data));
  events.onopen = showLive;
  events.onerror = () => {
    showLive();
    // The server refused, so find out whether this person is still signed in.
    if (events?.readyState === EventSource.CLOSED && state.user) {
      const broken = events;
      setTimeout(() => {
        if (!state.user || state.isSwitching || events !== broken) return;
        api('me').then(connect, () => { if (state.user) setTimeout(connect, 4000); });
      }, 1000);
    }
  };
}

// Opens the app as whoever is now signed in, such as after loading the demo.
async function enterApp({ view = 'home', ...place } = {}) {
  await loadMe();
  saveLang(state.user.lang);
  openApp(view, place);
}

// Changes account with everything from the old one stopped first, so none of
// its requests can arrive after the change. If it fails, the old one resumes.
async function switchAccount(change) {
  state.isSwitching = true;
  events?.close();
  events = null;
  Voice.stopAll();
  clearTimeout(callTimer);
  callTimer = null;
  while (refreshing) await refreshing;
  try {
    return await change();
  } catch (error) {
    if (state.user) connect();
    throw error;
  } finally {
    state.isSwitching = false;
  }
}

function openApp(view = 'home', place = {}) {
  forgetScreen();
  Voice.setup({ sarvam: state.status.providers.speech === 'Sarvam AI' });
  Object.assign(state, { recordMonth: null, ...place, view });
  drawTabs();
  connect();
  refresh();
  window.scrollTo(0, 0);
}

function signedOut() {
  events?.close();
  events = null;
  clearTimeout(callTimer);
  callTimer = null;
  Voice.setup({ sarvam: false });
  state.user = null;
  state.demo = null;
  state.homes = [];
  forgetScreen();
  closeCall();
  document.querySelectorAll('dialog').forEach((dialog) => dialog.close());
  document.getElementById('tabs').replaceChildren();
  showLanding();
}

async function start() {
  state.lang = savedLang();
  setRefresh(refresh, expectCall);
  setupWelcome(() => openApp());
  whenSignedOut(signedOut);
  document.addEventListener('pointerdown', () => Voice.unlock(), { once: true });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  const [status] = await Promise.all([api('status').catch(() => null), readInviteLink()]);
  if (status) state.status = status;
  setupDemo({ enterApp, switchAccount, expectCall });
  Voice.setup({
    sarvam: false, // turned on after signing in, because it needs an account
    notice(key, detail = '') {
      const text = [t(key === 'noVoice' ? 'no_voice' : 'sarvam_down'), detail].filter(Boolean).join(' ');
      if (!shownNotices.has(text)) toast(text);
      shownNotices.add(text);
    },
  });

  if (status?.signedIn) await loadMe().catch((error) => toast(error.message, 'bad'));
  if (state.user) {
    saveLang(state.user.lang);
    openApp();
  } else if (state.lang) {
    saveLang(state.lang);
    showLanding();
  } else showLanguages();
}

start();
