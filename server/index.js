'use strict';

const path = require('node:path');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const { createLedger, createCertificateStore, createSafetyStore, EMPLOYERS, WORKER, StoreError } = require('./store');
const { createConversation } = require('./conversation');
const { createProviders, twiml } = require('./providers');
const { createDemo } = require('./demo');
const { buildSeed, SEED_MONTH } = require('./seed');
const { classifyReply } = require('./parser');
const { asLang, say } = require('./i18n');
const { todayIST, monthOf } = require('./dates');
const views = require('./views');
const certs = require('./certificates');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PHONE_WAIT_MS = 20000;
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; "
    + "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
};

function createApp({ dataDir, env = process.env, today = () => todayIST(), fetchFn = fetch }) {
  const ledger = createLedger(path.join(dataDir, 'work-ledger.json'), { today });
  const certificates = createCertificateStore(path.join(dataDir, 'certificates.json'));
  const safetyStore = createSafetyStore(path.join(dataDir, 'safety-requests.json'));
  const providers = createProviders(env, fetchFn);
  const conversation = createConversation({ ledger, safetyStore, understand: providers.understand, today });
  const demo = createDemo({ ledger, certificates, safetyStore, conversation, today });
  const demoOn = String(env.DEMO_MODE || 'true').toLowerCase() !== 'false';

  if (!ledger.exists()) ledger.seed(buildSeed());

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.use((req, res, next) => {
    res.set(SECURITY_HEADERS);
    if (/^\/(api|twilio)\//.test(req.path)) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '20kb' }));

  // Sends whatever the handler returns as JSON, and passes errors on.
  const route = (handler) => async (req, res, next) => {
    try {
      const result = await handler(req, res);
      if (!res.headersSent) res.json(result);
    } catch (error) {
      next(error);
    }
  };
  const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  app.get('/api/status', route(() => ({
    providers: providers.status(),
    demo: demoOn,
    employers: Object.values(EMPLOYERS).map(({ id, name }) => ({ id, name })),
    worker: WORKER,
    month: monthOf(today()),
  })));

  // ---- Worker call ----

  app.post('/api/call/start', route((req) => {
    const { lang, entryId } = bodyOf(req);
    return conversation.start({ lang, entryId });
  }));

  app.post('/api/call/turn', route(async (req) => {
    const { sessionId, text, lang } = bodyOf(req);
    const { entryId, ...result } = await conversation.turn(sessionId, text);
    return { ...result, entry: entryId ? views.workerEntry(ledger.get(entryId), today(), lang) : null };
  }));

  // ---- Employer ----

  app.get('/api/employer/:employer', route((req) => (
    views.employerView(ledger, req.params.employer, today(), asLang(req.query.lang))
  )));

  app.post('/api/employer/:employer/entries/:entryId/reply', route((req) => {
    const { rev, words, reason, lang } = bodyOf(req);
    const { employer, entryId } = req.params;
    return views.employerReply(ledger, { employer, entryId, rev, words: String(words || ''), reason, lang });
  }));

  // ---- Work history, ledger check and sharing ----

  app.get('/api/history', route((req) => views.historyView(ledger, {
    employer: req.query.employer || 'joshi',
    month: req.query.month || monthOf(today()),
    today: today(),
    lang: asLang(req.query.lang),
  })));

  app.get('/api/ledger/verify', route(() => ledger.verify()));

  app.post('/api/share/preview', route((req) => {
    const { employer, month, lang } = bodyOf(req);
    const preview = certs.preview(ledger, employer, month);
    return { preview, line: say('share_ask', lang, { preview }) };
  }));

  // `words` is her spoken answer. Tapping the Share button sends confirmed: true.
  app.post('/api/certificates', route((req) => {
    const { employer, month, lang, words, confirmed } = bodyOf(req);
    const answer = confirmed === true ? 'yes' : classifyReply(words);
    if (answer === 'unclear') return { outcome: 'unclear', line: say('not_heard', lang) };
    if (answer !== 'yes') return { outcome: 'not_shared', line: say('share_no', lang) };
    const { id } = certs.create(ledger, certificates, employer, month);
    return { outcome: 'created', id, line: say('share_yes', lang) };
  }));

  const findCertificate = (id) => {
    const certificate = certificates.get(id);
    if (!certificate) throw new StoreError('Certificate not found', 404);
    return certificate;
  };

  app.get('/api/certificates/:id', route((req) => findCertificate(req.params.id)));

  app.get('/api/certificates/:id/verify', route((req) => {
    const certificate = findCertificate(req.params.id);
    return { ...certs.verify(ledger, certificate), certificate };
  }));

  app.get('/api/certificates/:id/qr.svg', route(async (req, res) => {
    const { id } = findCertificate(req.params.id);
    const base = providers.publicUrl || `${req.protocol}://${req.get('host')}`;
    const svg = await QRCode.toString(`${base}/verify.html?id=${id}`, { type: 'svg', margin: 1 });
    res.type('image/svg+xml').send(svg);
  }));

  // ---- Optional speech services ----

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

  app.post('/api/stt', upload.single('audio'), route(async (req) => {
    if (!req.file || !/^(audio|video)\//.test(req.file.mimetype)) throw new StoreError('No audio was received');
    return { text: await providers.speechToText(req.file, asLang(bodyOf(req).lang)) };
  }));

  app.post('/api/tts', route(async (req, res) => {
    const text = String(bodyOf(req).text || '').trim();
    if (!text || text.length > 600) throw new StoreError('Text must be 1 to 600 characters');
    res.type('audio/mpeg').send(await providers.textToSpeech(text, asLang(bodyOf(req).lang)));
  }));

  // ---- Optional real phone call ----

  let lastPhoneCall = 0;
  app.post('/api/phone/call', route(async (req) => {
    if (Date.now() - lastPhoneCall < PHONE_WAIT_MS) throw new StoreError('Please wait 20 seconds before calling again', 429);
    const number = String(bodyOf(req).number || '').replace(/[\s-]/g, '');
    const placing = providers.placeCall(number, asLang(bodyOf(req).lang));
    if (providers.has.twilio) lastPhoneCall = Date.now();
    await placing;
    return { ok: true };
  }));

  const phone = express.Router();
  phone.use(express.urlencoded({ extended: false, limit: '20kb' }));
  phone.use((req, res, next) => {
    if (providers.isFromTwilio(req)) next();
    else res.status(403).send('Forbidden');
  });
  const answerPhone = (res, result, lang) => {
    const next = result.done ? null : `/twilio/turn?session=${result.sessionId}&lang=${lang}`;
    res.type('text/xml').send(twiml({ lines: result.lines, lang, next }));
  };
  phone.post('/voice', route((req, res) => {
    const lang = asLang(req.query.lang);
    answerPhone(res, conversation.start({ lang }), lang);
  }));
  phone.post('/turn', route(async (req, res) => {
    const lang = asLang(req.query.lang);
    let result;
    try {
      result = await conversation.turn(req.query.session, req.body.SpeechResult);
    } catch {
      result = { done: true, lines: [say('not_saved', lang)] };
    }
    answerPhone(res, result, lang);
  }));
  app.use('/twilio', phone);

  // ---- Demo only. The counsellor routes are the only ones that read safety requests ----

  if (demoOn) {
    app.get('/api/counsellor/requests', route(() => safetyStore.list().reverse()));
    app.post('/api/counsellor/requests/:id/status', route((req) => safetyStore.setStatus(req.params.id, bodyOf(req).status)));

    app.post('/api/demo/run/:name', route((req) => demo.run(req.params.name, bodyOf(req).lang)));
    app.post('/api/demo/reset', route(() => {
      conversation.clear();
      ledger.seed(buildSeed());
      certificates.clear();
      safetyStore.clear();
      return { ok: true, privacy: demo.privacyCheck('en') };
    }));
  }

  app.use(express.static(PUBLIC_DIR));
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // Error messages and logs never include what someone said.
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const tooBig = error instanceof multer.MulterError;
    const known = error instanceof StoreError || tooBig;
    const status = tooBig ? 413 : error.status || 500;
    if (!known && status >= 500) console.error(`${req.method} ${req.path.split('/').slice(0, 3).join('/')} failed: ${error.code || error.name}`);
    const fallback = status < 500 ? 'That request was not valid' : 'Something went wrong. Please try again.';
    return res.status(status).json({ error: known ? error.message : fallback });
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
  const server = createApp({ dataDir }).listen(port, '0.0.0.0', () => {
    console.log(`Haazri is ready at http://localhost:${port}`);
  });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeIdleConnections();
    });
  }
}

module.exports = { createApp };
