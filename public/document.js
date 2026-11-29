'use strict';
// Shared by certificate.html and verify.html.

const $ = (id) => document.getElementById(id);
const isVerify = document.body.dataset.page === 'verify';
const id = new URLSearchParams(window.location.search).get('id') || '';

function addRows(list, rows) {
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value;
    row.append(term, detail);
    list.append(row);
  }
}

function showCertificate(c) {
  addRows($('details'), [
    ['Worker', c.worker],
    ['Employer', c.employerName],
    ['Month', new Date(`${c.month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })],
    ['Work days confirmed by both', c.daysConfirmed],
    ['Leave days confirmed by both', c.leaveConfirmed],
    ['Days recorded by worker only', c.daysRecordedOnly],
    ['Disputed days', c.daysDisputed],
    ['Issued', new Date(c.issuedAt).toLocaleString('en-IN', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Kolkata' })],
  ]);
  addRows($('hashes'), [['Ledger head hash', c.ledgerHeadHash], ['Certificate hash', c.certificateHash]]);
  $('content').hidden = false;
}

function fail(text) {
  $('message').textContent = text;
  $('message').className = 'verdict bad';
}

async function load() {
  if (!/^[0-9a-f]{32}$/.test(id)) {
    fail('This certificate link is not complete.');
    return;
  }
  const path = `/api/certificates/${id}`;
  let response;
  try {
    response = await fetch(isVerify ? `${path}/verify` : path);
  } catch {
    fail('No connection. Please try again.');
    return;
  }
  if (!response.ok) {
    fail(response.status === 404 ? 'This certificate was not found.' : 'The check could not be completed. Please try again.');
    return;
  }
  const data = await response.json();
  if (isVerify) {
    $('message').textContent = data.valid ? '✓ Valid' : `✕ Not valid. ${data.reason}`;
    $('message').className = `verdict ${data.valid ? 'good' : 'bad'}`;
    $('certificate-link').href = `certificate.html?id=${id}`;
    if (data.changedSince) {
      $('extra').textContent = 'This was correct when issued. Newer records have since been added for this month.';
      $('extra').hidden = false;
    }
    showCertificate(data.certificate);
    return;
  }
  $('message').hidden = true;
  $('qr').src = `${path}/qr.svg`;
  $('verify-link').href = `verify.html?id=${id}`;
  $('print').addEventListener('click', () => window.print());
  showCertificate(data);
}

load();
