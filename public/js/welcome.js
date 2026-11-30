// Before signing in: the first page, the try-it box, sign-up and sign-in.

import { Voice } from './voice.js';
import { LANGS, state, t, el, icon, button, iconButton, api, action, main, saveLang, toast, loadMe, voiceProblem, isHighContrast, setContrast } from './core.js';
import { detailCards } from './call.js';

let openApp = () => {};
let invite = null; // { code, workerName } when someone opened an invite link

export function setupWelcome(onSignedIn) {
  openApp = onSignedIn;
}

export const pendingInvite = () => invite;
export const clearInvite = () => { invite = null; };

export async function readInviteLink() {
  const code = new URLSearchParams(window.location.hash.slice(1)).get('join');
  if (!code) return;
  window.history.replaceState(null, '', window.location.pathname);
  try {
    invite = { code, ...await api('invites/open', { code }) };
  } catch (error) {
    toast(error.message, 'bad');
  }
}

function languageRow(onPick) {
  return el('div', { class: 'languages', role: 'group', 'aria-label': 'Language' }, Object.entries(LANGS).map(([lang, name]) => (
    el('button', { type: 'button', lang, 'aria-pressed': String(lang === state.lang), onclick: () => onPick(lang) }, name))));
}

// ---- First choice of language. Each button says its own prompt aloud ----

export function showLanguages() {
  const prompts = { hi: 'हिंदी के लिए यह बटन दबाइए।', ta: 'தமிழுக்கு இந்தப் பொத்தானை அழுத்துங்கள்.', en: 'For English, press this button.' };
  document.body.className = 'guest';
  main().replaceChildren(el('section', { class: 'language-page' },
    el('img', { src: 'icon.svg', alt: '', width: 72, height: 72 }),
    el('h1', {}, 'Saakshi'),
    el('p', { class: 'scripts', 'aria-hidden': 'true' }, 'साक्षी · சாட்சி'),
    el('p', { class: 'tagline', lang: 'en' }, 'Her work, witnessed. Her voice, heard.'),
    Object.entries(LANGS).map(([lang, name]) => el('div', { class: 'language-choice', lang },
      el('button', {
        type: 'button',
        class: 'language-name',
        onclick: () => {
          Voice.unlock();
          saveLang(lang);
          showLanding();
        },
      }, name),
      iconButton(`${name}: ${prompts[lang]}`, 'sound', () => {
        Voice.unlock();
        Voice.speak(prompts[lang], lang);
      }, 'big')))));
}

// ---- First page ----

export function showLanding() {
  Voice.stopAll();
  document.body.className = 'guest';
  const step = (number, iconName, title, text) => el('li', {},
    el('span', { class: 'step-icon' }, icon(iconName)), el('h3', {}, `${number}. ${title}`), el('p', {}, text));
  main().replaceChildren(
    el('header', { class: 'site-top' },
      el('a', { class: 'brand', href: './' }, el('img', { src: 'icon.svg', alt: '', width: 40, height: 40 }), el('strong', {}, 'Saakshi')),
      el('div', { class: 'top-tools' },
        languageRow((lang) => {
          saveLang(lang);
          showLanding();
        }),
        contrastButton())),
    el('section', { class: 'hero' },
      el('div', { class: 'hero-text' },
        invite && el('p', { class: 'invite-note' }, icon('link'), t('invited', { name: invite.workerName })),
        el('p', { class: 'eyebrow' }, 'साक्षी · Saakshi · சாட்சி'),
        el('h1', {}, t('hero_title')),
        el('p', { class: 'lead' }, t('hero_text')),
        el('div', { class: 'actions' },
          button(t('get_started'), 'primary big', () => showSignUp(), 'phone'),
          button(t('sign_in'), 'quiet big', () => showSignIn()))),
      tryBox()),
    el('section', { class: 'steps' },
      el('h2', {}, t('how_title')),
      el('ol', {},
        step(1, 'mic', t('how1_title'), t('how1_text')),
        step(2, 'lock', t('how2_title'), t('how2_text')),
        step(3, 'check', t('how3_title'), t('how3_text')))),
    el('section', { class: 'why' },
      el('p', { class: 'why-number' }, '66.5', el('small', {}, t('million'))),
      el('div', {}, el('p', {}, t('why_text')),
        el('a', { href: 'https://www.ilo.org/node/747726', target: '_blank', rel: 'noopener noreferrer' }, t('why_source')))),
    el('nav', { class: 'site-links', 'aria-label': 'More' },
      el('a', { href: 'mic.html' }, t('voice_check')),
      el('a', { href: 'check.html' }, t('system_check')),
      state.status.supportOn && el('a', { href: 'desk.html' }, t('desk'))));
}

function contrastButton() {
  const node = iconButton(t('high_contrast'), 'contrast', () => {
    setContrast(!isHighContrast());
    node.setAttribute('aria-pressed', String(isHighContrast()));
  });
  node.setAttribute('aria-pressed', String(isHighContrast()));
  return node;
}

// Speak or type anything. The result comes from the live parser.
function tryBox() {
  const result = el('div', { class: 'try-result', 'aria-live': 'polite' }, el('p', { class: 'muted' }, t('try_empty')));
  const input = el('input', { type: 'text', maxLength: 300, autocomplete: 'off', placeholder: t('try_hint'), 'aria-label': t('try_title') });
  let typing = null;
  let request = 0;

  async function understand() {
    const text = input.value.trim();
    request += 1;
    const mine = request;
    if (!text) {
      result.replaceChildren(el('p', { class: 'muted' }, t('try_empty')));
      return;
    }
    try {
      const data = await api('understand', { text, lang: state.lang });
      if (mine !== request) return;
      const next = data.missing[0];
      result.replaceChildren(
        detailCards(data, ['home']),
        el('p', { class: 'try-says' }, data.summary || t(next ? `try_ask_${next}` : 'try_ask_type')),
        el('small', { class: 'muted' }, t('try_time', { ms: Math.max(0.1, data.ms).toFixed(1) })));
    } catch (error) {
      if (mine === request) toast(error.message, 'bad');
    }
  }

  // Also runs on each live word, so the details fill in while she speaks.
  function understandSoon() {
    clearTimeout(typing);
    typing = setTimeout(understand, 250);
  }

  const mic = micButton(t('try_speak'), input, understand, understandSoon);

  input.addEventListener('input', understandSoon);
  return el('section', { class: 'try-box' },
    el('h2', {}, t('try_title')),
    el('div', { class: 'try-input' }, input, mic),
    result,
    el('small', { class: 'muted' }, t('try_note')));
}

// ---- Sign-up and sign-in: one spoken question on each screen ----

function askScreen({ question, hint, step, total, content, onBack }) {
  Voice.stopAll();
  main().replaceChildren(el('section', { class: 'ask' },
    el('div', { class: 'ask-top' },
      iconButton(t('back'), 'back', onBack),
      el('div', { class: 'dots', role: 'img', 'aria-label': `${step} / ${total}` },
        Array.from({ length: total }, (_, i) => el('i', { class: i < step ? 'done' : '' }))),
      iconButton(t('listen'), 'sound', () => {
        Voice.unlock();
        Voice.speak(question, state.lang);
      })),
    el('h1', {}, question),
    hint && el('p', { class: 'muted' }, hint),
    content));
  Voice.speak(question, state.lang);
  window.scrollTo(0, 0);
}

function askRole(onPick, onBack, total) {
  const card = (role, iconName) => el('button', { type: 'button', class: 'role-card', onclick: () => onPick(role) },
    icon(iconName), el('strong', {}, t(`role_${role}`)), el('span', {}, t(`role_${role}_text`)));
  askScreen({ question: t('ask_role'), step: 1, total, onBack, content: el('div', { class: 'roles' }, card('worker', 'task'), card('employer', 'home')) });
}

// A microphone button that fills a text box live. Tap again to stop.
function micButton(label, input, onSpoken, onPartial = () => {}) {
  const mic = iconButton(label, 'mic', async () => {
    if (mic.classList.contains('on')) {
      Voice.stopListening();
      return;
    }
    Voice.unlock();
    mic.classList.add('on');
    const { placeholder } = input;
    const before = input.value;
    input.value = '';
    Voice.setLevel((level) => mic.style.setProperty('--level', Math.min(1, level * 9).toFixed(2)));
    try {
      const words = await Voice.listen(state.lang, {
        onState: (mode) => { input.placeholder = t(mode); },
        onPartial: (partial) => {
          input.value = partial;
          onPartial();
        },
      });
      input.value = words;
      onSpoken(words);
    } catch (error) {
      if (!input.value) input.value = before;
      if (error.message !== 'stopped') toast(voiceProblem(error.message), 'bad');
    }
    input.placeholder = placeholder;
    mic.classList.remove('on');
  }, 'mic-btn');
  return mic;
}

export function voiceInput(props, onSpoken = () => {}) {
  const input = el('input', { type: 'text', autocomplete: 'off', required: true, ...props });
  return { input, node: el('div', { class: 'voice-input' }, input, micButton(t('speak'), input, onSpoken)) };
}

function askName(onDone, onBack, step, total) {
  const { input, node } = voiceInput({ maxLength: 40, autocomplete: 'name', 'aria-label': t('ask_name') });
  askScreen({
    question: t('ask_name'), step, total, onBack,
    content: el('form', { class: 'ask-form', onsubmit: action(async () => onDone(input.value.trim())) },
      node, el('button', { type: 'submit', class: 'btn primary big wide' }, t('next'))),
  });
}

// Large number keys that work with a thumb, a keyboard or a password manager.
function numberPad({ length, secret, label, autocomplete, name }) {
  const input = el('input', {
    type: secret ? 'password' : 'tel', inputMode: 'numeric', maxLength: length, required: true, class: 'pad-value', 'aria-label': label, autocomplete, name,
  });
  const key = (value) => el('button', { type: 'button', onclick: () => { if (input.value.length < length) input.value += value; } }, value);
  return {
    input,
    node: el('div', { class: 'pad' }, input,
      el('div', { class: 'pad-keys' }, [...'123456789'].map(key), el('span', {}), key('0'),
        iconButton(t('delete_one'), 'erase', () => { input.value = input.value.slice(0, -1); }))),
  };
}

function askNumber({ question, hint, length, secret, autocomplete, step, total, onDone, onBack, label = t('next') }) {
  const pad = numberPad({ length, secret, label: question, autocomplete, name: secret ? 'pin' : 'phone' });
  askScreen({
    question, hint, step, total, onBack,
    content: el('form', {
      class: 'ask-form',
      onsubmit: action(async () => {
        const digits = pad.input.value.replace(/\D/g, '');
        if (secret ? digits.length !== length : digits.length < 10) throw new Error(t(secret ? 'pin_short' : 'phone_short'));
        await onDone(digits);
      }),
    }, pad.node, el('button', { type: 'submit', class: 'btn primary big wide' }, label)),
  });
}

async function finishSignIn() {
  await loadMe();
  saveLang(state.user.lang);
  openApp();
}

export function showSignUp() {
  Voice.unlock();
  const total = 4;
  let role = invite ? 'employer' : null;
  let name = '';
  let phone = '';
  const first = () => (invite ? nameStep() : askRole((picked) => {
    role = picked;
    nameStep();
  }, showLanding, total));
  const nameStep = () => askName((value) => {
    name = value;
    phoneStep();
  }, invite ? showLanding : first, 2, total);
  const phoneStep = () => askNumber({
    question: t('ask_phone'), hint: t('phone_hint'), length: 10, autocomplete: 'tel-national', step: 3, total, onBack: nameStep,
    onDone: (value) => {
      phone = value;
      pinStep();
    },
  });
  const pinStep = () => askNumber({
    question: t('ask_new_pin'), hint: t('pin_hint'), length: 6, secret: true, autocomplete: 'new-password', step: 4, total, onBack: phoneStep,
    label: t('create_account'),
    onDone: async (pin) => {
      await api('auth/signup', { role, name, phone, pin, lang: state.lang });
      await finishSignIn();
    },
  });
  first();
}

export function showSignIn() {
  Voice.unlock();
  const total = 3;
  let role = invite ? 'employer' : null;
  let phone = '';
  const roleStep = () => askRole((picked) => {
    role = picked;
    phoneStep();
  }, showLanding, total);
  const phoneStep = () => askNumber({
    question: t('ask_phone'), length: 10, autocomplete: 'tel-national', step: 2, total, onBack: invite ? showLanding : roleStep,
    onDone: (value) => {
      phone = value;
      pinStep();
    },
  });
  const pinStep = () => askNumber({
    question: t('ask_pin'), length: 6, secret: true, autocomplete: 'current-password', step: 3, total, onBack: phoneStep, label: t('sign_in'),
    onDone: async (pin) => {
      await api('auth/signin', { role, phone, pin });
      await api('me/settings', { lang: state.lang });
      await finishSignIn();
    },
  });
  if (invite) phoneStep();
  else roleStep();
}
