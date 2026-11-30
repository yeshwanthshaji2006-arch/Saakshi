'use strict';
// Calls, one turn at a time: the worker's call, and the employer's call. The
// app and real phone calls both use this code. Calls in progress expire. They
// are kept in memory, or encrypted in the database when there is one.

const crypto = require('node:crypto');
const { say } = require('./i18n');
const { parse, missingFields, classifyReply, findFieldName, isCancel } = require('./parser');
const { checkSafety, SAFETY_LINES } = require('./safety');
const { FIELDS_BY_TYPE, StoreError } = require('./store');
const { todayIST, monthOf } = require('./dates');

const SESSION_MS = 15 * 60 * 1000;
const MAX_SESSIONS = 2000;
const EMPTY_DRAFT = { type: null, home: null, task: null, hours: null, amount: null, paid: null, date: null };

// Keeps calls in progress, and makes sure only their owner can continue one.
function createSessions(sessions = new Map()) {
  return {
    add(userId, data) {
      const now = Date.now();
      for (const [id, session] of sessions) if (now - session.usedAt > SESSION_MS) sessions.delete(id);
      while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      const session = { id: crypto.randomUUID(), userId, busy: false, usedAt: now, ...data };
      sessions.set(session.id, session);
      return session;
    },
    save: (session) => sessions.set(session.id, session),
    owner: (id) => sessions.get(id)?.userId || null,
    async use(userId, id, fn) {
      const session = sessions.get(id);
      if (!session || session.userId !== userId || Date.now() - session.usedAt > SESSION_MS) {
        throw new StoreError('This call has ended. Please start again.', 410);
      }
      if (session.busy) throw new StoreError('Still listening to your last answer', 409);
      session.busy = true;
      session.usedAt = Date.now();
      try {
        const result = await fn(session);
        return result;
      } finally {
        session.busy = false;
        if (session.stage === 'done') sessions.delete(id);
        else sessions.set(id, session);
      }
    },
    removeUser(userId) {
      for (const [id, session] of sessions) if (session.userId === userId) sessions.delete(id);
    },
  };
}

// ---- The worker's call ----
// getContext(userId) gives { user, homes, ledger, sentence, hideWords,
// requestSupport, onShared }.

function createWorkerCalls({ getContext, understand = async () => null, today = () => todayIST(), savedCalls }) {
  const sessions = createSessions(savedCalls);

  function start(userId, { lang, entryId, isCheckIn = false } = {}) {
    const { user, homes, ledger } = getContext(userId);
    const session = sessions.add(userId, {
      lang: lang || user.lang,
      stage: 'work', // work | detail | confirm | change | share | more | reserved | done
      draft: { ...EMPTY_DRAFT },
      words: [],
      keepPrivate: false,
      tries: 0,
      asking: null,
      entryId: null, // set only when correcting a saved entry
      shareId: null,
      savedIds: [],
      resume: null,
      requested: false,
    });
    if (!homes.length) return finish(session, [say('no_homes', session.lang)]);
    if (entryId) {
      const entry = ledger.get(entryId);
      if (monthOf(entry.date) !== monthOf(today())) throw new StoreError('Only this month can be changed', 409);
      const { entryType, home, task, hours, amount, paid, date } = entry;
      Object.assign(session, { entryId, stage: 'change', draft: { type: entryType, home, task, hours, amount, paid, date } });
      sessions.save(session);
      return reply(session, [say('ask_change', session.lang)]);
    }
    if (isCheckIn) {
      session.stage = 'more';
      sessions.save(session);
      return reply(session, [say('check_in', session.lang, { name: user.name })]);
    }
    return reply(session, [say('greeting', session.lang, { name: user.name })]);
  }

  // The reply has the same shape at every stage, so nothing in it reveals
  // whether the reserved question was asked.
  function reply(session, lines) {
    const { draft, stage } = session;
    const { homes } = getContext(session.userId);
    const isYesNo = ['confirm', 'share', 'more', 'reserved'].includes(stage) || (stage === 'detail' && session.asking === 'paid');
    return {
      sessionId: session.id,
      lines,
      done: stage === 'done',
      expect: isYesNo ? 'yesno' : 'speech',
      choices: stage === 'detail' && session.asking === 'home' ? homes.map((h) => h.name) : [],
      draft: { ...draft, home: homes.find((h) => h.id === draft.home)?.name || null },
      savedIds: [...session.savedIds],
    };
  }

  function finish(session, lines) {
    session.stage = 'done';
    return reply(session, lines);
  }

  const turn = (userId, sessionId, text) => sessions.use(userId, sessionId, (session) => (
    takeTurn(session, String(text || '').slice(0, 600))
  ));

  async function takeTurn(session, rawText) {
    // 1. The safety check always runs first, on every turn.
    const { sentence, hideWords } = getContext(session.userId);
    const checked = checkSafety(rawText, sentence);
    if (checked.keepPrivate || hideWords) session.keepPrivate = true;
    if (session.stage === 'reserved') return answerReserved(session, checked.text);
    if (checked.matched && !session.requested) {
      session.resume = { stage: session.stage, text: checked.text };
      session.stage = 'reserved';
      return reply(session, [{ text: SAFETY_LINES[session.lang].question, english: SAFETY_LINES.en.question }]);
    }
    // 2. Only then does the normal call see the remaining words.
    return handle(session, checked.text, checked.matched);
  }

  async function answerReserved(session, text) {
    const { stage, text: workText } = session.resume;
    session.stage = stage;
    session.resume = null;
    const lines = [];
    if (classifyReply(text) === 'yes') {
      try {
        getContext(session.userId).requestSupport();
        session.requested = true;
        lines.push({ text: SAFETY_LINES[session.lang].closing, english: SAFETY_LINES.en.closing });
      } catch {
        // Not saved, so the agreed closing line must not be spoken. Nothing is logged.
      }
    }
    const next = await handle(session, workText, true);
    return { ...next, lines: [...lines, ...next.lines] };
  }

  function handle(session, text, sentenceRemoved) {
    // Nothing left after removing the sentence: ask the current question again
    // without counting it as a failed try.
    if (sentenceRemoved && !text.trim()) return reply(session, [currentQuestion(session)]);
    const handlers = {
      work: handleWork, detail: handleDetail, confirm: handleConfirm, change: handleChange, share: handleShare, more: handleMore,
    };
    return handlers[session.stage](session, text);
  }

  function currentQuestion(session) {
    const { lang, stage } = session;
    if (stage === 'detail') return say(`ask_${session.asking}`, lang);
    if (stage === 'confirm') return readback(session);
    if (stage === 'share') return say('ask_share', lang, { name: shareName(session) });
    return say({ change: 'ask_change', more: 'ask_more' }[stage] || 'ask_work', lang);
  }

  function shareName(session) {
    const { homes, ledger } = getContext(session.userId);
    const { home } = ledger.get(session.shareId);
    return homes.find((h) => h.id === home).name;
  }

  // The home always comes from the rules. Everything else may come from an LLM.
  async function readWords(session, text) {
    const { homes } = getContext(session.userId);
    const rules = parse(text, { today: today(), homes });
    const smart = session.keepPrivate ? null : await understand(text, { today: today() });
    return smart ? { ...smart, home: rules.home } : rules;
  }

  async function handleWork(session, text) {
    const parsed = await readWords(session, text);
    if (!parsed.type && !parsed.home && !parsed.task && !parsed.hours) {
      return tryAgain(session, [say('not_heard', session.lang)]);
    }
    useParsed(session, parsed, text);
    return nextQuestion(session);
  }

  function useParsed(session, parsed, text) {
    const { homes } = getContext(session.userId);
    session.words = [text];
    for (const field of Object.keys(EMPTY_DRAFT)) session.draft[field] = parsed[field] ?? null;
    // With only one home there is nothing to guess. It is still read back.
    if (!session.draft.home && homes.length === 1) session.draft.home = homes[0].id;
  }

  function handleDetail(session, text) {
    const { homes } = getContext(session.userId);
    const field = session.asking;
    const parsed = parse(text, { today: today(), expect: field, homes });
    if (parsed[field] === null || parsed[field] === undefined) {
      return tryAgain(session, field === 'home'
        ? [say('ask_home_again', session.lang, { homes })]
        : [say('not_heard', session.lang), say(`ask_${field}`, session.lang)]);
    }
    session.words.push(text);
    const wasMissing = missingFields(session.draft);
    session.draft[field] = parsed[field];
    // One answer may cover more than was asked. Fill gaps, never replace answers.
    for (const other of new Set([...wasMissing, ...missingFields(session.draft)])) {
      if (other !== 'date' && session.draft[other] === null && parsed[other] !== null) session.draft[other] = parsed[other];
    }
    session.draft = onlyFieldsFor(session.draft);
    return nextQuestion(session);
  }

  function handleConfirm(session, text) {
    // "Yes, but two hours" has new details, so it is read back again first.
    const changed = applyChanges(session, text);
    if (changed) return changed;
    const answer = classifyReply(text);
    if (answer === 'yes') return save(session);
    if (answer === 'change' || answer === 'no') {
      const field = answer === 'change' ? findFieldName(text) : null;
      if (field && clearField(session, field)) return nextQuestion(session);
      Object.assign(session, { stage: 'change', tries: 0 });
      return reply(session, [say('ask_change', session.lang)]);
    }
    if (session.tries >= 1) return finish(session, [say('not_saved', session.lang)]);
    session.tries += 1;
    return reply(session, [say('not_heard', session.lang), readback(session)]);
  }

  function handleChange(session, text) {
    const changed = applyChanges(session, text);
    if (changed) return changed;
    if (isCancel(text)) return finish(session, [say('not_saved', session.lang)]);
    const field = findFieldName(text);
    if (field && clearField(session, field)) return nextQuestion(session);
    return tryAgain(session, [say('not_heard', session.lang), say('ask_change', session.lang)]);
  }

  const homeIsFixed = (session) => Boolean(session.entryId)
    && getContext(session.userId).ledger.get(session.entryId).status !== 'private';

  function clearField(session, field) {
    if (!FIELDS_BY_TYPE[session.draft.type].includes(field) || (field === 'home' && homeIsFixed(session))) return false;
    session.draft[field] = null;
    return true;
  }

  function onlyFieldsFor(draft) {
    if (!draft.type) return draft;
    const allowed = FIELDS_BY_TYPE[draft.type];
    return Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, k === 'type' || allowed.includes(k) ? v : null]));
  }

  // Applies new details and returns the next reply, or null if nothing changed.
  function applyChanges(session, text) {
    const { homes } = getContext(session.userId);
    const before = session.draft;
    const isMoney = before.type === 'advance' || before.type === 'payment';
    const parsed = parse(text, { today: today(), expect: isMoney ? 'amount' : null, homes });
    const draft = { ...before };
    // Hours alone do not turn an advance into work: the work must be named.
    // On a leave entry, "paid" means paid leave, not a salary payment.
    const onlyPaidWord = before.type === 'leave' && parsed.type === 'payment' && !parsed.amount;
    if (parsed.type && !onlyPaidWord && (parsed.type !== 'work' || parsed.task)) draft.type = parsed.type;
    for (const field of ['home', 'task', 'hours', 'paid']) if (parsed[field] !== null) draft[field] = parsed[field];
    if (parsed.amount >= 10) draft.amount = parsed.amount; // not the "ek" in "ek baar"
    if (parsed.dateSaid) draft.date = parsed.date;
    const next = onlyFieldsFor(draft);
    if (next.home !== before.home && homeIsFixed(session)) {
      return tryAgain(session, [say('shared_fixed', session.lang), currentQuestion(session)]);
    }
    if (Object.keys(next).every((field) => next[field] === before[field])) return null;
    session.draft = next;
    session.words.push(text);
    return nextQuestion(session);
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
    const { homes, ledger } = getContext(session.userId);
    const { type: entryType, ...draft } = session.draft;
    const duplicate = !session.entryId && ledger.entries().some((e) => e.entryType === entryType && e.home === draft.home
      && e.date === draft.date && e.task === draft.task && e.amount === draft.amount);
    const homeName = homes.find((h) => h.id === draft.home).name;
    return say('readback', session.lang, { entry: { ...draft, entryType }, homeName, duplicate, today: today() });
  }

  function tryAgain(session, lines) {
    session.tries += 1;
    return session.tries >= 3 ? finish(session, [say('not_saved', session.lang)]) : reply(session, lines);
  }

  function save(session) {
    const { homes, ledger, sentence, onShared } = getContext(session.userId);
    const { type: entryType, ...fields } = session.draft;
    // Checked again after joining, in case a sentence was split across turns.
    const isPrivate = session.keepPrivate || checkSafety(session.words.join(' '), sentence).keepPrivate;
    const data = { entryType, ...fields, workerWords: isPrivate ? '' : session.words.join(' · ') };
    if (session.entryId) {
      const fixed = ledger.correctEntry(session.entryId, data);
      session.savedIds.push(fixed.entryId);
      if (fixed.status !== 'private') onShared(fixed);
      return finish(session, [say('saved_changes', session.lang), say('goodbye', session.lang)]);
    }
    const entry = ledger.createEntry(data);
    session.savedIds.push(entry.entryId);
    const home = homes.find((h) => h.id === entry.home);
    if (!home.employerId || home.sharing === 'private') return askMore(session, [say('saved_private', session.lang)]);
    if (home.sharing === 'always') {
      onShared(ledger.shareEntry(entry.entryId));
      return askMore(session, [say('shared', session.lang, { name: home.name })]);
    }
    Object.assign(session, { stage: 'share', shareId: entry.entryId, tries: 0 });
    return reply(session, [say('ask_share', session.lang, { name: home.name })]);
  }

  // Only a clear yes shares an entry. Anything else keeps it private.
  function handleShare(session, text) {
    const { ledger, onShared } = getContext(session.userId);
    const answer = classifyReply(text);
    if (answer === 'unclear' && !session.tries) {
      session.tries = 1;
      return reply(session, [say('not_heard', session.lang), currentQuestion(session)]);
    }
    if (answer !== 'yes') return askMore(session, [say('kept_private', session.lang)]);
    const name = shareName(session);
    onShared(ledger.shareEntry(session.shareId));
    return askMore(session, [say('shared', session.lang, { name })]);
  }

  function askMore(session, lines) {
    if (getContext(session.userId).homes.length < 2) return finish(session, [...lines, say('goodbye', session.lang)]);
    Object.assign(session, { stage: 'more', draft: { ...EMPTY_DRAFT }, words: [], tries: 0, asking: null, shareId: null });
    return reply(session, [...lines, say('ask_more', session.lang)]);
  }

  async function handleMore(session, text) {
    const parsed = await readWords(session, text);
    if (parsed.home || parsed.task || parsed.amount || parsed.type === 'leave' || parsed.type === 'advance') {
      useParsed(session, parsed, text);
      return nextQuestion(session);
    }
    if (classifyReply(text) !== 'yes') return finish(session, [say('goodbye', session.lang)]);
    session.stage = 'work';
    return reply(session, [say('ask_work', session.lang)]);
  }

  return { start, turn, owner: sessions.owner, removeUser: sessions.removeUser };
}

// ---- The employer's call ----
// getEntry(userId, entryId) checks access and gives { entry, ledger, workerName, onReply }.

function createEmployerCalls({ getEntry, today = () => todayIST(), savedCalls }) {
  const sessions = createSessions(savedCalls);

  // With dispute: true, an already confirmed entry goes straight to "what is wrong?"
  function start(userId, { lang, entryId, dispute = false }) {
    const { entry, workerName } = getEntry(userId, entryId);
    if (!dispute && entry.status !== 'recorded') throw new StoreError('This entry already has a reply', 409);
    if (dispute && entry.status !== 'confirmed') throw new StoreError('Only a confirmed entry can be reopened', 409);
    const session = sessions.add(userId, {
      lang, entryId, rev: entry.rev, stage: dispute ? 'reason' : 'answer', words: '', tries: 0, typed: false,
    });
    return reply(session, dispute
      ? [say('employer_reason', lang)]
      : [say('employer_prompt', lang, { entry, workerName, today: today() })]);
  }

  const reply = (session, lines, outcome = null) => ({
    sessionId: session.id, lines, outcome, done: session.stage === 'done', expect: session.stage === 'answer' ? 'yesno' : 'speech', choices: [],
  });

  function finish(session, key, outcome = null) {
    session.stage = 'done';
    return reply(session, [say(key, session.lang)], outcome);
  }

  const turn = (userId, sessionId, text, typed = false) => sessions.use(userId, sessionId, (session) => {
    const { ledger, onReply } = getEntry(userId, session.entryId);
    const words = String(text || '').trim();
    if (typed) session.typed = true;
    if (session.stage === 'reason') {
      if (!words) return finish(session, 'employer_none');
      onReply(ledger.disputeEntry(session.entryId, session.rev, session.words, words, session.typed));
      return finish(session, 'employer_no', 'disputed');
    }
    const answer = classifyReply(words);
    if (answer === 'yes') {
      onReply(ledger.confirmEntry(session.entryId, session.rev, words, session.typed));
      return finish(session, 'employer_yes', 'confirmed');
    }
    if (answer === 'unclear') {
      session.tries += 1;
      return session.tries >= 2 ? finish(session, 'employer_none') : reply(session, [say('employer_unclear', session.lang)]);
    }
    Object.assign(session, { stage: 'reason', words });
    return reply(session, [say('employer_reason', session.lang)]);
  });

  return { start, turn, owner: sessions.owner, removeUser: sessions.removeUser };
}

module.exports = { createWorkerCalls, createEmployerCalls };
