// Shared by certificate.html and verify.html.

const $ = (id) => document.getElementById(id);
const isVerify = document.body.dataset.page === 'verify';
// QR codes open /verify/<id>. Older links use ?id=<id>.
const id = window.location.pathname.match(/^\/verify\/([^/]+)$/)?.[1]
  || new URLSearchParams(window.location.search).get('id') || '';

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

// Never says "voice" for a reply that was typed or tapped. Certificates made
// before this was counted do not say how the replies were given.
function voiceNote(c) {
  if (c.daysByVoice === undefined || !c.daysConfirmed) return '';
  if (c.daysByVoice === c.daysConfirmed) return 'confirmed by employer’s voice';
  return `${c.daysByVoice} confirmed by employer’s voice, ${c.daysConfirmed - c.daysByVoice} typed or tapped`;
}

function showCertificate(c) {
  const month = new Date(`${c.month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const note = voiceNote(c);
  $('demo-mark').hidden = !c.demo;
  if (!isVerify) {
    $('worker-name').textContent = c.worker;
    $('employer-name').textContent = c.home;
    $('month-name').textContent = month;
    $('days').textContent = c.daysConfirmed;
    $('voice').textContent = note;
  }
  addRows($('details'), [
    ['Worker', c.worker],
    ['Employer', c.home],
    ['Month', month],
    ['Work days confirmed by both', note ? `${c.daysConfirmed} (${note})` : c.daysConfirmed],
    ['Leave days confirmed by both', c.leaveConfirmed],
    ['Days recorded by worker only (no employer reply)', c.daysWaiting],
    ['Disputed days', c.daysDisputed],
    ['Issued', formatTime(c.issuedAt)],
    ['Valid until', formatTime(c.expiresAt)],
  ]);
  addRows($('hashes'), [
    ['Chain hash (SHA-256)', c.ledgerHeadHash],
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
    $('verify-link').href = `/verify/${id}`;
    $('print').addEventListener('click', () => window.print());
    showCertificate(data);
    return;
  }
  const verdict = document.createElement('strong');
  const reason = document.createElement('span');
  if (data.valid) verdict.textContent = 'Verified ✅';
  else verdict.textContent = data.expired ? 'Expired' : 'Tampered ❌';
  reason.textContent = data.valid ? 'The signature and the work record both match.' : data.reason;
  $('message').replaceChildren(verdict, reason);
  $('message').className = `verdict big-verdict ${data.valid ? 'good' : 'bad'}`;
  $('certificate-link').href = `/certificate.html?id=${id}`;
  $('extra').textContent = 'This was right when it was made. Records for this month have changed since then.';
  $('extra').hidden = !data.changedSince;
  showCertificate(data.certificate);
}

load();
