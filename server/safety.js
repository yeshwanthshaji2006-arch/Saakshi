'use strict';
// The private safety signal. Fixed text matching only: no AI, and no guessing
// from emotion. Each person chooses their own sentence. It is stored encrypted,
// and never sent to the ledger, the work parser or an LLM.

const { normalise } = require('./text');

const MATCH_RATIO = 0.85;
const PRIVATE_RATIO = 0.6;

// The closing line must not sound like "saved". Someone whose answer was
// unclear could otherwise hear a normal "saved" and think a request was sent.
const SAFETY_LINES = {
  hi: { question: 'क्या कल भी इसी समय?', closing: 'अच्छा, यह बात याद रहेगी।' },
  ta: { question: 'நாளைக்கும் இதே நேரமா?', closing: 'சரி, இது நினைவில் இருக்கும்.' },
  en: { question: 'Same time tomorrow as well?', closing: 'Alright, that will be remembered.' },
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

// Slides a window with the same number of words as the sentence.
function findMatch(words, sentence) {
  const found = bestWindow(words, sentence, sentence.split(' ').length);
  return found.ratio >= MATCH_RATIO ? found : null;
}

// A close miss never starts a signal. It only keeps the raw words out of the
// ledger and away from the LLM, in case it was a badly heard safety sentence.
function isCloseMiss(words, sentence) {
  const count = sentence.split(' ').length;
  return [-2, -1, 0, 1, 2].some((extra) => count + extra > 1 && bestWindow(words, sentence, count + extra).ratio >= PRIVATE_RATIO);
}

// Runs before anything else looks at the words. `sentence` is null for anyone
// who has not turned the signal on, and then nothing is ever matched.
// `text` is safe to pass on. `keepPrivate` means: do not store or share it raw.
function checkSafety(text, sentence) {
  if (!sentence) return { matched: false, text: String(text), keepPrivate: false };
  const wanted = normalise(sentence);
  let words = toWords(text);
  let matched = false;
  for (let match = findMatch(words, wanted); match; match = findMatch(words, wanted)) {
    matched = true;
    words = [...words.slice(0, match.start), ...words.slice(match.start + match.size)];
  }
  return {
    matched,
    text: matched ? words.join(' ') : String(text),
    keepPrivate: matched || isCloseMiss(words, wanted),
  };
}

// Checks a new sentence. Returns a problem code, or null when it is fine.
// It must be said the same way twice, be long enough not to happen by
// accident, and be unlike anything this person has already said at work.
function sentenceProblem(sentence, again, pastWords = []) {
  const words = toWords(sentence);
  const text = words.join(' ');
  if (words.length < 4 || words.length > 14 || text.length < 18) return 'length';
  if (similarity(text, normalise(again)) < MATCH_RATIO) return 'different';
  if (pastWords.some((past) => checkSafety(past, text).keepPrivate)) return 'common';
  return null;
}

module.exports = { checkSafety, sentenceProblem, similarity, SAFETY_LINES };
