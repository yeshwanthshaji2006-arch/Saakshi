'use strict';
// The demo for judges. "Load demo data" makes a separate set of made-up
// people for that visitor. They use the same code as everyone else, but they
// are marked as demo, cannot be phoned, and have no PIN anyone can sign in
// with. Nothing here opens or changes a real person's data. Demo people are
// removed on reset, or by a later load once they are a day old.

const crypto = require('node:crypto');
const { verifyChain, StoreError } = require('./store');
const { normalise } = require('./text');
const { monthOf, addDays } = require('./dates');

const DAY = 24 * 60 * 60 * 1000;
const NAMES = {
  hi: { worker: 'सुनीता', joshi: 'श्रीमती जोशी', sharma: 'श्रीमती शर्मा' },
  ta: { worker: 'சுனிதா', joshi: 'திருமதி ஜோஷி', sharma: 'திருமதி ஷர்மா' },
  en: { worker: 'Sunita', joshi: 'Mrs Joshi', sharma: 'Mrs Sharma' },
};
const HOME_NAMES = { joshi: ['Joshi', 'जोशी', 'ஜோஷி'], sharma: ['Sharma', 'शर्मा', 'ஷர்மா'] };
const WORDS = {
  hi: { work: 'खाना बनाया, डेढ़ घंटा', leave: 'आज छुट्टी है, पैसे नहीं कटेंगे', advance: 'एक हज़ार रुपये एडवांस लिया', dishes: 'बर्तन धोए, एक घंटा', yes: 'हाँ, सही है', no: 'नहीं', reason: 'एक घंटा काम हुआ था, दो नहीं' },
  ta: { work: 'சமையல் செய்தேன், ஒன்றரை மணி நேரம்', leave: 'இன்று சம்பளத்துடன் விடுப்பு', advance: 'ஆயிரம் ரூபாய் முன்பணம் வாங்கினேன்', dishes: 'பாத்திரம் கழுவினேன், ஒரு மணி நேரம்', yes: 'ஆமா, சரி', no: 'இல்லை', reason: 'ஒரு மணி நேரம்தான் வேலை நடந்தது, இரண்டு இல்லை' },
  en: { work: 'I cooked for one and a half hours', leave: 'I took paid leave today', advance: 'I took an advance of one thousand rupees', dishes: 'I did the dishes for one hour', yes: 'Yes, that is correct', no: 'No', reason: 'It was one hour of work, not two' },
};
// So judges can try private support. This phone "number" cannot be called.
const SENTENCES = {
  hi: 'कल स्टील के डिब्बे साफ़ करूँगी', ta: 'நாளைக்கு ஸ்டீல் டப்பா கழுவுவேன்', en: 'I will clean the steel boxes tomorrow',
};
const PRACTICE_PHONE = 'practice-demo-only';

// 26 agreed days in last month: 24 worked and 2 of paid leave.
function monthDays(month) {
  const all = [];
  for (let date = `${month}-01`; date.startsWith(month); date = addDays(date, 1)) all.push(date);
  const isSunday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
  return [...all.filter((d) => !isSunday(d)), ...all.filter(isSunday)].slice(0, 26).sort();
}

function buildEvents({ homes, lang, today }) {
  const words = WORDS[lang];
  const lastMonth = monthOf(addDays(`${monthOf(today)}-01`, -1));
  const events = [];
  let clock = Date.parse(`${lastMonth}-01T02:00:00Z`);
  // Times always move forward, and are never in the future.
  const add = (type, data, date = null) => {
    const wanted = date ? Date.parse(`${date}T12:00:00Z`) : clock;
    clock = Math.min(Math.max(wanted, clock + 1000), Date.now());
    events.push({ type, at: new Date(clock).toISOString(), ...data });
  };
  const entry = (home, date, fields, workerWords, reply) => {
    const entryId = crypto.randomUUID();
    add('entry_created', { entryId, home, date, task: null, hours: null, amount: null, paid: null, ...fields, workerWords }, date);
    add('entry_shared', { entryId });
    if (reply === 'yes') add('employer_confirmed', { entryId, replyWords: words.yes, typed: false });
    if (reply === 'no') add('employer_disputed', { entryId, replyWords: words.no, reason: words.reason, typed: false });
  };

  for (const [key, monthlyPay] of [['joshi', 7500], ['sharma', 6000]]) {
    const termsId = crypto.randomUUID();
    const home = homes[key];
    add('home_added', { home });
    add('employer_joined', { home });
    add('terms_proposed', { termsId, home, by: 'worker', monthlyPay, scheduledDays: 26, paidLeaveDays: 2, fromMonth: lastMonth });
    add('terms_accepted', { termsId, by: 'employer', words: words.yes, typed: false });
  }
  monthDays(lastMonth).forEach((date, i) => {
    if (i === 10 || i === 21) entry(homes.joshi, date, { entryType: 'leave', paid: true }, words.leave, 'yes');
    else entry(homes.joshi, date, { entryType: 'work', task: 'cooking', hours: 1.5 }, words.work, 'yes');
    if (i === 8) entry(homes.joshi, date, { entryType: 'advance', amount: 1000 }, words.advance, 'yes');
  });
  const yesterday = addDays(today, -1);
  const earlier = monthOf(yesterday) === monthOf(today) ? yesterday : today;
  entry(homes.sharma, earlier, { entryType: 'work', task: 'cooking', hours: 2 }, words.work, 'no');
  entry(homes.sharma, today, { entryType: 'work', task: 'dishes', hours: 1 }, words.dishes, null);
  return { events, lastMonth };
}

function createDemo({ accounts, ledgerFor, support, removePerson, today, getViews }) {
  function remove(group) {
    accounts.demoPeople(group).forEach(removePerson);
  }

  function load(user, lang) {
    if (user?.demo) remove(accounts.demoGroup(user.id));
    accounts.oldDemoGroups(DAY).forEach(remove);
    const group = crypto.randomUUID();
    const names = NAMES[lang];
    const worker = accounts.addDemoPerson({ group, part: 'worker', role: 'worker', name: names.worker, lang });
    const homes = {};
    for (const part of ['joshi', 'sharma']) {
      const employer = accounts.addDemoPerson({ group, part, role: 'employer', name: names[part], lang });
      homes[part] = accounts.addDemoHome({ worker, employer, name: names[part], names: [names[part], ...HOME_NAMES[part]] }).id;
    }
    const { events, lastMonth } = buildEvents({ homes, lang, today: today() });
    ledgerFor(worker.id).writeDemo(events);
    support.setProfile(worker.id, { sentence: SENTENCES[lang], phone: PRACTICE_PHONE, time: '16:30' });
    return { worker, home: homes.joshi, month: lastMonth };
  }

  function workerOf(user) {
    if (!user?.demo) throw new StoreError('Load the demo data first', 403);
    return accounts.demoPeople(accounts.demoGroup(user.id)).find((person) => person.role === 'worker');
  }

  // Signs the visitor in as someone else in their own demo, and nobody else.
  function switchTo(user, part) {
    workerOf(user);
    const person = accounts.demoPeople(accounts.demoGroup(user.id)).find((p) => accounts.demoPart(p.id) === part);
    if (!person) throw new StoreError('That person is not in this demo', 404);
    return person;
  }

  // Changes one amount on a copy in memory. The saved record is never written.
  function tamper(user) {
    const ledger = ledgerFor(workerOf(user).id);
    const copy = structuredClone(ledger.events());
    const before = verifyChain(copy);
    const target = copy.find((event) => event.amount);
    const from = target.amount;
    target.amount = from * 10;
    const after = verifyChain(copy);
    return {
      seq: target.seq, from, to: target.amount, before: before.ok, after: after.ok, brokenAt: after.brokenSeq, real: ledger.verify(),
    };
  }

  // Builds everything the employers, the history and certificates show, and
  // searches it all for this demo worker's private support data.
  function privacy(user) {
    const worker = workerOf(user);
    const profile = support.profile(worker.id);
    const views = getViews(worker, accounts.demoPeople(accounts.demoGroup(user.id)).filter((p) => p.role === 'employer'));
    const text = JSON.stringify(views);
    const found = [normalise(profile?.sentence || SENTENCES.en), normalise(SENTENCES[worker.lang])].some((s) => normalise(text).includes(s))
      || text.includes(profile?.phone || PRACTICE_PHONE)
      || /"(callbackAt|requestedAt|sentence)"/.test(text);
    return { ok: !found, checked: Object.entries(views).map(([name, list]) => ({ name, pages: list.length })) };
  }

  return {
    load,
    switchTo,
    tamper,
    privacy,
    workerOf,
    leave: (user) => { if (user?.demo) remove(accounts.demoGroup(user.id)); },
    info: (user) => (user.demo ? { part: accounts.demoPart(user.id), sentence: SENTENCES[workerOf(user).lang] } : null),
  };
}

module.exports = { createDemo };
