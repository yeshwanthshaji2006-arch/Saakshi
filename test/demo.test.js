'use strict';
// The name, the judges' demo, certificates and the public check page.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('./run');
const { LINES, say } = require('../server/i18n');
const { createServices } = require('../server/services');
const { SAFETY_LINES } = require('../server/safety');

const ROOT = path.join(__dirname, '..');
// Put together here, so this file never contains the old name itself.
const OLD_NAMES = [['haa', 'zri'], ['हाज़ि', 'री'], ['हाज़', 'री'], ['ஹாஜி', 'ரி'], ['ஹாஜ்', 'ரி'], ['ஹாஸ்', 'ரி']]
  .map((parts) => parts.join('').normalize('NFD').toLowerCase());
const hasOldName = (text) => {
  const plain = text.normalize('NFD').toLowerCase().replaceAll('गैर' + OLD_NAMES[1], '');
  return OLD_NAMES.some((name) => plain.includes(name));
};

module.exports = ({ withApp }) => {
  test('name: every page, file and spoken line says Saakshi', () => withApp(async ({ base }) => {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => (
      item.isDirectory() ? walk(path.join(dir, item.name)) : [path.join(dir, item.name)]));
    for (const file of walk(path.join(ROOT, 'public')).filter((f) => /\.(html|js|json|css|svg)$/.test(f))) {
      // This saved-setting name is never shown. Changing it would forget people's language.
      const text = fs.readFileSync(file, 'utf8').replaceAll(`'${OLD_NAMES[0]}-lang'`, '');
      assert.ok(!hasOldName(text), file);
    }
    for (const page of ['', 'certificate.html', 'verify.html', 'check.html', 'mic.html', 'desk.html', `verify/${'a'.repeat(32)}`]) {
      const response = await fetch(`${base}/${page}`);
      const text = await response.text();
      assert.equal(response.status, 200, page);
      assert.ok(text.includes('Saakshi') && !hasOldName(text), page);
      assert.doesNotMatch(text, /Prototype|Demo for judges/, page);
    }
    // Anyone using private support must still be told that it sends no real help.
    for (const file of ['public/desk.html', 'public/js/text.js']) {
      assert.match(fs.readFileSync(path.join(ROOT, file), 'utf8'), /Practice only.*call 112/, file);
    }
    const entry = { entryType: 'work', task: 'cooking', hours: 1, date: '2026-11-20', home: 'h', amount: 5 };
    const pay = { counts: {}, terms: null };
    const data = {
      name: 'A', homes: [], entry, homeName: 'A', workerName: 'A', today: '2026-11-20', month: '2026-11', pay, from: 'A',
      terms: { monthlyPay: 1, scheduledDays: 1, paidLeaveDays: 0, fromMonth: '2026-11' }, preview: { month: '2026-11' },
    };
    for (const lang of ['hi', 'ta', 'en']) {
      for (const key of Object.keys(LINES)) assert.ok(!hasOldName(say(key, lang, data).text), key);
      assert.ok(!hasOldName(JSON.stringify(SAFETY_LINES[lang])));
    }
    for (const file of ['package.json', 'docker-compose.yml', 'README.md', '.env.example', 'vercel.json']) {
      assert.ok(!hasOldName(fs.readFileSync(path.join(ROOT, file), 'utf8').replaceAll(/https:\/\/\S+\.vercel\.app/g, '')), file);
    }
    assert.ok(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').includes('Her work, witnessed. Her voice, heard.'));
  }));

  for (const today of ['2026-11-30', '2026-12-01', '2027-03-01', '2028-03-15']) {
    test(`demo: gives 6,500 due whatever the date (${today})`, () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saakshi-test-demo-'));
      try {
        const app = createServices({ dataDir, env: {}, today: () => today });
        const { worker, home, month } = app.demo.load(null, 'en');
        const { pay } = app.record(worker, home, month, 'en');
        assert.deepEqual([pay.workDays, pay.leaveDays, pay.advances, pay.terms.monthlyPay, pay.terms.scheduledDays, pay.balance],
          [24, 2, 1000, 7500, 26, 6500]);
        assert.equal(app.ledgerFor(worker.id).verify().ok, true);
        const sharma = app.homesView(worker)[1];
        const { counts } = app.record(worker, sharma.id, null, 'en').pay;
        assert.deepEqual(counts, { confirmed: 0, recorded: 1, disputed: 1, private: 0 });
        assert.equal(app.phone.canRing(worker), false, 'demo people can never be phoned');
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });
  }

  test('demo: tamper, privacy, silence, views and reset, without touching anyone else', () => withApp(async ({ client, person, dataDir, app }) => {
    const real = await person('worker', 'Real person');
    await real.api('/api/homes', { name: 'Real home' });
    const recordFile = (id) => fs.readFileSync(path.join(dataDir, 'records', `${id}.json`), 'utf8');
    const realBefore = recordFile(real.user.id);
    const judge = client();
    for (const name of ['tamper', 'privacy', 'switch', 'silence']) {
      assert.ok([401, 403].includes((await judge.api(`/api/demo/${name}`, {})).status), name);
      assert.equal((await real.api(`/api/demo/${name}`, { part: 'joshi' })).status, 403, name);
    }
    const { data } = await judge.api('/api/demo/load', { lang: 'en' });
    assert.deepEqual([data.user.name, data.user.demo, data.user.phone], ['Sunita', true, null]);
    const before = recordFile(data.user.id);

    const { data: verified } = await judge.api('/api/records/verify');
    assert.deepEqual([verified.ok, verified.count], [true, 94]);
    const { data: tampered } = await judge.api('/api/demo/tamper', {});
    assert.deepEqual([tampered.before, tampered.after, tampered.brokenAt, tampered.real.ok], [true, false, tampered.seq, true]);
    assert.equal(recordFile(data.user.id), before, 'the saved record was not changed');

    const { data: safe } = await judge.api('/api/demo/privacy', {});
    assert.equal(safe.ok, true);
    assert.deepEqual(safe.checked.map((c) => [c.name, c.pages > 1]), [['employer', true], ['history', true], ['certificate', true]]);
    assert.deepEqual((await judge.api('/api/demo/silence', { device: 'd' })).data, { isDue: true, days: 2 });

    // The privacy check must be able to fail. Leak the sentence, and it must notice.
    const { data: mine } = await judge.api('/api/me');
    const { saakshi } = app.locals;
    saakshi.ledgerFor(data.user.id).createEntry({
      entryType: 'advance', home: mine.homes[0].id, amount: 5, date: saakshi.today(), workerWords: `leak: ${mine.demo.sentence}`,
    });
    assert.equal((await judge.api('/api/demo/privacy', {})).data.ok, false);

    const second = client();
    const { data: other } = await second.api('/api/demo/load', { lang: 'hi' });
    assert.equal((await judge.api('/api/demo/switch', { part: 'sharma' })).data.user.name, 'Mrs Sharma');
    assert.equal((await judge.api('/api/inbox')).data.length, 1);
    assert.equal((await judge.api('/api/demo/silence', {})).status, 403, 'only as the worker');
    assert.equal((await judge.api('/api/demo/switch', { part: 'someone' })).status, 404);

    const { data: fresh } = await judge.api('/api/demo/reset', { lang: 'en' });
    assert.notEqual(fresh.user.id, data.user.id);
    assert.equal((await judge.api('/api/records/verify')).data.count, 94);
    assert.equal(fs.existsSync(path.join(dataDir, 'records', `${data.user.id}.json`)), false);
    assert.equal((await second.api('/api/me')).data.user.id, other.user.id, 'another judge’s demo is untouched');
    await judge.api('/api/demo/leave', {});
    assert.equal((await judge.api('/api/me')).status, 401);
    assert.equal(recordFile(real.user.id), realBefore);
    assert.equal((await real.api('/api/me')).data.user.name, 'Real person');
  }));

  test('demo: DEMO_MODE=false removes it completely', () => withApp(async ({ client }) => {
    const { api } = client();
    assert.equal((await api('/api/status')).data.demoOn, false);
    for (const name of ['load', 'reset', 'switch', 'leave', 'tamper', 'privacy', 'silence']) {
      assert.equal((await api(`/api/demo/${name}`, {})).status, 404, name);
    }
  }, { env: { DEMO_MODE: 'false' } }));

  test('certificate: marked as demo, says how replies were given, and has a public check page', () => withApp(async ({ client, base, dataDir }) => {
    const judge = client();
    const { data } = await judge.api('/api/demo/load', { lang: 'en' });
    const make = async () => (await judge.api('/api/certificates', { homeId: data.home, month: data.month, words: 'yes', lang: 'en' })).data.id;
    const id = await make();
    const visitor = client();
    const check = async () => (await visitor.api(`/api/certificates/${id}/verify`)).data;
    const { valid, certificate } = await check();
    assert.deepEqual([valid, certificate.demo, certificate.daysConfirmed, certificate.daysByVoice, certificate.leaveConfirmed], [true, true, 24, 24, 2]);
    for (const key of ['ledgerHeadHash', 'hash', 'signature', 'issuedAt']) assert.ok(certificate[key], key);
    assert.doesNotMatch(JSON.stringify(certificate), /7500|6500|1000|steel|callback|practice/i);
    assert.match(await (await fetch(`${base}/verify/${id}`)).text(), /data-page="verify"/);
    assert.match(fs.readFileSync(path.join(ROOT, 'public/js/document.js'), 'utf8'), /Verified ✅[\s\S]*Tampered ❌/);

    // A certificate made before voice replies were counted must still be valid.
    const { canonical, sha256 } = require('../server/store');
    const file = path.join(dataDir, 'certificates.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const key = require('node:crypto').createPrivateKey(fs.readFileSync(path.join(dataDir, 'keys', 'certificate.key'), 'utf8'));
    const older = structuredClone(saved);
    delete older[0].body.daysByVoice;
    older[0].hash = sha256(canonical(older[0].body));
    older[0].signature = require('node:crypto').sign(null, Buffer.from(canonical(older[0].body)), key).toString('base64url');
    fs.writeFileSync(file, JSON.stringify(older));
    assert.equal((await check()).valid, true);

    const edited = structuredClone(saved);
    delete edited[0].body.demo;
    fs.writeFileSync(file, JSON.stringify(edited));
    assert.equal((await check()).valid, false, 'removing the demo mark is caught');
  }));

  test('repository: no private files or keys are saved in git', () => {
    if (!fs.existsSync(path.join(ROOT, '.git'))) return;
    const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
    assert.deepEqual(files.filter((f) => /^(\.env|\.env\.(?!example$).+|data\/.*|\.vercel\/.*)$/.test(f)), []);
    const keys = /sk_[a-z0-9]{6,}_[A-Za-z0-9]{20,}|\bAC[0-9a-f]{32}\b|gsk_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----\n/;
    for (const file of files.filter((f) => f && !/\.(png|woff2)$/.test(f))) {
      assert.ok(!keys.test(fs.readFileSync(path.join(ROOT, file), 'utf8')), file);
    }
  });
};
