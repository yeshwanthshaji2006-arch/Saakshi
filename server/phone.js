'use strict';
// Real phone calls through Twilio. They work on any phone: no app, internet or
// screen. People speak, and can also press 1 for yes or 2 for no. Every answer
// goes through the same code as a call in the app, safety check included.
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
const KEYS = { 1: { hi: 'हाँ', ta: 'ஆமா', en: 'yes' }, 2: { hi: 'नहीं', ta: 'இல்லை', en: 'no' } };

// Whole days in India since the last change. The real check and the demo both use it.
function silentDays(last, now = Date.now()) {
  return last ? (Date.parse(todayIST(now)) - Date.parse(todayIST(Date.parse(last)))) / DAY : 0;
}
const isSilent = (last, now) => silentDays(last, now) >= SILENT_DAYS;

function createPhone({ providers, accounts, vault, live, inState, later, savedAs, getCalls, lastEntryAt, safeTime }) {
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
    for (const [token, call] of [...calls]) if (Date.now() - call.at > CALL_LIFE) calls.delete(token);
    const token = crypto.randomBytes(16).toString('hex');
    calls.set(token, {
      kind, userId: user.id, entryId, pending, number: user.phone, lang: asLang(user.lang), at: Date.now(),
      sid: null, sessionId: null, step: 0, xml: null, lines: [], expect: 'speech', silences: 0, hasSaved: false,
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

  function answerWith(token, call, { lines, done, ...changes }) {
    // Read again, because sharing an entry may have just changed this call.
    const latest = calls.get(token) || call;
    const step = latest.step + 1;
    const xml = twiml({ lines, lang: call.lang, next: done ? null : pathFor(call, token, step) });
    calls.set(token, { ...latest, ...changes, lines: lines.slice(-2), step, xml });
    return xml;
  }

  function find(token, sid) {
    const call = calls.get(String(token || ''));
    if (!call || !sid || (call.sid && call.sid !== sid) || Date.now() - call.at > CALL_LIFE) return null;
    return call;
  }

  function start(token, sid) {
    const call = find(token, sid);
    if (!call) return endCall('hi');
    if (call.xml) return call.xml;
    const { workerCalls, employerCalls } = getCalls();
    // Saved first, so anything shared now knows this phone is in use.
    calls.set(token, { ...call, sid });
    try {
      const result = call.kind === 'employer'
        ? employerCalls.start(call.userId, { lang: call.lang, entryId: call.entryId })
        : workerCalls.start(call.userId, { lang: call.lang, isCheckIn: call.kind === 'check' });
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
    const nothingMore = () => {
      if (isEmployer) return say('employer_none', call.lang);
      return say(call.hasSaved ? 'goodbye' : 'not_saved', call.lang);
    };

    // Silence never counts as an answer. Ask once more, then end politely.
    if (!words) {
      if (call.silences >= 1) return answerWith(token, call, { lines: [nothingMore()], done: true });
      const repeat = call.lines.filter((line) => line.text !== say('not_heard', call.lang).text);
      return answerWith(token, call, { lines: [say('not_heard', call.lang), ...repeat], done: false, silences: 1 });
    }
    try {
      const result = isEmployer
        ? await employerCalls.turn(call.userId, call.sessionId, words, Boolean(pressed))
        : await workerCalls.turn(call.userId, call.sessionId, words);
      return answerWith(token, call, {
        lines: result.lines, done: result.done, expect: result.expect, silences: 0, hasSaved: Boolean(result.savedIds?.length),
      });
    } catch {
      return answerWith(token, call, { lines: [nothingMore()], done: true });
    }
  }

  // Twilio says how a call went. The log has no names, numbers or words.
  function status(token, sid, name) {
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

  // A real missed call. Returns a call to make back, or null. It always calls
  // the saved number, so a faked caller ID cannot send the call elsewhere.
  function missedCall(sid, from) {
    if (!sid || seenRecently(`missed:${sid}`, DAY)) return null;
    const worker = accounts.workerByPhone(String(from || ''));
    if (!canRing(worker)) return null;
    try {
      return prepare(worker, { kind: 'worker' });
    } catch {
      return null; // they were called a moment ago
    }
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

  return { canRing, prepare, dial, askEmployer, start, answer, status, missedCall, prepareChecks, endCall };
}

module.exports = { createPhone, isSilent, SILENT_DAYS };
