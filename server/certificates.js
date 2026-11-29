'use strict';
// Work certificates. A certificate is a set of counts taken from the ledger at
// one moment. Verifying rebuilds those counts from the current ledger events
// and compares hashes, so edited history or an edited certificate both fail.

const crypto = require('node:crypto');
const { canonical, sha256, verifyChain, replay, WORKER, StoreError } = require('./store');
const { monthOf, isMonth } = require('./dates');
const { assertEmployer } = require('./views');

// Only work and leave days are covered. Pay, advances, hours and her words
// are never part of a certificate.
function buildClaims(events, employer, month) {
  const { name } = assertEmployer(employer);
  if (!isMonth(month)) throw new StoreError('Choose a valid month');
  const entries = replay(events).filter((e) => e.employer === employer && monthOf(e.date) === month
    && (e.entryType === 'work' || e.entryType === 'leave'));
  const days = (test) => new Set(entries.filter(test).map((e) => e.date)).size;
  const ids = new Set(entries.map((e) => e.entryId));
  const covered = events.filter((e) => ids.has(e.entryId));
  return {
    worker: WORKER.name,
    employer,
    employerName: name,
    month,
    daysConfirmed: days((e) => e.entryType === 'work' && e.status === 'confirmed'),
    leaveConfirmed: days((e) => e.entryType === 'leave' && e.status === 'confirmed'),
    daysRecordedOnly: days((e) => e.status === 'recorded'),
    daysDisputed: days((e) => e.status === 'disputed'),
    eventsCovered: covered.length,
    coveredDigest: sha256(covered.map((e) => e.hash).join('')),
  };
}

function claimsToShare(events, employer, month) {
  const claims = buildClaims(events, employer, month);
  if (!claims.eventsCovered) throw new StoreError('There are no work days to share for this month');
  return claims;
}

function preview(ledger, employer, month) {
  const { coveredDigest, eventsCovered, ...shown } = claimsToShare(ledger.events(), employer, month);
  return shown;
}

function create(ledger, certificates, employer, month) {
  const events = ledger.events();
  const chain = verifyChain(events);
  if (!chain.ok) throw new StoreError('The record did not pass its check, so no certificate was made', 409);
  const body = {
    id: crypto.randomBytes(16).toString('hex'),
    issuedAt: new Date().toISOString(),
    ...claimsToShare(events, employer, month),
    headSeq: events.length,
    ledgerHeadHash: chain.headHash,
  };
  return certificates.add({ ...body, certificateHash: sha256(canonical(body)) });
}

function verify(ledger, certificate) {
  const invalid = (reason) => ({ valid: false, reason });
  let events;
  try {
    events = ledger.events();
  } catch {
    return invalid('The work record cannot be read.');
  }
  const { id, issuedAt, employer, month, headSeq } = certificate;
  if (!Number.isInteger(headSeq) || headSeq < 1 || events.length < headSeq) {
    return invalid('Some of the records it covers are missing.');
  }
  const past = events.slice(0, headSeq);
  const chain = verifyChain(past);
  if (!chain.ok) return invalid(`The work record was changed at record ${chain.brokenSeq}.`);

  let claims;
  try {
    claims = buildClaims(past, employer, month);
  } catch {
    return invalid('The certificate details were changed.');
  }
  const rebuilt = { id, issuedAt, ...claims, headSeq, ledgerHeadHash: chain.headHash };
  const { certificateHash, ...shown } = certificate;
  if (sha256(canonical(rebuilt)) !== certificateHash || canonical(shown) !== canonical(rebuilt)) {
    return invalid('The certificate does not match the work record.');
  }
  // Still true for the day it was made, but the month has new records since.
  return { valid: true, changedSince: buildClaims(events, employer, month).coveredDigest !== claims.coveredDigest };
}

module.exports = { preview, create, verify };
