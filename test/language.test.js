'use strict';

const assert = require('node:assert/strict');
const { test, TODAY } = require('./run');
const { parse, classifyReply, validateParsed } = require('../server/parser');
const { findHomes } = require('../server/names');
const { tokenize } = require('../server/text');
const { checkSafety: check, sentenceProblem } = require('../server/safety');

const YESTERDAY = '2026-11-19';
// Saved in Roman script only. Hindi and Tamil speech must still match.
const HOMES = [
  { id: 'joshi', names: ['Joshi ji'] }, { id: 'sharma', names: ['Sharma madam'] }, { id: 'mehta', names: ['Mehta'] },
];
const options = { today: TODAY, homes: HOMES };
const work = (home, task, hours, date = TODAY) => ({ type: 'work', home, task, hours, date });
const money = (type, home, amount, date = TODAY) => ({ type, home, amount, date });
const leave = (home, paid, date = TODAY) => ({ type: 'leave', home, paid, date });

const SENTENCES = [
  // Hindi, Roman
  ['Joshi ji ke ghar khana banaya, dedh ghanta', work('joshi', 'cooking', 1.5)],
  ['aaj Sharma madam ke yahan jhadu pocha kiya do ghante', work('sharma', 'cleaning', 2)],
  ['kal Mehta ji ke ghar bartan saaf kiye aadha ghanta', work('mehta', 'dishes', 0.5, YESTERDAY)],
  ['Joshi aunty ke ghar saadhe teen ghante baccha sambhala', work('joshi', 'childcare', 3.5)],
  ['Joshi ji se saat hazaar paanch sau rupaye salary mili', money('payment', 'joshi', 7500)],
  ['Sharma ji se dedh hazaar udhaar liya', money('advance', 'sharma', 1500)],
  ['aaj Joshi ji ke ghar khana banane nahi gayi', leave('joshi', null)],
  ['Joshi nahi Sharma ke ghar khana do ghante', work('sharma', 'cooking', 2)],
  // Hindi, Devanagari
  ['जोशी जी के घर खाना बनाया डेढ़ घंटा', work('joshi', 'cooking', 1.5)],
  ['शर्मा जी के घर झाड़ू और सफाई की, ढाई घंटे', work('sharma', 'cleaning', 2.5)],
  ['कल मेहता जी के घर कपड़े धोए १ घंटा', work('mehta', 'laundry', 1, YESTERDAY)],
  ['जोशी जी से एक हज़ार रुपये एडवांस लिया', money('advance', 'joshi', 1000)],
  ['आज जोशी जी के यहाँ छुट्टी, पैसे नहीं कटेंगे', leave('joshi', true)],
  ['परसों शर्मा जी के घर बर्तन धोए एक घंटा', work('sharma', 'dishes', 1, '2026-11-18')],
  // Tamil, Tamil script
  ['ஜோஷி வீட்டில் சமையல் ஒன்றரை மணி நேரம்', work('joshi', 'cooking', 1.5)],
  ['நேற்று ஷர்மா வீட்டில் பாத்திரம் கழுவினேன் ஒரு மணிநேரம்', work('sharma', 'dishes', 1, YESTERDAY)],
  ['ஜோஷி அம்மாவிடம் ஆயிரம் ரூபாய் முன்பணம் வாங்கினேன்', money('advance', 'joshi', 1000)],
  ['ஜோஷி வீட்டில் சம்பளம் ஏழாயிரத்து ஐநூறு ரூபாய்', money('payment', 'joshi', 7500)],
  ['இன்று மேத்தா வீட்டில் விடுப்பு சம்பளம் இல்லாமல்', leave('mehta', false)],
  // Tamil, Roman
  ['Joshi veetla samayal onnara mani neram', work('joshi', 'cooking', 1.5)],
  ['nethu Mehta veetla thuni thuvaichen rendu mani neram', work('mehta', 'laundry', 2, YESTERDAY)],
  ['Sharma kitta aayiram roobai munpanam vaanginen', money('advance', 'sharma', 1000)],
  // English
  ["I cooked at Mrs Joshi's house for one and a half hours", work('joshi', 'cooking', 1.5)],
  ["Yesterday I did the cleaning at Sharma's for 90 minutes", work('sharma', 'cleaning', 1.5, YESTERDAY)],
  ['Mrs Joshi paid me ₹7,500', money('payment', 'joshi', 7500)],
  ["I didn't go to Mehta's today, it was paid leave", leave('mehta', true)],
  ['Half an hour of laundry at Joshi', work('joshi', 'laundry', 0.5)],
  // Mixed
  ['Aaj Joshi madam ke ghar cooking kiya 2 hours', work('joshi', 'cooking', 2)],
  ['Sharma veetla cleaning panninen 1.5 hours today', work('sharma', 'cleaning', 1.5)],
  ['Joshi ji se advance liya 1000rupaye yesterday', money('advance', 'joshi', 1000, YESTERDAY)],
  ['Joshi ke ghar khana aur bartan, ek ghanta tees minute', work('joshi', 'cooking+dishes', 1.5)],
];

for (const [sentence, expected] of SENTENCES) {
  test(`parse: ${sentence}`, () => {
    const result = parse(sentence, options);
    for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value, key);
  });
}

test('parse: never guesses, and reports what is missing', () => {
  const missing = (text) => parse(text, options).missing;
  assert.deepEqual(missing('khana banaya dedh ghanta'), ['home']);
  assert.deepEqual(missing('Joshi ji ke ghar khana banaya'), ['hours']);
  assert.deepEqual(missing('Joshi ji se advance liya'), ['amount']);
  assert.deepEqual(missing('Joshi ji ke ghar chhutti'), ['paid']);
  assert.deepEqual(missing('Joshi aur Sharma ke ghar khana ek ghanta'), ['home']);
  assert.deepEqual(missing('Joshi ke ghar khana subah ek ghanta shaam ko do ghante'), ['hours']);
  assert.deepEqual(missing('kal Joshi ji ke ghar khana banaungi ek ghanta'), ['date'], 'future work is not recorded');
  assert.deepEqual(missing('Joshi ji ke ghar'), ['type']);
  assert.deepEqual(missing('Joshi ji se advance nahi mila'), ['type']);
  assert.deepEqual(missing('hmm shor hai kuch'), ['type']);
  assert.equal(parse('hmm shor hai kuch').confidence, 0);
  assert.deepEqual(missing('Joshi ji ke ghar khana subah 6 baje'), ['hours'], 'a clock time is not a length');
  assert.deepEqual(missing('I go to Joshi and do cooking'), ['hours'], 'English "do" is not two hours');
});

test('parse: short answers to one question', () => {
  const answer = (text, expect) => parse(text, { ...options, expect })[expect];
  assert.equal(answer('दो', 'home'), 'sharma', 'the second home in the list');
  assert.equal(answer('நாலு', 'home'), null);
  assert.equal(answer('do', 'hours'), 2);
  assert.equal(answer('डेढ़', 'hours'), 1.5);
  assert.equal(answer('ஒன்றரை', 'hours'), 1.5);
  assert.equal(answer('paanch sau', 'amount'), 500);
  assert.equal(answer('haan', 'paid'), true);
  assert.equal(answer('இல்லை', 'paid'), false);
  assert.equal(answer('paise katenge', 'paid'), false);
  assert.equal(answer('paise nahi katenge', 'paid'), true);
  assert.equal(answer('pata nahi', 'paid'), null);
  assert.equal(answer('kal', 'date'), YESTERDAY);
  assert.equal(answer('5 tareekh', 'date'), '2026-11-05');
  assert.equal(answer('hmm', 'date'), null);
});

test('classify: yes, no, change and unclear', () => {
  const groups = {
    yes: ['haan', 'haan ji', 'ji', 'sahi hai', 'sahi hai na', 'theek hai', 'yes correct', 'हाँ', 'हां जी', 'सही है', 'ठीक',
      'aamaa', 'sari', 'ஆமா', 'ஆம்', 'சரி', 'okay'],
    no: ['nahi', 'na', 'ji nahi', 'galat hai', 'sahi nahi hai', 'no', 'not correct', "that's not right", 'नहीं', 'गलत है',
      'illa', 'sari illa', 'இல்லை', 'தப்பு', 'சரி இல்லை', 'சரியில்லை'],
    change: ['badlo', 'badalna hai', 'nahi, badalna hai', 'change', 'haan badalna hai', 'बदलो', 'बदलना है', 'maathu', 'மாற்று', 'மாற்ற வேண்டும்'],
    unclear: ['', 'hmm', 'kya', 'haan nahi', 'yes or no', 'galat nahi hai', 'no change', 'pata nahi', "I don't know",
      'மாற்ற வேண்டாம்', 'steel ke dibbe', 'haan lekin sirf ek ghanta', 'yes but only one hour'],
  };
  for (const [expected, list] of Object.entries(groups)) {
    for (const text of list) assert.equal(classifyReply(text), expected, `"${text}"`);
  }
});

test('names: match by sound across scripts, without matching ordinary words', () => {
  const homes = ['Verma aunty', 'Khan', 'Kumar', 'Deshpande', 'Lakshmi', 'Didi', 'Asha Joshi', 'Joshi'].map((name) => ({ id: name, names: [name] }));
  const find = (text) => findHomes(tokenize(text), homes).map((hit) => hit.value);
  for (const [text, name] of [['वर्मा आंटी के घर', 'Verma aunty'], ['வர்மா வீட்டில்', 'Verma aunty'], ['खान साहब के यहाँ', 'Khan'],
    ['देशपांडे जी', 'Deshpande'], ['லக்ஷ்மி அம்மா', 'Lakshmi'], ['दीदी के घर', 'Didi'], ['आशा जोशी के घर', 'Asha Joshi'], ['जोशी जी', 'Joshi']]) {
    assert.deepEqual(find(text), [name], text);
  }
  for (const text of ['आज खाना बनाया', 'aaj khana banaya', 'कमरे साफ किए', 'I cooked for two hours today', 'நேற்று சமையல் ஒரு மணி நேரம்',
    ...SENTENCES.map(([sentence]) => sentence).filter((sentence) => !/joshi|जोशी|ஜோஷி/i.test(sentence))]) {
    assert.deepEqual(find(text), [], text);
  }
});

const HINDI = 'kal steel ke dibbe saaf karungi';

test('safety: the three required cases', () => {
  assert.equal(check('kal steel ke dibbe saf karungi', HINDI).matched, true);
  assert.equal(check('aaj steel ke dibbe saaf kiye', HINDI).matched, false);
  assert.equal(check('steel ke dibbe', HINDI).matched, false);
});

test('safety: matches only this person\'s sentence, and nothing when it is off', () => {
  const tamil = 'நாளைக்கு ஸ்டீல் டப்பா கழுவுவேன்';
  assert.equal(check('कल स्टील के डिब्बे साफ करूंगी', 'कल स्टील के डिब्बे साफ़ करूँगी।').matched, true);
  assert.equal(check('i will clean the steel box tomorrow', 'I will clean the steel boxes tomorrow').matched, true);
  assert.equal(check(tamil, tamil).matched, true);
  assert.equal(check(tamil, HINDI).matched, false, 'another person\'s sentence does nothing');
  assert.equal(check(HINDI, null).matched, false, 'the signal is off by default');
  for (const text of ['', 'kal steel ke dibbe saaf kiye', 'kal safai karungi', ...SENTENCES.map(([sentence]) => sentence)]) {
    assert.equal(check(text, HINDI).matched, false, text);
    if (text && !text.includes('steel')) assert.equal(check(text, HINDI).keepPrivate, false, text);
  }
  assert.equal(check('kal steel ke dibbe bhi zaroor saaf karungi', HINDI).keepPrivate, true, 'a close miss stays private');
});

test('safety: the sentence is removed before parsing, and the work words remain', () => {
  const result = check('Joshi ji ke ghar khana banaya dedh ghanta. Kal steel ke dibbe saaf karungi.', HINDI);
  assert.deepEqual([result.matched, result.text], [true, 'joshi ji ke ghar khana banaya dedh ghanta']);
  const parsed = parse(result.text, options);
  assert.deepEqual([parsed.task, parsed.date, parsed.missing.length], ['cooking', TODAY, 0]);
});

test('safety: a new sentence must be long enough, repeatable and unlike work speech', () => {
  assert.equal(sentenceProblem(HINDI, 'Kal steel ke dibbe saf karungi.'), null);
  assert.equal(sentenceProblem('kal aana', 'kal aana'), 'length');
  assert.equal(sentenceProblem(HINDI, 'kal main bazaar jaungi subah'), 'different');
  const usual = 'Joshi ji ke ghar khana banaya dedh ghanta';
  assert.equal(sentenceProblem(usual, usual, [usual]), 'common');
});

test('LLM output is checked before use', () => {
  const good = { type: 'work', task: 'cooking', hours: 1.5, date: TODAY };
  assert.deepEqual(validateParsed(good, { today: TODAY }).missing, ['home'], 'the home never comes from an LLM');
  for (const bad of [null, 'text', [], { ...good, type: 'gift' }, { ...good, amount: -5 }, { ...good, paid: 'yes' },
    { ...good, hours: '2' }, { ...good, hours: 90 }, { ...good, task: 'driving' }, { ...good, date: '2027-01-01' }]) {
    assert.equal(validateParsed(bad, { today: TODAY }), null, JSON.stringify(bad));
  }
});
