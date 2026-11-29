'use strict';
// What each person is allowed to see. These functions are never given the
// private support store, so no view here can include support data.

const { say, describe } = require('./i18n');
const { calculatePay } = require('./pay');
const { agreedTerms, StoreError } = require('./store');
const { monthOf, isMonth } = require('./dates');

// An employer sees a shared entry and their own replies. They never see
// private entries, the worker's own words, or that either exists.
function entryView(entry, { role, today, lang, events }) {
  const { entryId, rev, entryType, home, task, hours, amount, paid, date, status, reply, history } = entry;
  const shown = {
    entryId, rev, entryType, home, task, hours, amount, paid, date, status, reply, history,
    text: describe(entry, today, lang),
    english: describe(entry, today, 'en'),
  };
  if (role !== 'worker') return shown;
  return {
    ...shown,
    workerWords: entry.workerWords,
    canCorrect: monthOf(date) === monthOf(today),
    timeline: events.filter((e) => e.entryId === entryId).map(({ seq, type, at, hash }) => ({ seq, type, at, hash })),
  };
}

const visibleTo = (role, entries) => (role === 'worker' ? entries : entries.filter((e) => e.status !== 'private'));

function termsView(terms, homeId, role, month) {
  const proposed = terms.find((item) => item.home === homeId && item.status === 'proposed') || null;
  const upcoming = terms.filter((item) => item.home === homeId && item.status === 'agreed' && item.fromMonth > month).pop() || null;
  return {
    agreed: agreedTerms(terms, homeId, month),
    upcoming,
    proposed: proposed && { ...proposed, canAnswer: proposed.by !== role },
  };
}

// `people` holds the names each side needs: { workerName, employerName }.
function homeView({ home, role, people, ledger, month }) {
  const view = {
    id: home.id,
    title: role === 'worker' ? home.name : people.workerName,
    linked: Boolean(home.employerId),
    terms: termsView(ledger.terms(), home.id, role, month),
    waiting: ledger.entries().filter((e) => e.home === home.id && e.status === 'recorded').length,
  };
  if (role !== 'worker') return view;
  return { ...view, employerName: people.employerName, sharing: home.sharing };
}

function recordView({ home, role, people, ledger, month, today, lang }) {
  if (!isMonth(month)) throw new StoreError('Choose a valid month');
  const events = ledger.events();
  const mine = visibleTo(role, ledger.entries().filter((e) => e.home === home.id));
  const inMonth = mine.filter((e) => monthOf(e.date) === month);
  const pay = calculatePay({ terms: agreedTerms(ledger.terms(), home.id, month), entries: inMonth });
  const homeName = role === 'worker' ? home.name : people.workerName;
  return {
    month,
    months: [...new Set([monthOf(today), ...mine.map((e) => monthOf(e.date))])].sort().reverse(),
    today,
    homeName,
    pay,
    line: say('summary', lang, { pay, homeName, month }),
    entries: inMonth
      .sort((a, b) => b.date.localeCompare(a.date) || b.rev - a.rev)
      .map((entry) => entryView(entry, { role, today, lang, events })),
  };
}

function inboxView({ homes, ledgerFor, nameOf, today, lang }) {
  return homes.flatMap((home) => ledgerFor(home.workerId).entries()
    .filter((e) => e.home === home.id && e.status === 'recorded')
    .map((entry) => ({ ...entryView(entry, { role: 'employer', today, lang }), workerName: nameOf(home.workerId) })))
    .sort((a, b) => b.date.localeCompare(a.date));
}

module.exports = { entryView, homeView, recordView, inboxView };
