'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test, tempDir, TODAY } = require('./run');
const { createApp } = require('../server/index');
const { createProviders } = require('../server/providers');
const { createWorkerCalls } = require('../server/conversation');
const { createLedger } = require('../server/store');
const { runSystemCheck } = require('../server/selfcheck');
const { SAFETY_LINES } = require('../server/safety');

const PIN = '204816';
let apps = 0;
let phones = 9100000000;

async function withApp(fn, options = {}) {
  const dataDir = path.join(tempDir, `app-${(apps += 1)}`);
  const app = createApp({ dataDir, env: {}, today: () => TODAY, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Each client keeps its own cookie, like a separate phone.
  function client() {
    let cookie = '';
    const api = async (url, body) => {
      const response = await fetch(base + url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { cookie, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = response.headers.get('set-cookie');
      if (set) [cookie] = set.split(';');
      return { status: response.status, data: await response.json(), set };
    };
    return { api, cookie: () => cookie };
  }
  async function person(role, name, lang = 'en') {
    const { api, cookie } = client();
    const phone = String(phones += 1);
    const { data, set } = await api('/api/auth/signup', { role, name, phone, pin: PIN, lang });
    assert.ok(data.user, JSON.stringify(data));
    return { api, cookie, phone, set, user: data.user };
  }
  // Two people, linked by a real invite.
  async function pair(lang) {
    const worker = await person('worker', 'Meena', lang);
    const employer = await person('employer', 'R. Joshi', lang);
    const { id: home } = (await worker.api('/api/homes', { name: 'Joshi ji' })).data;
    const { code } = (await worker.api(`/api/homes/${home}/invite`, {})).data;
    assert.equal((await employer.api('/api/invites/accept', { code })).data.id, home);
    return { worker, employer, home, code };
  }
  try {
    await fn({ client, person, pair, base, dataDir, app });
  } finally {
    app.locals.haazri.live.closeAll();
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
}

async function play(api, url, start, answers) {
  let { data } = await api(`/api/${url}/start`, start);
  assert.ok(data.lines, JSON.stringify(data));
  const spoken = data.lines.map((l) => l.text);
  for (const text of answers) {
    assert.equal(data.done, false, `the call ended before "${text}": ${spoken.join(' | ')}`);
    ({ data } = await api(`/api/${url}/turn`, { sessionId: data.sessionId, text }));
    assert.ok(data.lines, JSON.stringify(data));
    spoken.push(...data.lines.map((l) => l.text));
  }
  return { ...data, spoken, entryId: data.savedIds?.[0] };
}
const call = (who, answers, start = {}) => play(who.api, 'call', { lang: who.user.lang, ...start }, answers);
const answerEntry = (who, entryId, answers, start = {}) => play(who.api, 'reply', { lang: who.user.lang, entryId, ...start }, answers);
const record = async (who, home, month = '2026-11') => (await who.api(`/api/homes/${home}/record?month=${month}`)).data;

// Opens the live event stream, and waits for messages of one kind.
async function listen(base, cookie) {
  const abort = new AbortController();
  const response = await fetch(`${base}/api/events`, { headers: { cookie }, signal: abort.signal });
  const seen = [];
  (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of response.body) {
        for (const line of decoder.decode(chunk).split('\n')) if (line.startsWith('data: ')) seen.push(JSON.parse(line.slice(6)));
      }
    } catch { /* closed */ }
  })();
  return {
    async wait(type) {
      for (let i = 0; i < 200; i += 1) {
        const found = seen.find((m) => m.type === type);
        if (found) return found;
        await new Promise((resolve) => { setTimeout(resolve, 20); });
      }
      throw new Error(`no "${type}" message in ${JSON.stringify(seen)}`);
    },
    seen,
    close: () => abort.abort(),
  };
}

test('app: starts with no keys, no accounts and no made-up records', () => withApp(async ({ client, base, dataDir }) => {
  assert.match(await (await fetch(base)).text(), /Haazri/);
  const { api } = client();
  assert.deepEqual((await api('/healthz')).data, { ok: true });
  assert.deepEqual((await api('/api/status')).data.providers, { speech: 'Browser', understanding: 'Rules', phone: 'Simulated' });
  assert.deepEqual(fs.readdirSync(dataDir), ['keys'], 'only the security keys exist at first');
  for (const url of ['/api/me', '/api/events', '/api/inbox', '/api/homes/x/record', '/api/desk/requests', '/api/certificates']) {
    assert.equal((await api(url)).status, 401, url);
  }
  assert.equal((await api('/api/tts', { text: 'hello' })).status, 401);
  assert.equal((await fetch(`${base}/twilio/incoming`, { method: 'POST' })).status, 403);
}));

test('app: the public try-it box gives a real result and saves nothing', () => withApp(async ({ client, dataDir }) => {
  const { api } = client();
  const { data } = await api('/api/understand', { text: 'खाना बनाया डेढ़ घंटा', lang: 'hi' });
  assert.deepEqual([data.type, data.task, data.hours, data.missing.length], ['work', 'cooking', 1.5, 0]);
  assert.deepEqual((await api('/api/understand', { text: 'advance liya', lang: 'hi' })).data.missing, ['amount']);
  assert.deepEqual(fs.readdirSync(dataDir), ['keys']);
}));

test('accounts: sign-up rules, safe cookies, sign-in, sign-out and lockout', () => withApp(async ({ client, person, dataDir }) => {
  const meena = await person('worker', 'Meena');
  assert.match(meena.set, /HttpOnly/);
  assert.match(meena.set, /SameSite=Strict/);
  const saved = fs.readFileSync(path.join(dataDir, 'accounts.json'), 'utf8');
  assert.ok(!saved.includes(PIN) && !saved.includes(meena.cookie().split('=')[1]), 'no PIN or session key is stored');

  const { api } = client();
  const signUp = (changes) => api('/api/auth/signup', { role: 'worker', name: 'A', phone: '9876543210', pin: PIN, lang: 'en', ...changes });
  assert.equal((await signUp({ phone: meena.phone })).status, 409);
  for (const bad of [{ phone: '112' }, { pin: '123456' }, { pin: '111111' }, { pin: '12' }, { name: ' ' }, { role: 'admin' }]) {
    assert.equal((await signUp(bad)).status, 400, JSON.stringify(bad));
  }
  const signIn = (pin) => api('/api/auth/signin', { role: 'worker', phone: meena.phone, pin });
  assert.equal((await signIn(PIN)).status, 200);
  assert.equal((await api('/api/me')).data.user.name, 'Meena');
  await api('/api/auth/signout', {});
  assert.equal((await api('/api/me')).status, 401);
  const tries = await Promise.all(Array.from({ length: 8 }, () => signIn('999999')));
  assert.equal(tries.filter((r) => r.status === 429).length, 3, 'locked after 5 tries, even when sent together');
  assert.equal((await signIn(PIN)).status, 429);
}));

const CALLS = {
  hi: ['खाना बनाया', 'डेढ़ घंटा', 'हाँ सही है', 'हाँ'],
  ta: ['சமையல் செய்தேன்', 'ஒன்றரை', 'ஆமா', 'ஆமா'],
  en: ['I cooked', 'one and a half', 'yes', 'yes'],
};
for (const [lang, answers] of Object.entries(CALLS)) {
  test(`live (${lang}): the worker speaks, the employer's screen rings, and the reply comes back`, () => withApp(async ({ pair, base }) => {
    const { worker, employer, home } = await pair(lang);
    const workerLive = await listen(base, worker.cookie());
    const employerLive = await listen(base, employer.cookie());
    await Promise.all([workerLive.wait('connected'), employerLive.wait('connected')]);

    await worker.api('/api/call/missed', { device: 'phone-1' });
    assert.equal((await workerLive.wait('incoming')).device, 'phone-1');

    const made = await call(worker, answers);
    assert.equal(made.done, true);
    assert.equal((await employerLive.wait('ring')).entryId, made.entryId);
    const [item] = (await employer.api(`/api/inbox?lang=${lang}`)).data;
    assert.deepEqual([item.workerName, item.hours, 'workerWords' in item, 'timeline' in item], ['Meena', 1.5, false, false]);

    const reply = await answerEntry(employer, made.entryId, [answers[2]]);
    assert.equal(reply.outcome, 'confirmed');
    const message = await workerLive.wait('reply');
    assert.equal(message.status, 'confirmed');
    assert.ok(message.line.text.includes('Joshi ji'));
    const mine = await record(worker, home);
    assert.deepEqual([mine.entries[0].status, mine.pay.workDays, mine.entries[0].timeline.length], ['confirmed', 1, 3]);
    workerLive.close();
    employerLive.close();
  }));
}

test('privacy: private entries never reach the employer in any form', () => withApp(async ({ pair, base }) => {
  const { worker, employer, home } = await pair('en');
  const live = await listen(base, employer.cookie());
  await live.wait('connected');
  const before = live.seen.length;
  const { entryId } = await call(worker, ['I cooked for two hours', 'yes', 'no']);
  const theirs = await record(employer, home);
  assert.deepEqual([theirs.entries.length, theirs.pay.counts.private, theirs.months.length], [0, 0, 1]);
  assert.deepEqual((await employer.api('/api/inbox')).data, []);
  assert.equal((await employer.api('/api/reply/start', { entryId })).status, 404);
  assert.equal((await record(worker, home)).entries[0].status, 'private');
  assert.equal(live.seen.length, before, 'no live message was sent either');

  await worker.api(`/api/entries/${entryId}/share`, {});
  await live.wait('ring');
  assert.equal((await record(employer, home)).entries.length, 1, 'it appears once the worker shares it');
  live.close();

  await worker.api(`/api/homes/${home}/unlink`, {});
  assert.equal((await employer.api(`/api/homes/${home}/record`)).status, 404, 'unlinking ends access at once');
}));

test('privacy: the sharing choice for each home is followed, and unclear means private', () => withApp(async ({ pair, client }) => {
  const { worker, home } = await pair('en');
  const status = async (id) => (await record(worker, home)).entries.find((e) => e.entryId === id).status;
  const unclear = await call(worker, ['I cooked for two hours', 'yes', 'hmm', 'hmm']);
  assert.equal(await status(unclear.entryId), 'private');
  await worker.api(`/api/homes/${home}/sharing`, { sharing: 'always' });
  assert.equal(await status((await call(worker, ['I did the laundry for one hour', 'yes'])).entryId), 'recorded');
  await worker.api(`/api/homes/${home}/sharing`, { sharing: 'private' });
  assert.equal(await status((await call(worker, ['I did the dishes for one hour', 'yes'])).entryId), 'private');
  assert.equal((await client().api(`/api/homes/${home}/sharing`, { sharing: 'always' })).status, 401);
}));

test('access: one person cannot open or change anything that belongs to another', () => withApp(async ({ pair, person }) => {
  const { worker, employer, home, code } = await pair('en');
  const { entryId } = await call(worker, ['I cooked for two hours', 'yes', 'yes']);
  const { data: open } = await worker.api('/api/call/start', { lang: 'en' });
  const other = { worker: await person('worker', 'Other'), employer: await person('employer', 'Other boss') };
  assert.equal((await other.employer.api('/api/invites/accept', { code })).status, 404, 'an invite works only once');
  assert.equal((await other.worker.api('/api/call/turn', { sessionId: open.sessionId, text: 'yes' })).status, 410);
  assert.equal((await other.employer.api('/api/reply/start', { entryId })).status, 404);
  assert.equal((await worker.api('/api/reply/start', { entryId })).status, 403);
  assert.equal((await employer.api('/api/call/start', {})).status, 403);
  for (const who of [other.worker, other.employer]) {
    assert.equal((await who.api(`/api/homes/${home}/record`)).status, 404);
    assert.equal((await who.api(`/api/homes/${home}/terms`, { monthlyPay: 1, scheduledDays: 1, paidLeaveDays: 0 })).status, 404);
    assert.equal((await who.api(`/api/homes/${home}/unlink`, {})).status, 404);
  }
  assert.equal((await other.worker.api(`/api/entries/${entryId}/share`, {})).status, 404);
}));

test('terms: both people agree by voice, then pay updates live', () => withApp(async ({ pair, base }) => {
  const { worker, employer, home } = await pair('en');
  const live = await listen(base, employer.cookie());
  await live.wait('connected');
  const terms = { monthlyPay: 7800, scheduledDays: 26, paidLeaveDays: 2 };
  await worker.api(`/api/homes/${home}/terms`, terms);
  assert.equal((await live.wait('terms')).by, 'worker');
  live.close();
  assert.equal((await worker.api(`/api/homes/${home}/terms`)).status, 404, 'you cannot answer your own terms');
  const { data: asked } = await employer.api(`/api/homes/${home}/terms?lang=en`);
  assert.match(asked.line.text, /seven thousand eight hundred rupees/);
  const reply = (words) => employer.api(`/api/homes/${home}/terms/${asked.termsId}`, { words, lang: 'en' });
  assert.equal((await reply('hmm')).data.outcome, 'unclear');
  assert.equal((await reply('yes')).data.outcome, 'agreed');

  const { entryId } = await call(worker, ['I cooked for two hours', 'yes', 'yes']);
  assert.equal((await record(worker, home)).pay.balance, 0, 'a shared entry alone adds no pay');
  await answerEntry(employer, entryId, ['yes']);
  assert.equal((await record(worker, home)).pay.balance, 300);

  await employer.api(`/api/homes/${home}/terms`, { ...terms, monthlyPay: 5200 });
  const { data: change } = await worker.api(`/api/homes/${home}/terms`);
  await worker.api(`/api/homes/${home}/terms/${change.termsId}`, { words: 'yes' });
  assert.equal((await record(worker, home)).pay.balance, 300, 'a change never reprices this month');
  assert.equal((await worker.api('/api/me')).data.homes[0].terms.upcoming.fromMonth, '2026-12');
}));

test('call: changes, cancelling, duplicates and more than one home', () => withApp(async ({ pair }) => {
  const { worker, home } = await pair('hi');
  const entries = async () => (await record(worker, home)).entries;
  await call(worker, ['खाना बनाया डेढ़ घंटा', 'बदलना है', 'दो घंटे', 'हाँ', 'नहीं']);
  assert.equal((await entries())[0].hours, 2);
  for (const answers of [['खाना बनाया एक घंटा', 'hmm', 'hmm'], ['खाना बनाया एक घंटा', 'नहीं', 'रहने दो'], ['shh', 'shh', 'shh']]) {
    assert.deepEqual((await call(worker, answers)).savedIds, []);
  }
  const repeat = await call(worker, ['खाना बनाया तीन घंटे']);
  assert.match(repeat.spoken[1], /पहले से है/, 'a likely duplicate is pointed out');
  assert.equal((await entries()).length, 1);

  await worker.api('/api/homes', { name: 'Verma aunty' });
  const { savedIds, spoken } = await call(worker, [
    'जोशी जी के घर बर्तन धोए आधा घंटा', 'हाँ', 'नहीं', 'वर्मा आंटी के घर सफाई एक घंटा', 'हाँ', 'नहीं',
  ]);
  assert.equal(savedIds.length, 2, spoken.join(' | '));
  const asked = await call(worker, ['कपड़े धोए एक घंटा']);
  assert.deepEqual(asked.choices, ['Joshi ji', 'Verma aunty'], 'with two homes, it asks which one');
}));

test('call: a correction or a later dispute always needs a new reply', () => withApp(async ({ pair }) => {
  const { worker, employer, home } = await pair('en');
  const { entryId } = await call(worker, ['I cooked for two hours', 'yes', 'yes']);
  assert.equal((await answerEntry(employer, entryId, ['yes but only one hour', 'hmm'])).outcome, null);
  assert.equal((await answerEntry(employer, entryId, ['no', 'It was one hour'])).outcome, 'disputed');
  await call(worker, ['one hour', 'yes'], { entryId });
  const [fixed] = (await record(worker, home)).entries;
  assert.deepEqual([fixed.status, fixed.hours, fixed.history[0].reason], ['recorded', 1, 'It was one hour']);
  assert.equal((await answerEntry(employer, entryId, ['yes'])).outcome, 'confirmed');
  assert.equal((await answerEntry(employer, entryId, ['Wrong day'], { dispute: true })).outcome, 'disputed');
  const [entry] = (await record(employer, home)).entries;
  assert.deepEqual(entry.history.map((h) => h.status), ['disputed', 'confirmed']);
  assert.equal((await worker.api('/api/record/verify')).data.ok, true);
}));

const SAFETY = {
  hi: 'कल स्टील के डिब्बे साफ़ करूँगी', ta: 'நாளைக்கு ஸ்டீல் டப்பா கழுவுவேன்', en: 'I will clean the steel boxes tomorrow',
};
for (const lang of ['hi', 'ta', 'en']) {
  test(`support (${lang}): off by default, then yes, no and unclear`, () => withApp(async ({ pair, client, app, dataDir }) => {
    const { worker, employer, home } = await pair(lang);
    const [work, hours, yes] = CALLS[lang];
    const no = { hi: 'नहीं', ta: 'இல்லை', en: 'no' }[lang];
    const { question, closing } = SAFETY_LINES[lang];
    const withSentence = `${work}. ${SAFETY[lang]}`;
    const set = (changes = {}) => worker.api('/api/support', {
      pin: PIN, sentence: SAFETY[lang], again: SAFETY[lang], phone: '9999900000', time: '16:30', ...changes,
    });

    const off = await worker.api('/api/call/start', { lang });
    const first = await worker.api('/api/call/turn', { sessionId: off.data.sessionId, text: SAFETY[lang] });
    assert.ok(first.data.lines.every((l) => l.text !== question), 'nothing happens until it is turned on');
    assert.equal((await set({ pin: '000001' })).status, 403);
    assert.equal((await set({ again: 'something else entirely here' })).status, 400);
    assert.deepEqual((await set()).data, { ok: true });

    const desk = client();
    assert.equal((await desk.api('/api/desk/signin', { code: '1' })).status, 401);
    await desk.api('/api/desk/signin', { code: app.locals.haazri.vault.deskCode });
    const requests = async () => (await desk.api('/api/desk/requests')).data;

    const unclear = await call(worker, [withSentence, 'hmm', hours, yes, no]);
    assert.equal(unclear.spoken[1], question);
    const declined = await call(worker, [withSentence, no, hours, yes, no]);
    assert.ok(![...unclear.spoken, ...declined.spoken].includes(closing));
    assert.equal((await requests()).length, 0);

    const accepted = await call(worker, [withSentence, yes, hours, yes, no]);
    assert.ok(accepted.spoken.includes(closing));
    assert.ok(!accepted.spoken.slice(3).includes(closing), 'the closing line is never the normal "saved" line');
    const [request] = await requests();
    assert.deepEqual(Object.keys(request).sort(), ['callbackAt', 'id', 'phone', 'requestedAt', 'status']);
    assert.deepEqual([request.phone, request.callbackAt.slice(11, 16)], ['+919999900000', '11:00'], '16:30 in India');
    await call(worker, [work, hours, `${yes}. ${SAFETY[lang]}`, yes, no]);
    assert.equal((await requests()).length, 2, 'it also works while an entry is read back');

    const exported = JSON.stringify((await worker.api('/api/me/export')).data);
    const seen = exported + JSON.stringify([await record(worker, home), await record(employer, home)]);
    const files = fs.readdirSync(dataDir, { recursive: true }).map((f) => path.join(dataDir, String(f)))
      .filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('');
    for (const text of [seen, files]) assert.doesNotMatch(text, /steel|स्टील|ஸ்டீல்|9999900000|callbackAt/i);

    assert.equal((await worker.api('/api/desk/requests')).status, 401, 'an account cannot open the desk');
    assert.deepEqual((await worker.api('/api/support/off', { pin: PIN })).data, { ok: true }, 'the same reply, on or off');
    const after = await call(worker, [withSentence, hours, yes, no]);
    assert.ok(!after.spoken.includes(question));
  }));
}

test('support: an unsaved request gives no closing line, and the LLM never sees the sentence', async () => {
  const seen = [];
  const calls = createWorkerCalls({
    today: () => TODAY,
    understand: async (text) => { seen.push(text); return null; },
    getContext: () => ({
      user: { name: 'Meena', lang: 'en' },
      homes: [{ id: 'h1', name: 'Joshi', names: ['Joshi'] }],
      ledger: createLedger(path.join(tempDir, 'support-ledger.json'), { today: () => TODAY }),
      sentence: SAFETY.en,
      requestSupport() { throw new Error('disk full'); },
      onShared() {},
    }),
  });
  const { sessionId } = calls.start('u1');
  await calls.turn('u1', sessionId, SAFETY.en);
  const result = await calls.turn('u1', sessionId, 'yes');
  assert.ok(!result.lines.some((l) => l.text === SAFETY_LINES.en.closing));
  for (const text of ['I will also clean the big steel boxes tomorrow', 'I cooked for two hours']) {
    await calls.turn('u1', calls.start('u1').sessionId, text);
  }
  assert.deepEqual(seen, ['I cooked for two hours']);
});

test('support: if its file cannot be opened, calls still work and the words stay private', () => withApp(async ({ pair, dataDir }) => {
  const { worker, home } = await pair('en');
  fs.writeFileSync(path.join(dataDir, 'support.json'), '{"iv":"x","tag":"x","data":"x"}');
  const { entryId } = await call(worker, ['I cooked for two hours', 'yes', 'no']);
  const entry = (await record(worker, home)).entries.find((e) => e.entryId === entryId);
  assert.deepEqual([entry.hours, entry.workerWords], [2, '']);
  assert.equal((await worker.api('/api/me/delete', { pin: PIN })).status, 500);
  assert.equal((await worker.api('/api/me')).status, 200, 'nothing was half deleted');
}));

test('certificate: made after a yes, signed, checked against the record, and can be cancelled', () => withApp(async ({ pair, client, base, dataDir }) => {
  const { worker, employer, home } = await pair('en');
  const ask = { homeId: home, month: '2026-11', lang: 'en' };
  await call(worker, ['I cooked for two hours', 'yes', 'no']);
  assert.equal((await worker.api('/api/certificates/preview', ask)).status, 400, 'private days alone cannot be shared');
  const { entryId } = await call(worker, ['I did the laundry for one hour', 'yes', 'yes']);
  await answerEntry(employer, entryId, ['yes']);
  const { preview } = (await worker.api('/api/certificates/preview', ask)).data;
  assert.deepEqual([preview.worker, preview.home, preview.daysConfirmed, preview.daysWaiting], ['Meena', 'R. Joshi', 1, 0]);
  assert.equal((await worker.api('/api/certificates', { ...ask, words: 'hmm' })).data.outcome, 'unclear');
  assert.equal((await worker.api('/api/certificates', { ...ask, words: 'no' })).data.outcome, 'not_shared');
  const { id } = (await worker.api('/api/certificates', { ...ask, words: 'yes' })).data;

  const visitor = client();
  const check = async () => (await visitor.api(`/api/certificates/${id}/verify`)).data;
  assert.deepEqual([(await check()).valid, (await check()).changedSince], [true, false]);
  for (const key of ['workerId', 'homeId', 'hours', 'balance', 'headSeq']) assert.ok(!(key in (await check()).certificate), key);
  assert.match(await (await fetch(`${base}/api/certificates/${id}/qr.svg`)).text(), /<svg/);
  await call(worker, ['I did the dishes for one hour', 'yes', 'yes']);
  assert.deepEqual([(await check()).valid, (await check()).changedSince], [true, true]);

  for (const [file, from, to] of [['certificates.json', '"daysConfirmed": 1', '"daysConfirmed": 9'],
    [`records/${worker.user.id}.json`, '"hours": 1,', '"hours": 9,']]) {
    const full = path.join(dataDir, file);
    const original = fs.readFileSync(full, 'utf8');
    assert.ok(original.includes(from), file);
    fs.writeFileSync(full, original.replace(from, to));
    assert.equal((await check()).valid, false, `an edited ${file} fails`);
    fs.writeFileSync(full, original);
  }
  assert.equal((await employer.api(`/api/certificates/${id}/cancel`, {})).status, 403);
  await worker.api(`/api/certificates/${id}/cancel`, {});
  assert.equal((await visitor.api(`/api/certificates/${id}`)).status, 404);
}));

test('leaving: deleting an account needs the PIN, and removes its data', () => withApp(async ({ pair, dataDir }) => {
  const { worker, employer } = await pair('en');
  await call(worker, ['I cooked for two hours', 'yes', 'yes']);
  assert.equal((await worker.api('/api/me/delete', { pin: '999999' })).status, 403);
  assert.equal((await worker.api('/api/me/delete', { pin: PIN })).status, 200);
  assert.equal((await worker.api('/api/me')).status, 401);
  assert.deepEqual((await employer.api('/api/me')).data.homes, []);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'records')), []);
  assert.ok(!fs.readFileSync(path.join(dataDir, 'accounts.json'), 'utf8').includes('Meena'));
}));

test('system check: every check passes and no temporary data is left behind', async () => {
  const before = fs.readdirSync(path.dirname(tempDir)).filter((name) => name.startsWith('haazri-check-')).length;
  const { results, passed, total } = await runSystemCheck();
  assert.equal(passed, total, JSON.stringify(results.filter((r) => !r.ok)));
  assert.equal(fs.readdirSync(path.dirname(tempDir)).filter((name) => name.startsWith('haazri-check-')).length, before);
});

test('providers: the LLM is used when valid, and falls back when it fails', async () => {
  const content = (text) => async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) });
  const ask = (fetchFn) => createProviders({ LLM_API_KEY: 'test' }, fetchFn).understand('khana', { today: TODAY });
  const good = { type: 'work', task: 'cooking', hours: 2, amount: null, paid: null, date: TODAY };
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

test('speech: Sarvam AI gets the right request, and each problem has a clear message', async () => {
  let sent = null;
  const ask = (reply) => createProviders({ SARVAM_API_KEY: 'secret-key' }, async (url, options) => {
    sent = { url, ...options };
    return reply();
  });
  const audio = { buffer: Buffer.from('sound'), mimetype: 'audio/webm;codecs=opus' };
  const good = ask(() => ({ ok: true, json: async () => ({ transcript: 'आज खाना बनाया' }) }));
  assert.equal(await good.speechToText(audio, 'hi'), 'आज खाना बनाया');
  assert.equal(sent.url, 'https://api.sarvam.ai/speech-to-text');
  assert.equal(sent.headers['api-subscription-key'], 'secret-key');
  assert.deepEqual(['model', 'mode', 'language_code'].map((k) => sent.body.get(k)), ['saaras:v4', 'transcribe', 'hi-IN']);
  assert.deepEqual([sent.body.get('file').name, sent.body.get('file').type], ['speech.webm', 'audio/webm']);

  const { warn } = console;
  const logged = [];
  console.warn = (text) => logged.push(text);
  try {
    const refuse = (status, code) => ask(() => ({ ok: false, status, json: async () => ({ error: { code, message: 'private detail' } }) }));
    for (const [status, code, message] of [[402, '', /credits/], [403, 'invalid_api_key_error', /API key/], [429, 'insufficient_quota_error', /credits/],
      [429, 'rate_limit_exceeded_error', /too many requests/], [400, 'invalid_request_error', /could not use/], [500, '', /problem right now/]]) {
      await assert.rejects(refuse(status, code).speechToText(audio, 'hi'), message);
    }
    await assert.rejects(ask(() => { throw new Error('offline'); }).speechToText(audio, 'hi'), /could not be reached/);
  } finally {
    console.warn = warn;
  }
  assert.ok(!logged.join().includes('secret-key') && !logged.join().includes('private detail'));
});

test('phone: a missed call is declined, called back, and runs the whole call', async () => {
  const placed = [];
  const number = String(phones + 1); // the first person made below
  const env = {
    TWILIO_ACCOUNT_SID: 'AC1',
    TWILIO_AUTH_TOKEN: 'token',
    TWILIO_FROM_NUMBER: '+15550000000',
    TWILIO_ALLOWED_NUMBERS: `+91${number}`,
    PUBLIC_BASE_URL: 'https://haazri.example/',
  };
  const fetchFn = async (url, { body }) => { placed.push(Object.fromEntries(body)); return { ok: true }; };
  await withApp(async ({ pair, base }) => {
    const { worker, employer, home } = await pair('hi');
    const post = async (url, params) => {
      const signed = `https://haazri.example${url}${Object.keys(params).sort().map((k) => k + params[k]).join('')}`;
      const signature = crypto.createHmac('sha1', 'token').update(signed).digest('base64');
      const response = await fetch(base + url, {
        method: 'POST', headers: { 'X-Twilio-Signature': signature }, body: new URLSearchParams(params),
      });
      return response.text();
    };
    assert.equal((await fetch(`${base}/twilio/incoming`, { method: 'POST', body: new URLSearchParams({ From: '1' }) })).status, 403);
    assert.equal((await worker.api('/api/call/missed', { phone: true })).status, 403, 'phone calls are off until turned on');
    await worker.api('/api/me/settings', { phoneCalls: true });
    await employer.api('/api/me/settings', { phoneCalls: true });

    assert.match(await post('/twilio/incoming', { From: `+91${number}` }), /<Reject/);
    for (let i = 0; i < 300 && !placed.length; i += 1) await new Promise((resolve) => { setTimeout(resolve, 25); });
    assert.equal(placed[0].To, `+91${number}`);
    assert.equal((await worker.api('/api/call/missed', { phone: true })).status, 429, 'no repeat call within a minute');

    const link = new URL(placed[0].Url);
    let xml = await post(link.pathname + link.search, { CallSid: 'CA1' });
    assert.match(xml, /<Gather input="speech" language="hi-IN"/);
    for (const SpeechResult of ['खाना बनाया डेढ़ घंटा', 'हाँ', 'हाँ']) {
      xml = await post(xml.match(/action="([^"]+)"/)[1].replace(/&#38;/g, '&'), { CallSid: 'CA1', SpeechResult });
    }
    assert.match(xml, /<Hangup\/>/);
    assert.equal((await record(employer, home)).entries[0].status, 'recorded');
    assert.equal(placed.length, 1, 'a number that is not on the allowed list is never called');
    assert.match(await post(link.pathname + link.search, { CallSid: 'CA2' }), /<Hangup\/>/, 'a call link works once');
  }, { env, fetchFn });
});
