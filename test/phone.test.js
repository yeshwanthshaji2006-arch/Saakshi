'use strict';
// Real phone calls, with a stand-in for Twilio. No real call is ever made.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('./run');
const { createProviders, twiml } = require('../server/providers');
const { SAFETY_LINES } = require('../server/safety');

const BASE = 'https://saakshi.example';
const SECRET = 'a-long-test-secret';
const REQUIRED = {
  TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'token', TWILIO_PHONE_NUMBER: '+15550000000', PUBLIC_BASE_URL: `${BASE}/`,
};
const unescape = (text) => text.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code));
const actionOf = (xml) => unescape(xml.match(/action="([^"]+)"/)?.[1] || '');
const spokenIn = (xml) => unescape([...xml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((m) => m[1]).join(' '));

function assertTwiml(xml) {
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?><Response>') && xml.endsWith('</Response>'), xml);
  const open = [];
  for (const [, close, tag, self] of xml.slice(38).matchAll(/<(\/?)(\w+)(?:\s+\w+="[^"<&]*(?:&#\d+;[^"<&]*)*")*\s*(\/?)>/g)) {
    if (close) assert.equal(open.pop(), tag, xml);
    else if (!self) open.push(tag);
  }
  assert.deepEqual(open, [], xml);
}

module.exports = ({ withApp, record, PIN, SAFETY, nextPhone }) => {
  // The worker and employer made by pair() get the next two phone numbers.
  async function withPhone(fn, { changes = {}, refuse = null } = {}) {
    const first = Number(nextPhone());
    const placed = [];
    const env = {
      ...REQUIRED, TASKS_SECRET: SECRET, DEMO_WORKER_PHONE: `+91${first}`, DEMO_EMPLOYER_PHONE: `+91${first + 1}`, ...changes,
    };
    const fetchFn = async (url, { body }) => {
      if (refuse) return { ok: false, ...refuse };
      placed.push({ ...Object.fromEntries(body), sid: `CA-out-${placed.length + 1}` });
      return { ok: true, json: async () => ({ sid: placed.at(-1).sid }) };
    };
    const { log, warn } = console;
    const logs = [];
    console.log = (text) => (/^Phone call to/.test(text) ? logs.push(text) : log(text));
    console.warn = (text) => logs.push(text);
    try {
      await withApp(async (app) => {
        const people = await app.pair('hi');
        const post = async (url, params, signature = null) => {
          const signed = `${BASE}${url}${Object.keys(params).sort().map((k) => k + params[k]).join('')}`;
          const good = crypto.createHmac('sha1', 'token').update(signed).digest('base64');
          const response = await fetch(app.base + url, {
            method: 'POST', headers: { 'X-Twilio-Signature': signature ?? good }, body: new URLSearchParams(params),
          });
          return { status: response.status, xml: await response.text() };
        };
        const local = (url) => url.replace(BASE, '');
        const call = {
          start: async (made) => (await post(local(made.Url), { CallSid: made.sid })).xml,
          async say(made, xml, ...answers) {
            let next = xml;
            for (const item of answers) {
              assert.ok(actionOf(next), `the call ended before "${item}": ${spokenIn(next)}`);
              const heard = typeof item === 'number' ? { Digits: String(item) } : item && { SpeechResult: item };
              next = (await post(actionOf(next), { CallSid: made.sid, ...heard })).xml;
              assertTwiml(next);
            }
            return next;
          },
          end: (made, status = 'completed') => post(local(made.StatusCallback), { CallSid: made.sid, CallStatus: status }),
        };
        const waitFor = async (count) => {
          for (let i = 0; i < 250 && placed.length < count; i += 1) await new Promise((resolve) => { setTimeout(resolve, 20); });
          assert.equal(placed.length, count);
          return placed.at(-1);
        };
        const ring = async () => {
          const { status, data } = await people.worker.api('/api/call/missed', { phone: true });
          assert.equal(status, 200, JSON.stringify(data));
          return placed.at(-1);
        };
        const entries = async (who = people.worker) => (await record(who, people.home)).entries;
        await fn({ ...app, ...people, post, call, placed, waitFor, ring, entries, logs, first });
      }, { env, fetchFn });
    } finally {
      Object.assign(console, { log, warn });
    }
  }

  test('phone: TwiML is valid, escaped, and listens for speech and keys in hi-IN', () => {
    const xml = twiml({ lines: [{ text: 'A & B <"c">' }], lang: 'hi', next: '/twilio/voice/entry?call=a&step=1' });
    assertTwiml(xml);
    assert.match(xml, /<Gather input="speech dtmf" numDigits="1"[^>]* language="hi-IN" speechTimeout="auto" method="POST"/);
    assert.match(xml, /<Say voice="[^"]+" language="hi-IN">/);
    assert.deepEqual([actionOf(xml), spokenIn(xml)], ['/twilio/voice/entry?call=a&step=1', 'A & B <"c">']);
    const last = twiml({ lines: [{ text: 'x' }], lang: 'ta', next: null });
    assertTwiml(last);
    assert.match(last, /language="ta-IN"[\s\S]*<Hangup\/>/);
  });

  test('phone: any missing setting means simulated calls, and only listed Indian mobiles can be called', () => {
    const full = { ...REQUIRED, DEMO_WORKER_PHONE: '+919800000001' };
    const check = (env) => createProviders(env).status().phone;
    assert.equal(check(full), 'Twilio (real calls)');
    for (const name of Object.keys(full)) assert.match(check({ ...full, [name]: '' }), /^Simulated/, name);
    assert.match(check({ ...full, PUBLIC_BASE_URL: 'http://localhost:3000' }), /^Simulated/);
    const { canCall } = createProviders({ ...full, TWILIO_ALLOWED_NUMBERS: '112, +15551234567, +91 98000 00002' });
    assert.deepEqual(['+919800000001', '+919800000002', '+919800000003', '112', '+15551234567'].map(canCall), [true, true, false, false, false]);
  });

  test('phone: a missing detail, then the employer is called after the worker hangs up', () => withPhone(async (t) => {
    const made = await t.ring();
    assert.deepEqual([made.To, made.From], [`+91${t.first}`, '+15550000000']);
    let xml = await t.call.start(made);
    assertTwiml(xml);
    assert.match(spokenIn(xml), /Meena/);
    assert.match(actionOf(xml), /^\/twilio\/voice\/entry\?call=[0-9a-f]{32}&step=1$/);
    xml = await t.call.say(made, xml, 'खाना बनाया');
    assert.equal(spokenIn(xml), 'कितने घंटे?');
    xml = await t.call.say(made, xml, 'डेढ़ घंटा', 'सही');
    assert.equal((await t.entries())[0].status, 'private', 'it is private until a second yes');
    xml = await t.call.say(made, xml, 'हाँ');
    assert.match(xml, /<Hangup\/>/);
    assert.equal(t.placed.length, 1, 'the employer is not called while this phone is in use');

    await t.call.end(made);
    await t.call.end(made); // Twilio can send this twice
    const asked = await t.waitFor(2);
    assert.equal(asked.To, `+91${t.first + 1}`);
    xml = await t.call.start(asked);
    assert.match(spokenIn(xml), /Meena.*डेढ़ घंटा/);
    assert.match(actionOf(xml), /^\/twilio\/voice\/reply\?/);
    assert.match(await t.call.say(asked, xml, 'हाँ'), /<Hangup\/>/);
    await t.call.end(asked);
    const [entry] = await t.entries();
    assert.deepEqual([entry.status, entry.reply.typed], ['confirmed', false]);
    assert.deepEqual(t.logs, ['Phone call to worker: completed', 'Phone call to employer: completed']);
  }));

  test('phone: keys 1 and 2 work in both calls, and are marked as not spoken', () => withPhone(async (t) => {
    await t.worker.api(`/api/homes/${t.home}/sharing`, { sharing: 'always' });
    const made = await t.ring();
    let xml = await t.call.say(made, await t.call.start(made), 'खाना बनाया', 2, 2);
    assert.equal(spokenIn(xml), 'क्या बदलना है?', '2 means change');
    xml = await t.call.say(made, xml, 'तीन घंटे', 1);
    assert.match(xml, /<Hangup\/>/);
    assert.equal((await t.entries())[0].hours, 3);
    await t.call.end(made);
    const asked = await t.waitFor(2);
    xml = await t.call.say(asked, await t.call.start(asked), 2);
    assert.equal(spokenIn(xml), 'क्या गलत है?');
    await t.call.say(asked, xml, 'एक घंटा था');
    const [entry] = await t.entries();
    assert.deepEqual([entry.status, entry.reply.reason, entry.reply.typed], ['disputed', 'एक घंटा था', true]);
  }));

  test('phone: one phone can be both worker and employer, one call after the other', () => withPhone(async (t) => {
    const boss = t.client();
    const { data: made } = await boss.api('/api/auth/signup', { role: 'employer', name: 'Same phone', phone: String(t.first), pin: PIN, lang: 'hi' });
    assert.ok(made.user);
    const home = (await t.worker.api('/api/homes', { name: 'Verma aunty' })).data.id;
    const { code } = (await t.worker.api(`/api/homes/${home}/invite`, {})).data;
    await boss.api('/api/invites/accept', { code });
    const first = await t.ring();
    const end = await t.call.say(first, await t.call.start(first), 'वर्मा आंटी के घर सफाई एक घंटा', 'सही', 'हाँ', 'नहीं');
    assert.match(end, /<Hangup\/>/);
    assert.equal(t.placed.length, 1, 'not called while the phone is busy');
    await t.call.end(first);
    const second = await t.waitFor(2);
    assert.equal(second.To, first.To, 'the same phone rings again, with no one-minute wait');
    await t.call.say(second, await t.call.start(second), 1);
    const entry = (await record(t.worker, home)).entries[0];
    assert.deepEqual([entry.status, entry.reply.typed], ['confirmed', true]);
  }));

  test('phone: employer says no with a reason, or does not answer', () => withPhone(async (t) => {
    const { data } = await t.worker.api('/api/call/start', { lang: 'hi' });
    let reply = data;
    for (const text of ['खाना बनाया दो घंटे', 'हाँ', 'हाँ']) reply = (await t.worker.api('/api/call/turn', { sessionId: data.sessionId, text })).data;
    assert.equal(reply.done, true);
    const first = await t.waitFor(1); // a call in the app phones the employer straight away
    await t.call.end(first, 'no-answer');
    assert.equal((await t.entries())[0].status, 'recorded', 'no answer never confirms');
    const [entry] = await t.entries();
    assert.equal((await t.worker.api('/api/me')).data.homes[0].canPhone, true);
    assert.equal((await t.worker.api(`/api/entries/${entry.entryId}/phone`, {})).status, 429, 'not twice in a minute');
    assert.equal((await t.employer.api(`/api/entries/${entry.entryId}/phone`, {})).status, 403);
    assert.deepEqual(t.logs, ['Phone call to employer: no-answer']);
  }));

  test('phone: the employer can dispute by voice, and silence saves nothing', () => withPhone(async (t) => {
    await t.worker.api(`/api/homes/${t.home}/sharing`, { sharing: 'always' });
    const made = await t.ring();
    await t.call.say(made, await t.call.start(made), 'खाना बनाया दो घंटे', 'सही');
    await t.call.end(made);
    const asked = await t.waitFor(2);
    let xml = await t.call.start(asked);
    xml = await t.call.say(asked, xml, null);
    assert.match(spokenIn(xml), /साफ़ नहीं आई.*Meena/, 'it repeats the question once');
    assert.equal((await t.entries())[0].status, 'recorded');
    xml = await t.call.say(asked, xml, 'नहीं', 'एक घंटा था');
    assert.match(xml, /<Hangup\/>/);
    assert.deepEqual([(await t.entries())[0].status, (await t.entries())[0].reply.reason], ['disputed', 'एक घंटा था']);
  }));

  test('phone: silence is asked about once, then the call ends politely', () => withPhone(async (t) => {
    const made = await t.ring();
    const xml = await t.call.say(made, await t.call.start(made), 'खाना बनाया दो घंटे', null);
    assert.match(spokenIn(xml), /साफ़ नहीं आई.*दो घंटे/);
    const end = await t.call.say(made, xml, null);
    assert.match(end, /कुछ नया नहीं लिखा गया[\s\S]*<Hangup\/>/);
    assert.deepEqual(await t.entries(), []);
  }));

  test('phone: repeated and wrong webhooks never save anything twice', () => withPhone(async (t) => {
    await t.worker.api(`/api/homes/${t.home}/sharing`, { sharing: 'private' });
    const made = await t.ring();
    const greeting = await t.call.start(made);
    assert.equal(await t.call.start(made), greeting, 'the same start gives the same reply');
    const readback = await t.call.say(made, greeting, 'खाना बनाया दो घंटे');
    const params = { CallSid: made.sid, SpeechResult: 'हाँ' };
    const replies = await Promise.all([1, 2, 3].map(() => t.post(actionOf(readback), params)));
    assert.equal(new Set(replies.map((r) => r.xml)).size, 1);
    assert.equal((await t.entries()).length, 1);
    const stranger = await t.post(actionOf(readback), { CallSid: 'CA-someone-else', SpeechResult: 'हाँ' });
    assert.match(stranger.xml, /<Hangup\/>/, 'another call cannot join in');
    for (const signature of ['', 'bad', Buffer.alloc(20).toString('base64')]) {
      for (const url of ['incoming', 'start', 'entry', 'reply', 'status']) {
        assert.equal((await t.post(`/twilio/voice/${url}?call=x`, { CallSid: 'CA1' }, signature)).status, 403, url);
      }
    }
    assert.equal((await t.entries()).length, 1);
  }));

  test('phone: a missed call is declined, then called back once', () => withPhone(async (t) => {
    const missed = (sid, from) => t.post('/twilio/voice/incoming', { CallSid: sid, From: from });
    for (const [sid, from] of [['CA-a', `+91${t.first}`], ['CA-a', `+91${t.first}`], ['CA-b', `+91${t.first}`]]) {
      const { xml } = await missed(sid, from);
      assertTwiml(xml);
      assert.match(xml, /<Reject reason="busy"\/>/);
    }
    const made = await t.waitFor(1);
    assert.equal(made.To, `+91${t.first}`);
    assert.match((await missed('CA-x', '+919999999999')).xml, /रजिस्टर नहीं है/, 'unknown callers hear why');
    assert.equal(t.placed.length, 1, 'called only once');
    assert.match(spokenIn(await t.call.start(made)), /Meena/);
    const employer = await (async () => { await missed('CA-d', `+91${t.first + 1}`); return t.waitFor(2); })();
    assert.equal(employer.To, `+91${t.first + 1}`);
    assert.match(await t.call.start(employer), /कोई एंट्री बाकी नहीं[\s\S]*<Hangup\/>/);
  }, { changes: { INBOUND_MODE: 'callback' } }));

  const inbound = (t, sid, number) => t.post('/twilio/voice/incoming', { CallSid: sid, From: `+91${number}` });

  for (const changes of [{}, { INBOUND_MODE: 'answer' }]) {
    test(`phone: a worker rings in and is answered (${changes.INBOUND_MODE || 'default'}), then the employer is called`, () => withPhone(async (t) => {
      const made = { sid: 'CA-in' };
      const { xml: greeting } = await inbound(t, made.sid, t.first);
      assertTwiml(greeting);
      assert.match(spokenIn(greeting), /Meena/);
      assert.match(greeting, /<Gather input="speech dtmf"[^>]* language="hi-IN"/);
      assert.equal((await inbound(t, made.sid, t.first)).xml, greeting, 'a repeat from Twilio is the same call');
      let xml = await t.call.say(made, greeting, 9);
      assert.equal(spokenIn(xml), spokenIn(greeting), '9 repeats an open question');
      const readback = await t.call.say(made, xml, 'खाना बनाया दो घंटे');
      xml = await t.call.say(made, readback, null, 9);
      assert.equal(spokenIn(xml), spokenIn(readback), '9 repeats the read-back');
      assert.deepEqual(await t.entries(), [], 'neither silence nor 9 is a yes');
      xml = await t.call.say(made, xml, 2);
      assert.equal(spokenIn(xml), 'क्या बदलना है?');
      const changed = await t.call.say(made, xml, 'तीन घंटे');
      xml = await t.call.say(made, changed, 1);
      await t.call.say(made, changed, 1); // Twilio sends this step again
      assert.equal((await t.entries()).length, 1);
      assert.match(await t.call.say(made, xml, 1), /<Hangup\/>/);
      assert.equal(t.placed.length, 0, 'not while the worker is still on the phone');

      const ended = () => t.post('/twilio/voice/status', { CallSid: made.sid, CallStatus: 'completed' });
      await Promise.all([ended(), ended()]);
      const asked = await t.waitFor(1);
      assert.equal(asked.To, `+91${t.first + 1}`);
      xml = await t.call.start(asked);
      const again = await t.call.say(asked, xml, 9);
      assert.equal(spokenIn(again), spokenIn(xml), 'the employer can press 9 too');
      await t.call.say(asked, again, 1);
      const [entry] = await t.entries();
      assert.deepEqual([entry.hours, entry.status], [3, 'confirmed']);
      const late = await inbound(t, made.sid, t.first);
      assert.match(late.xml, /<Hangup\/>/, 'a late repeat does not start a new call');
      assert.equal(t.placed.length, 1);
    }, { changes }));
  }

  test('phone: an employer rings in and answers every waiting entry', () => withPhone(async (t) => {
    const { saakshi } = t.app.locals;
    const worker = saakshi.ledgerFor(t.worker.user.id);
    const none = await inbound(t, 'CA-none', t.first + 1);
    assert.match(none.xml, /कोई एंट्री बाकी नहीं[\s\S]*<Hangup\/>/);
    for (const [task, hours] of [['cooking', 2], ['cleaning', 1], ['laundry', 3]]) {
      const entry = worker.createEntry({ entryType: 'work', home: t.home, task, hours, date: saakshi.today(), workerWords: '' });
      if (hours !== 3) await t.worker.api(`/api/entries/${entry.entryId}/share`, {});
    }
    const before = (await t.entries(t.employer)).filter((e) => e.status === 'recorded').length;
    assert.equal(before, 2, 'the third entry is still private');
    const made = { sid: 'CA-boss' };
    let { xml } = await inbound(t, made.sid, t.first + 1);
    assert.match(spokenIn(xml), /Meena.*दो घंटे.*क्या यह सही है/);
    assert.match(actionOf(xml), /voice\/reply/);
    xml = await t.call.say(made, xml, 1);
    assert.match(spokenIn(xml), /Meena.*एक घंटा/, 'the next entry follows in the same call');
    const repeat = await t.call.say(made, xml, 9);
    assert.match(spokenIn(repeat), /^Meena.*एक घंटा/, '9 repeats only the question');
    xml = await t.call.say(made, repeat, 2, 'नहीं आई थी');
    assert.match(xml, /<Hangup\/>/);
    const result = Object.fromEntries((await t.entries()).map((e) => [e.hours, e.status]));
    assert.deepEqual(result, { 1: 'disputed', 2: 'confirmed', 3: 'private' });
  }));

  test('phone: unknown callers hear a polite Hindi message, and no account is made', () => withPhone(async (t) => {
    const { accounts } = t.app.locals.saakshi;
    const count = accounts.workers().length;
    for (const from of ['+919999999999', '', 'anonymous', `+1${t.first}`, `demo:${t.first}`]) {
      const { status, xml } = await t.post('/twilio/voice/incoming', { CallSid: `CA-${from}`, From: from });
      assertTwiml(xml);
      assert.equal(status, 200);
      assert.match(xml, /language="hi-IN">[^<]*रजिस्टर नहीं है[\s\S]*<Hangup\/>/);
      assert.ok(!xml.includes('<Gather'));
    }
    assert.equal(accounts.workers().length, count);
    assert.equal(accounts.userByPhone('employer', '+919999999999'), null);
    assert.equal(t.placed.length, 0);
  }));

  test('phone: private support also comes first on a call the worker makes', () => withPhone(async (t) => {
    const desk = t.client();
    await desk.api('/api/desk/signin', { code: t.app.locals.saakshi.vault.deskCode });
    await t.worker.api('/api/support', { pin: PIN, sentence: SAFETY.hi, again: SAFETY.hi, phone: '9999900000', time: '16:30' });
    const made = { sid: 'CA-safe' };
    const { xml } = await inbound(t, made.sid, t.first);
    const asked = await t.call.say(made, xml, `खाना बनाया दो घंटे। ${SAFETY.hi}`, 9);
    assert.equal(spokenIn(asked), SAFETY_LINES.hi.question);
    const requests = async () => (await desk.api('/api/desk/requests')).data.length;
    assert.equal(await requests(), 0);
    await t.call.say(made, asked, 1, 1, 1);
    assert.equal(await requests(), 1);
    await t.post('/twilio/voice/status', { CallSid: made.sid, CallStatus: 'completed' });
    const heard = spokenIn((await t.call.start(await t.waitFor(1))));
    assert.doesNotMatch(heard + t.logs.join() + JSON.stringify(await t.entries(t.employer)), /स्टील|9999900000|इसी समय/);
  }));

  test('phone: private support uses the same rules, and the employer call shows nothing', () => withPhone(async (t) => {
    const desk = t.client();
    await desk.api('/api/desk/signin', { code: t.app.locals.saakshi.vault.deskCode });
    const requests = async () => (await desk.api('/api/desk/requests')).data.length;
    await t.worker.api('/api/support', { pin: PIN, sentence: SAFETY.hi, again: SAFETY.hi, phone: '9999900000', time: '16:30' });
    const { question, closing } = SAFETY_LINES.hi;
    const saakshi = t.app.locals.saakshi;
    const play = async (...answers) => {
      const token = saakshi.phone.prepare(saakshi.accounts.getUser(t.worker.user.id), { kind: 'worker', isNext: true });
      await saakshi.phone.dial(token);
      const made = t.placed.at(-1);
      let xml = await t.call.start(made);
      const heard = [];
      for (const item of answers) {
        xml = await t.call.say(made, xml, item);
        heard.push(spokenIn(xml));
      }
      return { made, heard };
    };
    const work = 'खाना बनाया दो घंटे।';
    const similar = await play(`${work} आज स्टील के डिब्बे साफ़ किए`);
    assert.ok(!similar.heard[0].includes(question));
    await t.call.end(similar.made);
    for (const reply of ['नहीं', 'hmm']) {
      const { heard, made } = await play(`${work} ${SAFETY.hi}`, reply);
      assert.equal(heard[0], question);
      assert.ok(!heard[1].includes(closing));
      await t.call.end(made);
    }
    const quiet = await play(`${work} ${SAFETY.hi}`, null, null);
    assert.ok(!quiet.heard.join().includes(closing));
    await t.call.end(quiet.made);
    assert.equal(await requests(), 0);

    const count = t.placed.length;
    const { heard, made } = await play(`${work} ${SAFETY.hi}`, 'हाँ', 'सही', 'हाँ');
    assert.ok(heard[0] === question && heard[1].startsWith(closing));
    assert.equal(await requests(), 1);
    await t.call.end(made);
    const asked = await t.waitFor(count + 2);
    const employerHears = spokenIn(await t.call.start(asked));
    const files = fs.readdirSync(t.dataDir, { recursive: true }).map((f) => path.join(t.dataDir, String(f)))
      .filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('');
    for (const text of [employerHears, t.logs.join(), files, JSON.stringify(await t.entries(t.employer))]) {
      assert.doesNotMatch(text, /स्टील|9999900000|इसी समय/);
    }
  }));

  test('phone: the two-day check-in needs the secret, calls once, and is an ordinary work call', () => withPhone(async (t) => {
    const run = (secret) => fetch(`${t.base}/tasks/silence-check`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` } });
    assert.equal((await run('wrong')).status, 401);
    assert.equal((await run(SECRET)).status, 200);
    const { phone } = t.app.locals.saakshi;
    const day = 24 * 60 * 60 * 1000;
    const at = (days, time) => Date.parse(`${new Date(Date.now() + 5.5 * 3600000 + days * day).toISOString().slice(0, 10)}T${time}:00+05:30`);
    const before = t.placed.length;
    assert.equal(phone.prepareChecks(at(1, '18:10')).length, 0, 'one quiet day is not enough');
    assert.equal(phone.prepareChecks(at(2, '17:50')).length, 0, 'too early');
    assert.equal(phone.prepareChecks(at(2, '18:31')).length, 0, 'too late');
    const [token] = phone.prepareChecks(at(2, '18:10'));
    assert.ok(token);
    assert.equal(phone.prepareChecks(at(2, '18:20')).length, 0, 'only once that day');
    await phone.dial(token);
    assert.equal(t.placed.length, before + 1);
    const made = t.placed.at(-1);
    const xml = await t.call.start(made);
    assert.match(spokenIn(xml), /दो दिन से कोई एंट्री नहीं/);
    assert.match(await t.call.say(made, xml, 'हाँ', 'खाना बनाया एक घंटा', 'सही', 'नहीं'), /<Hangup\/>/);
    assert.equal((await t.entries())[0].hours, 1);
  }));

  test('phone: the check-in uses the worker’s own safe time, and a missed one means nothing', () => withPhone(async (t) => {
    const { phone, support } = t.app.locals.saakshi;
    const at = (time) => Date.parse(`${new Date(Date.now() + 5.5 * 3600000 + 2 * 86400000).toISOString().slice(0, 10)}T${time}:00+05:30`);
    await t.worker.api('/api/support', { pin: PIN, sentence: SAFETY.hi, again: SAFETY.hi, phone: '9999900000', time: '09:30' });
    assert.equal(phone.prepareChecks(at('18:10')).length, 0);
    const [token] = phone.prepareChecks(at('09:40'));
    await phone.dial(token);
    assert.equal(t.placed[0].To, `+91${t.first}`, 'never the private callback number');
    await t.call.end(t.placed[0], 'no-answer');
    assert.equal(support.requests().length, 0);
    assert.deepEqual(t.logs, ['Phone call to worker: no-answer']);
  }));

  test('phone: Twilio problems are explained, and the call in the app still works', async () => {
    for (const [refuse, message] of [[{ status: 401, json: async () => ({ code: 20003 }) }, /AUTH_TOKEN/],
      [{ status: 400, json: async () => ({ code: 21219 }) }, /verified numbers/], [{ status: 400, json: async () => ({ code: 21215 }) }, /India/],
      [{ status: 500, json: async () => { throw new Error('not json'); } }, /in the app/]]) {
      await withPhone(async (t) => {
        const { status, data } = await t.worker.api('/api/call/missed', { phone: true });
        assert.equal(status, 502);
        assert.match(data.error, message);
        assert.deepEqual((await t.worker.api('/api/call/missed', { device: 'd' })).data, { mode: 'app' });
        assert.ok(!t.logs.join().includes(String(t.first)), 'no phone numbers in the logs');
      }, { refuse });
    }
  });

  test('phone: a number that is not listed, or has not agreed, is never called', () => withPhone(async (t) => {
    const other = await t.person('worker', 'Other');
    assert.equal((await other.api('/api/me')).data.canPhone, false);
    assert.equal((await other.api('/api/call/missed', { phone: true })).status, 403);
    const { phone, accounts } = t.app.locals.saakshi;
    const employer = () => accounts.getUser(t.employer.user.id);
    assert.equal(phone.canRing(employer()), false, 'listed, but calls are not turned on');
    await t.employer.api('/api/me/settings', { phoneCalls: true });
    assert.equal(phone.canRing(employer()), true);
    assert.equal(t.placed.length, 0);
  }, { changes: { DEMO_EMPLOYER_PHONE: '', TWILIO_ALLOWED_NUMBERS: `+91${Number(nextPhone()) + 1}` } }));
};
