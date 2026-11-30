'use strict';
// Joins the parts of Saakshi together. The web server uses this with the real
// data folder. The system check uses it with a temporary one.

const path = require('node:path');
const { createLedger, createMap, useDatabase, DB_ROOT, StoreError } = require('./store');
const { createVault, createSupportStore } = require('./vault');
const { createAccounts, cleanPhone } = require('./accounts');
const { createCertificates } = require('./certificates');
const { createLive } = require('./live');
const { createWorkerCalls, createEmployerCalls } = require('./conversation');
const { createProviders } = require('./providers');
const { createPhone } = require('./phone');
const { createDemo } = require('./demo');
const { sentenceProblem } = require('./safety');
const { classifyReply } = require('./parser');
const { say, asLang } = require('./i18n');
const { todayIST, addDays, monthOf } = require('./dates');
const views = require('./views');

const SENTENCE_PROBLEMS = {
  length: 'Use a sentence of 4 to 14 words',
  different: 'The two sentences did not match. Please say the same sentence both times.',
  common: 'This is too close to something you have said about work. Choose a different sentence.',
};

// keysDir is a private folder for the keys, for when only the data is in a database.
function createServices({ dataDir, keysDir = null, database = null, env = process.env, today = () => todayIST(), fetchFn = fetch }) {
  if (database) {
    useDatabase(database);
    dataDir = DB_ROOT;
  }
  const vault = createVault(keysDir || path.join(dataDir, 'keys'), env);
  const accounts = createAccounts(path.join(dataDir, 'accounts.json'));
  const support = createSupportStore(path.join(dataDir, 'support.json'), vault);
  const certificates = createCertificates(path.join(dataDir, 'certificates.json'), vault);
  const live = createLive({ database });
  // Everything that reads or saves data runs inside this.
  const inState = database ? database.run : async (action) => action();
  // Slow work, such as dialling, that must wait until an action is saved.
  let jobs = [];
  const later = (job) => { jobs.push(job); };
  const takeJobs = () => {
    const list = jobs;
    jobs = [];
    return list;
  };
  const providers = createProviders(env, fetchFn);
  const demoOn = String(env.DEMO_MODE || 'true').toLowerCase() !== 'false';
  const supportOn = String(env.SUPPORT_SIGNAL || 'practice').toLowerCase() !== 'off';

  // Worker IDs are made by the server, so they are safe to use as file names.
  const ledgerFor = (workerId) => createLedger(path.join(dataDir, 'records', `${workerId}.json`), { today });
  const nameOf = (userId) => accounts.getUser(userId)?.name || null;
  const peopleIn = (home) => ({ workerName: nameOf(home.workerId), employerName: nameOf(home.employerId) });
  const employerLabel = (home) => nameOf(home.employerId) || home.name;

  function tellBoth(home, message = { type: 'changed' }) {
    live.send(home.workerId, message);
    if (home.employerId) live.send(home.employerId, message);
  }

  // ---- Live links between the two people ----

  function onShared(worker, entry) {
    const home = accounts.getHome(worker, entry.home);
    live.send(worker.id, { type: 'changed' });
    if (!home.employerId) return;
    live.send(home.employerId, { type: 'ring', entryId: entry.entryId });
    phone.askEmployer(worker, accounts.getUser(home.employerId), entry.entryId);
  }

  function onReply(home, entry) {
    live.send(home.employerId, { type: 'changed' });
    const worker = accounts.getUser(home.workerId);
    live.send(worker.id, {
      type: 'reply',
      status: entry.status,
      line: say(entry.status === 'confirmed' ? 'worker_confirmed' : 'worker_disputed', worker.lang, { name: home.name }),
    });
  }

  // Work calls must still run if the support file cannot be opened. But her
  // sentence can no longer be found and removed, so her words stay private.
  function readSentence(userId) {
    if (!supportOn) return { sentence: null };
    try {
      return { sentence: support.profile(userId)?.sentence || null };
    } catch {
      return { sentence: null, hideWords: true };
    }
  }

  function requestSupport(worker) {
    const profile = support.profile(worker.id);
    // The callback time was chosen in private. It is always the next day.
    const callbackAt = new Date(`${addDays(todayIST(), 1)}T${profile.time}:00+05:30`).toISOString();
    support.addRequest(worker.id, { phone: profile.phone, callbackAt });
    live.send('desk', { type: 'changed' });
  }

  const workerCalls = createWorkerCalls({
    savedCalls: createMap(path.join(dataDir, 'worker-calls.json'), vault),
    understand: providers.understand,
    today,
    getContext(userId) {
      const user = accounts.getUser(userId);
      if (!user) throw new StoreError('Please sign in again', 401);
      return {
        user,
        homes: accounts.homesFor(user),
        ledger: ledgerFor(userId),
        ...readSentence(userId),
        requestSupport: () => requestSupport(user),
        onShared: (entry) => onShared(user, entry),
      };
    },
  });

  // Finds a shared entry, but only for the employer linked to its home.
  function getEmployerEntry(userId, entryId) {
    const user = accounts.getUser(userId);
    for (const home of user?.role === 'employer' ? accounts.homesFor(user) : []) {
      const ledger = ledgerFor(home.workerId);
      const entry = ledger.entries().find((e) => e.entryId === entryId && e.home === home.id && e.status !== 'private');
      if (entry) return { entry, ledger, workerName: nameOf(home.workerId), onReply: (updated) => onReply(home, updated) };
    }
    throw new StoreError('Entry not found', 404);
  }

  const employerCalls = createEmployerCalls({
    savedCalls: createMap(path.join(dataDir, 'employer-calls.json'), vault), getEntry: getEmployerEntry, today,
  });

  const phone = createPhone({
    providers, accounts, vault, live, inState, later,
    savedAs: (name) => path.join(dataDir, name),
    getCalls: () => ({ workerCalls, employerCalls }),
    // The oldest entry is asked about first.
    waitingFor: (userId) => inbox(accounts.getUser(userId), 'en')
      .sort((a, b) => a.date.localeCompare(b.date)).map((entry) => entry.entryId),
    inboundMode: String(env.INBOUND_MODE || '').trim().toLowerCase() === 'callback' ? 'callback' : 'answer',
    lastEntryAt(worker) {
      if (!accounts.homesFor(worker).length) return null;
      return ledgerFor(worker.id).events().at(-1)?.at || null;
    },
    safeTime(worker) {
      try {
        return (supportOn && support.profile(worker.id)?.time) || null;
      } catch {
        return null; // the support file cannot be opened, so use the usual time
      }
    },
  });

  // Lets a worker phone their employer about one entry that is still waiting.
  function phoneEmployer(user, entryId) {
    const entry = ledgerFor(user.id).get(entryId);
    const home = accounts.getHome(user, entry.home);
    const employer = home.employerId && accounts.getUser(home.employerId);
    if (entry.status !== 'recorded') throw new StoreError('This entry is not waiting for a reply', 409);
    if (!phone.canRing(employer)) throw new StoreError('This employer does not accept phone calls', 403);
    return phone.prepare(employer, { kind: 'employer', entryId });
  }

  // ---- Homes, terms and records ----

  function homesView(user) {
    return accounts.homesFor(user).map((home) => ({
      ...views.homeView({
        home, role: user.role, people: peopleIn(home), ledger: ledgerFor(home.workerId), month: monthOf(today()),
      }),
      ...(user.role === 'worker' && { canPhone: Boolean(home.employerId) && phone.canRing(accounts.getUser(home.employerId)) }),
    }));
  }

  function addHome(user, input) {
    const home = accounts.addHome(user, input);
    ledgerFor(user.id).note('home_added', home.id);
    return home;
  }

  function acceptInvite(user, code) {
    const home = accounts.acceptInvite(user, code);
    ledgerFor(home.workerId).note('employer_joined', home.id);
    tellBoth(home);
    return home;
  }

  function unlink(user, homeId) {
    const home = accounts.unlink(user, homeId);
    ledgerFor(home.workerId).note('employer_left', home.id);
    tellBoth(home);
  }

  // The first terms start this month. Later changes start next month, so a
  // month that has begun is never repriced.
  function proposeTerms(user, homeId, input) {
    const home = accounts.getHome(user, homeId);
    if (user.role === 'worker' && !home.employerId) throw new StoreError('Invite the employer before agreeing terms', 409);
    const ledger = ledgerFor(home.workerId);
    const thisMonth = monthOf(today());
    const hasTerms = ledger.terms().some((item) => item.home === home.id && item.status === 'agreed');
    const fromMonth = hasTerms ? monthOf(addDays(`${thisMonth}-01`, 32)) : thisMonth;
    ledger.proposeTerms(home.id, user.role, { ...input, fromMonth });
    tellBoth(home, { type: 'terms', by: user.role });
  }

  function termsPrompt(user, homeId, lang) {
    const home = accounts.getHome(user, homeId);
    const { proposed } = views.homeView({
      home, role: user.role, people: peopleIn(home), ledger: ledgerFor(home.workerId), month: monthOf(today()),
    }).terms;
    if (!proposed?.canAnswer) throw new StoreError('There are no terms waiting for your answer', 404);
    const from = proposed.by === 'worker' ? nameOf(home.workerId) : employerLabel(home);
    return { termsId: proposed.termsId, line: say('terms_prompt', lang, { terms: proposed, from }) };
  }

  function answerTerms(user, homeId, termsId, { words, typed, lang }) {
    const home = accounts.getHome(user, homeId);
    const ledger = ledgerFor(home.workerId);
    if (ledger.getTerms(termsId).home !== home.id) throw new StoreError('Terms not found', 404);
    const answer = classifyReply(words);
    if (answer === 'unclear') return { outcome: 'unclear', line: say('employer_unclear', lang) };
    const accepted = answer === 'yes';
    ledger.answerTerms(termsId, user.role, accepted, words, typed);
    tellBoth(home);
    return { outcome: accepted ? 'agreed' : 'declined', line: say(accepted ? 'terms_yes' : 'terms_no', lang) };
  }

  function record(user, homeId, month, lang) {
    const home = accounts.getHome(user, homeId);
    return views.recordView({
      home, role: user.role, people: peopleIn(home), ledger: ledgerFor(home.workerId), month: month || monthOf(today()), today: today(), lang,
    });
  }

  const inbox = (user, lang) => views.inboxView({
    homes: accounts.homesFor(user), ledgerFor, nameOf, today: today(), lang,
  });

  function shareEntry(user, entryId) {
    const ledger = ledgerFor(user.id);
    const home = accounts.getHome(user, ledger.get(entryId).home);
    if (!home.employerId) throw new StoreError('Invite the employer first', 409);
    onShared(user, ledger.shareEntry(entryId));
  }

  // ---- Certificates ----

  function certificateDetails(user, homeId, month) {
    const home = accounts.getHome(user, homeId);
    return { workerId: user.id, worker: user.name, employer: employerLabel(home), homeId: home.id, month, isDemo: Boolean(user.demo) };
  }

  function previewCertificate(user, homeId, month, lang) {
    const preview = certificates.preview(ledgerFor(user.id), certificateDetails(user, homeId, month));
    return { preview, line: say('share_ask', lang, { preview }) };
  }

  function createCertificate(user, { homeId, month, words, lang }) {
    const answer = classifyReply(words);
    if (answer === 'unclear') return { outcome: 'unclear', line: say('not_heard', lang) };
    if (answer !== 'yes') return { outcome: 'not_shared', line: say('share_no', lang) };
    const id = certificates.create(ledgerFor(user.id), certificateDetails(user, homeId, month));
    return { outcome: 'created', id, line: say('share_yes', lang) };
  }

  function verifyCertificate(id) {
    const certificate = certificates.get(id);
    return { ...certificates.verify(ledgerFor(certificate.workerId), certificate), certificate: certificates.publicView(certificate) };
  }

  // ---- Private support. Every change needs the PIN, and nothing here ever
  // says whether the signal is on ----

  async function setSupport(user, { pin, sentence, again, phone, time }) {
    await accounts.confirmPin(user.id, pin);
    if (!supportOn) throw new StoreError('Private support is switched off', 403);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(time))) throw new StoreError('Choose a safe time');
    const number = cleanPhone(phone);
    const pastWords = ledgerFor(user.id).entries().map((e) => e.workerWords).filter(Boolean);
    const problem = sentenceProblem(sentence, again, pastWords);
    if (problem) throw new StoreError(SENTENCE_PROBLEMS[problem]);
    support.setProfile(user.id, { sentence: String(sentence).slice(0, 200), phone: number, time });
  }

  async function clearSupport(user, pin) {
    await accounts.confirmPin(user.id, pin);
    support.setProfile(user.id, null);
  }

  // ---- Leaving ----

  async function deleteAccount(user, pin) {
    await accounts.confirmPin(user.id, pin);
    removePerson(user);
  }

  function removePerson(user) {
    const homes = accounts.homesFor(user);
    // First, so a problem here stops the rest from being half deleted.
    if (user.role === 'worker') support.forget(user.id);
    if (user.role === 'employer') homes.forEach((home) => unlink(user, home.id));
    accounts.removeUser(user);
    workerCalls.removeUser(user.id);
    employerCalls.removeUser(user.id);
    if (user.role === 'worker') {
      ledgerFor(user.id).remove();
      certificates.removeFor(user.id);
      homes.filter((home) => home.employerId).forEach((home) => live.send(home.employerId, { type: 'changed' }));
    }
    live.close(user.id);
  }

  const demo = createDemo({
    accounts, ledgerFor, support, removePerson, today,
    getViews(worker, employers) {
      const months = (person) => homesView(person).flatMap((home) => record(person, home.id, null, person.lang).months
        .map((month) => record(person, home.id, month, person.lang)));
      const certificateViews = accounts.homesFor(worker).flatMap((home) => months(worker).map((page) => page.month)
        .filter((month, i, all) => all.indexOf(month) === i)
        .flatMap((month) => {
          try {
            return [previewCertificate(worker, home.id, month, worker.lang)];
          } catch {
            return []; // nothing to share for that month
          }
        }));
      return {
        employer: employers.flatMap((person) => [homesView(person), inbox(person, person.lang), ...months(person)]),
        history: [homesView(worker), ...months(worker)],
        certificate: [...certificateViews, ...certificates.listFor(worker.id)],
      };
    },
  });

  return {
    demo, demoOn,
    inState, takeJobs, phone, phoneEmployer, limits: createMap(path.join(dataDir, 'limits.json')), deskSessions: createMap(path.join(dataDir, 'desk.json')),
    vault, accounts, support, certificates, live, providers, workerCalls, employerCalls, ledgerFor, supportOn, today, asLang,
    homesView, addHome, acceptInvite, unlink, proposeTerms, termsPrompt, answerTerms, record, inbox, shareEntry,
    previewCertificate, createCertificate, verifyCertificate, setSupport, clearSupport, deleteAccount, nameOf,
  };
}

module.exports = { createServices };
