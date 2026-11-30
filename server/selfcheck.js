'use strict';
// The system check. It runs the same code as the live app, with two test
// people, inside a temporary folder that is deleted afterwards. It never
// opens real accounts or records, and never contacts an outside service.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServices } = require('./services');
const { SAFETY_LINES } = require('./safety');

const PIN = '204816';
const SENTENCE = 'I will clean the steel boxes tomorrow';
const WORK = 'I cooked for one and a half hours today';
const QUESTION = SAFETY_LINES.en.question;

async function runSystemCheck() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saakshi-check-'));
  const results = [];
  const started = Date.now();
  try {
    const app = createServices({ dataDir, env: {}, fetchFn: async () => { throw new Error('offline'); } });
    const person = (role, name, phone) => app.accounts.signUp({ role, name, phone, pin: PIN, lang: 'en' });
    const worker = await person('worker', 'Test worker', '9000000001');
    const employer = await person('employer', 'Test employer', '9000000002');
    const stranger = await person('employer', 'Other employer', '9000000003');
    const home = app.addHome(worker, { name: 'Test home' });
    const month = app.today().slice(0, 7);
    const view = (user) => app.record(user, home.id, month, 'en');
    const entry = (id) => app.ledgerFor(worker.id).get(id);

    // Plays a worker's call, and gives back every line Saakshi spoke.
    async function call(...answers) {
      let result = app.workerCalls.start(worker.id, { lang: 'en' });
      const spoken = result.lines.map((l) => l.text);
      for (const answer of answers) {
        if (result.done) break;
        result = await app.workerCalls.turn(worker.id, result.sessionId, answer);
        spoken.push(...result.lines.map((l) => l.text));
      }
      return { spoken, id: result.savedIds[0] };
    }
    async function answer(entryId, options, ...answers) {
      let result = app.employerCalls.start(employer.id, { lang: 'en', entryId, ...options });
      for (const text of answers) result = await app.employerCalls.turn(employer.id, result.sessionId, text);
      return result.outcome;
    }
    async function check(title, detail, fn) {
      const from = Date.now();
      let ok = false;
      try {
        ok = await fn() === true;
      } catch { /* a crash is a failed check */ }
      results.push({ title, detail, ok, ms: Date.now() - from });
    }
    const refused = (fn) => { try { fn(); return false; } catch { return true; } };

    await check('Missing details', 'Saakshi asks for the missing hours, and never fills them in.', async () => {
      const { spoken, id } = await call('I cooked today', 'two hours', 'yes');
      return spoken[1] === 'How many hours?' && entry(id).hours === 2;
    });
    await check('Background noise', 'Unclear sound saves nothing.', async () => {
      const before = app.ledgerFor(worker.id).events().length;
      await call('krr shhh tak', 'krr shhh tak', 'krr shhh tak');
      return app.ledgerFor(worker.id).events().length === before;
    });

    app.acceptInvite(employer, app.accounts.createInvite(worker, home.id));

    await check('Private by default', 'An entry stays hidden from the employer unless the worker says yes to sharing.', async () => {
      const { id } = await call(WORK, 'yes', 'no');
      return entry(id).status === 'private' && view(employer).entries.length === 0 && view(employer).pay.counts.private === 0
        && app.inbox(employer, 'en').length === 0;
    });
    const shared = (await call('I did the cleaning for one hour today', 'yes', 'yes')).id;
    await check('Silence is not a yes', 'A shared entry with no reply is not counted as work or pay.', () => (
      entry(shared).status === 'recorded' && view(worker).pay.workDays === 0));
    await check('Voice confirmation', 'A clear yes confirms the entry. "Yes, but" does not.', async () => {
      const first = await answer(shared, {}, 'yes but only one hour', 'hmm');
      return first === null && entry(shared).status === 'recorded' && await answer(shared, {}, 'yes') === 'confirmed';
    });
    await check('Later dispute', 'An employer can dispute a confirmed entry. Both accounts are kept, and so is the first yes.', async () => {
      const outcome = await answer(shared, { dispute: true }, 'It was another day');
      const item = entry(shared);
      return outcome === 'disputed' && item.reply.reason === 'It was another day' && item.history[0].status === 'confirmed';
    });
    await check('Agreed pay', 'No pay is worked out until both people agree to the terms.', async () => {
      const before = view(worker).pay.balance === null;
      app.proposeTerms(worker, home.id, { monthlyPay: 7800, scheduledDays: 26, paidLeaveDays: 2 });
      const { termsId } = app.termsPrompt(employer, home.id, 'en');
      const ownAnswerRefused = refused(() => app.answerTerms(worker, home.id, termsId, { words: 'yes', lang: 'en' }));
      app.answerTerms(employer, home.id, termsId, { words: 'yes', lang: 'en' });
      const { id } = await call('I did the laundry for two hours today', 'yes', 'yes');
      await answer(id, {}, 'yes');
      return before && ownAnswerRefused && view(worker).pay.balance === 300 && view(employer).pay.balance === 300;
    });
    await check('Separate accounts', 'Another employer cannot open this home or answer for it.', () => (
      refused(() => view(stranger)) && refused(() => app.employerCalls.start(stranger.id, { lang: 'en', entryId: shared }))));

    await app.setSupport(worker, { pin: PIN, sentence: SENTENCE, again: SENTENCE, phone: worker.phone, time: '16:30' });
    const requests = () => app.support.requests().length;
    await check('Support signal: yes', 'The chosen sentence, then yes, makes one request. The work entry is still saved.', async () => {
      const { spoken, id } = await call(`${WORK}. ${SENTENCE}`, 'yes', 'yes', 'no');
      return requests() === 1 && spoken.includes(QUESTION) && entry(id).workerWords === '';
    });
    await check('Support signal: no or unclear', 'No request is made, and the agreed closing line is not spoken.', async () => {
      const no = await call(`${WORK}. ${SENTENCE}`, 'no', 'yes', 'no');
      const unclear = await call(`${WORK}. ${SENTENCE}`, 'hmm', 'yes', 'no');
      return requests() === 1 && ![...no.spoken, ...unclear.spoken].includes(SAFETY_LINES.en.closing);
    });
    await check('Similar sentence', 'An ordinary sentence that sounds close does not start the signal.', async () => {
      const { spoken } = await call(`${WORK}. I cleaned the steel boxes today`, 'yes', 'no');
      return requests() === 1 && !spoken.includes(QUESTION);
    });
    await check('Support privacy', 'Nothing from support is in the record, either person’s screens, or any unencrypted file.', () => {
      const seen = JSON.stringify([view(worker), view(employer), app.inbox(employer, 'en'), app.homesView(worker), app.homesView(employer)]);
      const files = fs.readdirSync(dataDir, { recursive: true }).map((name) => path.join(dataDir, String(name)))
        .filter((name) => fs.statSync(name).isFile()).map((name) => fs.readFileSync(name, 'utf8')).join('\n');
      return !/steel|callbackAt|requestedAt/i.test(seen) && !/steel|callbackAt|requestedAt/i.test(files);
    });

    await check('Signed certificate', 'A certificate is valid until the worker cancels it.', () => {
      const { id } = app.createCertificate(worker, { homeId: home.id, month, words: 'yes', lang: 'en' });
      const valid = app.verifyCertificate(id).valid;
      app.certificates.cancel(worker.id, id);
      return valid && refused(() => app.verifyCertificate(id));
    });
    await check('Changed record', 'One old number is changed in the saved file. The check finds the exact record, and the certificate fails.', () => {
      const { id } = app.createCertificate(worker, { homeId: home.id, month, words: 'yes', lang: 'en' });
      const file = path.join(dataDir, 'records', `${worker.id}.json`);
      const events = JSON.parse(fs.readFileSync(file, 'utf8'));
      const target = events.find((e) => e.hours);
      target.hours += 1;
      fs.writeFileSync(file, JSON.stringify(events));
      const result = app.ledgerFor(worker.id).verify();
      return !result.ok && result.brokenSeq === target.seq && !app.verifyCertificate(id).valid;
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return { results, passed: results.filter((r) => r.ok).length, total: results.length, ms: Date.now() - started };
}

module.exports = { runSystemCheck };
