'use strict';
// The private safety signal. Fixed text matching only: no AI, and no guessing
// from emotion. The sentences stay on the server. They are never sent to the
// ledger, the work parser or an LLM.

const { normalise } = require('./text');

const MATCH_RATIO = 0.85;
const PRIVATE_RATIO = 0.6;

const SENTENCES = [
  'kal steel ke dibbe saaf karungi',
  'कल स्टील के डिब्बे साफ़ करूँगी',
  'I will clean the steel boxes tomorrow',
  'naalaikku steel dabba kazhuvuven',
  'நாளைக்கு ஸ்டீல் டப்பா கழுவுவேன்',
].map((sentence) => normalise(sentence));

const SAFETY_LINES = {
  hi: { question: 'क्या कल भी इसी समय?', closing: 'ठीक है, लिख लिया।' },
  ta: { question: 'நாளைக்கும் இதே நேரமா?', closing: 'சரி, எழுதிக்கொண்டேன்.' },
  en: { question: 'Same time tomorrow as well?', closing: 'Okay, noted.' },
};

function toWords(text) {
  return normalise(text).split(' ').filter(Boolean);
}

function levenshtein(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length];
}

function similarity(a, b) {
  const longest = Math.max(a.length, b.length);
  return longest ? 1 - levenshtein(a, b) / longest : 1;
}

function bestWindow(words, sentence, size) {
  let best = { ratio: 0, start: -1, size };
  for (let start = 0; start + size <= words.length; start += 1) {
    const ratio = similarity(words.slice(start, start + size).join(' '), sentence);
    if (ratio > best.ratio) best = { ratio, start, size };
  }
  return best;
}

// Slides a window with the same number of words as each sentence.
function findMatch(words) {
  let best = null;
  for (const sentence of SENTENCES) {
    const found = bestWindow(words, sentence, sentence.split(' ').length);
    if (found.ratio >= MATCH_RATIO && (!best || found.ratio > best.ratio)) best = found;
  }
  return best;
}

// A close miss never starts a signal. It only keeps her raw words out of the
// ledger and away from the LLM, in case it was a badly heard safety sentence.
function isCloseMiss(words) {
  return SENTENCES.some((sentence) => {
    const count = sentence.split(' ').length;
    return [-2, -1, 0, 1, 2].some((extra) => bestWindow(words, sentence, count + extra).ratio >= PRIVATE_RATIO);
  });
}

// Runs before anything else looks at her words.
// `text` is safe to pass on. `keepPrivate` means: do not store or share it raw.
function checkSafety(text) {
  let words = toWords(text);
  let matched = false;
  for (let match = findMatch(words); match; match = findMatch(words)) {
    matched = true;
    words = [...words.slice(0, match.start), ...words.slice(match.start + match.size)];
  }
  return {
    matched,
    text: matched ? words.join(' ') : String(text),
    keepPrivate: matched || isCloseMiss(words),
  };
}

function containsSafetyText(text) {
  return findMatch(toWords(text)) !== null;
}

module.exports = { checkSafety, containsSafetyText, similarity, SENTENCES, SAFETY_LINES };
