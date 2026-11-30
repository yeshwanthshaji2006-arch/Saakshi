// The full-screen call. Every spoken step uses it: a worker's entry, an
// employer's reply, agreeing terms, and making a certificate. Voice comes
// first, and typing is always there as a backup.

import { Voice } from './voice.js';
import { el, icon, button, iconButton, state, t, toast, api, dayName, rupees, voiceProblem } from './core.js';

const DETAIL_ICONS = { home: 'home', task: 'task', hours: 'clock', amount: 'rupee', paid: 'rupee', date: 'calendar' };
const FIELDS = {
  work: ['home', 'task', 'hours', 'date'],
  leave: ['home', 'paid', 'date'],
  advance: ['home', 'amount', 'date'],
  payment: ['home', 'amount', 'date'],
};

let current = null; // the open call or ringing screen

export const isBusy = () => Boolean(current);

export function closeCall() {
  if (current) current.close();
}

export function showDetail(field, value) {
  if (value === null || value === undefined) return null;
  if (field === 'task') return value.split('+').map((task) => t(`task_${task}`)).join(', ');
  if (field === 'hours') return t('hours_count', { n: value });
  if (field === 'amount') return rupees(value);
  if (field === 'paid') return t(value ? 'paid_yes' : 'paid_no');
  if (field === 'date') return dayName(value);
  return value;
}

// The details Saakshi has understood so far. Missing ones stay empty.
export function detailCards(draft, skip = []) {
  const fields = (FIELDS[draft.type] || FIELDS.work).filter((name) => !skip.includes(name));
  return el('dl', { class: 'details' }, fields.map((name) => {
    const value = showDetail(name, draft[name]);
    return el('div', { class: value === null ? 'detail' : 'detail known' },
      icon(value === null ? DETAIL_ICONS[name] : 'check'),
      el('dt', {}, t(`field_${name}`)),
      el('dd', {}, value ?? '—'));
  }));
}

function openScreen(className, label, content) {
  closeCall();
  Voice.stopAll();
  const screen = { open: true, close: () => {} };
  // The screen itself takes focus, so no button starts out highlighted.
  const dialog = el('dialog', { class: `call ${className}`, 'aria-label': label, tabIndex: -1 }, content);
  screen.close = () => {
    if (!screen.open) return;
    screen.open = false;
    if (current === screen) current = null;
    Voice.stopAll();
    dialog.close();
    dialog.remove();
    screen.onclose?.();
  };
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    screen.close();
  });
  document.body.append(dialog);
  dialog.showModal();
  dialog.focus();
  current = screen;
  return screen;
}

// The incoming call. It rings until someone answers or declines.
export function ring({ title, subtitle, onAnswer }) {
  const screen = openScreen('ringing', title, [
    el('p', { class: 'call-kicker' }, t('incoming')),
    el('div', { class: 'orb ringing-orb' }, icon('phone')),
    el('h2', { class: 'caller' }, title),
    el('p', { class: 'call-sub' }, subtitle),
    el('div', { class: 'ring-actions' },
      button(t('later'), 'decline', () => screen.close(), 'hangup'),
      button(t('answer'), 'accept', () => {
        screen.close();
        onAnswer();
      }, 'phone')),
  ]);
  const timer = setTimeout(() => screen.close(), 45000);
  screen.onclose = () => clearTimeout(timer);
  Voice.startRing();
}

// Runs a spoken conversation.
//   start()            -> { lines, done, expect, choices, draft }
//   turn(text, typed)  -> the same
//   onEnd(lastResult)  -> called once, also when the person hangs up
export async function runCall({ title, start, turn, onEnd = () => {} }) {
  Voice.unlock();
  const orb = el('button', { type: 'button', class: 'orb', 'aria-label': t('tap_mic'), onclick: tapMic }, icon('mic'));
  const status = el('p', { class: 'call-status', role: 'status' });
  const heard = el('p', { class: 'bubble mine call-heard', 'aria-live': 'polite' });
  // What was said stays only until this call closes. It is never saved here.
  const chat = el('div', { class: 'chat', 'aria-live': 'polite' }, heard);
  const wave = el('div', { class: 'wave', 'aria-hidden': 'true' }, Array.from({ length: 5 }, () => el('i', {})));
  const STEPS = ['ringing', 'listening', 'saving'];
  const steps = el('ol', { class: 'call-steps' }, STEPS.map((name) => el('li', {}, t(`step_${name}`))));
  const details = el('div', { class: 'call-details' });
  const choices = el('div', { class: 'call-choices' });
  const input = el('input', { type: 'text', maxLength: 400, autocomplete: 'off', placeholder: t('type_here'), 'aria-label': t('type_here') });
  const form = el('form', { class: 'call-form', hidden: true, onsubmit: sendTyped }, input,
    el('button', { type: 'submit', class: 'icon-btn send', 'aria-label': t('send') }, icon('send')));
  const typeButton = button(t('type_instead'), 'ghost', () => {
    showTyping();
    input.focus();
  }, 'keyboard');

  const screen = openScreen('talking', title, [
    el('header', { class: 'call-top' }, el('strong', {}, title), iconButton(t('hang_up'), 'hangup', () => screen.close(), 'hang')),
    steps,
    el('div', { class: 'call-main' }, details, chat),
    el('footer', { class: 'call-bottom' }, wave, orb, status, choices, form, typeButton),
  ]);

  let failures = 0;
  let listenTurn = 0;
  let resolveAnswer = null;
  let last = null;
  let wantsToSpeak = false; // she tapped the mic while Saakshi was speaking

  function setStep(current) {
    [...steps.children].forEach((node, i) => {
      node.className = i < current ? 'done' : '';
      if (i === current) node.setAttribute('aria-current', 'step');
      else node.removeAttribute('aria-current');
    });
  }

  function addBubble(side, text, english = '') {
    chat.querySelector('.call-line')?.classList.remove('call-line');
    heard.before(el('div', { class: `bubble ${side}` },
      el('p', { class: side === 'theirs' ? 'call-line' : '' }, text), english && el('small', { lang: 'en' }, english)));
    heard.textContent = '';
    scrollDown();
  }
  const scrollDown = () => { chat.parentElement.scrollTop = chat.parentElement.scrollHeight; };

  function setMode(mode) {
    orb.className = `orb ${mode}`;
    wave.className = `wave ${mode}`;
    orb.disabled = !['ready', 'speaking'].includes(mode) || !Voice.canListen();
    status.textContent = mode === 'ready' ? t(Voice.canListen() ? 'tap_mic' : 'voice_off') : t(mode);
    choices.inert = !resolveAnswer;
    input.disabled = !resolveAnswer;
  }

  // Tapping while Saakshi speaks skips the rest and starts listening.
  function tapMic() {
    if (!orb.classList.contains('speaking')) {
      hear();
      return;
    }
    wantsToSpeak = true;
    Voice.stopSpeaking();
  }

  function showTyping() {
    form.hidden = false;
    typeButton.hidden = true;
  }

  // A fresh answer: { text, typed }. A tap counts as typed, not spoken.
  function waitForAnswer() {
    return new Promise((resolve) => {
      resolveAnswer = resolve;
      input.value = '';
      heard.textContent = '';
      if (Voice.canListen() && (failures < 2 || wantsToSpeak)) hear();
      else {
        showTyping();
        setMode('ready');
      }
    });
  }

  function give(text, typed) {
    const resolve = resolveAnswer;
    if (!resolve) return;
    resolveAnswer = null;
    listenTurn += 1;
    Voice.stopListening();
    addBubble('mine', text);
    setMode('thinking');
    resolve({ text, typed });
  }

  function sendTyped(event) {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || !resolveAnswer) return;
    failures = 2; // typing was chosen, so do not open the mic automatically
    give(text, true);
  }

  async function hear() {
    if (!resolveAnswer || !screen.open) return;
    listenTurn += 1;
    const mine = listenTurn;
    const active = () => screen.open && mine === listenTurn && resolveAnswer;
    wantsToSpeak = false;
    Voice.setLevel((level) => {
      const value = Math.min(1, level * 9).toFixed(2);
      orb.style.setProperty('--level', value);
      wave.style.setProperty('--level', value);
    });
    try {
      const text = await Voice.listen(state.lang, {
        quick: last?.expect === 'yesno',
        onPartial: (words) => {
          if (!active()) return;
          heard.textContent = words;
          scrollDown();
        },
        onState: (mode) => { if (active()) setMode(mode); },
      });
      if (!active()) return;
      failures = 0;
      give(text, false);
    } catch (error) {
      if (!active()) return;
      if (error.message === 'stopped') {
        setMode('ready');
        return;
      }
      // Asking again only helps when nothing was heard. Anything else needs fixing.
      failures = ['empty', 'unheard'].includes(error.message) ? failures + 1 : 2;
      if (failures >= 2) {
        showTyping();
        setMode('ready');
        heard.textContent = '';
        status.textContent = voiceProblem(error.message);
        return;
      }
      setMode('speaking');
      addBubble('theirs', t('not_heard'));
      await Voice.speak(t('not_heard'), state.lang);
      if (active()) hear();
    }
  }

  function showChoices({ expect, choices: names = [] }) {
    const options = expect === 'yesno'
      ? [button(t('yes'), 'choice yes', () => give(t('yes'), true), 'check'), button(t('no'), 'choice no', () => give(t('no'), true), 'close')]
      : names.map((name) => button(name, 'choice', () => give(name, true), 'home'));
    choices.replaceChildren(...options);
  }

  async function showResult(result) {
    last = result;
    details.replaceChildren(...(result.draft?.type ? [detailCards(result.draft)] : []));
    showChoices(result.done ? {} : result);
    heard.textContent = '';
    wantsToSpeak = false;
    setStep(result.done ? 2 : 1);
    for (const item of result.lines) {
      if (!screen.open) return;
      addBubble('theirs', item.text, state.lang !== 'en' && item.english !== item.text ? item.english : '');
      if (wantsToSpeak) continue; // still shows the last line, which is the question
      setMode('speaking');
      await Voice.speak(item.text, state.lang);
    }
  }

  screen.onclose = () => {
    Voice.releaseMic();
    onEnd(last);
  };
  Voice.holdMic(); // ready before the first question, so the first words are not lost
  setMode('thinking');
  setStep(0);
  try {
    await showResult(await start());
    while (screen.open && !last.done) {
      const { text, typed } = await waitForAnswer();
      if (!screen.open) return;
      await showResult(await turn(text, typed));
    }
  } catch (error) {
    if (screen.open) toast(error.message, 'bad');
  }
  screen.close();
}

// ---- The calls people make ----

export function workerCall({ entryId, check = false, onEnd }) {
  let sessionId;
  return runCall({
    title: 'Saakshi',
    onEnd,
    async start() {
      const result = await api('call/start', { lang: state.lang, entryId, check });
      ({ sessionId } = result);
      return result;
    },
    turn: (text) => api('call/turn', { sessionId, text }),
  });
}

export function employerCall({ entryId, title, dispute = false, onEnd }) {
  let sessionId;
  return runCall({
    title,
    onEnd,
    async start() {
      const result = await api('reply/start', { lang: state.lang, entryId, dispute });
      ({ sessionId } = result);
      return result;
    },
    turn: (text, typed) => api('reply/turn', { sessionId, text, typed }),
  });
}

// A single yes-or-no question. An unclear answer is asked once more, then
// left unanswered. Returns the last server result through onEnd.
function yesNoCall({ title, line, send, onEnd }) {
  let tries = 0;
  let outcome = null;
  return runCall({
    title,
    onEnd: () => onEnd(outcome),
    start: async () => ({ lines: [line], expect: 'yesno' }),
    async turn(text, typed) {
      const result = await send(text, typed);
      tries += 1;
      if (result.outcome !== 'unclear') outcome = result;
      return { lines: [result.line], expect: 'yesno', done: result.outcome !== 'unclear' || tries >= 2 };
    },
  });
}

export async function termsCall(home, onEnd) {
  const { termsId, line } = await api(`homes/${home.id}/terms?lang=${state.lang}`);
  return yesNoCall({
    title: t('terms_title'),
    line,
    send: (words, typed) => api(`homes/${home.id}/terms/${termsId}`, { words, typed, lang: state.lang }),
    onEnd,
  });
}

export function certificateCall({ homeId, month, line, onEnd }) {
  return yesNoCall({
    title: t('certificate'),
    line,
    send: (words) => api('certificates', { homeId, month, words, lang: state.lang }),
    onEnd,
  });
}
