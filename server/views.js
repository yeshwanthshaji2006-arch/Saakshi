'use strict';
// What each person is allowed to see. These functions only ever receive the
// work ledger, so no view here can include safety data.

const { say, describe, asLang } = require('./i18n');
const { classifyReply } = require('./parser');
const { calculatePay } = require('./pay');
const { EMPLOYERS, StoreError } = require('./store');
const { monthOf, isMonth } = require('./dates');

function assertEmployer(id) {
  if (typeof id !== 'string' || !Object.hasOwn(EMPLOYERS, id)) throw new StoreError('Unknown employer', 404);
  return EMPLOYERS[id];
}

function common(entry, today, lang) {
  const { entryId, rev, entryType, employer, task, hours, amount, paid, date, status } = entry;
  return {
    entryId, rev, entryType, employer, task, hours, amount, paid, date, status,
    employerName: EMPLOYERS[employer].name,
    text: describe(entry, today, asLang(lang)),
    english: describe(entry, today, 'en'),
  };
}

// The worker sees everything about her own work, including both accounts.
function workerEntry(entry, today, lang) {
  return {
    ...common(entry, today, lang),
    workerWords: entry.workerWords,
    reply: entry.reply,
    history: entry.history,
    canCorrect: monthOf(entry.date) === monthOf(today),
  };
}

// The employer sees the structured entry and their own reply. Never her words.
function employerEntry(entry, today, lang) {
  return {
    ...common(entry, today, lang),
    prompt: say('employer_prompt', lang, { entry, today }),
    reply: entry.reply,
  };
}

function employerView(ledger, employer, today, lang) {
  assertEmployer(employer);
  const mine = ledger.entries().filter((e) => e.employer === employer);
  const show = (entry) => employerEntry(entry, today, lang);
  return {
    employer: { id: employer, name: EMPLOYERS[employer].name },
    waiting: mine.filter((e) => e.status === 'recorded').map(show),
    answered: mine.filter((e) => e.status !== 'recorded' && monthOf(e.date) === monthOf(today)).map(show).reverse(),
  };
}

function employerReply(ledger, { employer, entryId, rev, words, reason, lang }) {
  assertEmployer(employer);
  if (ledger.get(entryId).employer !== employer) throw new StoreError('Entry not found', 404);
  const answer = classifyReply(words);
  if (answer === 'unclear') return { outcome: 'unclear', line: say('employer_unclear', lang) };
  if (answer === 'yes') {
    ledger.confirmEntry(entryId, rev, words);
    return { outcome: 'confirmed', line: say('employer_yes', lang) };
  }
  if (!String(reason || '').trim()) return { outcome: 'need_reason', line: say('employer_reason', lang) };
  ledger.disputeEntry(entryId, rev, words, reason);
  return { outcome: 'disputed', line: say('employer_no', lang) };
}

function summaryView(ledger, { employer, month, today, lang }) {
  const { monthlyPay, scheduledDays } = assertEmployer(employer);
  const entries = ledger.entries().filter((e) => e.employer === employer && monthOf(e.date) === month);
  const pay = {
    ...calculatePay({ monthlyPay, scheduledDays, entries }),
    employer,
    employerName: EMPLOYERS[employer].name,
    month,
    inProgress: month >= monthOf(today),
  };
  return { ...pay, line: say('monthly_summary', lang, pay) };
}

function historyView(ledger, { employer, month, today, lang }) {
  assertEmployer(employer);
  if (!isMonth(month)) throw new StoreError('Choose a valid month');
  const all = ledger.entries();
  return {
    months: [...new Set([monthOf(today), ...all.map((e) => monthOf(e.date))])].sort().reverse(),
    month,
    summary: summaryView(ledger, { employer, month, today, lang }),
    entries: all.filter((e) => e.employer === employer && monthOf(e.date) === month)
      .sort((a, b) => b.date.localeCompare(a.date) || b.rev - a.rev)
      .map((entry) => workerEntry(entry, today, lang)),
  };
}

module.exports = { assertEmployer, workerEntry, employerView, employerReply, summaryView, historyView };
