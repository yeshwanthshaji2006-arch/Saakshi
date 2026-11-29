'use strict';
// Storage. Three separate JSON files, three separate sets of functions:
//   work-ledger.json      append-only events in a SHA-256 hash chain
//   certificates.json     certificates Sunita chose to create
//   safety-requests.json  counsellor requests, never read by any other view

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { todayIST, monthOf, isDate } = require('./dates');

const GENESIS_HASH = '0'.repeat(64);
const EMPLOYERS = {
  joshi: { id: 'joshi', name: 'Mrs Joshi', monthlyPay: 7500, scheduledDays: 26, usualHours: 1.5, usualTask: 'cooking' },
  sharma: { id: 'sharma', name: 'Mrs Sharma', monthlyPay: 6000, scheduledDays: 26, usualHours: 1, usualTask: 'cooking' },
  mehta: { id: 'mehta', name: 'Mr Mehta', monthlyPay: 5000, scheduledDays: 26, usualHours: 1, usualTask: 'cooking' },
};
const WORKER = { id: 'sunita', name: 'Sunita', role: 'cook', city: 'Pune' };
const TASKS = ['cooking', 'cleaning', 'dishes', 'laundry', 'childcare'];
const ENTRY_TYPES = ['work', 'leave', 'advance', 'payment'];
const FIELDS_BY_TYPE = {
  work: ['employer', 'task', 'hours', 'date'],
  leave: ['employer', 'paid', 'date'],
  advance: ['employer', 'amount', 'date'],
  payment: ['employer', 'amount', 'date'],
};

class StoreError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    // Never replace a damaged file with an empty one: that would hide damage.
    throw new StoreError(`${path.basename(file)} cannot be read`, 500);
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const handle = fs.openSync(temp, 'w');
  try {
    fs.writeSync(handle, JSON.stringify(value, null, 1));
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temp, file);
}

// JSON with sorted keys, so the same data always produces the same hash.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v === undefined ? null : v)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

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

function replay(events) {
  const entries = new Map();
  for (const event of events) {
    if (event.type === 'entry_created') {
      entries.set(event.entryId, {
        entryId: event.entryId,
        entryType: event.entryType,
        employer: event.employer,
        task: event.task ?? null,
        hours: event.hours ?? null,
        amount: event.amount ?? null,
        paid: event.paid ?? null,
        date: event.date,
        workerWords: event.workerWords || '',
        status: 'recorded',
        reply: null,
        history: [],
        createdAt: event.at,
        rev: event.seq,
      });
      continue;
    }
    const entry = entries.get(event.entryId);
    if (!entry) continue;
    entry.rev = event.seq;
    if (event.type === 'worker_corrected') {
      if (entry.reply) entry.history.push({ status: entry.status, ...entry.reply });
      Object.assign(entry, event.changes);
      entry.workerWords = [entry.workerWords, event.workerWords].filter(Boolean).join(' · ');
      entry.status = 'recorded'; // the employer must reply to the new version
      entry.reply = null;
    } else if (event.type === 'employer_confirmed') {
      entry.status = 'confirmed';
      entry.reply = { words: event.replyWords, at: event.at };
    } else if (event.type === 'employer_disputed') {
      entry.status = 'disputed';
      entry.reply = { words: event.replyWords, reason: event.reason, at: event.at };
    }
  }
  return [...entries.values()];
}

function cleanFields(input) {
  const type = input.entryType;
  if (!ENTRY_TYPES.includes(type)) throw new StoreError('Unknown entry type');
  if (!Object.hasOwn(EMPLOYERS, input.employer)) throw new StoreError('Unknown employer');
  if (!isDate(input.date)) throw new StoreError('A valid date is needed');
  const fields = { entryType: type, employer: input.employer, date: input.date, task: null, hours: null, amount: null, paid: null };
  if (type === 'work') {
    const tasks = String(input.task || '').split('+');
    if (!tasks.every((t) => TASKS.includes(t))) throw new StoreError('Unknown task');
    if (!validHours(input.hours)) throw new StoreError('Hours must be between 0 and 16');
    fields.task = input.task;
    fields.hours = input.hours;
  } else if (type === 'leave') {
    if (typeof input.paid !== 'boolean') throw new StoreError('Leave must be paid or unpaid');
    fields.paid = input.paid;
  } else {
    if (!validAmount(input.amount)) throw new StoreError('A valid amount is needed');
    fields.amount = input.amount;
  }
  return fields;
}

function validHours(value) {
  return typeof value === 'number' && value > 0 && value <= 16;
}

function validAmount(value) {
  return Number.isInteger(value) && value > 0 && value <= 500000;
}

function assertOpenDate(date, today) {
  if (monthOf(date) !== monthOf(today)) throw new StoreError('Only the current month can be changed', 409);
  if (date > today) throw new StoreError('Future days cannot be recorded', 409);
}

function createLedger(file, { today = () => todayIST() } = {}) {
  function events() {
    const list = readJson(file, []);
    if (!Array.isArray(list)) throw new StoreError('The ledger is not a list of events', 500);
    return list;
  }

  function link(list, type, data, at) {
    const last = list[list.length - 1];
    const event = {
      seq: list.length + 1,
      id: crypto.randomUUID(),
      at: at || new Date().toISOString(),
      type,
      ...data,
      prevHash: last ? last.hash : GENESIS_HASH,
    };
    event.hash = hashEvent(event);
    return event;
  }

  function append(type, data) {
    const list = events();
    const event = link(list, type, data);
    writeJsonAtomic(file, [...list, event]);
    return event;
  }

  function entries() {
    return replay(events());
  }

  function get(entryId) {
    const entry = entries().find((e) => e.entryId === entryId);
    if (!entry) throw new StoreError('Entry not found', 404);
    return entry;
  }

  function assertAnswerable(entryId, rev) {
    const entry = get(entryId);
    if (entry.rev !== rev) throw new StoreError('This entry has changed. Please hear it again.', 409);
    if (entry.status !== 'recorded') throw new StoreError('This entry already has a reply', 409);
  }

  return {
    events,
    entries,
    get,

    createEntry(input) {
      const fields = cleanFields(input);
      assertOpenDate(fields.date, today());
      const entryId = crypto.randomUUID();
      append('entry_created', { entryId, ...fields, workerWords: String(input.workerWords || '').slice(0, 600) });
      return get(entryId);
    },

    correctEntry(entryId, input) {
      const before = get(entryId);
      const fields = cleanFields({ ...before, ...input });
      assertOpenDate(before.date, today());
      assertOpenDate(fields.date, today());
      const changes = {};
      for (const key of Object.keys(fields)) if (fields[key] !== before[key]) changes[key] = fields[key];
      if (!Object.keys(changes).length) return before;
      append('worker_corrected', { entryId, changes, workerWords: String(input.workerWords || '').slice(0, 600) });
      return get(entryId);
    },

    confirmEntry(entryId, rev, replyWords) {
      assertAnswerable(entryId, rev);
      append('employer_confirmed', { entryId, replyWords: String(replyWords).slice(0, 300) });
      return get(entryId);
    },

    disputeEntry(entryId, rev, replyWords, reason) {
      if (!String(reason || '').trim()) throw new StoreError('A reason is needed');
      assertAnswerable(entryId, rev);
      append('employer_disputed', { entryId, replyWords: String(replyWords).slice(0, 300), reason: String(reason).slice(0, 600) });
      return get(entryId);
    },

    verify() {
      try {
        return verifyChain(events());
      } catch (error) {
        return { ok: false, count: 0, brokenSeq: 1, reason: error.message };
      }
    },

    exists: () => fs.existsSync(file),

    // Replaces the whole ledger with demo history. Used for first start and reset only.
    seed(items) {
      const list = [];
      for (const { type, at, ...data } of items) list.push(link(list, type, data, at));
      writeJsonAtomic(file, list);
    },
  };
}

function createCertificateStore(file) {
  return {
    list: () => readJson(file, []),
    get: (id) => readJson(file, []).find((c) => c.id === id) || null,
    add(certificate) {
      writeJsonAtomic(file, [...readJson(file, []), certificate]);
      return certificate;
    },
    clear: () => writeJsonAtomic(file, []),
  };
}

const SAFETY_STATUSES = ['new', 'contacted', 'closed'];

function createSafetyStore(file) {
  return {
    list: () => readJson(file, []),
    // Only times and a status are kept. Never her words, employer or home.
    add(callbackAt) {
      const request = { id: crypto.randomUUID(), requestedAt: new Date().toISOString(), callbackAt, status: 'new' };
      writeJsonAtomic(file, [...readJson(file, []), request]);
      return request;
    },
    setStatus(id, status) {
      const list = readJson(file, []);
      const request = list.find((r) => r.id === id);
      if (!request) throw new StoreError('Request not found', 404);
      if (SAFETY_STATUSES.indexOf(status) !== SAFETY_STATUSES.indexOf(request.status) + 1) {
        throw new StoreError('Status moves from new to contacted to closed');
      }
      request.status = status;
      writeJsonAtomic(file, list);
      return request;
    },
    clear: () => writeJsonAtomic(file, []),
  };
}

module.exports = {
  EMPLOYERS, WORKER, TASKS, ENTRY_TYPES, FIELDS_BY_TYPE, GENESIS_HASH, StoreError,
  canonical, sha256, verifyChain, replay, validHours, validAmount,
  createLedger, createCertificateStore, createSafetyStore,
};
