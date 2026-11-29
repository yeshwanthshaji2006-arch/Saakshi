// Shared by certificate.html and verify.html.

const $ = (id) => document.getElementById(id);
const isVerify = document.body.dataset.page === 'verify';
const id = new URLSearchParams(window.location.search).get('id') || '';

const formatTime = (value) => new Date(value).toLocaleString('en-IN', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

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
    ['Employer', c.home],
    ['Month', new Date(`${c.month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })],
    ['Work days confirmed by both', c.daysConfirmed],
    ['Leave days confirmed by both', c.leaveConfirmed],
    ['Days waiting for a reply', c.daysWaiting],
    ['Disputed days', c.daysDisputed],
    ['Issued', formatTime(c.issuedAt)],
    ['Valid until', formatTime(c.expiresAt)],
  ]);
  addRows($('hashes'), [
    ['Ledger head hash (SHA-256)', c.ledgerHeadHash],
    ['Certificate hash (SHA-256)', c.hash],
    ['Signature (Ed25519)', c.signature],
  ]);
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
    fail(response.status === 404 ? 'This certificate was not found, or the worker has cancelled it.' : 'This could not be completed. Please try again.');
    return;
  }
  const data = await response.json();
  if (!isVerify) {
    $('message').hidden = true;
    $('qr').src = `${path}/qr.svg`;
    $('verify-link').href = `verify.html?id=${id}`;
    $('print').addEventListener('click', () => window.print());
    showCertificate(data);
    return;
  }
  $('message').textContent = data.valid ? '✓ Valid' : `✕ Not valid. ${data.reason}`;
  $('message').className = `verdict ${data.valid ? 'good' : 'bad'}`;
  $('certificate-link').href = `certificate.html?id=${id}`;
  $('extra').textContent = 'This was right when it was made. Records for this month have changed since then.';
  $('extra').hidden = !data.changedSince;
  showCertificate(data.certificate);
}

load();
