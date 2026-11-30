'use strict';
// Real phone calls through Twilio. They work on any phone: no app, internet or
// screen. People speak, and can also press 1 for yes, 2 for no or 9 to hear the
// question again. Every answer goes through the same code as a call in the app, safety check included.
//
// Call progress is saved, so each step can reach a different server. Each call
// is tied to Twilio's CallSid, and its steps are numbered, so if Twilio sends a
// step twice it gets the same reply and nothing is saved twice.

const crypto = require('node:crypto');
const { createMap, StoreError } = require('./store');
const { twiml } = require('./providers');
const { say, asLang } = require('./i18n');
const { todayIST } = require('./dates');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const CALL_LIFE = 30 * MINUTE;
const CHECK_TIME = '18:00'; // for workers with no safe time of their own
const CHECK_WINDOW_MINUTES = 30;
const SILENT_DAYS = 2;
const FINAL_STATUSES = ['completed', 'busy', 'no-answer', 'failed', 'canceled'];
const REPEAT_KEY = '9';
const KEYS = { 1: { hi: 'हाँ', ta: 'ஆமா', en: 'yes' }, 2: { hi: 'नहीं', ta: 'இல்லை', en: 'no' } };

// Whole days in India since the last change. The real check and the demo both use it.
function silentDays(last, now = Date.now()) {
  return last ? (Date.parse(todayIST(now)) - Date.parse(todayIST(Date.parse(last)))) / DAY : 0;
}
const isSilent = (last, now) => silentDays(last, now) >= SILENT_DAYS;

function createPhone({
  providers, accounts, vault, live, inState, later, savedAs, getCalls, waitingFor, lastEntryAt, safeTime, inboundMode,
}) {
  const calls = createMap(savedAs('phone-calls.json'), vault); // token -> call
  const recent = createMap(savedAs('phone-recent.json')); // what happened lately -> time

  // The operator lists every number that may be called. Demo numbers have
  // already agreed. Anyone else on the list turns calls on in their settings.
  const canRing = (user) => Boolean(user) && providers.canCall(user.phone)
    && (user.phoneCalls || providers.isDemoNumber(user.phone));

  function seenRecently(key, ms) {
    const now = Date.now();
    for (const [old, at] of [...recent]) if (now - at > 2 * DAY) recent.delete(old);
    if (now - (recent.get(key) || 0) < ms) return true;
    recent.set(key, now);
    return false;
  }

  // Saves a call that is about to be made. dial() then makes it, once this is
  // safely saved. `pending` holds entries to ask about in later calls.
  function prepare(user, { kind, entryId = null, pending = [], isNext = false }) {
    if (!providers.canCall(user.phone)) throw new StoreError('Real phone calls are not set up for this number', 403);
    if (!isNext && seenRecently(`call:${kind}:${user.phone}`, MINUTE)) {
      throw new StoreError('Please wait a minute before another call', 429);
    }
    return create(user, { kind, entryId, pending });
  }

  function create(user, { kind, entryId = null, pending = [] }) {
    for (const [token, call] of [...calls]) if (Date.now() - call.at > CALL_LIFE) calls.delete(token);
    const token = crypto.randomBytes(16).toString('hex');
    calls.set(token, {
      kind, userId: user.id, entryId, pending, number: user.phone, lang: asLang(user.lang), at: Date.now(),
      sid: null, sessionId: null, step: 0, xml: null, lines: [], waiting: null, expect: 'speech', silences: 0, hasSaved: false,
    });
    return token;
  }

  async function dial(token) {
    const call = await inState(() => calls.get(token));
    if (!call) return;
    try {
      const sid = await providers.startCall(call.number, token);
      await inState(() => {
        const saved = calls.get(token);
        if (saved && !saved.sid) calls.set(token, { ...saved, sid });
      });
    } catch (error) {
      await inState(() => calls.delete(token));
      throw error;
    }
  }

  // Dials after the current action is saved. If it fails, the entry simply
  // waits in the employer's inbox.
  const dialLater = (token) => later(() => dial(token).catch(() => {}));

  // Called when a worker shares an entry. If the worker is still on a real
  // call, the employer is called after it ends. One phone may play both parts.
  function askEmployer(worker, employer, entryId) {
    if (!canRing(employer)) return;
    for (const [token, call] of [...calls]) {
      if (call.userId === worker.id && call.kind !== 'employer' && call.xml && Date.now() - call.at < CALL_LIFE) {
        calls.set(token, { ...call, pending: [...call.pending, { userId: employer.id, entryId }] });
        return;
      }
    }
    try {
      dialLater(prepare(employer, { kind: 'employer', entryId }));
    } catch { /* called a moment ago, so this one waits in the inbox */ }
  }

  // ---- Steps of a call. Each returns TwiML ----

  const pathFor = (call, token, step) => `/twilio/voice/${call.kind === 'employer' ? 'reply' : 'entry'}?call=${token}&step=${step}`;
  const endCall = (lang, key = 'goodbye') => twiml({ lines: [say(key, lang)], lang, next: null });

  function answerWith(token, call, { lines, asked = lines, done, ...changes }) {
    // Read again, because sharing an entry may have just changed this call.
    const latest = calls.get(token) || call;
    const step = latest.step + 1;
    const xml = twiml({ lines, lang: call.lang, next: done ? null : pathFor(call, token, step) });
    calls.set(token, { ...latest, ...changes, lines: asked.slice(-2), step, xml });
    return xml;
  }

  function find(token, sid) {
    const call = calls.get(String(token || ''));
    if (!call || !sid || (call.sid && call.sid !== sid) || Date.now() - call.at > CALL_LIFE) return null;
    return call;
  }

  // Starts on the next entry that still needs this employer's reply. Entries
  // answered in the app since the call began are skipped.
  function nextEntry(call, entryIds) {
    const waiting = [...entryIds];
    while (waiting.length) {
      try {
        const result = getCalls().employerCalls.start(call.userId, { lang: call.lang, entryId: waiting.shift() });
        return { ...result, waiting };
      } catch { /* already answered, or no longer shared */ }
    }
    return null;
  }

  function start(token, sid) {
    const call = find(token, sid);
    if (!call) return endCall('hi');
    if (call.xml) return call.xml;
    const { workerCalls } = getCalls();
    // Saved first, so anything shared now knows this phone is in use.
    calls.set(token, { ...call, sid });
    try {
      if (call.kind === 'employer') {
        // Without an entry, the employer rang Saakshi: ask about all that wait.
        const first = nextEntry(call, call.entryId ? [call.entryId] : waitingFor(call.userId));
        if (first) return answerWith(token, call, { sid, sessionId: first.sessionId, waiting: first.waiting, lines: first.lines, expect: first.expect });
        const lines = [say(call.entryId ? 'goodbye' : 'nothing_waiting', call.lang)];
        return answerWith(token, call, { sid, lines, done: true });
      }
      const result = workerCalls.start(call.userId, { lang: call.lang, isCheckIn: call.kind === 'check' });
      return answerWith(token, call, { sid, sessionId: result.sessionId, lines: result.lines, done: result.done, expect: result.expect });
    } catch {
      // The entry was answered, or the account was deleted, before pick-up.
      return answerWith(token, call, { sid, lines: [say('goodbye', call.lang)], done: true });
    }
  }

  async function answer(token, sid, step, { speech, digits }) {
    const call = find(token, sid);
    if (!call || !call.xml) return endCall('hi');
    if (Number(step) !== call.step) return call.xml; // Twilio sent this step again
    const { workerCalls, employerCalls } = getCalls();
    const isEmployer = call.kind === 'employer';
    const pressed = /^\d$/.test(String(digits || '')) ? String(digits) : '';
    const words = pressed && call.expect === 'yesno' && KEYS[pressed] ? KEYS[pressed][call.lang] : pressed || String(speech || '').trim();
    const question = call.lines.filter((line) => line.text !== say('not_heard', call.lang).text);
    if (pressed === REPEAT_KEY) return answerWith(token, call, { lines: question, done: false, silences: 0 });
    const nothingMore = () => {
      if (isEmployer) return say('employer_none', call.lang);
      return say(call.hasSaved ? 'goodbye' : 'not_saved', call.lang);
    };

    // Silence never counts as an answer. Ask once more, then end politely.
    if (!words) {
      if (call.silences >= 1) return answerWith(token, call, { lines: [nothingMore()], done: true });
      return answerWith(token, call, { lines: [say('not_heard', call.lang), ...question], done: false, silences: 1 });
    }
    try {
      const result = isEmployer
        ? await employerCalls.turn(call.userId, call.sessionId, words, Boolean(pressed))
        : await workerCalls.turn(call.userId, call.sessionId, words);
      const next = isEmployer && result.outcome && nextEntry(call, call.waiting || []);
      if (next) {
        return answerWith(token, call, {
          sessionId: next.sessionId, waiting: next.waiting, lines: [...result.lines, ...next.lines], asked: next.lines, expect: next.expect, silences: 0,
        });
      }
      return answerWith(token, call, {
        lines: result.lines, done: result.done, expect: result.expect, silences: 0, hasSaved: Boolean(result.savedIds?.length),
      });
    } catch {
      return answerWith(token, call, { lines: [nothingMore()], done: true });
    }
  }

  // Twilio says how a call went. The log has no names, numbers or words. For a
  // call someone made to Saakshi, Twilio sends only its CallSid.
  function status(givenToken, sid, name) {
    const token = givenToken || tokenFor(sid);
    const call = find(token, sid);
    if (!call || !FINAL_STATUSES.includes(name)) return;
    calls.delete(token);
    console.log(`Phone call to ${call.kind === 'employer' ? 'employer' : 'worker'}: ${name}`);
    if (call.kind === 'worker' && name !== 'completed') live.send(call.userId, { type: 'phone', status: name });
    const queue = [...call.pending];
    while (queue.length) {
      const next = queue.shift();
      const employer = accounts.getUser(next.userId);
      if (canRing(employer)) {
        dialLater(prepare(employer, { kind: 'employer', entryId: next.entryId, pending: queue, isNext: true }));
        return;
      }
    }
  }

  const tokenFor = (sid) => [...calls].find(([, call]) => sid && call.sid === sid)?.[0] || null;

  // Someone rang Saakshi. In "answer" mode they are answered straight away. In
  // "callback" mode the call is declined, so it is free, and Saakshi calls
  // their saved number back. A number with both accounts is the worker's.
  // Returns { xml }, { reject: true } or { reject: true, token }.
  function incoming(sid, from) {
    const number = String(from || '').replace(/^\+?91(?=[6-9]\d{9}$)/, '+91');
    const user = accounts.userByPhone('worker', number) || accounts.userByPhone('employer', number);
    if (!sid || !user) return { xml: endCall('hi', 'not_registered') };
    const isRepeat = seenRecently(`incoming:${sid}`, DAY);
    if (inboundMode === 'callback') {
      if (isRepeat || !canRing(user)) return { reject: true };
      try {
        return { reject: true, token: prepare(user, { kind: user.role }) };
      } catch {
        return { reject: true }; // they were called a moment ago
      }
    }
    if (isRepeat) return { xml: calls.get(tokenFor(sid))?.xml || endCall(user.lang) };
    return { xml: start(create(user, { kind: user.role }), sid) };
  }

  // ---- Check-in after two days with no entries ----

  function isCheckTime(time, now) {
    const [hours, minutes] = time.split(':').map(Number);
    const ist = new Date(now + 5.5 * 60 * MINUTE);
    const late = ist.getUTCHours() * 60 + ist.getUTCMinutes() - (hours * 60 + minutes);
    return late >= 0 && late < CHECK_WINDOW_MINUTES;
  }

  // Every worker who accepts calls is checked, not only those who use private
  // support. So getting this call never shows who uses it. It is an ordinary
  // work call: only their own sentence and then a "yes" can make a request.
  // Not answering means nothing.
  function prepareChecks(now = Date.now()) {
    const today = todayIST(now);
    const tokens = [];
    for (const worker of accounts.workers()) {
      const last = canRing(worker) && lastEntryAt(worker);
      if (isSilent(last || null, now) && isCheckTime(safeTime(worker) || CHECK_TIME, now) && !seenRecently(`check:${worker.id}:${today}`, DAY)) {
        try {
          tokens.push(prepare(worker, { kind: 'check' }));
        } catch { /* they were called a moment ago */ }
      }
    }
    return tokens;
  }

  return { canRing, prepare, dial, askEmployer, start, answer, status, incoming, prepareChecks, endCall };
}

module.exports = { createPhone, isSilent, SILENT_DAYS };
