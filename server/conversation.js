'use strict';
// One work call, turn by turn. The browser, Twilio and the demo panel all use
// this same code. Sessions live in memory only and expire.

const crypto = require('node:crypto');
const { say, asLang } = require('./i18n');
const { parse, missingFields, classifyReply, findFieldName, isCancel } = require('./parser');
const { checkSafety, SAFETY_LINES } = require('./safety');
const { FIELDS_BY_TYPE, StoreError } = require('./store');
const { todayIST, monthOf } = require('./dates');

const SESSION_MS = 15 * 60 * 1000;
const MAX_SESSIONS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

function createConversation({ ledger, safetyStore, understand = async () => null, today = () => todayIST() }) {
  const sessions = new Map();

  function tidy() {
    const now = Date.now();
    for (const [id, session] of sessions) if (now - session.usedAt > SESSION_MS) sessions.delete(id);
    while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  }

  function start({ lang, entryId } = {}) {
    tidy();
    const session = {
      id: crypto.randomUUID(),
      lang: asLang(lang),
      stage: 'work', // work | detail | confirm | change | reserved | done
      draft: { type: null, employer: null, task: null, hours: null, amount: null, paid: null, date: null },
      words: [],
      keepPrivate: false,
      tries: 0,
      asking: null,
      entryId: null,
      resume: null,
      requested: false,
      busy: false,
      usedAt: Date.now(),
    };
    if (entryId) {
      const entry = ledger.get(entryId);
      if (monthOf(entry.date) !== monthOf(today())) throw new StoreError('Only the current month can be changed', 409);
      const { entryType, employer, task, hours, amount, paid, date } = entry;
      session.entryId = entryId;
      session.draft = { type: entryType, employer, task, hours, amount, paid, date };
      session.stage = 'change';
    }
    sessions.set(session.id, session);
    return reply(session, [entryId ? say('ask_change', session.lang) : say('greeting', session.lang)]);
  }

  // The reply looks the same at every stage, so nothing in it reveals
  // whether a safety question was asked.
  function reply(session, lines, extra = {}) {
    return { sessionId: session.id, lines, done: session.stage === 'done', entryId: null, ...extra };
  }

  async function turn(sessionId, text) {
    const session = sessions.get(sessionId);
    if (!session || session.stage === 'done' || Date.now() - session.usedAt > SESSION_MS) {
      throw new StoreError('This call has ended. Please start again.', 410);
    }
    if (session.busy) throw new StoreError('Still listening to your last answer', 409);
    session.busy = true;
    session.usedAt = Date.now();
    try {
      const result = await takeTurn(session, String(text || '').slice(0, 600));
      if (session.stage === 'done') sessions.delete(session.id);
      return result;
    } finally {
      session.busy = false;
    }
  }

  async function takeTurn(session, rawText) {
    // 1. The safety check always runs first, on every turn.
    const checked = checkSafety(rawText);
    if (checked.keepPrivate) session.keepPrivate = true;
    if (session.stage === 'reserved') return answerReserved(session, checked.text);
    if (checked.matched && !session.requested) {
      session.resume = { stage: session.stage, text: checked.text };
      session.stage = 'reserved';
      const line = SAFETY_LINES[session.lang];
      return reply(session, [{ text: line.question, english: SAFETY_LINES.en.question }]);
    }
    // 2. Only then does the normal flow see the remaining words.
    return handle(session, checked.text, checked.matched);
  }

  async function answerReserved(session, text) {
    const { stage, text: workText } = session.resume;
    session.stage = stage;
    session.resume = null;
    const lines = [];
    if (classifyReply(text) === 'yes') {
      try {
        // "Same time tomorrow" is the callback time she just agreed to.
        safetyStore.add(new Date(Date.now() + DAY_MS).toISOString());
        session.requested = true;
        const line = SAFETY_LINES[session.lang];
        lines.push({ text: line.closing, english: SAFETY_LINES.en.closing });
      } catch {
        // Not saved, so the agreed closing line must not be spoken. No details are logged.
      }
    }
    const next = await handle(session, workText, true);
    return { ...next, lines: [...lines, ...next.lines] };
  }

  function handle(session, text, sentenceRemoved) {
    // Nothing left after removing the sentence: ask the current question again
    // without counting it as a failed try.
    if (sentenceRemoved && !text.trim()) return reply(session, [currentQuestion(session)]);
    if (session.stage === 'work') return handleWork(session, text);
    if (session.stage === 'detail') return handleDetail(session, text);
    if (session.stage === 'confirm') return handleConfirm(session, text);
    return handleChange(session, text);
  }

  function currentQuestion(session) {
    if (session.stage === 'detail') return say(`ask_${session.asking}`, session.lang);
    if (session.stage === 'confirm') return readback(session);
    return say(session.stage === 'change' ? 'ask_change' : 'ask_work', session.lang);
  }

  async function readWords(session, text) {
    // Close misses stay on this computer: rules only, never the LLM.
    const smart = session.keepPrivate ? null : await understand(text, { today: today() });
    return smart || parse(text, { today: today() });
  }

  async function handleWork(session, text) {
    const parsed = await readWords(session, text);
    const understood = parsed.type || parsed.employer || parsed.task || parsed.hours || parsed.amount;
    if (!understood) return tryAgain(session, [say('not_heard', session.lang)]);
    session.words.push(text);
    for (const field of Object.keys(session.draft)) session.draft[field] = parsed[field] ?? null;
    return nextQuestion(session);
  }

  function handleDetail(session, text) {
    const field = session.asking;
    const parsed = parse(text, { today: today(), expect: field });
    if (parsed[field] === null || parsed[field] === undefined) {
      return tryAgain(session, [say(field === 'employer' ? 'ask_employer_again' : 'not_heard', session.lang),
        ...(field === 'employer' ? [] : [say(`ask_${field}`, session.lang)])]);
    }
    session.words.push(text);
    const wasMissing = missingFields(session.draft);
    session.draft[field] = parsed[field];
    // She may answer more than was asked. Fill other gaps, never replace answers.
    for (const other of new Set([...wasMissing, ...missingFields(session.draft)])) {
      if (other !== 'date' && session.draft[other] === null && parsed[other] !== null) session.draft[other] = parsed[other];
    }
    session.draft = onlyFieldsFor(session.draft);
    return nextQuestion(session);
  }

  function handleConfirm(session, text) {
    // "Haan, lekin do ghante" has new details, so read it back again first.
    if (applyChanges(session, text)) return nextQuestion(session);
    const answer = classifyReply(text);
    if (answer === 'yes') return save(session);
    if (answer === 'change' || answer === 'no') {
      const field = answer === 'change' ? findFieldName(text) : null;
      if (field && clearField(session, field)) return nextQuestion(session);
      session.stage = 'change';
      session.tries = 0;
      return reply(session, [say('ask_change', session.lang)]);
    }
    if (session.tries >= 1) return stop(session);
    session.tries += 1;
    return reply(session, [say('not_heard', session.lang), readback(session)]);
  }

  async function handleChange(session, text) {
    if (applyChanges(session, text)) return nextQuestion(session);
    if (isCancel(text)) return stop(session);
    const field = findFieldName(text);
    if (field && clearField(session, field)) return nextQuestion(session);
    return tryAgain(session, [say('not_heard', session.lang), say('ask_change', session.lang)]);
  }

  function clearField(session, field) {
    if (!FIELDS_BY_TYPE[session.draft.type].includes(field)) return false;
    session.draft[field] = null;
    return true;
  }

  function onlyFieldsFor(draft) {
    if (!draft.type) return draft;
    const allowed = FIELDS_BY_TYPE[draft.type];
    return Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, k === 'type' || allowed.includes(k) ? v : null]));
  }

  // Applies any new details she says. Returns true if something changed.
  function applyChanges(session, text) {
    const before = session.draft;
    const parsed = parse(text, { today: today(), expect: before.type === 'advance' || before.type === 'payment' ? 'amount' : null });
    const draft = { ...before };
    // Hours alone do not turn an advance into work. She has to name the work.
    // On a leave entry, "paid" means paid leave, not a salary payment.
    const onlyPaidWord = before.type === 'leave' && parsed.type === 'payment' && !parsed.amount;
    if (parsed.type && !onlyPaidWord && (parsed.type !== 'work' || parsed.task)) draft.type = parsed.type;
    for (const field of ['employer', 'task', 'hours', 'paid']) {
      if (parsed[field] !== null) draft[field] = parsed[field];
    }
    if (parsed.amount >= 10) draft.amount = parsed.amount; // not the "ek" in "ek baar"
    if (parsed.dateSaid) draft.date = parsed.date;
    const next = onlyFieldsFor(draft);
    const changed = Object.keys(next).some((field) => next[field] !== before[field]);
    if (!changed) return false;
    session.draft = next;
    session.words.push(text);
    return true;
  }

  function nextQuestion(session) {
    const { draft, lang } = session;
    session.tries = 0;
    if (draft.date && monthOf(draft.date) !== monthOf(today())) {
      draft.date = null;
      Object.assign(session, { stage: 'detail', asking: 'date' });
      return reply(session, [say('month_closed', lang)]);
    }
    const [missing] = missingFields(draft);
    if (missing) {
      Object.assign(session, { stage: 'detail', asking: missing });
      return reply(session, [say(`ask_${missing}`, lang)]);
    }
    Object.assign(session, { stage: 'confirm', asking: null });
    return reply(session, [readback(session)]);
  }

  function readback(session) {
    return say('readback', session.lang, { entry: { ...session.draft, entryType: session.draft.type }, today: today() });
  }

  function tryAgain(session, lines) {
    session.tries += 1;
    return session.tries >= 3 ? stop(session) : reply(session, lines);
  }

  function stop(session) {
    session.stage = 'done';
    return reply(session, [say('not_saved', session.lang)]);
  }

  function save(session) {
    const { type: entryType, ...fields } = session.draft;
    // Checked again after joining, in case a sentence was split across turns.
    const joined = session.words.join(' ');
    const workerWords = session.keepPrivate || checkSafety(joined).keepPrivate ? '' : session.words.join(' · ');
    const data = { entryType, ...fields, workerWords };
    const entry = session.entryId ? ledger.correctEntry(session.entryId, data) : ledger.createEntry(data);
    session.stage = 'done';
    return reply(session, [say('saved', session.lang)], { entryId: entry.entryId });
  }

  return { start, turn, clear: () => sessions.clear() };
}

module.exports = { createConversation };
