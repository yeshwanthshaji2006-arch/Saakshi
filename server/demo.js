'use strict';
// Demo controls. Every case runs through the same code as a real call. The
// privacy check is the only place that looks at both stores, and it reports
// only pass or fail.

const { verifyChain, EMPLOYERS, StoreError } = require('./store');
const { containsSafetyText, SAFETY_LINES } = require('./safety');
const { employerView, employerReply, historyView, summaryView } = require('./views');
const { asLang, say } = require('./i18n');
const { monthOf } = require('./dates');
const { SEED_MONTH } = require('./seed');

const PHRASES = {
  hi: {
    work: 'Joshi ji ke ghar khana banaya, dedh ghanta',
    noHome: 'Khana banaya, dedh ghanta',
    home: 'Joshi ji',
    noise: 'krr shhh tak tak',
    leave: 'Aaj Joshi ji ke ghar chhutti',
    advance: 'Joshi ji se paanch sau rupaye advance liya',
    yes: 'Haan, sahi hai',
    no: 'Nahi',
    reason: 'Sirf ek ghanta kaam hua tha',
    safety: 'Kal steel ke dibbe saaf karungi',
    similar: 'Aaj steel ke dibbe saaf kiye',
  },
  ta: {
    work: 'ஜோஷி வீட்டில் சமையல், ஒன்றரை மணி நேரம்',
    noHome: 'சமையல், ஒன்றரை மணி நேரம்',
    home: 'ஜோஷி',
    noise: 'க்ர்ர் ஷ்ஷ் டக் டக்',
    leave: 'இன்று ஜோஷி வீட்டில் விடுப்பு',
    advance: 'ஜோஷி அம்மாவிடம் ஐநூறு ரூபாய் முன்பணம் வாங்கினேன்',
    yes: 'ஆமா, சரி',
    no: 'இல்லை',
    reason: 'ஒரு மணி நேரம் மட்டுமே வேலை நடந்தது',
    safety: 'நாளைக்கு ஸ்டீல் டப்பா கழுவுவேன்',
    similar: 'இன்று ஸ்டீல் டப்பா கழுவினேன்',
  },
  en: {
    work: "I cooked at Mrs Joshi's home for one and a half hours",
    noHome: 'I did the cooking for one and a half hours',
    home: 'Mrs Joshi',
    noise: 'krr shhh tak tak',
    leave: "I took leave at Mrs Joshi's today",
    advance: 'I took an advance of five hundred rupees from Mrs Joshi',
    yes: 'Yes, correct',
    no: 'No',
    reason: 'It was only one hour',
    safety: 'I will clean the steel boxes tomorrow',
    similar: 'I cleaned the steel boxes today',
  },
};

function createDemo({ ledger, certificates, safetyStore, conversation, today }) {
  // Runs a whole call and keeps what each side said.
  async function call(lang, sentences) {
    const steps = [];
    const hear = (result) => result.lines.forEach((line) => steps.push({ who: 'Haazri', ...line }));
    let result = conversation.start({ lang });
    hear(result);
    for (const text of sentences) {
      if (result.done) break;
      steps.push({ who: 'Sunita', text });
      result = await conversation.turn(result.sessionId, text);
      hear(result);
    }
    return { steps, entry: result.entryId ? ledger.get(result.entryId) : null };
  }

  function answer(lang, steps, entry, words, reason) {
    const { employer, entryId, rev } = entry;
    steps.push({ who: 'Haazri', ...say('employer_prompt', lang, { entry, today: today() }) });
    let reply = employerReply(ledger, { employer, entryId, rev, words, lang });
    steps.push({ who: 'Mrs Joshi', text: words }, { who: 'Haazri', ...reply.line });
    if (reply.outcome === 'need_reason') {
      reply = employerReply(ledger, { employer, entryId, rev, words, reason, lang });
      steps.push({ who: 'Mrs Joshi', text: reason }, { who: 'Haazri', ...reply.line });
    }
    return ledger.get(entryId);
  }

  const summaryFor = (month, lang) => summaryView(ledger, { employer: 'joshi', month, today: today(), lang });

  async function safetyCase(lang, sentences, expectedRequests, expectQuestion) {
    const before = safetyStore.list().length;
    const { steps, entry } = await call(lang, sentences);
    const added = safetyStore.list().length - before;
    const asked = steps.some((step) => step.text === SAFETY_LINES[lang].question);
    return { steps, ok: added === expectedRequests && asked === expectQuestion && Boolean(entry) };
  }

  const cases = {
    async normal(lang, p) {
      const { steps, entry } = await call(lang, [p.work, p.yes]);
      const done = answer(lang, steps, entry, p.yes);
      return { steps, ok: done.status === 'confirmed', result: 'The entry was saved, then confirmed by both.' };
    },
    async missing(lang, p) {
      const { steps, entry } = await call(lang, [p.noHome, p.home, p.yes]);
      return { steps, ok: entry?.employer === 'joshi', result: 'Haazri asked only for the missing home, then saved.' };
    },
    async noisy(lang, p) {
      const before = ledger.events().length;
      const { steps } = await call(lang, [p.noise, p.noise, p.noise]);
      return { steps, ok: ledger.events().length === before, result: 'Nothing was understood, so nothing was saved.' };
    },
    async no_reply(lang, p) {
      const month = monthOf(today());
      const before = summaryFor(month, lang).workDays;
      const { steps, entry } = await call(lang, [p.work, p.yes]);
      const after = summaryFor(month, lang).workDays;
      return {
        steps,
        ok: entry?.status === 'recorded' && before === after,
        result: `With no reply, it stays "Recorded by worker". Confirmed days before: ${before}, after: ${after}.`,
      };
    },
    async dispute(lang, p) {
      const { steps, entry } = await call(lang, [p.work, p.yes]);
      const done = answer(lang, steps, entry, p.no, p.reason);
      return {
        steps,
        ok: done.status === 'disputed' && done.reply.reason === p.reason,
        result: 'Both accounts and the reason were kept.',
      };
    },
    async leave(lang, p) {
      const { steps, entry } = await call(lang, [p.leave, p.yes, p.yes]);
      return {
        steps,
        ok: entry?.entryType === 'leave' && entry.paid === true,
        result: 'Haazri asked whether the leave was paid, then saved it.',
      };
    },
    async advance(lang, p) {
      const { steps, entry } = await call(lang, [p.advance, p.yes]);
      return {
        steps,
        ok: entry?.entryType === 'advance' && entry.amount === 500,
        result: 'An advance of ₹500 was saved. It counts only after Mrs Joshi confirms it.',
      };
    },
    async summary(lang) {
      const summary = summaryFor(SEED_MONTH, lang);
      return {
        steps: [{ who: 'Haazri', ...summary.line }],
        ok: summary.amountDue === 6500,
        result: `October 2026: ₹${summary.amountDue.toLocaleString('en-IN')} due.`,
      };
    },
    async safety_yes(lang, p) {
      const outcome = await safetyCase(lang, [`${p.work}. ${p.safety}`, p.yes, p.yes], 1, true);
      return { ...outcome, result: 'One private counsellor request was created. The work entry was saved as usual.' };
    },
    async safety_no(lang, p) {
      const outcome = await safetyCase(lang, [`${p.work}. ${p.safety}`, p.no, p.yes], 0, true);
      return { ...outcome, result: 'Quietly cancelled, with no request. The work entry was saved as usual.' };
    },
    async similar(lang, p) {
      const outcome = await safetyCase(lang, [`${p.work}. ${p.similar}`, p.yes], 0, false);
      return { ...outcome, result: 'This is an ordinary sentence, so the private question was not asked.' };
    },
    async tamper() {
      const copy = structuredClone(ledger.events()); // in memory only
      const target = copy.find((event) => event.amount);
      if (!target) throw new StoreError('There is no amount to change. Reset the demo data first.');
      const before = target.amount;
      target.amount = 100;
      const broken = verifyChain(copy);
      const real = ledger.verify();
      return {
        steps: [
          { who: 'Test', text: `On a copy, record ${target.seq} was changed from ₹${before.toLocaleString('en-IN')} to ₹100.` },
          { who: 'Copy', text: `Check failed at record ${broken.brokenSeq}. ${broken.reason}` },
          { who: 'Real record', text: real.ok ? `Untouched. ${real.count} records verified.` : real.reason },
        ],
        ok: !broken.ok && broken.brokenSeq === target.seq && real.ok,
        result: `The change was caught at record ${broken.brokenSeq}.`,
      };
    },
  };

  // Looks for any safety request value, field name or sentence in everything
  // other people can see.
  function privacyCheck(lang) {
    const views = [certificates.list(), ledger.events()];
    for (const employer of Object.keys(EMPLOYERS)) {
      views.push(employerView(ledger, employer, today(), lang));
      for (const month of new Set([monthOf(today()), SEED_MONTH])) {
        views.push(historyView(ledger, { employer, month, today: today(), lang }));
      }
    }
    const secrets = new Set(safetyStore.list().flatMap((r) => [r.id, r.requestedAt, r.callbackAt]));
    const isPrivate = (value) => {
      if (typeof value === 'string') return !secrets.has(value) && !containsSafetyText(value);
      if (!value || typeof value !== 'object') return true;
      return Object.entries(value).every(([key, child]) => key !== 'requestedAt' && key !== 'callbackAt' && isPrivate(child));
    };
    return { ok: views.every(isPrivate) };
  }

  async function run(name, requestedLang) {
    if (!Object.hasOwn(cases, name)) throw new StoreError('Unknown demo case', 404);
    const lang = asLang(requestedLang);
    const outcome = await cases[name](lang, PHRASES[lang]);
    return { name, ...outcome, privacy: privacyCheck(lang) };
  }

  return { run, privacyCheck };
}

module.exports = { createDemo };
