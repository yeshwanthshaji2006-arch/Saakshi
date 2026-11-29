'use strict';

const assert = require('node:assert/strict');
const { test, TODAY } = require('./run');
const { parse, classifyReply, validateParsed } = require('../server/parser');
const { checkSafety, containsSafetyText } = require('../server/safety');

const YESTERDAY = '2026-11-19';
const work = (employer, task, hours, date = TODAY) => ({ type: 'work', employer, task, hours, date });
const money = (type, employer, amount, date = TODAY) => ({ type, employer, amount, date });
const leave = (employer, paid, date = TODAY) => ({ type: 'leave', employer, paid, date });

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
    const result = parse(sentence, { today: TODAY });
    for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value, key);
  });
}

test('parse: never guesses, and reports what is missing', () => {
  const missing = (text) => parse(text, { today: TODAY }).missing;
  assert.deepEqual(missing('khana banaya dedh ghanta'), ['employer']);
  assert.deepEqual(missing('Joshi ji ke ghar khana banaya'), ['hours']);
  assert.deepEqual(missing('Joshi ji se advance liya'), ['amount']);
  assert.deepEqual(missing('Joshi ji ke ghar chhutti'), ['paid']);
  assert.deepEqual(missing('Joshi aur Sharma ke ghar khana ek ghanta'), ['employer']);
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
  const answer = (text, expect) => parse(text, { today: TODAY, expect })[expect];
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

test('safety: the three required cases', () => {
  assert.equal(checkSafety('kal steel ke dibbe saf karungi').matched, true);
  assert.equal(checkSafety('aaj steel ke dibbe saaf kiye').matched, false);
  assert.equal(checkSafety('steel ke dibbe').matched, false);
});

test('safety: every language matches, and ordinary sentences do not', () => {
  for (const text of ['कल स्टील के डिब्बे साफ करूंगी', 'कल स्टील के डिब्बे साफ़ करूँगी।', 'I will clean the steel boxes tomorrow.',
    'i will clean the steel box tomorrow', 'naalaikku steel dabba kazhuvuven', 'நாளைக்கு ஸ்டீல் டப்பா கழுவுவேன்']) {
    assert.equal(checkSafety(text).matched, true, text);
  }
  for (const text of ['', 'कल स्टील के डिब्बे साफ किए', 'आज स्टील के डिब्बे साफ किए', 'kal steel ke dibbe saaf kiye',
    'I cleaned the steel boxes today', 'I will clean the steel boxes today', 'நேற்று ஸ்டீல் டப்பா கழுவினேன்',
    'nethu steel dabba kazhuvinen', 'kal safai karungi', ...SENTENCES.map(([sentence]) => sentence)]) {
    assert.equal(checkSafety(text).matched, false, text);
  }
});

test('safety: the sentence is removed before parsing, and the work words remain', () => {
  const result = checkSafety('Joshi ji ke ghar khana banaya dedh ghanta. Kal steel ke dibbe saaf karungi.');
  assert.equal(result.matched, true);
  assert.equal(result.text, 'joshi ji ke ghar khana banaya dedh ghanta');
  const parsed = parse(result.text, { today: TODAY });
  assert.deepEqual([parsed.task, parsed.date, parsed.missing.length], ['cooking', TODAY, 0]);
  assert.equal(containsSafetyText(result.text), false);
});

test('safety: a close miss stays private, but normal work speech is not affected', () => {
  assert.equal(checkSafety('kal steel ke dibbe bhi zaroor saaf karungi').keepPrivate, true);
  for (const [sentence] of SENTENCES) assert.equal(checkSafety(sentence).keepPrivate, false, sentence);
});

test('LLM output is checked before use', () => {
  const good = { type: 'work', employer: 'joshi', task: 'cooking', hours: 1.5, date: TODAY };
  assert.deepEqual(validateParsed(good, { today: TODAY }).missing, []);
  for (const bad of [null, 'text', [], { ...good, type: 'gift' }, { ...good, employer: 'verma' }, { ...good, employer: 'toString' },
    { ...good, hours: '2' }, { ...good, hours: 90 }, { ...good, task: 'driving' }, { ...good, date: '2027-01-01' }]) {
    assert.equal(validateParsed(bad, { today: TODAY }), null, JSON.stringify(bad));
  }
});
