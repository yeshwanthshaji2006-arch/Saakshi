'use strict';
// Work certificates. Each one is signed with the server's Ed25519 key, lasts
// 90 days, and can be cancelled by the worker at any time. A check rebuilds
// its numbers from the current work record, so editing either one is caught.

const crypto = require('node:crypto');
const { readJson, writeJson, canonical, sha256, verifyChain, replay, StoreError } = require('./store');
const { monthOf, isMonth } = require('./dates');

const VALID_MS = 90 * 24 * 60 * 60 * 1000;

// Only shared work and leave days are covered. Private entries, pay,
// advances, hours and spoken words are never part of a certificate.
function countDays(events, homeId, month) {
  if (!isMonth(month)) throw new StoreError('Choose a valid month');
  const entries = replay(events).entries.filter((e) => e.home === homeId && monthOf(e.date) === month
    && (e.entryType === 'work' || e.entryType === 'leave') && e.status !== 'private');
  const days = (test) => new Set(entries.filter(test).map((e) => e.date)).size;
  const ids = new Set(entries.map((e) => e.entryId));
  return {
    daysConfirmed: days((e) => e.entryType === 'work' && e.status === 'confirmed'),
    leaveConfirmed: days((e) => e.entryType === 'leave' && e.status === 'confirmed'),
    daysWaiting: days((e) => e.status === 'recorded'),
    daysDisputed: days((e) => e.status === 'disputed'),
    daysByVoice: days((e) => e.entryType === 'work' && e.status === 'confirmed' && e.reply?.typed === false),
    coveredDigest: sha256(events.filter((e) => ids.has(e.entryId)).map((e) => e.hash).join('')),
  };
}

function createCertificates(file, vault) {
  const load = () => readJson(file, []);

  function preview(ledger, { worker, employer, homeId, month }) {
    const { coveredDigest, ...counts } = countDays(ledger.events(), homeId, month);
    if (!Object.values(counts).some(Boolean)) throw new StoreError('Share at least one work or leave day for this month first');
    return { worker, home: employer, month, ...counts };
  }

  function create(ledger, { workerId, worker, employer, homeId, month, isDemo }) {
    const shown = preview(ledger, { worker, employer, homeId, month });
    const events = ledger.events();
    const chain = verifyChain(events);
    if (!chain.ok) throw new StoreError('The record did not pass its check, so no certificate was made', 409);
    const body = {
      id: crypto.randomBytes(16).toString('hex'),
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + VALID_MS).toISOString(),
      homeId,
      ...(isDemo && { demo: true }), // so made-up data can never pass as real
      ...shown,
      coveredDigest: countDays(events, homeId, month).coveredDigest,
      headSeq: events.length,
      ledgerHeadHash: chain.headHash,
    };
    const certificate = { workerId, body, hash: sha256(canonical(body)), signature: vault.sign(canonical(body)) };
    writeJson(file, [...load(), certificate]);
    return body.id;
  }

  function get(id) {
    const certificate = load().find((c) => c.body.id === id);
    if (!certificate) throw new StoreError('This certificate was not found, or its owner has cancelled it', 404);
    return certificate;
  }

  function publicView({ body, hash, signature }) {
    const { homeId, coveredDigest, headSeq, ...shown } = body;
    return { ...shown, hash, signature };
  }

  function verify(ledger, { body, hash, signature }) {
    const invalid = (reason) => ({ valid: false, reason });
    const text = canonical(body);
    if (sha256(text) !== hash || !vault.isSigned(text, signature)) return invalid('The certificate was changed after it was signed.');
    if (new Date(body.expiresAt) < new Date()) return { valid: false, expired: true, reason: 'Ask the worker for a new one.' };
    let events;
    try {
      events = ledger.events();
    } catch {
      return invalid('The work record cannot be read.');
    }
    if (events.length < body.headSeq) return invalid('Some of the records it covers are missing.');
    const past = events.slice(0, body.headSeq);
    const chain = verifyChain(past);
    if (!chain.ok) return invalid(`The work record was changed at record ${chain.brokenSeq}.`);
    const now = countDays(past, body.homeId, body.month);
    if (chain.headHash !== body.ledgerHeadHash || Object.keys(now).some((key) => key in body && now[key] !== body[key])) {
      return invalid('It does not match the work record.');
    }
    // Still right for the day it was made, but that month has changed since.
    return { valid: true, changedSince: countDays(events, body.homeId, body.month).coveredDigest !== body.coveredDigest };
  }

  return {
    preview,
    create,
    get,
    publicView,
    verify,
    listFor: (workerId) => load().filter((c) => c.workerId === workerId).map(publicView).reverse(),
    cancel(workerId, id) {
      if (get(id).workerId !== workerId) throw new StoreError('Certificate not found', 404);
      writeJson(file, load().filter((c) => c.body.id !== id));
    },
    removeFor: (workerId) => writeJson(file, load().filter((c) => c.workerId !== workerId)),
  };
}

module.exports = { createCertificates };
