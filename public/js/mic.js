// Shows what the microphone and speech recogniser are really doing.

import { Voice } from './voice.js';
import { LANGS, state, el, voiceProblem, t } from './core.js';

const $ = (id) => document.getElementById(id);
const HELLO = {
  hi: 'नमस्ते। अपने काम के बारे में बताइए।', ta: 'வணக்கம். உங்கள் வேலையைப் பற்றிச் சொல்லுங்கள்.', en: 'Hello. Please tell me about your work.',
};
state.lang = 'en'; // the messages on this page are in English
let lang = 'hi';
let started = 0;
let busy = false;
let loudest = 0;
let engine = 'Chrome';
let aiProblem = '';

const seconds = () => ((performance.now() - started) / 1000).toFixed(2);
function log(text) {
  $('log').append(el('li', {}, `${seconds()} s: ${text}`));
  $('log').scrollTop = $('log').scrollHeight;
}

async function showFacts() {
  const voice = await Voice.voiceName(lang);
  const rows = [
    ['Secure page (needed for the mic)', window.isSecureContext ? 'Yes' : 'No. Use localhost or https'],
    ['Words are recognised by', Voice.canListen() ? engine : 'Nothing available. Use Chrome'],
    [`Voice for ${LANGS[lang]}`, voice || 'None. Saakshi shows its words instead'],
    ['Microphone in use', Voice.micName() || 'Shown after you start'],
    ['Loudest sound heard', loudest ? `${Math.round(loudest * 1000) / 10}%` : 'None yet'],
  ];
  $('facts').replaceChildren(...rows.map(([label, value]) => el('div', {}, el('dt', {}, label), el('dd', {}, value))));
}

function showLanguages() {
  $('languages').replaceChildren(...Object.entries(LANGS).map(([code, name]) => el('button', {
    type: 'button',
    lang: code,
    'aria-pressed': String(code === lang),
    onclick: () => {
      if (busy) return;
      lang = code;
      showLanguages();
      showFacts();
    },
  }, name)));
}

Voice.setLevel((level) => {
  loudest = Math.max(loudest, level);
  $('level').style.width = `${Math.min(100, level * 500)}%`;
});

async function checkEngine() {
  const response = await fetch('/api/status').catch(() => null);
  const status = response?.ok ? await response.json() : null;
  const hasKey = status?.providers.speech === 'Sarvam AI';
  Voice.setup({
    sarvam: Boolean(hasKey && status.signedIn),
    notice(key, detail) {
      if (key !== 'sarvamDown') return;
      aiProblem = detail || 'It could not be reached.';
      log(`Sarvam AI did not work. ${aiProblem}`);
    },
  });
  if (!hasKey) engine = 'Chrome only (no Sarvam AI key)';
  else engine = status.signedIn ? 'Sarvam AI' : 'Chrome only. Sign in to Saakshi to test Sarvam AI';
}

$('sample').addEventListener('click', async () => {
  if (busy) return;
  Voice.unlock();
  busy = true;
  loudest = 0;
  let url = null;
  try {
    $('status').textContent = 'Recording for 4 seconds. Speak now…';
    url = URL.createObjectURL(await Voice.recordSample(4000));
    $('status').textContent = 'Playing it back. Is your voice clear?';
    const audio = new Audio(url);
    await audio.play();
    await new Promise((resolve) => {
      audio.onended = resolve;
      audio.onerror = resolve;
    });
    $('status').textContent = 'If that was quiet, broken or silent, try another microphone. If it was clear, the microphone is fine.';
  } catch (error) {
    $('status').textContent = voiceProblem(error.message);
  }
  if (url) URL.revokeObjectURL(url);
  await showFacts();
  busy = false;
});

$('listen').addEventListener('click', async () => {
  if (busy) {
    Voice.stopAll();
    return;
  }
  Voice.unlock();
  busy = true;
  started = performance.now();
  loudest = 0;
  let updates = 0;
  aiProblem = '';
  const usesAI = Voice.usesAI();
  $('log').replaceChildren();
  $('words').textContent = '';
  $('listen').textContent = 'Stop';
  Voice.holdMic(); // the same as a real call
  try {
    const text = await Voice.listen(lang, {
      onState(mode) {
        $('status').textContent = t(mode);
        log(t(mode));
        if (mode === 'listening') showFacts();
      },
      onPartial(words) {
        updates += 1;
        $('words').textContent = words;
        log(`Live words: ${words}`);
      },
    });
    $('words').textContent = text;
    $('status').textContent = aiProblem
      ? `Sarvam AI did not work, so Chrome’s words were used. ${aiProblem}`
      : `It works with ${usesAI ? 'Sarvam AI' : 'Chrome'}. ${updates} live updates, finished in ${seconds()} seconds.`;
    log(`Final words: ${text}`);
  } catch (error) {
    const message = error.message === 'stopped' ? 'Stopped.' : [aiProblem && `Sarvam AI did not work. ${aiProblem}`, voiceProblem(error.message)].filter(Boolean).join(' ');
    $('status').textContent = message;
    log(`${message} (${error.message})`);
  }
  await showFacts();
  Voice.releaseMic();
  busy = false;
  $('listen').textContent = 'Start speaking';
});

$('speak').addEventListener('click', async () => {
  if (busy) return;
  Voice.unlock();
  started = performance.now();
  $('log').replaceChildren();
  const voice = await Voice.voiceName(lang);
  log(voice ? `Speaking with ${voice}` : `There is no voice for ${LANGS[lang]} on this device`);
  await Voice.speak(HELLO[lang], lang);
  log('Finished speaking');
});

showLanguages();
checkEngine().catch(() => {}).then(showFacts);
