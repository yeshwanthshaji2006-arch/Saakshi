'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test, tempFile, TODAY } = require('./run');
const { createLedger, verifyChain, agreedTerms, GENESIS_HASH } = require('../server/store');
const { calculatePay } = require('../server/pay');
const { toWords, hoursToWords, findNumbers } = require('../server/numbers');
const { tokenize } = require('../server/text');

const work = { entryType: 'work', home: 'h1', task: 'cooking', hours: 1.5, date: TODAY, workerWords: 'khana' };
const newLedger = () => createLedger(tempFile(), { today: () => TODAY });
const TERMS = { monthlyPay: 7500, scheduledDays: 26, paidLeaveDays: 2 };

// Test data only: 24 work days, 2 paid leave days and one advance of 1,000.
function fullMonth() {
  const day = (n) => `2026-10-${String(n).padStart(2, '0')}`;
  const entry = (fields) => ({ status: 'confirmed', hours: null, amount: null, paid: null, ...fields });
  return [
    ...Array.from({ length: 24 }, (_, i) => entry({ entryType: 'work', hours: 1.5, date: day(i + 1) })),
    entry({ entryType: 'leave', paid: true, date: day(25) }),
    entry({ entryType: 'leave', paid: true, date: day(26) }),
    entry({ entryType: 'advance', amount: 1000, date: day(10) }),
  ];
}

test('pay: a full month of 7,500 with a 1,000 advance leaves 6,500', () => {
  const pay = calculatePay({ terms: TERMS, entries: fullMonth() });
  assert.deepEqual([pay.workDays, pay.leaveDays, pay.terms.earned, pay.advances, pay.balance, pay.hours], [24, 2, 7500, 1000, 6500, 36]);
});

test('pay: one absence takes off 288, and extra days never go over the monthly pay', () => {
  assert.equal(6500 - calculatePay({ terms: TERMS, entries: fullMonth().slice(1) }).balance, 288);
  const extra = { status: 'confirmed', entryType: 'work', hours: 1, date: '2026-10-28' };
  assert.equal(calculatePay({ terms: TERMS, entries: [...fullMonth(), extra] }).balance, 6500);
});

test('pay: is right part way through a month, and counts each day once', () => {
  const three = fullMonth().filter((e) => e.entryType === 'work').slice(0, 3);
  const pay = calculatePay({ terms: TERMS, entries: [...three, { ...three[0], task: 'dishes' }] });
  assert.deepEqual([pay.workDays, pay.terms.earned], [3, 865]);
});

test('pay: only confirmed entries count, and there is no pay without agreed terms', () => {
  const others = ['private', 'recorded', 'disputed'].map((status, i) => ({ ...fullMonth()[0], status, date: `2026-10-2${i + 7}` }));
  const pay = calculatePay({ terms: TERMS, entries: [...others, { ...others[0], entryType: 'advance', amount: 900 }] });
  assert.deepEqual([pay.workDays, pay.advances, pay.balance], [0, 0, 0]);
  assert.deepEqual(pay.counts, { confirmed: 0, recorded: 1, disputed: 1, private: 2 });
  assert.equal(calculatePay({ terms: null, entries: fullMonth() }).balance, null);
});

test('record: new entries are private, and cannot be answered until shared', () => {
  const ledger = newLedger();
  const entry = ledger.createEntry(work);
  assert.equal(entry.status, 'private');
  assert.throws(() => ledger.confirmEntry(entry.entryId, entry.rev, 'yes'), /not found/);
  const shared = ledger.shareEntry(entry.entryId);
  assert.equal(shared.status, 'recorded', 'sharing does not confirm it');
  assert.throws(() => ledger.shareEntry(entry.entryId), /already/);
  assert.throws(() => ledger.correctEntry(entry.entryId, { home: 'h2' }), /another home/);
  assert.equal(ledger.confirmEntry(entry.entryId, shared.rev, 'yes').status, 'confirmed');
});

test('record: disputes and corrections keep every earlier reply', () => {
  const ledger = newLedger();
  const { entryId } = ledger.createEntry(work);
  const shared = ledger.shareEntry(entryId);
  assert.throws(() => ledger.disputeEntry(entryId, shared.rev, 'no', ' '), /reason/);
  const yes = ledger.confirmEntry(entryId, shared.rev, 'haan');
  const disputed = ledger.disputeEntry(entryId, yes.rev, '', 'Only one hour');
  assert.deepEqual([disputed.status, disputed.reply.reason, disputed.history[0].status], ['disputed', 'Only one hour', 'confirmed']);
  const fixed = ledger.correctEntry(entryId, { hours: 1, workerWords: 'ek ghanta' });
  assert.deepEqual([fixed.status, fixed.reply, fixed.history.length, fixed.workerWords], ['recorded', null, 2, 'khana · ek ghanta']);
  assert.throws(() => ledger.confirmEntry(entryId, shared.rev, 'haan'), /changed/, 'an answer to the old version is refused');
  assert.equal(ledger.confirmEntry(entryId, fixed.rev, 'haan').status, 'confirmed');
  assert.equal(ledger.verify().ok, true);
});

test('record: past months are closed, and bad entries are refused', () => {
  const ledger = newLedger();
  assert.throws(() => ledger.createEntry({ ...work, date: '2026-10-31' }), /this month/);
  assert.throws(() => ledger.createEntry({ ...work, date: '2026-11-21' }), /Future/);
  assert.throws(() => ledger.createEntry({ ...work, date: '2026-11-31' }), /date/);
  assert.throws(() => ledger.createEntry({ ...work, hours: 40 }), /Hours/);
  assert.throws(() => ledger.createEntry({ ...work, task: 'driving' }), /task/);
  assert.equal(ledger.events().length, 0);
});

test('terms: only the other person can answer, and the newest agreed terms apply', () => {
  const ledger = newLedger();
  const first = ledger.proposeTerms('h1', 'worker', { ...TERMS, fromMonth: '2026-11' });
  assert.throws(() => ledger.answerTerms(first.termsId, 'worker', true, 'yes'), /other person/);
  assert.equal(agreedTerms(ledger.terms(), 'h1', '2026-11'), null);
  ledger.answerTerms(first.termsId, 'employer', true, 'haan');
  assert.throws(() => ledger.answerTerms(first.termsId, 'employer', false, 'no'), /already/);

  const declined = ledger.proposeTerms('h1', 'employer', { ...TERMS, monthlyPay: 100, fromMonth: '2026-12' });
  ledger.answerTerms(declined.termsId, 'worker', false, 'nahi');
  const raise = ledger.proposeTerms('h1', 'worker', { ...TERMS, monthlyPay: 8000, fromMonth: '2026-12' });
  ledger.answerTerms(raise.termsId, 'employer', true, 'haan');
  const payIn = (month) => agreedTerms(ledger.terms(), 'h1', month)?.monthlyPay;
  assert.deepEqual([payIn('2026-10'), payIn('2026-11'), payIn('2026-12')], [undefined, 7500, 8000]);
  assert.throws(() => ledger.proposeTerms('h1', 'worker', { ...TERMS, scheduledDays: 40, fromMonth: '2026-12' }), /Days/);
});

test('chain: starts from 64 zeros, and any edit fails at exactly that record', () => {
  const file = tempFile();
  const ledger = createLedger(file, { today: () => TODAY });
  for (let i = 0; i < 6; i += 1) ledger.createEntry({ ...work, entryType: 'advance', amount: 100 + i });
  assert.equal(ledger.events()[0].prevHash, GENESIS_HASH);
  assert.deepEqual([ledger.verify().ok, ledger.verify().count], [true, 6]);

  const events = ledger.events();
  assert.equal(verifyChain(events.filter((e) => e.seq !== 3)).brokenSeq, 3, 'a removed record');
  assert.equal(verifyChain([events[0], events[2], events[1]]).brokenSeq, 2, 'swapped records');
  events[3].amount = 1;
  fs.writeFileSync(file, JSON.stringify(events));
  assert.deepEqual([ledger.verify().ok, ledger.verify().brokenSeq], [false, 4], 'a changed amount');
});

test('chain: a damaged file is reported and never overwritten', () => {
  const file = tempFile();
  fs.writeFileSync(file, '{broken');
  const ledger = createLedger(file, { today: () => TODAY });
  assert.equal(ledger.verify().ok, false);
  assert.throws(() => ledger.createEntry(work));
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('numbers: spoken words round-trip in all three languages', () => {
  for (const lang of ['hi', 'ta', 'en']) {
    for (let n = 1; n <= 99999; n += n < 1200 ? 1 : 37) {
      const found = findNumbers(tokenize(toWords(n, lang)));
      assert.deepEqual(found.map((f) => f.value), [n], `${lang} ${toWords(n, lang)}`);
    }
  }
  assert.deepEqual(['hi', 'ta', 'en'].map((lang) => hoursToWords(1.5, lang)),
    ['डेढ़ घंटा', 'ஒன்றரை மணி நேரம்', 'one and a half hours']);
});
