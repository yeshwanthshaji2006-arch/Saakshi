'use strict';
// Finds a home's name in speech. Names are whatever people really use, and a
// Hindi recogniser may write "जोशी" when the saved name is "Joshi". So names
// are compared by sound, across Roman, Devanagari and Tamil script.

const { normalise } = require('./text');

const VIRAMA = new Set(['्', '்']);
const CONSONANTS = {
  क: 'k', ख: 'k', ग: 'k', घ: 'k', ङ: 'n', च: 's', छ: 's', ज: 'j', झ: 'j', ञ: 'n', ट: 't', ठ: 't', ड: 't', ढ: 't', ण: 'n',
  त: 't', थ: 't', द: 't', ध: 't', न: 'n', प: 'p', फ: 'p', ब: 'p', भ: 'p', म: 'm', य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'v',
  श: 's', ष: 's', स: 's', ह: 'h', க: 'k', ங: 'n', ச: 's', ஜ: 'j', ஞ: 'n', ட: 't', ண: 'n', த: 't', ந: 'n', ன: 'n', ப: 'p',
  ம: 'm', ய: 'y', ர: 'r', ற: 'r', ல: 'l', ள: 'l', ழ: 'l', வ: 'v', ஶ: 's', ஷ: 's', ஸ: 's', ஹ: 'h',
};
const VOWELS = {
  अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ऋ: 'ri', ए: 'i', ऐ: 'i', ओ: 'u', औ: 'u',
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri',
  'े': 'i', 'ै': 'i', 'ो': 'u', 'ौ': 'u', 'ॉ': 'u', 'ं': 'n',
  அ: 'a', ஆ: 'a', இ: 'i', ஈ: 'i', உ: 'u', ஊ: 'u', எ: 'i', ஏ: 'i', ஐ: 'i', ஒ: 'u', ஓ: 'u', ஔ: 'u',
  'ா': 'a', 'ி': 'i', 'ீ': 'i', 'ு': 'u', 'ூ': 'u', 'ெ': 'i', 'ே': 'i', 'ை': 'i',
  'ொ': 'u', 'ோ': 'u', 'ௌ': 'u',
};

const HONORIFICS = new Set(('ji jee madam maam mam memsahab sir sahab saab mrs mr ms miss smt shri aunty auntie aunti uncle didi bhabhi bhaiya '
  + 'amma akka anna ayya iya thiru thirumathi family home house ghar veedu जी मैडम मैम सर साहब आंटी आँटी अंकल दीदी भाभी भैया श्री श्रीमती घर '
  + 'அம்மா அக்கா அண்ணா ஐயா ஆன்டி ஆண்டி மேடம் சார் திரு திருமதி வீடு').split(' ').map(normalise));

// A rough sound key: "Joshi", "जोशी" and "ஜோஷி" all become "jusi".
function soundKey(word) {
  let key = '';
  for (const char of normalise(word)) {
    if (VIRAMA.has(char)) continue;
    if (CONSONANTS[char]) key += CONSONANTS[char];
    else if (VOWELS[char]) key += VOWELS[char];
    else if (/[a-z0-9]/.test(char)) key += char;
  }
  return key
    .replace(/sh|ch|c(?=[eiy])/g, 's').replace(/ksh|x/g, 'ks').replace(/ph|f/g, 'p').replace(/([kgjtdbv])h/g, '$1')
    .replace(/ee|e/g, 'i').replace(/oo|o/g, 'u').replace(/[cgq]/g, 'k').replace(/z/g, 'j').replace(/d/g, 't')
    .replace(/b/g, 'p').replace(/w/g, 'v').replace(/(?!^)h/g, '')
    // Keep a final "a". Without it, "खाना" (food) would sound like "Khan".
    .replace(/a(?!$)/g, '').replace(/(.)\1+/g, '$1');
}

const consonants = (key) => key.replace(/[aiu]/g, '');

// True when one key is the other with some letters left out: "vrma", "virma".
// "kmri" (कमरे, rooms) and "kumr" (Kumar) fail this, so they stay different.
function isShortened(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  for (const char of long) if (char === short[i]) i += 1;
  return i === short.length;
}

// Tamil joins endings to names ("ஜோஷியின்"), so a longer word may start with one.
function soundsLike(word, name) {
  if (normalise(word) === normalise(name)) return true;
  // "Joshi's" arrives as "joshis", because apostrophes are removed.
  if (/^[a-z]{3,}s$/.test(word) && !/s$/.test(normalise(name)) && soundsLike(word.slice(0, -1), name)) return true;
  const a = soundKey(word);
  const b = soundKey(name);
  if (!a || !b) return false;
  if (a === b) return b.length >= 2;
  if (consonants(a) === consonants(b) && consonants(b).length >= 3
    && a.endsWith('a') === b.endsWith('a') && isShortened(a, b)) return true;
  return /[஀-௿]/.test(word) && b.length >= 4 && a.startsWith(b) && a.length - b.length <= 5;
}

function nameWords(name) {
  const words = normalise(name).split(' ').filter(Boolean);
  const main = words.filter((w) => !HONORIFICS.has(w));
  return main.length ? main : words; // a home may simply be called "Didi"
}

// Returns [{ start, end, value: homeId }] for every home named in the words.
function findHomes(tokens, homes) {
  const hits = [];
  for (const home of homes) {
    const spellings = home.names.map(nameWords);
    for (const words of spellings) {
      for (let start = 0; start + words.length <= tokens.length; start += 1) {
        if (words.every((word, i) => soundsLike(tokens[start + i], word))) {
          hits.push({ start, end: start + words.length, value: home.id });
        }
      }
    }
  }
  // When "Asha Joshi" and "Joshi" are both homes, the longer match wins.
  return hits.filter((hit) => !hits.some((other) => other !== hit && other.value !== hit.value
    && other.start <= hit.start && other.end >= hit.end && other.end - other.start > hit.end - hit.start));
}

module.exports = { findHomes, soundKey };
