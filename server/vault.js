'use strict';
// Secrets on the server: the key that encrypts private support data, the key
// that signs certificates, and the access code for the counsellor desk.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeAtomic, readJson, DB_ROOT, StoreError } = require('./store');

function loadOrCreate(file, create) {
  if (!fs.existsSync(file)) writeAtomic(file, create());
  return fs.readFileSync(file, 'utf8').trim();
}

function createVault(dir, env) {
  // With a database there is no safe place here for keys, and saving them
  // beside the data would defeat the encryption. So the host must supply them.
  if (dir.startsWith(DB_ROOT)) {
    const missing = ['SUPPORT_KEY', 'CERTIFICATE_KEY', 'COUNSELLOR_CODE'].filter((name) => !String(env[name] || '').trim());
    if (missing.length) throw new Error(`These settings are needed with a database: ${missing.join(', ')}`);
  }
  // With SUPPORT_KEY set, the encryption key is not kept beside the data.
  const supportKey = env.SUPPORT_KEY
    ? crypto.createHash('sha256').update(env.SUPPORT_KEY).digest()
    : Buffer.from(loadOrCreate(path.join(dir, 'support.key'), () => crypto.randomBytes(32).toString('hex')), 'hex');

  // CERTIFICATE_KEY is an Ed25519 private key in PEM format, encoded as base64.
  const signingKey = crypto.createPrivateKey(env.CERTIFICATE_KEY
    ? Buffer.from(env.CERTIFICATE_KEY, 'base64').toString('utf8')
    : loadOrCreate(path.join(dir, 'certificate.key'), () => (
      crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
    )));
  const publicKey = crypto.createPublicKey(signingKey);

  const deskCode = String(env.COUNSELLOR_CODE || '').trim()
    || loadOrCreate(path.join(dir, 'counsellor.code'), () => String(crypto.randomInt(10000000, 100000000)));

  function encrypt(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', supportKey, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  }

  function decrypt({ iv, tag, data }) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', supportKey, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8'));
  }

  return {
    encrypt,
    decrypt,
    sign: (text) => crypto.sign(null, Buffer.from(text), signingKey).toString('base64url'),
    isSigned(text, signature) {
      return crypto.verify(null, Buffer.from(text), publicKey, Buffer.from(String(signature || ''), 'base64url'));
    },
    deskCode,
    isDeskCode(code) {
      const hash = (value) => crypto.createHash('sha256').update(String(value || '')).digest();
      return crypto.timingSafeEqual(hash(code), hash(deskCode));
    },
  };
}

const STATUSES = ['new', 'contacted', 'closed'];

// Private support data. Only the call flow, the support settings and the
// counsellor desk are ever given this store. The whole file is encrypted.
function createSupportStore(file, vault) {
  function load() {
    const saved = readJson(file, null);
    if (!saved) return { profiles: {}, requests: [] };
    try {
      return vault.decrypt(saved);
    } catch {
      throw new StoreError('Private support data cannot be opened', 500);
    }
  }
  const save = (data) => writeAtomic(file, JSON.stringify(vault.encrypt(data)));

  return {
    profile: (userId) => load().profiles[userId] || null,

    setProfile(userId, profile) {
      const data = load();
      if (profile) data.profiles[userId] = profile;
      else delete data.profiles[userId];
      save(data);
    },

    // A request holds only what a counsellor needs to call back.
    addRequest(userId, { phone, callbackAt }) {
      const data = load();
      const request = { id: crypto.randomUUID(), userId, phone, callbackAt, requestedAt: new Date().toISOString(), status: 'new' };
      data.requests.push(request);
      save(data);
      return request;
    },

    requests: () => load().requests.map(({ userId, ...request }) => request),

    setStatus(id, status) {
      const data = load();
      const request = data.requests.find((r) => r.id === id);
      if (!request) throw new StoreError('Request not found', 404);
      if (STATUSES.indexOf(status) !== STATUSES.indexOf(request.status) + 1) {
        throw new StoreError('A request moves from new to contacted to closed');
      }
      request.status = status;
      save(data);
    },

    forget(userId) {
      const data = load();
      delete data.profiles[userId];
      data.requests = data.requests.filter((r) => r.userId !== userId);
      save(data);
    },
  };
}

module.exports = { createVault, createSupportStore };
