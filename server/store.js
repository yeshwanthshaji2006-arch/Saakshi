'use strict';
// The work record. Each worker has their own append-only file of events,
// linked in a SHA-256 hash chain. It holds home IDs, never people's names or
// phone numbers, so personal details can be deleted without breaking it.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { todayIST, monthOf, isDate, isMonth } = require('./dates');

const GENESIS_HASH = '0'.repeat(64);
const TASKS = ['cooking', 'cleaning', 'dishes', 'laundry', 'childcare', 'eldercare'];
const ENTRY_TYPES = ['work', 'leave', 'advance', 'payment'];
const FIELDS_BY_TYPE = {
  work: ['home', 'task', 'hours', 'date'],
  leave: ['home', 'paid', 'date'],
  advance: ['home', 'amount', 'date'],
  payment: ['home', 'amount', 'date'],
};

class StoreError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// Names that start with "@db" are saved in the database. Everything else is a
// file. The system check always uses temporary files, even when hosted.
const DB_ROOT = '@db'; // no colon: Windows would change the path
let database = null;
const useDatabase = (db) => { database = db; };
const dbKey = (file) => (file.startsWith(DB_ROOT) ? file.replace(/\\/g, '/') : null);

function readJson(file, fallback) {
  try {
    const key = dbKey(file);
    const text = key ? database.read(key) : fs.readFileSync(file, 'utf8');
    return text === null ? fallback : JSON.parse(text);
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    // Never replace a damaged file with an empty one: that would hide damage.
    throw new StoreError('A saved file cannot be read', 500);
  }
}

// Writes to a temporary file, then renames it, so a crash cannot leave half a file.
function writeAtomic(file, content) {
  if (dbKey(file)) {
    database.write(dbKey(file), content);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const handle = fs.openSync(temp, 'w', 0o600);
  try {
    fs.writeSync(handle, content);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temp, file);
}

function removeFile(file) {
  if (dbKey(file)) database.write(dbKey(file), null);
  else fs.rmSync(file, { force: true });
}

// A Map for short-lived data, such as calls in progress. With a database it is
// saved, because the next request may reach a different server. Call set()
// again after changing a stored object. `vault` encrypts it.
function createMap(file, vault = null) {
  if (!dbKey(file)) return new Map();
  const load = () => {
    const saved = readJson(file, null);
    if (!saved) return new Map();
    return new Map(vault ? vault.decrypt(saved) : saved);
  };
  const save = (map) => writeAtomic(file, JSON.stringify(vault ? vault.encrypt([...map]) : [...map]));
  return {
    get: (key) => load().get(key),
    set(key, value) { save(load().set(key, value)); },
    delete(key) {
      const map = load();
      if (map.delete(key)) save(map);
    },
    clear: () => save(new Map()),
    keys: () => load().keys(),
    get size() { return load().size; },
    [Symbol.iterator]: () => load()[Symbol.iterator](),
  };
}

const writeJson = (file, value) => writeAtomic(file, JSON.stringify(value, null, 1));

// JSON with sorted keys, so the same data always produces the same hash.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v === undefined ? null : v)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

function hashEvent(event) {
  const { hash, ...body } = event;
  return sha256(canonical(body));
}

function verifyChain(events) {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    const expected = i + 1;
    const broken = (reason) => ({ ok: false, count: events.length, brokenSeq: expected, reason });
    if (!event || typeof event !== 'object') return broken('The event is missing or unreadable.');
    if (event.seq !== expected) return broken(`Expected event ${expected}, found ${event.seq}.`);
    if (event.prevHash !== prevHash) return broken('It does not link to the event before it.');
    if (hashEvent(event) !== event.hash) return broken('Its contents no longer match its hash, so it was changed.');
    prevHash = event.hash;
  }
  return { ok: true, count: events.length, headHash: prevHash };
}

// Rebuilds the current entries and agreed terms from the events.
function replay(events) {
  const entries = new Map();
  const terms = new Map();
  for (const event of events) {
    if (event.type === 'entry_created') {
      const { entryId, entryType, home, task, hours, amount, paid, date, workerWords } = event;
      entries.set(entryId, {
        entryId, entryType, home, task, hours, amount, paid, date, workerWords,
        status: 'private',
        reply: null,
        history: [],
        rev: event.seq,
      });
    } else if (event.type === 'terms_proposed') {
      const { termsId, home, by, monthlyPay, scheduledDays, paidLeaveDays, fromMonth } = event;
      for (const other of terms.values()) {
        if (other.home === home && other.status === 'proposed') other.status = 'replaced';
      }
      terms.set(termsId, { termsId, home, by, monthlyPay, scheduledDays, paidLeaveDays, fromMonth, status: 'proposed', at: event.at });
    } else if (event.type === 'terms_accepted' || event.type === 'terms_declined') {
      const item = terms.get(event.termsId);
      if (item) Object.assign(item, { status: event.type === 'terms_accepted' ? 'agreed' : 'declined', answeredAt: event.at });
    }
    const entry = entries.get(event.entryId);
    if (!entry) continue;
    entry.rev = event.seq;
    if (event.type === 'entry_shared') {
      entry.status = 'recorded';
    } else if (event.type === 'worker_corrected') {
      if (entry.reply) entry.history.push({ status: entry.status, ...entry.reply });
      Object.assign(entry, event.changes);
      entry.workerWords = [entry.workerWords, event.workerWords].filter(Boolean).join(' · ');
      if (entry.status !== 'private') entry.status = 'recorded'; // the employer must reply again
      entry.reply = null;
    } else if (event.type === 'employer_confirmed' || event.type === 'employer_disputed') {
      if (entry.reply) entry.history.push({ status: entry.status, ...entry.reply });
      entry.status = event.type === 'employer_confirmed' ? 'confirmed' : 'disputed';
      entry.reply = { words: event.replyWords, reason: event.reason, typed: event.typed, at: event.at };
    }
  }
  return { entries: [...entries.values()], terms: [...terms.values()] };
}

const validHours = (value) => typeof value === 'number' && value > 0 && value <= 16;
const validAmount = (value) => Number.isInteger(value) && value > 0 && value <= 500000;

function cleanFields(input) {
  const { entryType, home, date } = input;
  if (!ENTRY_TYPES.includes(entryType)) throw new StoreError('Unknown entry type');
  if (typeof home !== 'string' || !home) throw new StoreError('Choose a home');
  if (!isDate(date)) throw new StoreError('A valid date is needed');
  const fields = { entryType, home, date, task: null, hours: null, amount: null, paid: null };
  if (entryType === 'work') {
    if (!String(input.task || '').split('+').every((t) => TASKS.includes(t))) throw new StoreError('Unknown task');
    if (!validHours(input.hours)) throw new StoreError('Hours must be between 0 and 16');
    fields.task = input.task;
    fields.hours = input.hours;
  } else if (entryType === 'leave') {
    if (typeof input.paid !== 'boolean') throw new StoreError('Leave must be paid or unpaid');
    fields.paid = input.paid;
  } else {
    if (!validAmount(input.amount)) throw new StoreError('A valid amount is needed');
    fields.amount = input.amount;
  }
  return fields;
}

function cleanTerms(input) {
  const { monthlyPay, scheduledDays, paidLeaveDays, fromMonth } = input;
  if (!validAmount(monthlyPay)) throw new StoreError('Enter the monthly pay in whole rupees');
  if (!Number.isInteger(scheduledDays) || scheduledDays < 1 || scheduledDays > 31) throw new StoreError('Days a month must be 1 to 31');
  if (!Number.isInteger(paidLeaveDays) || paidLeaveDays < 0 || paidLeaveDays > scheduledDays) {
    throw new StoreError('Paid leave cannot be more than the days in the month');
  }
  if (!isMonth(fromMonth)) throw new StoreError('Choose a valid month');
  return { monthlyPay, scheduledDays, paidLeaveDays, fromMonth };
}

const trimWords = (words, max) => String(words || '').slice(0, max);

function createLedger(file, { today = () => todayIST() } = {}) {
  function events() {
    const list = readJson(file, []);
    if (!Array.isArray(list)) throw new StoreError('The work record cannot be read', 500);
    return list;
  }

  function append(type, data) {
    const list = events();
    const last = list[list.length - 1];
    const event = {
      seq: list.length + 1,
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      type,
      ...data,
      prevHash: last ? last.hash : GENESIS_HASH,
    };
    event.hash = hashEvent(event);
    writeJson(file, [...list, event]);
    return event;
  }

  function assertOpenDate(date) {
    if (monthOf(date) !== monthOf(today())) throw new StoreError('Only this month can be changed', 409);
    if (date > today()) throw new StoreError('Future days cannot be recorded', 409);
  }

  const state = () => replay(events());

  function get(entryId) {
    const entry = state().entries.find((e) => e.entryId === entryId);
    if (!entry) throw new StoreError('Entry not found', 404);
    return entry;
  }

  function getTerms(termsId) {
    const terms = state().terms.find((item) => item.termsId === termsId);
    if (!terms) throw new StoreError('Terms not found', 404);
    return terms;
  }

  function assertCurrent(entry, rev) {
    if (entry.status === 'private') throw new StoreError('Entry not found', 404);
    if (entry.rev !== rev) throw new StoreError('This entry has changed. Please hear it again.', 409);
  }

  return {
    events,
    get,
    getTerms,
    entries: () => state().entries,
    terms: () => state().terms,

    // New entries are always private until the worker chooses to share them.
    createEntry(input) {
      const fields = cleanFields(input);
      assertOpenDate(fields.date);
      const entryId = crypto.randomUUID();
      append('entry_created', { entryId, ...fields, workerWords: trimWords(input.workerWords, 600) });
      return get(entryId);
    },

    shareEntry(entryId) {
      if (get(entryId).status !== 'private') throw new StoreError('This entry is already shared', 409);
      append('entry_shared', { entryId });
      return get(entryId);
    },

    correctEntry(entryId, input) {
      const before = get(entryId);
      const fields = cleanFields({ ...before, ...input });
      assertOpenDate(before.date);
      assertOpenDate(fields.date);
      // Otherwise one employer's entry could appear in front of another.
      if (before.status !== 'private' && fields.home !== before.home) {
        throw new StoreError('A shared entry cannot move to another home', 409);
      }
      const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== before[key]));
      if (!Object.keys(changes).length) return before;
      append('worker_corrected', { entryId, changes, workerWords: trimWords(input.workerWords, 600) });
      return get(entryId);
    },

    confirmEntry(entryId, rev, replyWords, typed = false) {
      const entry = get(entryId);
      assertCurrent(entry, rev);
      if (entry.status === 'confirmed') throw new StoreError('This entry is already confirmed', 409);
      append('employer_confirmed', { entryId, replyWords: trimWords(replyWords, 300), typed: Boolean(typed) });
      return get(entryId);
    },

    // Also allowed after a confirmation. The earlier "yes" stays in the history.
    disputeEntry(entryId, rev, replyWords, reason, typed = false) {
      if (!String(reason || '').trim()) throw new StoreError('A reason is needed');
      assertCurrent(get(entryId), rev);
      append('employer_disputed', {
        entryId, replyWords: trimWords(replyWords, 300), reason: trimWords(reason, 600), typed: Boolean(typed),
      });
      return get(entryId);
    },

    proposeTerms(home, by, input) {
      const termsId = crypto.randomUUID();
      append('terms_proposed', { termsId, home, by, ...cleanTerms(input) });
      return getTerms(termsId);
    },

    answerTerms(termsId, by, accepted, words, typed = false) {
      const terms = getTerms(termsId);
      if (terms.status !== 'proposed') throw new StoreError('These terms already have an answer', 409);
      if (terms.by === by) throw new StoreError('The other person needs to answer', 403);
      append(accepted ? 'terms_accepted' : 'terms_declined', { termsId, by, words: trimWords(words, 300), typed: Boolean(typed) });
      return getTerms(termsId);
    },

    note: (type, home) => append(type, { home }),

    // Only for a new demo person. It builds a full, properly linked history.
    writeDemo(items) {
      if (events().length) throw new StoreError('This record is not empty', 409);
      const list = [];
      for (const { type, at, ...data } of items) {
        const event = {
          seq: list.length + 1, id: crypto.randomUUID(), at, type, ...data, prevHash: list.at(-1)?.hash || GENESIS_HASH,
        };
        event.hash = hashEvent(event);
        list.push(event);
      }
      writeJson(file, list);
    },

    verify() {
      try {
        return verifyChain(events());
      } catch (error) {
        return { ok: false, count: 0, brokenSeq: 1, reason: error.message };
      }
    },

    remove: () => removeFile(file),
  };
}

// The agreed terms for a month: the newest ones that start in or before it.
function agreedTerms(terms, home, month) {
  return terms
    .filter((item) => item.home === home && item.status === 'agreed' && item.fromMonth <= month)
    .sort((a, b) => a.fromMonth.localeCompare(b.fromMonth) || a.answeredAt.localeCompare(b.answeredAt))
    .pop() || null;
}

module.exports = {
  TASKS, ENTRY_TYPES, FIELDS_BY_TYPE, GENESIS_HASH, StoreError,
  DB_ROOT, useDatabase, createMap,
  readJson, writeJson, writeAtomic, canonical, sha256, verifyChain, replay, agreedTerms, validHours, validAmount,
  createLedger,
};
