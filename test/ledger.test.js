'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test, tempFile, TODAY } = require('./run');
const { createLedger, verifyChain, EMPLOYERS, GENESIS_HASH } = require('../server/store');
const { buildSeed } = require('../server/seed');
const { calculatePay } = require('../server/pay');
const { toWords, hoursToWords, findNumbers } = require('../server/numbers');
const { tokenize } = require('../server/text');

const work = { entryType: 'work', employer: 'joshi', task: 'cooking', hours: 1.5, date: TODAY, workerWords: 'khana' };
const newLedger = () => createLedger(tempFile(), { today: () => TODAY });
function seeded() {
  const ledger = newLedger();
  ledger.seed(buildSeed());
  return ledger;
}
const october = (ledger) => ledger.entries().filter((e) => e.date.startsWith('2026-10') && e.employer === 'joshi');

test('pay: seeded October is 24 work + 2 leave, 1,000 advance, 6,500 due', () => {
  const pay = calculatePay({ ...EMPLOYERS.joshi, entries: october(seeded()) });
  assert.deepEqual([pay.workDays, pay.paidLeaveDays, pay.advances, pay.payments, pay.amountDue], [24, 2, 1000, 0, 6500]);
});

test('pay: one unpaid absence reduces the amount by 288', () => {
  const entries = october(seeded());
  entries.splice(entries.findIndex((e) => e.entryType === 'work'), 1);
  const pay = calculatePay({ ...EMPLOYERS.joshi, entries });
  assert.equal(pay.unpaidAbsences, 1);
  assert.equal(6500 - pay.amountDue, 288);
});

test('pay: two entries on one day count once, and payments are subtracted', () => {
  const entries = october(seeded());
  entries.push({ ...entries.find((e) => e.entryType === 'work') });
  entries.push({ entryType: 'payment', amount: 2000, status: 'confirmed', date: '2026-10-30' });
  entries.push({ entryType: 'advance', amount: 900, status: 'recorded', date: '2026-10-30' });
  const pay = calculatePay({ ...EMPLOYERS.joshi, entries });
  assert.equal(pay.workDays, 24);
  assert.equal(pay.amountDue, 4500);
  assert.equal(pay.waitingCount, 1);
});

test('chain: the first event links to 64 zeros and the seed verifies', () => {
  const ledger = seeded();
  assert.equal(ledger.events()[0].prevHash, GENESIS_HASH);
  const result = ledger.verify();
  assert.equal(result.ok, true);
  assert.equal(result.count, 54);
});

test('chain: changing one old amount on disk fails at exactly that seq', () => {
  const file = tempFile();
  const ledger = createLedger(file);
  ledger.seed(buildSeed());
  const events = JSON.parse(fs.readFileSync(file, 'utf8'));
  const target = events.find((e) => e.amount === 1000);
  target.amount = 100;
  fs.writeFileSync(file, JSON.stringify(events));
  const result = ledger.verify();
  assert.equal(result.ok, false);
  assert.equal(result.brokenSeq, target.seq);
});

test('chain: removed, reordered and unreadable data all fail', () => {
  const events = seeded().events();
  assert.equal(verifyChain(events.filter((e) => e.seq !== 5)).brokenSeq, 5);
  const swapped = [...events];
  [swapped[9], swapped[10]] = [swapped[10], swapped[9]];
  assert.equal(verifyChain(swapped).brokenSeq, 10);
  const file = tempFile();
  fs.writeFileSync(file, '{broken');
  assert.equal(createLedger(file).verify().ok, false);
  assert.throws(() => createLedger(file, { today: () => TODAY }).createEntry(work));
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken', 'a damaged ledger is never overwritten');
});

test('silence never confirms: an unanswered entry is not counted', () => {
  const ledger = newLedger();
  const entry = ledger.createEntry(work);
  assert.equal(entry.status, 'recorded');
  const pay = calculatePay({ ...EMPLOYERS.joshi, entries: ledger.entries() });
  assert.equal(pay.workDays, 0);
  assert.equal(pay.waitingDays, 1);
});

test('replies: confirm, dispute and correct follow the rules', () => {
  const ledger = newLedger();
  const entry = ledger.createEntry(work);
  assert.throws(() => ledger.disputeEntry(entry.entryId, entry.rev, 'no', ' '), /reason/);
  const disputed = ledger.disputeEntry(entry.entryId, entry.rev, 'nahi', 'Only one hour');
  assert.equal(disputed.status, 'disputed');
  assert.equal(disputed.workerWords, 'khana');
  assert.equal(disputed.reply.reason, 'Only one hour');
  assert.throws(() => ledger.confirmEntry(entry.entryId, disputed.rev, 'haan'), /already/);

  const corrected = ledger.correctEntry(entry.entryId, { hours: 1 });
  assert.equal(corrected.status, 'recorded');
  assert.equal(corrected.reply, null);
  assert.equal(corrected.history[0].reason, 'Only one hour', 'the old dispute is kept');
  assert.throws(() => ledger.confirmEntry(entry.entryId, entry.rev, 'haan'), /changed/, 'a stale reply is refused');
  assert.equal(ledger.confirmEntry(entry.entryId, corrected.rev, 'haan').status, 'confirmed');
  assert.deepEqual(ledger.events().map((e) => e.type),
    ['entry_created', 'employer_disputed', 'worker_corrected', 'employer_confirmed']);
  assert.equal(ledger.verify().ok, true);
});

test('the completed month is closed, and future or invalid entries are refused', () => {
  const ledger = seeded();
  assert.throws(() => ledger.createEntry({ ...work, date: '2026-10-31' }), /current month/);
  assert.throws(() => ledger.correctEntry('seed-001', { hours: 3 }), /current month/);
  assert.throws(() => ledger.createEntry({ ...work, date: '2026-11-21' }), /Future/);
  assert.throws(() => ledger.createEntry({ ...work, date: '2026-11-31' }), /date/);
  assert.throws(() => ledger.createEntry({ ...work, hours: 40 }), /Hours/);
  assert.throws(() => ledger.createEntry({ ...work, employer: 'constructor' }), /employer/);
  assert.equal(ledger.verify().count, 54);
});

test('numbers: spoken words round-trip in all three languages', () => {
  for (const lang of ['hi', 'ta', 'en']) {
    for (let n = 1; n <= 99999; n += n < 1200 ? 1 : 37) {
      const found = findNumbers(tokenize(toWords(n, lang)));
      assert.equal(found.length, 1, `${lang} ${n}`);
      assert.equal(found[0].value, n, `${lang} ${toWords(n, lang)}`);
    }
  }
  assert.equal(hoursToWords(1.5, 'hi'), 'डेढ़ घंटा');
  assert.equal(hoursToWords(1.5, 'ta'), 'ஒன்றரை மணி நேரம்');
  assert.equal(hoursToWords(1.5, 'en'), 'one and a half hours');
});
