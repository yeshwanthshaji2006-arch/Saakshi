'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const { createServices } = require('./services');
const { StoreError, sha256 } = require('./store');
const { rejectCall } = require('./providers');
const { isSilent, SILENT_DAYS } = require('./phone');
const { createDatabase } = require('./db');
const { runSystemCheck } = require('./selfcheck');
const { parse } = require('./parser');
const { asLang, describe } = require('./i18n');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const COOKIE = 'haazri';
const DESK_COOKIE = 'haazri_desk';
const MONTH_SECONDS = 30 * 24 * 60 * 60;
const DESK_MS = 8 * 60 * 60 * 1000;
const CALLBACK_DELAY_MS = 2000;
const PHONE_CALLBACK_DELAY_MS = 3000;
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; "
    + "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
};

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Allows `max` requests per person in each time window.
function createLimiter(counts) {
  return (name, max, windowMs) => {
    const key = sha256(name).slice(0, 24); // so no internet addresses are saved
    const now = Date.now();
    if (counts.size > 2000) for (const [k, v] of counts) if (v.until < now) counts.delete(k);
    const item = counts.get(key);
    if (!item || item.until < now) counts.set(key, { count: 1, until: now + windowMs });
    else if (item.count >= max) throw new StoreError('Too many tries. Please wait and try again.', 429);
    else counts.set(key, { ...item, count: item.count + 1 });
  };
}

function readCookie(req, name) {
  const part = String(req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return part ? part.slice(name.length + 1) : '';
}

// Returned by a route to do slow or streaming work after its data is saved,
// so nobody else has to wait for it.
class After {
  constructor(action) {
    this.action = action;
  }
}
const after = (action) => new After(action);

// `background` keeps a hosted server awake until a short task finishes.
function createApp({ background = (task) => task, ...options }) {
  const saakshi = createServices(options);
  const { accounts, live, providers, workerCalls, employerCalls, certificates, support, vault, inState, deskSessions, phone: calls } = saakshi;
  const limit = createLimiter(saakshi.limits);
  const env = options.env || process.env;
  const isHosted = Boolean(options.database);
  const speechPerDay = Number(env.SPEECH_DAILY_LIMIT) || (isHosted ? 500 : Infinity);
  const MINUTE = 60 * 1000;

  const app = express();
  app.disable('x-powered-by');
  // Vercel sets the visitor's address itself, so visitors cannot fake it there.
  app.set('trust proxy', isHosted && env.VERCEL ? true : 'loopback, linklocal, uniquelocal');
  app.use((req, res, next) => {
    res.set(SECURITY_HEADERS);
    if (/^\/(api|twilio|tasks)\//.test(req.path)) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '20kb' }));

  // Runs the handler, saves its changes, then sends what it returned as JSON.
  // So nobody is told something was saved unless it really was.
  const route = (handler) => async (req, res, next) => {
    try {
      let jobs = [];
      let result = await inState(async () => {
        try {
          return await handler(req, res);
        } finally {
          jobs = saakshi.takeJobs();
        }
      });
      jobs.forEach((job) => background(job()));
      if (result instanceof After) result = await result.action();
      if (!res.headersSent) res.json(result ?? { ok: true });
    } catch (error) {
      next(error);
    }
  };
  const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});
  const baseUrl = (req) => providers.publicUrl || `${req.protocol}://${req.get('host')}`;

  // Wraps a route so it only runs for a signed-in person with the right role.
  const signedIn = (role, handler) => route((req, res) => {
    const user = accounts.userForToken(readCookie(req, COOKIE));
    if (!user) throw new StoreError('Please sign in', 401);
    if (role && user.role !== role) throw new StoreError('This page is for a different kind of account', 403);
    return handler(user, req, res);
  });

  function openSession(req, res, user) {
    res.cookie(COOKIE, accounts.startSession(user.id), {
      httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: MONTH_SECONDS * 1000, path: '/',
    });
    return { user };
  }

  app.get('/healthz', route(() => ({ ok: true })));
  app.get('/api/status', route((req) => ({
    providers: providers.status(),
    supportOn: saakshi.supportOn,
    demoOn: saakshi.demoOn,
    signedIn: Boolean(accounts.userForToken(readCookie(req, COOKIE))),
  })));

  // ---- Try it without an account. Uses the built-in rules and saves nothing ----

  app.post('/api/understand', route((req) => {
    limit(`understand:${req.ip}`, 60, MINUTE);
    const { text, lang } = bodyOf(req);
    const started = process.hrtime.bigint();
    const parsed = parse(String(text || '').slice(0, 400), { today: saakshi.today() });
    const missing = parsed.missing.filter((field) => field !== 'home');
    const summary = parsed.type && !missing.length
      ? describe({ ...parsed, entryType: parsed.type }, saakshi.today(), asLang(lang)) : null;
    const { type, task, hours, amount, paid, date } = parsed;
    return { type, task, hours, amount, paid, date, missing, summary, ms: Number(process.hrtime.bigint() - started) / 1e6 };
  }));

  let checking = null; // everyone waiting shares one run
  app.post('/api/system-check', route((req) => {
    limit(`check:${req.ip}`, 10, MINUTE);
    return after(() => {
      checking = checking || runSystemCheck().finally(() => { checking = null; });
      return checking;
    });
  }));

  // ---- Accounts ----

  app.post('/api/auth/signup', route(async (req, res) => {
    limit(`auth:${req.ip}`, 60, 15 * MINUTE);
    const { role, name, phone, pin, lang } = bodyOf(req);
    return openSession(req, res, await accounts.signUp({ role, name, phone, pin, lang: asLang(lang) }));
  }));

  app.post('/api/auth/signin', route(async (req, res) => {
    limit(`auth:${req.ip}`, 60, 15 * MINUTE);
    const { role, phone, pin } = bodyOf(req);
    return openSession(req, res, await accounts.signIn({ role, phone, pin }));
  }));

  app.post('/api/auth/signout', route((req, res) => {
    const token = readCookie(req, COOKIE);
    const user = accounts.userForToken(token);
    if (user) {
      accounts.endSession(token);
      live.close(user.id); // other signed-in screens reconnect by themselves
    }
    res.clearCookie(COOKIE, { path: '/' });
  }));

  app.get('/api/me', signedIn(null, (user) => ({
    user, homes: saakshi.homesView(user), month: saakshi.today().slice(0, 7), canPhone: providers.canCall(user.phone),
    demo: saakshi.demo.info(user),
  })));

  app.post('/api/me/settings', signedIn(null, (user, req) => {
    const { lang, phoneCalls } = bodyOf(req);
    const changes = {};
    if (lang !== undefined) changes.lang = asLang(lang);
    if (typeof phoneCalls === 'boolean') changes.phoneCalls = phoneCalls;
    return { user: accounts.updateUser(user.id, changes) };
  }));

  // Everything Saakshi holds about this person, except private support data.
  app.get('/api/me/export', signedIn(null, (user, req, res) => {
    res.attachment('saakshi-my-data.json');
    return {
      user,
      homes: saakshi.homesView(user),
      ...(user.role === 'worker' && { record: saakshi.ledgerFor(user.id).events(), certificates: certificates.listFor(user.id) }),
    };
  }));

  app.post('/api/me/delete', signedIn(null, async (user, req, res) => {
    await saakshi.deleteAccount(user, bodyOf(req).pin);
    res.clearCookie(COOKIE, { path: '/' });
  }));

  app.get('/api/events', signedIn(null, (user, req, res) => after(() => live.connect(user.id, req, res))));

  // ---- Homes, invites and agreed terms ----

  app.post('/api/homes', signedIn('worker', (user, req) => {
    const { name, spokenName } = bodyOf(req);
    return { id: saakshi.addHome(user, { name, spokenName }).id };
  }));

  app.post('/api/homes/:home/sharing', signedIn('worker', (user, req) => {
    accounts.setSharing(user, req.params.home, bodyOf(req).sharing);
  }));

  // The code goes after the #, so browsers never send it in a web address.
  app.post('/api/homes/:home/invite', signedIn('worker', async (user, req) => {
    const code = accounts.createInvite(user, req.params.home);
    const url = `${baseUrl(req)}/#join=${code}`;
    return { code, url, qr: await QRCode.toDataURL(url, { margin: 1, width: 360 }) };
  }));

  app.post('/api/homes/:home/unlink', signedIn(null, (user, req) => saakshi.unlink(user, req.params.home)));

  app.post('/api/invites/open', route((req) => {
    limit(`invite:${req.ip}`, 30, 15 * MINUTE);
    const home = accounts.findInvite(bodyOf(req).code);
    return { workerName: saakshi.nameOf(home.workerId) };
  }));

  app.post('/api/invites/accept', signedIn('employer', (user, req) => {
    limit(`invite:${req.ip}`, 30, 15 * MINUTE);
    return { id: saakshi.acceptInvite(user, bodyOf(req).code).id };
  }));

  app.post('/api/homes/:home/terms', signedIn(null, (user, req) => {
    const { monthlyPay, scheduledDays, paidLeaveDays } = bodyOf(req);
    saakshi.proposeTerms(user, req.params.home, { monthlyPay, scheduledDays, paidLeaveDays });
  }));

  app.get('/api/homes/:home/terms', signedIn(null, (user, req) => (
    saakshi.termsPrompt(user, req.params.home, asLang(req.query.lang)))));

  app.post('/api/homes/:home/terms/:terms', signedIn(null, (user, req) => {
    const { words, typed, lang } = bodyOf(req);
    return saakshi.answerTerms(user, req.params.home, req.params.terms, { words: String(words || ''), typed, lang: asLang(lang) });
  }));

  // ---- Records ----

  app.get('/api/homes/:home/record', signedIn(null, (user, req) => (
    saakshi.record(user, req.params.home, req.query.month, asLang(req.query.lang)))));

  app.get(['/api/records/verify', '/api/record/verify'], signedIn('worker', (user) => saakshi.ledgerFor(user.id).verify()));
  app.get('/api/inbox', signedIn('employer', (user, req) => saakshi.inbox(user, asLang(req.query.lang))));
  app.post('/api/entries/:entry/share', signedIn('worker', (user, req) => saakshi.shareEntry(user, req.params.entry)));

  app.post('/api/entries/:entry/phone', signedIn('worker', (user, req) => {
    const token = saakshi.phoneEmployer(user, req.params.entry);
    return after(async () => {
      await calls.dial(token);
      return { ok: true };
    });
  }));

  // ---- Calls ----

  // A missed call. Saakshi rings back, on a real phone when that is set up, or
  // on the same screen that asked.
  app.post('/api/call/missed', signedIn('worker', async (user, req) => {
    limit(`missed:${user.id}`, 20, MINUTE);
    if (bodyOf(req).phone === true) {
      const token = calls.prepare(user, { kind: bodyOf(req).check === true ? 'check' : 'worker' });
      return after(async () => {
        await calls.dial(token);
        return { mode: 'phone' };
      });
    }
    const device = String(bodyOf(req).device || '').slice(0, 40);
    return after(() => {
      background(wait(CALLBACK_DELAY_MS).then(() => live.send(user.id, { type: 'incoming', device })));
      return { mode: 'app' };
    });
  }));

  app.post('/api/call/start', signedIn('worker', (user, req) => {
    const { lang, entryId, check } = bodyOf(req);
    return workerCalls.start(user.id, { lang: asLang(lang), entryId, isCheckIn: check === true });
  }));

  app.post('/api/call/turn', signedIn('worker', (user, req) => {
    const { sessionId, text } = bodyOf(req);
    return workerCalls.turn(user.id, sessionId, text);
  }));

  app.post('/api/reply/start', signedIn('employer', (user, req) => {
    const { lang, entryId, dispute } = bodyOf(req);
    return employerCalls.start(user.id, { lang: asLang(lang), entryId, dispute: dispute === true });
  }));

  app.post('/api/reply/turn', signedIn('employer', (user, req) => {
    const { sessionId, text, typed } = bodyOf(req);
    return employerCalls.turn(user.id, sessionId, text, typed === true);
  }));

  // ---- Certificates ----

  app.get('/api/certificates', signedIn('worker', (user) => certificates.listFor(user.id)));

  app.post('/api/certificates/preview', signedIn('worker', (user, req) => {
    const { homeId, month, lang } = bodyOf(req);
    return saakshi.previewCertificate(user, homeId, month, asLang(lang));
  }));

  app.post('/api/certificates', signedIn('worker', (user, req) => {
    const { homeId, month, words, lang } = bodyOf(req);
    return saakshi.createCertificate(user, { homeId, month, words: String(words || ''), lang: asLang(lang) });
  }));

  app.post('/api/certificates/:id/cancel', signedIn('worker', (user, req) => certificates.cancel(user.id, req.params.id)));

  // These three are public. The long random ID is the key to a certificate.
  app.get('/api/certificates/:id', route((req) => certificates.publicView(certificates.get(req.params.id))));
  app.get('/api/certificates/:id/verify', route((req) => saakshi.verifyCertificate(req.params.id)));
  app.get('/api/certificates/:id/qr.svg', route(async (req, res) => {
    const { body } = certificates.get(req.params.id);
    const svg = await QRCode.toString(`${baseUrl(req)}/verify/${body.id}`, { type: 'svg', margin: 1 });
    return after(() => { res.type('image/svg+xml').send(svg); });
  }));

  // ---- Private support settings. Both replies are always the same ----

  app.post('/api/support', signedIn('worker', async (user, req) => {
    const { pin, sentence, again, phone, time } = bodyOf(req);
    await saakshi.setSupport(user, { pin, sentence, again, phone, time });
  }));
  app.post('/api/support/off', signedIn('worker', (user, req) => saakshi.clearSupport(user, bodyOf(req).pin)));

  // ---- Counsellor desk. It has its own sign-in, apart from all accounts ----

  const atDesk = (handler) => route((req, res) => {
    const until = deskSessions.get(sha256(readCookie(req, DESK_COOKIE)));
    if (!saakshi.supportOn || !until || until < Date.now()) throw new StoreError('Please enter the access code', 401);
    return handler(req, res);
  });

  app.post('/api/desk/signin', route((req, res) => {
    limit(`desk:${req.ip}`, 10, 15 * MINUTE);
    limit('desk:all', 100, 60 * MINUTE);
    if (!saakshi.supportOn) throw new StoreError('Private support is switched off', 403);
    if (!vault.isDeskCode(bodyOf(req).code)) throw new StoreError('The access code is not right', 401);
    for (const [key, until] of deskSessions) if (until < Date.now()) deskSessions.delete(key);
    const token = crypto.randomBytes(32).toString('base64url');
    deskSessions.set(sha256(token), Date.now() + DESK_MS);
    res.cookie(DESK_COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: DESK_MS, path: '/api/desk' });
  }));
  app.post('/api/desk/signout', route((req, res) => {
    deskSessions.delete(sha256(readCookie(req, DESK_COOKIE)));
    live.close('desk');
    res.clearCookie(DESK_COOKIE, { path: '/api/desk' });
  }));
  app.get('/api/desk/requests', atDesk(() => support.requests().reverse()));
  app.post('/api/desk/requests/:id', atDesk((req) => {
    support.setStatus(req.params.id, bodyOf(req).status);
    live.send('desk', { type: 'changed' });
  }));
  app.get('/api/desk/events', atDesk((req, res) => after(() => live.connect('desk', req, res))));

  // ---- Optional speech services. Only for people who are signed in ----

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
  const checkSignedIn = async (req, res, next) => {
    try {
      const user = await inState(() => accounts.userForToken(readCookie(req, COOKIE)));
      next(user ? undefined : new StoreError('Please sign in', 401));
    } catch (error) {
      next(error);
    }
  };
  // The daily limit protects the owner's credits. After it, people use browser speech.
  const limitSpeech = (user) => {
    if (!providers.has.sarvam) throw new StoreError('Sarvam AI key not set, using browser speech', 503);
    limit(`speech:${user.id}`, 60, MINUTE);
    if (speechPerDay !== Infinity) limit('speech:everyone', speechPerDay, 24 * 60 * MINUTE);
  };

  app.post('/api/stt', checkSignedIn, upload.single('audio'), signedIn(null, async (user, req) => {
    limitSpeech(user);
    if (!req.file || !/^(audio|video)\//.test(req.file.mimetype)) throw new StoreError('No audio was received');
    return after(async () => ({ text: await providers.speechToText(req.file, asLang(bodyOf(req).lang)) }));
  }));

  app.post('/api/tts', signedIn(null, async (user, req, res) => {
    limitSpeech(user);
    const text = String(bodyOf(req).text || '').trim();
    if (!text || text.length > 900) throw new StoreError('Text must be 1 to 900 characters');
    return after(async () => { res.type('audio/mpeg').send(await providers.textToSpeech(text, asLang(bodyOf(req).lang))); });
  }));

  // ---- Real phone calls, through Twilio ----

  const phone = express.Router();
  phone.use(express.urlencoded({ extended: false, limit: '20kb' }));
  phone.use((req, res, next) => {
    if (providers.isFromTwilio(req)) {
      next();
      return;
    }
    // Setting names only. This shows if a host changed the signed address.
    if (providers.has.twilio) console.warn(`Refused an unsigned phone request. Query fields: ${Object.keys(req.query).join(', ') || 'none'}`);
    res.status(403).send('Forbidden');
  });

  const sendXml = (res, xml) => after(() => { res.type('text/xml').send(xml); });
  const textOf = (value) => (typeof value === 'string' ? value : '');
  // Without a database, steps of a call could overlap. Handle them in order.
  let lastStep = Promise.resolve();
  const inOrder = (step) => {
    const result = lastStep.then(step);
    lastStep = result.catch(() => {});
    return result;
  };

  // Someone rang Saakshi's number. INBOUND_MODE decides whether to answer, or
  // to decline the call and ring back.
  phone.post('/voice/incoming', route((req, res) => inOrder(() => {
    const { xml, token } = calls.incoming(textOf(req.body.CallSid), textOf(req.body.From));
    return after(() => {
      if (token) background(wait(PHONE_CALLBACK_DELAY_MS).then(() => calls.dial(token)).catch(() => {}));
      res.type('text/xml').send(xml || rejectCall());
    });
  })));

  phone.post('/voice/start', route((req, res) => inOrder(() => (
    sendXml(res, calls.start(textOf(req.query.call), textOf(req.body.CallSid)))))));

  // The worker's and the employer's answers.
  for (const name of ['entry', 'reply']) {
    phone.post(`/voice/${name}`, route((req, res) => inOrder(async () => sendXml(res, await calls.answer(
      textOf(req.query.call), textOf(req.body.CallSid), textOf(req.query.step),
      { speech: textOf(req.body.SpeechResult), digits: textOf(req.body.Digits) },
    )))));
  }

  phone.post('/voice/status', route((req) => inOrder(() => {
    calls.status(textOf(req.query.call), textOf(req.body.CallSid), textOf(req.body.CallStatus));
  })));
  app.use('/twilio', phone);

  // A scheduler calls this about every 15 minutes, with TASKS_SECRET. Calls
  // are made here, because a hosted server has no timer that always runs.
  app.post('/tasks/silence-check', route((req) => {
    limit(`tasks:${req.ip}`, 30, 15 * MINUTE);
    const secret = String(env.TASKS_SECRET || '').trim();
    const given = String(req.get('Authorization') || '');
    const matches = crypto.timingSafeEqual(Buffer.from(sha256(given), 'hex'), Buffer.from(sha256(`Bearer ${secret}`), 'hex'));
    if (secret.length < 16 || !matches) throw new StoreError('Not allowed', 401);
    const tokens = calls.prepareChecks();
    return after(async () => {
      const results = await Promise.allSettled(tokens.map((token) => calls.dial(token)));
      return { calls: results.filter((r) => r.status === 'fulfilled').length };
    });
  }));

  // ---- Demo for judges. Off when DEMO_MODE=false ----

  if (saakshi.demoOn) {
    const { demo } = saakshi;
    const currentUser = (req) => accounts.userForToken(readCookie(req, COOKIE));

    // Used for both "Load demo data" and "Reset demo".
    app.post(['/api/demo/load', '/api/demo/reset'], route((req, res) => {
      limit(`demo:${req.ip}`, 20, 10 * MINUTE);
      const user = currentUser(req);
      if (user && !user.demo) accounts.endSession(readCookie(req, COOKIE));
      const { worker, home, month } = demo.load(user, asLang(bodyOf(req).lang));
      return { ...openSession(req, res, worker), home, month };
    }));

    app.post('/api/demo/switch', route((req, res) => {
      const person = demo.switchTo(currentUser(req), String(bodyOf(req).part || ''));
      accounts.endSession(readCookie(req, COOKIE));
      return openSession(req, res, person);
    }));

    app.post('/api/demo/leave', route((req, res) => {
      demo.leave(currentUser(req));
      res.clearCookie(COOKIE, { path: '/' });
    }));

    app.post('/api/demo/tamper', route((req) => demo.tamper(currentUser(req))));
    app.post('/api/demo/privacy', route((req) => demo.privacy(currentUser(req))));

    // Moves the clock on by two days for the real rule, without changing any
    // data. Then it makes the same check-in call, in the app.
    app.post('/api/demo/silence', signedIn('worker', (user, req) => {
      demo.workerOf(user);
      const last = saakshi.ledgerFor(user.id).events().at(-1).at;
      const isDue = isSilent(last, Date.parse(last) + SILENT_DAYS * 24 * 60 * MINUTE);
      const device = String(bodyOf(req).device || '').slice(0, 40);
      return after(() => {
        if (isDue) background(wait(CALLBACK_DELAY_MS).then(() => live.send(user.id, { type: 'incoming', device, check: true })));
        return { isDue, days: SILENT_DAYS };
      });
    }));
  }

  // The page that a certificate's QR code opens.
  app.get('/verify/:id', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'verify.html')));

  app.use(express.static(PUBLIC_DIR));
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // Error messages and logs never include what someone said, or who they are.
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const tooBig = error instanceof multer.MulterError;
    const known = error instanceof StoreError || tooBig;
    const status = tooBig ? 413 : error.status || 500;
    if (status >= 500 && !known) {
      console.error(`${req.method} ${req.path.split('/').slice(0, 3).join('/')} failed: ${error.code || error.name}`);
    }
    const fallback = status < 500 ? 'That request was not valid' : 'Something went wrong. Please try again.';
    return res.status(status).json({ error: known ? error.message : fallback });
  });

  app.locals.saakshi = saakshi;
  return app;
}

// Docker Compose starts Postgres as well. This also creates the tables. Wait
// for both before accepting visitors.
async function openDatabase(url) {
  const database = createDatabase({ url, directUrl: process.env.DATABASE_URL_UNPOOLED });
  for (let tries = 1; ; tries += 1) {
    try {
      await database.run(() => null);
      return database;
    } catch (error) {
      if (tries >= 30) throw error;
      if (tries === 1) console.log('Waiting for the database...');
      await wait(1000);
    }
  }
}

async function main() {
  // Docker sets these itself. Without Docker, read them from .env if it exists.
  try {
    process.loadEnvFile(path.join(__dirname, '..', '.env'));
  } catch { /* no .env file: every setting has a safe default */ }
  const port = Number(process.env.PORT) || 3000;
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
  const url = String(process.env.DATABASE_URL || '').trim();
  const database = url ? await openDatabase(url) : null;
  const app = createApp({ dataDir, keysDir: path.join(dataDir, 'keys'), database });
  const { saakshi } = app.locals;
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Saakshi is ready at http://localhost:${port} (data in ${database ? 'Postgres' : 'files'})`);
    if (saakshi.supportOn && !process.env.COUNSELLOR_CODE) {
      console.log(`Practice counsellor desk: http://localhost:${port}/desk.html  Access code: ${saakshi.vault.deskCode}`);
    }
  });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      saakshi.live.closeAll();
      server.close(() => process.exit(0));
      server.closeIdleConnections();
    });
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Saakshi could not start: ${error.code || error.name}. Check the database settings.`);
    process.exit(1);
  });
}

module.exports = { createApp };
