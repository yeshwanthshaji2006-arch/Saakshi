'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test, tempDir, TODAY } = require('./run');
const { createApp } = require('../server/index');
const { createProviders } = require('../server/providers');
const { createConversation } = require('../server/conversation');
const { createLedger, createSafetyStore } = require('../server/store');
const { SAFETY_LINES } = require('../server/safety');

let apps = 0;
async function withApp(fn, options = {}) {
  const dataDir = path.join(tempDir, `app-${(apps += 1)}`);
  const app = createApp({ dataDir, env: {}, today: () => TODAY, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (url, body) => {
    const response = await fetch(base + url, body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  try {
    await fn({ api, base, dataDir });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
}

// Plays a call and returns every line Haazri spoke, and the saved entry.
async function play(api, lang, sentences, start = {}) {
  let { data } = await api('/api/call/start', { lang, ...start });
  const spoken = data.lines.map((l) => l.text);
  for (const text of sentences) {
    assert.equal(data.done, false, `the call ended before "${text}"`);
    ({ data } = await api('/api/call/turn', { sessionId: data.sessionId, text, lang }));
    assert.ok(data.lines, JSON.stringify(data));
    spoken.push(...data.lines.map((l) => l.text));
  }
  return { spoken, entry: data.entry, done: data.done };
}

test('app: starts with no keys, and optional services say so', () => withApp(async ({ api, base }) => {
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Haazri/);
  assert.deepEqual((await api('/healthz')).data, { ok: true });
  assert.deepEqual((await api('/api/status')).data.providers, { speech: 'Browser', understanding: 'Rules', phone: 'Simulated' });
  assert.equal((await api('/api/tts', { text: 'hello', lang: 'en' })).status, 503);
  assert.equal((await api('/api/phone/call', { number: '+919800000000' })).status, 503);
  assert.equal((await fetch(`${base}/twilio/voice`, { method: 'POST' })).status, 403);
  assert.equal((await api('/api/history?month=bad')).status, 400);
  assert.equal((await api('/api/call/turn', { sessionId: 'x', text: 'hi' })).status, 410);
}));

const CALLS = {
  hi: ['जोशी जी के घर खाना बनाया', 'डेढ़ घंटा', 'हाँ सही है'],
  ta: ['ஜோஷி வீட்டில் சமையல்', 'ஒன்றரை', 'ஆமா'],
  en: ['I cooked at Joshi', 'one and a half', 'yes'],
};
for (const [lang, sentences] of Object.entries(CALLS)) {
  test(`call: full flow in ${lang}, from work to confirmed by both`, () => withApp(async ({ api }) => {
    const { entry, spoken, done } = await play(api, lang, sentences);
    assert.deepEqual([done, spoken.length], [true, 4]);
    assert.deepEqual([entry.status, entry.hours, entry.task, entry.date], ['recorded', 1.5, 'cooking', TODAY]);

    const { data: view } = await api(`/api/employer/joshi?lang=${lang}`);
    assert.equal(view.waiting.length, 1);
    assert.ok(!('workerWords' in view.waiting[0]), 'the employer never sees her words');
    const { data } = await api(`/api/employer/joshi/entries/${entry.entryId}/reply`, { rev: entry.rev, words: sentences[2], lang });
    assert.equal(data.outcome, 'confirmed');

    const { data: history } = await api(`/api/history?month=2026-11&lang=${lang}`);
    assert.deepEqual([history.entries[0].status, history.summary.workDays, history.summary.inProgress], ['confirmed', 1, true]);
    assert.equal((await api('/api/ledger/verify')).data.count, 56);
    assert.equal((await api(`/api/history?month=2026-10&lang=${lang}`)).data.summary.amountDue, 6500);
  }));
}

test('call: change, unclear and cancel never save by mistake', () => withApp(async ({ api }) => {
  const work = 'Joshi ji ke ghar khana banaya dedh ghanta';
  const changed = await play(api, 'hi', [work, 'badalna hai', 'do ghante', 'haan']);
  assert.equal(changed.entry.hours, 2);
  const together = await play(api, 'hi', [work, 'haan lekin Sharma ji ke ghar', 'haan']);
  assert.equal(together.entry.employer, 'sharma');
  const byName = await play(api, 'hi', [work, 'ghante badlo', 'teen', 'haan']);
  assert.equal(byName.entry.hours, 3);

  const { count } = (await api('/api/ledger/verify')).data;
  for (const sentences of [[work, 'hmm', 'hmm'], [work, 'nahi', 'rehne do'], ['shhh', 'shhh', 'shhh']]) {
    const result = await play(api, 'hi', sentences);
    assert.deepEqual([result.done, result.entry], [true, null]);
  }
  assert.equal((await api('/api/ledger/verify')).data.count, count);
  const onceMore = await play(api, 'hi', ['Joshi ji se paanch sau advance liya', 'ek baar phir', 'haan']);
  assert.equal(onceMore.entry.amount, 500, '"ek baar phir" is not one rupee');
}));

test('call: leave, salary and a chosen type', () => withApp(async ({ api }) => {
  const leave = await play(api, 'hi', ['Joshi ji ke ghar chhutti', 'nahi', 'haan']);
  assert.deepEqual([leave.entry.entryType, leave.entry.paid], ['leave', false]);
  const nowPaid = await play(api, 'hi', ['Joshi ji ke ghar chhutti', 'nahi', 'badalna hai', 'paid', 'haan']);
  assert.deepEqual([nowPaid.entry.entryType, nowPaid.entry.paid], ['leave', true]);
  const salary = await play(api, 'hi', ['Joshi ji', 'तनख्वाह', 'saat hazaar paanch sau', 'haan']);
  assert.deepEqual([salary.entry.entryType, salary.entry.amount], ['payment', 7500]);
}));

test('call: work from last month is not added to the closed month', () => withApp(async ({ api }) => {
  const { data } = await api('/api/call/start', { lang: 'en' });
  const say = (text) => api('/api/call/turn', { sessionId: data.sessionId, text });
  assert.match((await say('I cooked at Joshi yesterday for one hour')).data.lines[0].text, /Last month is closed/);
  assert.match((await say('today')).data.lines[0].text, /today/);
}, { today: () => '2026-11-01' }));

test('call: a correction by voice asks the employer again', () => withApp(async ({ api }) => {
  const { entry } = await play(api, 'en', ['I cooked at Joshi for two hours', 'yes']);
  const url = `/api/employer/joshi/entries/${entry.entryId}/reply`;
  assert.equal((await api(url, { rev: entry.rev, words: 'no' })).data.outcome, 'need_reason');
  assert.equal((await api(url, { rev: entry.rev, words: 'hmm' })).data.outcome, 'unclear');
  assert.equal((await api('/api/employer/joshi')).data.waiting.length, 1, 'still waiting without a reason');
  assert.equal((await api(url, { rev: entry.rev, words: 'no', reason: 'one hour' })).data.outcome, 'disputed');

  const fixed = await play(api, 'en', ['one hour', 'yes'], { entryId: entry.entryId });
  assert.deepEqual([fixed.entry.hours, fixed.entry.status, fixed.entry.history[0].reason], [1, 'recorded', 'one hour']);
  assert.equal((await api(url, { rev: entry.rev, words: 'yes' })).status, 409);
  assert.equal((await api(`/api/employer/sharma/entries/${entry.entryId}/reply`, { rev: fixed.entry.rev, words: 'yes' })).status, 404);
  assert.equal((await api('/api/call/start', { entryId: 'seed-001' })).status, 409);
}));

const SAFETY = {
  hi: 'Kal steel ke dibbe saaf karungi',
  ta: 'நாளைக்கு ஸ்டீல் டப்பா கழுவுவேன்',
  en: 'I will clean the steel boxes tomorrow',
};
for (const lang of ['hi', 'ta', 'en']) {
  test(`safety (${lang}): yes, no and unclear, with nothing in the work ledger`, () => withApp(async ({ api, dataDir }) => {
    const [work, hours, yes] = CALLS[lang];
    const no = { hi: 'नहीं', ta: 'இல்லை', en: 'no' }[lang];
    const { question, closing } = SAFETY_LINES[lang];
    const requests = async () => (await api('/api/counsellor/requests')).data;

    const unclear = await play(api, lang, [`${work}. ${SAFETY[lang]}`, 'hmm', hours, yes]);
    assert.equal(unclear.spoken[1], question);
    assert.ok(!unclear.spoken.includes(closing), 'no closing line when unclear');
    const declined = await play(api, lang, [`${work}. ${SAFETY[lang]}`, no, hours, yes]);
    assert.ok(!declined.spoken.includes(closing), 'no closing line after no');
    assert.equal((await requests()).length, 0);

    const accepted = await play(api, lang, [`${work}. ${SAFETY[lang]}`, yes, hours, yes]);
    assert.ok(accepted.spoken.includes(closing));
    assert.deepEqual(Object.keys((await requests())[0]).sort(), ['callbackAt', 'id', 'requestedAt', 'status']);
    const late = await play(api, lang, [work, hours, `${yes}. ${SAFETY[lang]}`, yes]);
    assert.ok(late.entry, 'it also works during the read-back, and her first "yes" still saves');
    assert.equal((await requests()).length, 2);

    for (const { entry } of [unclear, declined, accepted, late]) {
      assert.deepEqual([entry.date, entry.task, entry.workerWords], [TODAY, 'cooking', '']);
    }
    const ledgerText = fs.readFileSync(path.join(dataDir, 'work-ledger.json'), 'utf8');
    assert.doesNotMatch(ledgerText, /steel|स्टील|ஸ்டீல்/i);
    const normal = await play(api, lang, [work, hours, yes]);
    assert.ok(!normal.spoken.includes(question), 'never asked in a normal call');
  }));
}

test('safety: a sentence said alone carries on with the normal question', () => withApp(async ({ api }) => {
  const { entry } = await play(api, 'en', [SAFETY.en, 'no', 'I cooked at Joshi for two hours', 'yes']);
  assert.equal(entry.hours, 2);
}));

test('safety: if the request cannot be saved, the closing line is not spoken', async () => {
  const ledger = createLedger(path.join(tempDir, 'fail.json'), { today: () => TODAY });
  const safetyStore = { add() { throw new Error('disk full'); } };
  const conversation = createConversation({ ledger, safetyStore, today: () => TODAY });
  const { sessionId } = conversation.start({ lang: 'en' });
  await conversation.turn(sessionId, SAFETY.en);
  const result = await conversation.turn(sessionId, 'yes');
  assert.ok(!result.lines.some((l) => l.text === SAFETY_LINES.en.closing));
});

test('safety: the LLM never receives the sentence or a close miss', async () => {
  const seen = [];
  const conversation = createConversation({
    ledger: createLedger(path.join(tempDir, 'llm.json'), { today: () => TODAY }),
    safetyStore: createSafetyStore(path.join(tempDir, 'llm-safety.json')),
    today: () => TODAY,
    understand: async (text) => { seen.push(text); return null; },
  });
  for (const text of [`${CALLS.en[0]}. ${SAFETY.en}`, 'kal steel ke dibbe bhi zaroor saaf karungi', CALLS.en[0]]) {
    const { sessionId } = conversation.start({ lang: 'en' });
    const result = await conversation.turn(sessionId, text);
    if (result.lines[0].text === SAFETY_LINES.en.question) await conversation.turn(sessionId, 'no');
  }
  assert.deepEqual(seen, [CALLS.en[0]]);
});

test('certificate: made only after yes, valid, and broken by tampering', () => withApp(async ({ api, base, dataDir }) => {
  const share = { employer: 'joshi', month: '2026-10', lang: 'en' };
  const { preview } = (await api('/api/share/preview', share)).data;
  assert.deepEqual([preview.daysConfirmed, preview.leaveConfirmed, preview.daysRecordedOnly], [24, 2, 0]);
  assert.equal((await api('/api/share/preview', { ...share, month: '2026-09' })).status, 400);
  assert.equal((await api('/api/certificates', { ...share, words: 'hmm' })).data.outcome, 'unclear');
  assert.equal((await api('/api/certificates', { ...share, words: 'no' })).data.outcome, 'not_shared');
  const { data: made } = await api('/api/certificates', { ...share, words: 'yes' });
  const url = `/api/certificates/${made.id}`;
  const check = async () => (await api(`${url}/verify`)).data;

  const { data: certificate } = await api(url);
  for (const key of ['amount', 'advances', 'amountDue', 'workerWords']) assert.ok(!(key in certificate), key);
  assert.deepEqual([(await check()).valid, (await check()).changedSince], [true, false]);
  assert.match(await (await fetch(`${base}${url}/qr.svg`)).text(), /<svg/);
  assert.equal((await api('/api/certificates/nope')).status, 404);

  await play(api, 'en', ['I cooked at Joshi for two hours', 'yes']);
  assert.equal((await check()).valid, true, 'later entries do not break it');

  const certFile = path.join(dataDir, 'certificates.json');
  const original = fs.readFileSync(certFile, 'utf8');
  fs.writeFileSync(certFile, original.replace('"daysConfirmed": 24', '"daysConfirmed": 26'));
  assert.equal((await check()).valid, false, 'an edited certificate fails');
  fs.writeFileSync(certFile, original);
  assert.equal((await check()).valid, true);
  const ledgerFile = path.join(dataDir, 'work-ledger.json');
  fs.writeFileSync(ledgerFile, fs.readFileSync(ledgerFile, 'utf8').replace('"hours": 1.5', '"hours": 9'));
  assert.equal((await check()).valid, false, 'an edited ledger fails');
}));

test('demo: every case passes in every language, with the privacy check', () => withApp(async ({ api }) => {
  const names = ['normal', 'missing', 'noisy', 'no_reply', 'dispute', 'leave', 'advance', 'summary',
    'safety_yes', 'safety_no', 'similar', 'tamper'];
  for (const lang of ['hi', 'ta', 'en']) {
    for (const name of names) {
      const { data } = await api(`/api/demo/run/${name}`, { lang });
      assert.deepEqual([data.ok, data.privacy?.ok], [true, true], `${name} ${lang}: ${JSON.stringify(data)}`);
    }
  }
  const { data: requests } = await api('/api/counsellor/requests');
  assert.equal(requests.length, 3);
  const move = (status) => api(`/api/counsellor/requests/${requests[0].id}/status`, { status });
  assert.equal((await move('closed')).status, 400);
  assert.equal((await move('contacted')).data.status, 'contacted');
  assert.equal((await move('closed')).data.status, 'closed');

  await api('/api/demo/reset', {});
  assert.equal((await api('/api/ledger/verify')).data.count, 54);
  assert.equal((await api('/api/counsellor/requests')).data.length, 0);
}));

test('providers: the LLM is used when valid, and falls back when it fails', async () => {
  const content = (text) => async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) });
  const ask = (fetchFn) => createProviders({ LLM_API_KEY: 'test' }, fetchFn).understand('khana', { today: TODAY });
  const good = { type: 'work', employer: 'joshi', task: 'cooking', hours: 2, amount: null, paid: null, date: TODAY };
  const { warn } = console;
  console.warn = () => {};
  try {
    assert.equal((await ask(content(JSON.stringify(good)))).hours, 2);
    assert.equal(await ask(content('not json')), null);
    assert.equal(await ask(content('{"type":"gift"}')), null);
    assert.equal(await ask(async () => ({ ok: false, status: 500 })), null);
    assert.equal(await ask(async () => { throw new Error('offline'); }), null);
  } finally {
    console.warn = warn;
  }
});

const TWILIO = {
  TWILIO_ACCOUNT_SID: 'AC1',
  TWILIO_AUTH_TOKEN: 'token',
  TWILIO_FROM_NUMBER: '+15550000000',
  PUBLIC_BASE_URL: 'https://haazri.example/',
};

test('twilio: only signed webhooks run the call, and 112 is refused', () => withApp(async ({ base, api }) => {
  const post = async (url, params) => {
    const signed = `https://haazri.example${url}${Object.keys(params).sort().map((k) => k + params[k]).join('')}`;
    const signature = crypto.createHmac('sha1', 'token').update(signed).digest('base64');
    const response = await fetch(base + url, {
      method: 'POST', headers: { 'X-Twilio-Signature': signature }, body: new URLSearchParams(params),
    });
    return response.text();
  };
  assert.equal((await fetch(`${base}/twilio/voice`, { method: 'POST', body: new URLSearchParams({ a: 'b' }) })).status, 403);
  let xml = await post('/twilio/voice?lang=hi', { CallSid: 'CA1' });
  assert.match(xml, /<Gather input="speech" language="hi-IN"/);
  for (const SpeechResult of ['जोशी जी के घर खाना बनाया डेढ़ घंटा', 'हाँ']) {
    const next = xml.match(/action="([^"]+)"/)[1].replace(/&#38;/g, '&');
    xml = await post(next, { CallSid: 'CA1', SpeechResult });
  }
  assert.match(xml, /<Hangup\/>/);
  assert.equal((await api('/api/ledger/verify')).data.count, 55);
  assert.equal((await api('/api/phone/call', { number: '112' })).status, 400);
}, { env: TWILIO, fetchFn: async () => { throw new Error('no real calls in tests'); } }));
