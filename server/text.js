'use strict';
// Shared text clean-up. The parser and the safety matcher must normalise words
// in exactly the same way, so this lives in one place.

function digitsToAscii(text) {
  return text
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/[௦-௯]/g, (d) => String(d.charCodeAt(0) - 0x0be6));
}

function normalise(input) {
  let text = String(input == null ? '' : input).normalize('NFD');
  text = text
    .replace(/़/g, '') // Devanagari nukta: डेढ़ -> डेढ
    .replace(/ँ/g, 'ं') // chandrabindu -> anusvara: हाँ -> हां
    .replace(/[​-‍﻿]/g, '')
    .normalize('NFC')
    .toLowerCase();
  text = digitsToAscii(text)
    .replace(/(\d),(?=\d{2,3}(\D|$|,))/g, '$1') // 7,500 -> 7500
    .replace(/₹/g, ' rupees ')
    .replace(/['’‘`]/g, '') // didn't -> didnt
    .replace(/(\d)\.(?=\d)/g, '$1\u0001') // protect decimal points
    .replace(/[^\p{L}\p{M}\p{N}\u0001]+/gu, ' ')
    .replace(/\u0001/g, '.')
    .replace(/(\d)(?=\p{L})/gu, '$1 ') // 1000rupaye, 2hours
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

function tokenize(input) {
  const text = normalise(input);
  return text ? text.split(' ') : [];
}

// Compile "khana banaya" or "joshi*" into tokens. A trailing * on a word means
// "any ending", which Tamil and Hindi need because endings join to the word.
function compileTerms(list) {
  return list.map((term) => term.trim().split(/\s+/).map((word) => {
    const prefix = word.endsWith('*');
    return { word: normalise(prefix ? word.slice(0, -1) : word), prefix };
  }));
}

function findTerms(tokens, terms) {
  const hits = [];
  for (let i = 0; i < tokens.length; i += 1) {
    for (const term of terms) {
      const matches = i + term.length <= tokens.length && term.every((part, k) => (
        part.prefix ? tokens[i + k].startsWith(part.word) : tokens[i + k] === part.word
      ));
      if (matches) hits.push({ start: i, end: i + term.length });
    }
  }
  return hits;
}

module.exports = { normalise, tokenize, compileTerms, findTerms };
