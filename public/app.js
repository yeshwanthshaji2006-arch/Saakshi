'use strict';

const $ = (id) => document.getElementById(id);
const state = { lang: null, status: null, view: 'call', employer: 'joshi', historyEmployer: 'joshi', month: null };
const recordings = new Map(); // entryId -> audio links. Kept in this page only.
const t = (key) => UI[state.lang || 'en'][key];

// Every voice flow takes a ticket. Starting another flow, hanging up or
// changing screen makes the old ticket invalid, so old steps stop quietly.
let currentFlow = 0;
function startFlow() {
  Voice.stopAll();
  currentFlow += 1;
  const mine = currentFlow;
  return () => mine === currentFlow;
}

// ---- Small helpers ----

// Text is always added as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

const button = (label, style, onclick, iconName) => el('button', { type: 'button', class: `button ${style}`, onclick }, iconName && icon(iconName), label);
const rupees = (amount) => `₹${Math.abs(amount).toLocaleString('en-IN')}`;
const monthLabel = (month, lang = state.lang) => new Intl.DateTimeFormat(`${lang}-IN`, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  .format(new Date(`${month}-01T00:00:00Z`));

async function api(url, body) {
  let response;
  try {
    response = await fetch(url, body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(t('offline'));
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || t('error'));
  return data;
}

let noticeTimer;
function notice(text) {
  clearTimeout(noticeTimer);
  $('notice').textContent = text;
  $('notice').hidden = false;
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 7000);
}

const shownNotices = new Set();
function noticeOnce(key) {
  const text = t(key);
  if (shownNotices.has(text)) return;
  shownNotices.add(text);
  notice(text);
}

// Adds "Haazri: ..." or "Sunita: ..." with the English meaning when needed.
function addLine(box, who, line) {
  const english = state.lang !== 'en' && line.english && line.english !== line.text ? el('small', { lang: 'en' }, line.english) : null;
  box.append(el('p', { class: `line ${who === 'Haazri' ? 'theirs' : 'mine'}` }, el('b', {}, who), el('span', {}, line.text), english));
  box.scrollTop = box.scrollHeight;
}

async function speakLines(lines, box, isCurrent, onSpeak = () => {}) {
  for (const line of lines) {
    if (!isCurrent()) return;
    addLine(box, 'Haazri', line);
    onSpeak();
    await Voice.speak(line.text, state.lang);
  }
}

function badge(status) {
  const icons = { recorded: 'clock', confirmed: 'check', disputed: 'alert' };
  return el('span', { class: `badge ${status}` }, icon(icons[status]), t(status));
}

function entryCard(entry, ...extra) {
  return el('article', { class: `card entry ${entry.status}` },
    el('div', { class: 'entry-top' }, el('strong', {}, entry.text), badge(entry.status)),
    state.lang !== 'en' && el('small', { class: 'muted', lang: 'en' }, entry.english),
    ...extra);
}

// ---- Answer panel: voice first, with typing as the backup ----

class AnswerPanel {
  constructor(container, isCurrent) {
    this.isCurrent = isCurrent;
    this.failures = 0;
    this.turn = 0;
    this.resolve = null;
    this.recorder = null; // set only when an employer agrees to be recorded
    this.mic = el('button', { type: 'button', class: 'mic', onclick: () => this.hear() }, icon('mic'));
    this.label = el('p', { class: 'panel-label', 'aria-live': 'polite' });
    this.words = el('p', { class: 'live-words' });
    this.input = el('input', { type: 'text', maxLength: 400, autocomplete: 'off', placeholder: t('typeHere'), 'aria-label': t('typeHere') });
    this.form = el('form', { class: 'row', hidden: true, onsubmit: (event) => this.sendTyped(event) },
      this.input, el('button', { type: 'submit', class: 'button primary' }, t('send')));
    this.typeLink = button(t('typeInstead'), 'quiet small', () => {
      this.showTyping();
      this.input.focus();
    });
    container.replaceChildren(el('div', { class: 'card answer-panel' }, this.mic, this.label, this.words, this.form, this.typeLink));
    this.set('thinking');
  }

  set(mode) {
    this.mic.classList.toggle('on', mode === 'listening');
    this.mic.disabled = mode === 'speaking' || mode === 'thinking' || !Voice.canListen();
    this.mic.setAttribute('aria-label', t('tapMic'));
    this.label.textContent = mode === 'tapMic' && !Voice.canListen() ? t('voiceOff') : t(mode);
    this.input.disabled = !this.resolve;
  }

  showTyping() {
    this.form.hidden = false;
    this.typeLink.hidden = true;
  }

  // Resolves with { text, typed }, or whatever finish() is given by a button.
  ask() {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.words.textContent = '';
      this.input.value = '';
      if (Voice.canListen() && this.failures < 2) this.hear();
      else {
        this.showTyping();
        this.set('tapMic');
        this.input.focus();
      }
    });
  }

  async hear() {
    if (!this.resolve) return;
    this.turn += 1;
    const turn = this.turn;
    const active = () => turn === this.turn && this.resolve && this.isCurrent();
    this.set('listening');
    this.words.textContent = '';
    const recording = this.recorder ? await this.recorder.start() : null;
    try {
      if (!active()) return;
      const text = await Voice.listen(state.lang, (words) => { if (active()) this.words.textContent = words; });
      if (!active()) return;
      if (recording) await recording.keep();
      if (!active()) return;
      this.failures = 0;
      this.finish({ text });
    } catch (error) {
      if (active()) await this.notHeard(error.message, active);
    } finally {
      if (recording) await recording.drop();
    }
  }

  async notHeard(reason, active) {
    if (reason === 'stopped') {
      this.set('tapMic');
      return;
    }
    this.failures = reason === 'blocked' ? 2 : this.failures + 1;
    if (this.failures >= 2) {
      this.showTyping();
      this.set('tapMic');
      notice(t('voiceOff'));
      this.input.focus();
      return;
    }
    this.set('speaking');
    this.words.textContent = t('notHeard');
    await Voice.speak(t('notHeard'), state.lang);
    if (active()) this.hear();
  }

  sendTyped(event) {
    event.preventDefault();
    const text = this.input.value.trim();
    if (!text || !this.resolve) return;
    this.failures = 2; // she chose typing, so do not open the mic by itself
    this.finish({ text, typed: true });
  }

  finish(answer) {
    const { resolve } = this;
    if (!resolve) return;
    this.resolve = null;
    this.turn += 1;
    Voice.stopListening();
    this.set('thinking');
    resolve(answer);
  }
}

// ---- Language ----

function saveLanguage(lang) {
  try { localStorage.setItem('haazri-lang', lang); } catch { /* private mode: ask again next time */ }
}

function loadLanguage() {
  try {
    const saved = localStorage.getItem('haazri-lang');
    return Object.hasOwn(UI, saved) ? saved : null;
  } catch {
    return null;
  }
}

function showWelcome() {
  startFlow();
  $('app').hidden = true;
  $('welcome').hidden = false;
  const names = { hi: 'हिंदी', ta: 'தமிழ்', en: 'English' };
  $('language-buttons').replaceChildren(...Object.keys(names).map((lang) => el('div', { class: 'language-row', lang },
    el('button', {
      type: 'button',
      class: 'language',
      onclick: () => {
        Voice.unlock();
        setLanguage(lang);
        Voice.speak(UI[lang].chosen, lang);
      },
    }, names[lang]),
    el('button', {
      type: 'button',
      class: 'language-sound',
      'aria-label': `${names[lang]}: ${LANGUAGE_PROMPTS[lang]}`,
      onclick: () => {
        Voice.unlock();
        Voice.speak(LANGUAGE_PROMPTS[lang], lang);
      },
    }, icon('sound')))));
}

function setLanguage(lang) {
  state.lang = lang;
  saveLanguage(lang);
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-t]').forEach((node) => { node.textContent = t(node.dataset.t); });
  $('change-language').textContent = t('language');
  $('banner-local').textContent = t('banner');
  $('banner-local').hidden = lang === 'en';
  $('welcome').hidden = true;
  $('app').hidden = false;
  showView(state.view);
}

function showView(view) {
  startFlow();
  document.body.classList.remove('in-call');
  state.view = view;
  document.querySelectorAll('.view').forEach((node) => { node.hidden = node.id !== `view-${view}`; });
  document.querySelectorAll('#tabs button').forEach((node) => {
    if (node.dataset.view === view) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  });
  const load = { call: showIdlePhone, employer: loadEmployer, history: loadHistory, counsellor: loadCounsellor }[view];
  Promise.resolve(load()).catch((error) => notice(error.message));
  window.scrollTo(0, 0);
}

function picker(container, selected, onPick) {
  container.replaceChildren(...state.status.employers.map(({ id, name }) => el('button', {
    type: 'button',
    class: 'pick',
    'aria-pressed': String(id === selected),
    onclick: () => onPick(id),
  }, name)));
}

// ---- Screen 1: worker call ----

function showPhone(status, ...actions) {
  $('phone-status').replaceChildren(...[status].flat());
  $('phone-actions').replaceChildren(...actions);
}

function clearCall() {
  $('phone-lines').replaceChildren();
  $('phone-result').replaceChildren();
  $('call-panel').replaceChildren();
  $('phone-screen').classList.remove('ringing');
  document.body.classList.remove('in-call');
}

function showIdlePhone() {
  clearCall();
  showPhone([el('strong', {}, t('callTitle')), el('span', {}, t('callHint'))],
    button(t('missedCall'), 'call big', giveMissedCall, 'phone'));
}

function giveMissedCall() {
  Voice.unlock();
  const isCurrent = startFlow();
  clearCall();
  showPhone(t('calling'), button(t('hangUp'), 'end', () => showView('call'), 'phone'));
  setTimeout(() => {
    if (!isCurrent()) return;
    $('phone-screen').classList.add('ringing');
    Voice.startRing();
    showPhone([el('span', {}, t('incoming')), el('strong', { class: 'caller' }, 'Haazri')],
      button(t('decline'), 'end', () => showView('call'), 'phone'),
      button(t('answer'), 'call', () => runCall(), 'phone'));
  }, 2000);
}

async function runCall(entryId) {
  const isCurrent = startFlow();
  clearCall();
  document.body.classList.add('in-call'); // makes room for the mic
  window.scrollTo(0, 0);
  showPhone(t('inCall'), button(t('hangUp'), 'end', () => showView('call'), 'phone'));
  const panel = new AnswerPanel($('call-panel'), isCurrent);
  const lines = $('phone-lines');
  try {
    let result = await api('/api/call/start', { lang: state.lang, entryId });
    while (isCurrent()) {
      await speakLines(result.lines, lines, isCurrent, () => panel.set('speaking'));
      if (!isCurrent()) return;
      if (result.done) break;
      const { text } = await panel.ask();
      if (!isCurrent()) return;
      addLine(lines, 'Sunita', { text });
      result = await api('/api/call/turn', { sessionId: result.sessionId, text, lang: state.lang });
    }
    if (isCurrent()) showCallResult(result.entry);
  } catch (error) {
    if (!isCurrent()) return;
    showCallResult(null);
    notice(error.message);
  }
}

// What was said leaves the screen when the call ends. Only the entry stays.
function showCallResult(entry) {
  clearCall();
  showPhone(entry ? t('newEntry') : t('nothingSaved'), button(t('callAgain'), 'call big', giveMissedCall, 'phone'));
  if (entry) $('phone-result').append(entryCard(entry));
}

async function callRealPhone(event) {
  event.preventDefault();
  const message = $('phone-message');
  message.textContent = t('thinking');
  try {
    await api('/api/phone/call', { number: $('phone-number').value, lang: state.lang });
    message.textContent = t('phoneDone');
  } catch (error) {
    message.textContent = error.message;
  }
}

// ---- Screen 2: employer ----

async function loadEmployer() {
  const { employer } = state;
  $('employer-active').replaceChildren();
  picker($('employer-picker'), employer, (id) => {
    state.employer = id;
    showView('employer');
  });
  const data = await api(`/api/employer/${employer}?lang=${state.lang}`);
  if (state.view !== 'employer' || employer !== state.employer) return;
  $('employer-waiting').replaceChildren(...(data.waiting.length
    ? data.waiting.map((entry) => entryCard(entry, button(t('listenAnswer'), 'primary', () => answerEntry(entry), 'sound')))
    : [el('p', { class: 'empty' }, t('nothingWaiting'))]));
  $('answered-title').hidden = !data.answered.length;
  $('employer-answered').replaceChildren(...data.answered.map((entry) => entryCard(entry, replyText(entry.reply), playButton(entry.entryId))));
}

function replyText(reply) {
  if (!reply) return null;
  return el('div', { class: 'account' }, el('b', {}, t('employerSaid')), el('p', {}, reply.words),
    reply.reason && [el('b', {}, t('reason')), el('p', {}, reply.reason)]);
}

function playButton(entryId) {
  const links = recordings.get(entryId);
  if (!links?.length) return null;
  return button(t('playReply'), 'quiet small', async () => {
    Voice.stopAll();
    for (const link of links) {
      const audio = new Audio(link);
      await new Promise((resolve) => {
        audio.onended = resolve;
        audio.onerror = resolve;
        audio.play().catch(resolve);
      });
    }
  }, 'sound');
}

// Records only while the mic is listening, and keeps only understood answers.
function replyRecorder(kept) {
  return {
    async start() {
      let recording = null;
      try {
        recording = await Voice.record();
      } catch {
        notice(t('recordFailed'));
        return null;
      }
      let stopped = null;
      const stop = () => { stopped = stopped || recording.stop(); return stopped; };
      return {
        async keep() { kept.push(await stop()); },
        async drop() { await stop(); },
      };
    },
  };
}

function askConsent(box) {
  return new Promise((resolve) => {
    const choose = (answer) => {
      box.replaceChildren();
      resolve(answer);
    };
    box.replaceChildren(el('div', { class: 'consent' }, el('p', {}, t('consentAsk')),
      el('div', { class: 'row' },
        button(t('consentYes'), 'primary', () => choose(true)),
        button(t('consentNo'), 'quiet', () => choose(false)))));
  });
}

async function answerEntry(entry) {
  Voice.unlock();
  const isCurrent = startFlow();
  const lines = el('div', { class: 'lines', 'aria-live': 'polite' });
  const consentBox = el('div');
  const panelBox = el('div');
  const active = $('employer-active');
  active.replaceChildren(el('div', { class: 'card active-reply' }, lines, consentBox, panelBox,
    button(t('cancel'), 'quiet small', () => showView('employer'))));
  active.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const url = `/api/employer/${entry.employer}/entries/${entry.entryId}/reply`;
  const send = (words, reason) => api(url, { rev: entry.rev, words, reason, lang: state.lang });
  const kept = [];
  const finish = async (line) => {
    panelBox.replaceChildren();
    await speakLines([line], lines, isCurrent);
    if (isCurrent()) showView('employer');
  };

  try {
    const consent = Voice.canRecord() && Voice.canListen() ? askConsent(consentBox) : Promise.resolve(false);
    const [agreed] = await Promise.all([consent, speakLines([entry.prompt], lines, isCurrent)]);
    if (!isCurrent()) return;
    const panel = new AnswerPanel(panelBox, isCurrent);
    if (agreed) panel.recorder = replyRecorder(kept);

    const ask = async () => {
      const { text } = await panel.ask();
      if (isCurrent()) addLine(lines, entry.employerName, { text });
      return text;
    };

    let words = '';
    let result = { outcome: 'unclear' };
    for (let tries = 0; tries < 2 && result.outcome === 'unclear'; tries += 1) {
      kept.length = 0; // an unclear answer is not kept
      words = await ask();
      if (!isCurrent()) return;
      result = await send(words);
      if (result.outcome === 'unclear' && tries === 0) {
        await speakLines([result.line], lines, isCurrent, () => panel.set('speaking'));
        if (!isCurrent()) return;
      }
    }
    if (!isCurrent()) return;
    if (result.outcome === 'unclear') {
      await finish({ text: t('noReply') });
      return;
    }
    if (result.outcome === 'need_reason') {
      await speakLines([result.line], lines, isCurrent, () => panel.set('speaking'));
      if (!isCurrent()) return;
      const reason = await ask();
      if (!isCurrent()) return;
      result = await send(words, reason);
    }
    if (kept.length) recordings.set(entry.entryId, kept.map((audio) => URL.createObjectURL(audio)));
    await finish(result.line);
  } catch (error) {
    if (!isCurrent()) return;
    notice(error.message);
    showView('employer');
  }
}

// ---- Screen 3: work history ----

async function loadHistory() {
  const month = state.month || state.status.month;
  const employer = state.historyEmployer;
  $('share').replaceChildren();
  picker($('history-picker'), employer, (id) => {
    state.historyEmployer = id;
    showView('history');
  });
  const [history, chain] = await Promise.all([
    api(`/api/history?employer=${employer}&month=${month}&lang=${state.lang}`),
    api('/api/ledger/verify'),
  ]);
  if (state.view !== 'history' || month !== (state.month || state.status.month) || employer !== state.historyEmployer) return;

  $('integrity').hidden = false;
  $('integrity').className = `integrity ${chain.ok ? 'ok' : 'bad'}`;
  $('integrity').replaceChildren(icon(chain.ok ? 'shield' : 'alert'), chain.ok ? t('integrityOk')(chain.count) : t('integrityBad')(chain.brokenSeq));
  $('month-select').replaceChildren(...history.months.map((m) => el('option', { value: m, selected: m === month }, monthLabel(m))));
  showSummary(history.summary);
  const canShare = history.entries.some((e) => e.entryType === 'work' || e.entryType === 'leave');
  if (canShare) $('share').replaceChildren(button(t('share'), 'primary wide', () => shareRecord(employer, month), 'shield'));
  $('history-entries').replaceChildren(...(history.entries.length
    ? history.entries.map(historyEntry)
    : [el('p', { class: 'empty' }, t('noEntries'))]));
}

function showSummary(s) {
  const figure = (label, value) => el('div', {}, el('dt', {}, label), el('dd', {}, String(value)));
  let total = null;
  if (s.inProgress) total = el('p', { class: 'total' }, t('stillOpen'));
  else if (s.entryCount) total = el('p', { class: 'total' }, t(s.amountDue < 0 ? 'overpaid' : 'due'), el('strong', {}, rupees(s.amountDue)));
  $('summary').replaceChildren(el('section', { class: 'card summary' },
    el('h3', {}, t('monthSummary')),
    total,
    s.entryCount > 0 && el('dl', {},
      figure(t('daysWorked'), s.workDays),
      figure(t('paidLeave'), s.paidLeaveDays),
      figure(t('monthlyPay'), rupees(s.monthlyPay)),
      figure(t('advances'), rupees(s.advances)),
      s.payments > 0 && figure(t('payments'), rupees(s.payments)),
      !s.inProgress && s.unpaidAbsences > 0 && figure(t('absences'), `${s.unpaidAbsences} (−${rupees(s.absenceDeduction)})`),
      s.waitingCount > 0 && figure(t('waiting'), s.waitingCount),
      s.disputedCount > 0 && figure(t('differs'), s.disputedCount)),
    el('p', {}, s.line.text),
    button(t('readAloud'), 'primary', () => {
      Voice.unlock();
      startFlow();
      Voice.speak(s.line.text, state.lang);
    }, 'sound')));
}

function historyEntry(entry) {
  const details = [];
  if (entry.workerWords) details.push(el('div', { class: 'account' }, el('b', {}, t('sunitaSaid')), el('p', {}, entry.workerWords)));
  details.push(replyText(entry.reply));
  for (const old of entry.history) {
    details.push(el('div', { class: 'account old' }, el('b', {}, `${t('before')}: ${t(old.status)}`), el('p', {}, [old.words, old.reason].filter(Boolean).join(' · '))));
  }
  const correct = entry.canCorrect && button(t('correct'), 'quiet small', () => {
    Voice.unlock();
    showView('call');
    runCall(entry.entryId);
  }, 'mic');
  return entryCard(entry, ...details, correct);
}

async function shareRecord(employer, month) {
  Voice.unlock();
  const isCurrent = startFlow();
  const box = $('share');
  try {
    const { preview: p, line } = await api('/api/share/preview', { employer, month, lang: state.lang });
    if (!isCurrent()) return;
    const row = (label, value) => el('div', {}, el('dt', {}, label), el('dd', {}, String(value)));
    const lines = el('div', { class: 'lines', 'aria-live': 'polite' });
    const panelBox = el('div');
    let panel = null;
    let tapped = null;
    const tap = (confirmed) => {
      tapped = { confirmed };
      if (panel) panel.finish(tapped);
      Voice.stopAll();
    };
    box.replaceChildren(el('section', { class: 'card share-preview' },
      el('h3', {}, t('shareTitle')),
      el('dl', {},
        row(t('worker'), p.worker), row(t('employer'), p.employerName), row(t('month'), monthLabel(p.month)),
        row(t('daysBoth'), p.daysConfirmed), row(t('leaveBoth'), p.leaveConfirmed),
        row(t('daysWorker'), p.daysRecordedOnly), row(t('daysDisputed'), p.daysDisputed)),
      el('p', { class: 'muted' }, t('shareNote')),
      el('div', { class: 'row' },
        button(t('shareYes'), 'primary', () => tap(true), 'check'),
        button(t('shareNo'), 'quiet', () => tap(false))),
      lines, panelBox));
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });

    let question = line;
    for (let tries = 0; tries < 2; tries += 1) {
      await speakLines([question], lines, isCurrent);
      if (!isCurrent()) return;
      if (!tapped && !panel) panel = new AnswerPanel(panelBox, isCurrent);
      const answer = tapped || await panel.ask();
      if (!isCurrent()) return;
      if (answer.text) addLine(lines, 'Sunita', answer);
      const body = { employer, month, lang: state.lang };
      if (answer.confirmed === undefined) body.words = answer.text;
      else if (answer.confirmed) body.confirmed = true;
      else body.words = 'no';
      const result = await api('/api/certificates', body);
      if (!isCurrent()) return;
      if (result.outcome !== 'unclear') {
        showShareResult(box, result);
        await Voice.speak(result.line.text, state.lang);
        return;
      }
      question = result.line;
    }
    showView('history'); // unclear twice: nothing is shared
  } catch (error) {
    if (!isCurrent()) return;
    notice(error.message);
    showView('history');
  }
}

function showShareResult(box, result) {
  box.replaceChildren(el('section', { class: 'card share-preview' },
    el('p', {}, el('strong', {}, result.line.text)),
    result.outcome === 'created' && el('a', {
      class: 'button primary wide', href: `certificate.html?id=${result.id}`, target: '_blank', rel: 'noopener',
    }, t('openCertificate'))));
}

// ---- Screen 5: simulated counsellor (demo only) ----

async function loadCounsellor() {
  const requests = await api('/api/counsellor/requests');
  if (state.view !== 'counsellor') return;
  const time = (value) => new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
  const next = { new: ['contacted', 'Mark as contacted'], contacted: ['closed', 'Close'] };
  $('counsellor-list').replaceChildren(...(requests.length ? requests.map((request) => el('article', { class: 'card' },
    el('dl', {},
      el('div', {}, el('dt', {}, 'Requested'), el('dd', {}, time(request.requestedAt))),
      el('div', {}, el('dt', {}, 'Safe callback time'), el('dd', {}, time(request.callbackAt))),
      el('div', {}, el('dt', {}, 'Status'), el('dd', {}, request.status))),
    next[request.status] && button(next[request.status][1], 'primary', async () => {
      try {
        await api(`/api/counsellor/requests/${request.id}/status`, { status: next[request.status][0] });
        await loadCounsellor();
      } catch (error) {
        notice(error.message);
      }
    }))) : [el('p', { class: 'empty' }, 'There are no requests.')]));
}

// ---- Demo controls ----

const DEMO_CASES = {
  normal: 'Normal entry', missing: 'Missing detail', noisy: 'Noisy input', no_reply: 'No employer reply',
  dispute: 'Dispute', leave: 'Leave', advance: 'Advance', summary: 'Monthly summary',
  safety_yes: 'Safety: yes', safety_no: 'Safety: no', similar: 'Similar sentence', tamper: 'Tamper test',
};

function setupDemo() {
  $('demo').hidden = false;
  $('demo-buttons').replaceChildren(
    ...Object.entries(DEMO_CASES).map(([name, label]) => button(label, 'demo-case', () => runDemo(name, label))),
    button('Counsellor screen', 'demo-case', () => showView('counsellor')),
    button('Reset demo data', 'demo-case reset', resetDemo),
  );
}

function privacyLine({ ok }) {
  return el('p', { class: ok ? 'good' : 'problem' }, ok
    ? 'No safety data found in employer, history or certificate views ✅'
    : 'Safety data was found in another view ❌');
}

async function withDemoButtons(action) {
  const buttons = [...$('demo-buttons').children];
  buttons.forEach((node) => { node.disabled = true; });
  try {
    await action();
  } catch (error) {
    $('demo-result').replaceChildren(el('p', { class: 'problem' }, error.message));
  } finally {
    buttons.forEach((node) => { node.disabled = false; });
  }
}

const runDemo = (name, label) => withDemoButtons(async () => {
  const result = await api(`/api/demo/run/${name}`, { lang: state.lang });
  const lines = el('div', { class: 'lines' });
  result.steps.forEach((step) => addLine(lines, step.who, step));
  $('demo-result').replaceChildren(el('section', { class: 'card demo-result' },
    el('h3', {}, `${label}: ${result.ok ? 'passed ✅' : 'failed ❌'}`),
    el('p', {}, result.result), lines, privacyLine(result.privacy)));
  refreshView();
});

const resetDemo = () => withDemoButtons(async () => {
  const result = await api('/api/demo/reset', {});
  recordings.forEach((links) => links.forEach((link) => URL.revokeObjectURL(link)));
  recordings.clear();
  $('demo-result').replaceChildren(el('p', { class: 'good' }, 'The demo data has been reset.'), privacyLine(result.privacy));
  if (state.view === 'call') showView('call');
  else refreshView();
});

// Updates the lists without moving the page. A live call is left alone.
function refreshView() {
  const load = { employer: loadEmployer, history: loadHistory, counsellor: loadCounsellor }[state.view];
  if (!load) return;
  startFlow();
  load().catch((error) => notice(error.message));
}

// ---- Start ----

function showChips({ speech, understanding, phone }) {
  const chip = (label, value, fallback) => el('span', { class: `chip ${value === fallback ? '' : 'on'}` },
    `${label}: ${value}`, value === fallback && el('small', {}, 'key not set, using fallback'));
  $('chips').replaceChildren(
    chip('Speech', speech, 'Browser'),
    chip('Understanding', understanding, 'Rules'),
    chip('Phone', phone, 'Simulated'),
  );
}

async function start() {
  try {
    state.status = await api('/api/status');
  } catch {
    state.status = {
      providers: { speech: 'Browser', understanding: 'Rules', phone: 'Simulated' },
      demo: false, month: new Date().toISOString().slice(0, 7), employers: [{ id: 'joshi', name: 'Mrs Joshi' }],
    };
    notice(t('offline'));
  }
  const { providers, demo } = state.status;
  Voice.setup({ sarvam: providers.speech === 'Sarvam AI', notice: noticeOnce });
  showChips(providers);
  $('real-phone').hidden = providers.phone !== 'Twilio';
  $('real-phone').addEventListener('submit', callRealPhone);
  $('change-language').addEventListener('click', showWelcome);
  $('month-select').addEventListener('change', (event) => {
    state.month = event.target.value;
    showView('history');
  });
  document.querySelectorAll('#tabs button').forEach((node) => node.addEventListener('click', () => showView(node.dataset.view)));
  if (demo) setupDemo();

  const saved = loadLanguage();
  if (saved) setLanguage(saved);
  else showWelcome();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

start();
