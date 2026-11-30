// The signed-in screens. Each one loads live data from the server, and
// redraws when a live update arrives.

import { Voice } from './voice.js';
import {
  LANGS, state, device, t, el, icon, button, api, action, main, saveLang, toast, loadMe, sheet, confirmSheet, field, badge,
  rupees, monthName, dayName, timeName, skeleton, errorScreen, serviceList, isHighContrast, setContrast,
} from './core.js';
import { workerCall, employerCall, termsCall, certificateCall } from './call.js';
import { calendar, payChart, statusChart } from './charts.js';
import { voiceInput, pendingInvite, clearInvite } from './welcome.js';

let drawing = 0;
let selectedDay = null;
let refreshApp = () => {};
let expectCall = () => {};
export const setRefresh = (fn, onExpect) => {
  refreshApp = fn;
  expectCall = onExpect;
};

const isWorker = () => state.user.role === 'worker';
const pageTitle = (title, ...actions) => el('header', { class: 'page-title' }, el('h1', {}, title), el('div', { class: 'actions' }, actions));
const empty = (iconName, text, ...more) => el('div', { class: 'empty' }, icon(iconName), el('p', {}, text), more);

// Draws a screen only if nothing newer has started since.
export async function drawScreen() {
  drawing += 1;
  const mine = drawing;
  const screens = { home: isWorker() ? workerHome : employerInbox, record: recordScreen, homes: homesScreen, me: meScreen };
  const key = `${state.user.id}:${state.view}`;
  if (shownScreen !== key) main().replaceChildren(skeleton());
  try {
    const content = await screens[state.view]();
    if (mine !== drawing || !state.user) return;
    main().replaceChildren(el('div', { class: `screen ${shownScreen === key ? '' : 'enter'}` }, content));
    shownScreen = key;
  } catch (error) {
    if (mine !== drawing || !state.user) return;
    if (shownScreen === key) throw error; // keep what is on screen, and show a message
    main().replaceChildren(errorScreen(error.message, refreshApp));
  }
}
let shownScreen = '';
export const forgetScreen = () => { shownScreen = ''; };

const reply = (fn) => action(async () => {
  Voice.unlock();
  await fn();
});

// ---- Terms waiting for this person's answer ----

function termsAlerts(homes) {
  return homes.filter((home) => home.terms.proposed?.canAnswer).map((home) => el('section', { class: 'alert-card' },
    icon('handshake'),
    el('div', {}, el('strong', {}, t('terms_waiting', { name: home.title })), termsLine(home.terms.proposed)),
    button(t('listen_answer'), 'primary', reply(() => termsCall(home, refreshApp)), 'sound')));
}

function termsLine(terms) {
  return el('p', {}, t('terms_line', {
    pay: rupees(terms.monthlyPay), days: terms.scheduledDays, leave: terms.paidLeaveDays, month: monthName(terms.fromMonth),
  }));
}

// ---- Worker: call ----

export async function giveMissedCall(phone = false, check = false) {
  Voice.unlock();
  const { mode } = await api('call/missed', { device, phone, check });
  toast(t(mode === 'phone' ? 'phone_ringing' : 'calling_back'));
  if (mode === 'app') expectCall();
}

export function startWorkerCall(entryId, check = false) {
  workerCall({ entryId, check, onEnd: (result) => {
    if (result?.savedIds?.length) toast(t('saved_count', { n: result.savedIds.length }), 'good');
    refreshApp();
  } });
}

async function workerHome() {
  const { homes } = state;
  if (!homes.length) {
    return [
      el('section', { class: 'first-step' }, icon('home'),
        el('h1', {}, t('hello', { name: state.user.name })),
        el('p', {}, t('first_home')),
        button(t('add_home'), 'primary big', addHomeSheet, 'plus')),
    ];
  }
  const records = await Promise.all(homes.map((home) => api(`homes/${home.id}/record?lang=${state.lang}`)));
  const callStatus = el('p', { class: 'call-now', role: 'status' });
  const today = records.flatMap((record, i) => record.entries
    .filter((entry) => entry.date === record.today)
    .map((entry) => ({ entry, home: homes[i] })));
  return [
    ...termsAlerts(homes),
    el('div', { class: 'home-grid' },
      el('section', { class: 'call-card' },
        el('h1', {}, t('hello', { name: state.user.name })),
        el('p', {}, t(state.canPhone ? 'call_text_phone' : 'call_text')),
        el('button', { type: 'button', class: 'call-button', onclick: action(async (event, target) => {
          target.classList.add('is-ringing');
          callStatus.textContent = t('calling_back');
          try {
            await giveMissedCall(state.canPhone);
            if (state.canPhone) callStatus.textContent = t('phone_ringing');
            await new Promise((resolve) => { setTimeout(resolve, 2500); });
          } finally {
            target.classList.remove('is-ringing');
            callStatus.textContent = '';
          }
        }) }, icon('phone'), el('span', {}, t(state.canPhone ? 'ring_phone' : 'missed_call'))),
        callStatus,
        state.canPhone
          ? button(t('call_in_app'), 'ghost', action(() => giveMissedCall()), 'mic')
          : el('small', { lang: 'en' }, `Phone: ${state.status.providers.phone}`)),
      el('section', { class: 'panel' },
        el('h2', {}, t('today')),
        today.length
          ? el('ul', { class: 'entry-list' }, today.map(({ entry, home }) => entryRow(entry, home)))
          : empty('calendar', t('today_empty')))),
    el('section', {},
      el('h2', {}, monthName(state.month)),
      el('div', { class: 'cards' }, homes.map((home, i) => homeSummary(home, records[i])))),
  ];
}

function openRecord(homeId, month = state.month, day = null) {
  Object.assign(state, { view: 'record', recordHome: homeId, recordMonth: month });
  selectedDay = day;
  refreshApp();
  window.scrollTo(0, 0);
}

function homeSummary(home, { pay }) {
  return el('button', { type: 'button', class: 'panel home-card', onclick: () => openRecord(home.id) },
    el('span', { class: 'home-name' }, icon('home'), el('strong', {}, home.title)),
    el('span', { class: 'home-stats' },
      el('span', {}, el('b', {}, String(pay.workDays)), t('days_confirmed')),
      el('span', {}, el('b', {}, pay.balance === null ? '—' : rupees(pay.balance)), t(pay.balance === null ? 'no_terms_short' : 'pay_balance'))),
    statusChart(pay.counts) || el('span', { class: 'muted' }, t('no_entries')));
}

// ---- Entries ----

const TYPE_ICONS = { work: 'task', leave: 'leaf', advance: 'rupee', payment: 'rupee' };
const EVENT_NAMES = ['entry_created', 'entry_shared', 'worker_corrected', 'employer_confirmed', 'employer_disputed'];

function replyBlock(item, old = false) {
  return el('div', { class: `said ${old ? 'old' : ''}` },
    el('b', {}, t(old ? 'earlier_reply' : 'employer_said', { status: t(`status_${item.status}`) })),
    item.words && el('p', {}, `“${item.words}”`),
    item.reason && el('p', {}, `${t('reason')}: “${item.reason}”`),
    el('small', {}, `${timeName(item.at)} · ${t(item.typed ? 'typed' : 'spoken')}`));
}

function showEntry(entry, home) {
  const { close } = sheet(t('entry'),
    el('div', { class: 'entry-top' }, el('strong', {}, `${home.title}: ${entry.text}`), badge(entry.status)),
    state.lang !== 'en' && el('p', { class: 'muted', lang: 'en' }, entry.english),
    entry.workerWords && el('div', { class: 'said' }, el('b', {}, t('you_said')), el('p', {}, `“${entry.workerWords}”`)),
    entry.reply && replyBlock({ ...entry.reply, status: entry.status }),
    entry.history.map((item) => replyBlock(item, true)).reverse(),
    el('div', { class: 'actions' },
      isWorker() && entry.status === 'private' && home.linked && button(t('ask_employer', { name: home.title }), 'primary', action(async () => {
        await api(`entries/${entry.entryId}/share`, {});
        close();
        toast(t('asked', { name: home.title }), 'good');
        refreshApp();
      }), 'send'),
      entry.canCorrect && button(t('correct_voice'), 'quiet', reply(async () => {
        close();
        startWorkerCall(entry.entryId);
      }), 'mic'),
      isWorker() && entry.status === 'recorded' && home.canPhone && button(t('phone_employer', { name: home.title }), 'primary', action(async () => {
        await api(`entries/${entry.entryId}/phone`, {});
        toast(t('phone_calling', { name: home.title }), 'good');
      }), 'phone'),
      !isWorker() && entry.status === 'recorded' && button(t('listen_answer'), 'primary', reply(async () => {
        close();
        answerEntry(entry.entryId, home.title);
      }), 'sound'),
      !isWorker() && entry.status === 'confirmed' && button(t('dispute_now'), 'quiet', reply(async () => {
        close();
        answerEntry(entry.entryId, home.title, true);
      }), 'alert')),
    entry.timeline && el('details', { class: 'timeline' }, el('summary', {}, t('timeline')),
      el('ol', {}, entry.timeline.filter((event) => EVENT_NAMES.includes(event.type)).map((event) => el('li', {},
        el('strong', {}, t(`event_${event.type}`)),
        el('small', {}, `${timeName(event.at)} · #${event.seq}`),
        el('code', {}, event.hash.slice(0, 16)))))));
}

function entryRow(entry, entryHome, showHome = true) {
  const home = entryHome || state.homes.find((item) => item.id === entry.home);
  return el('li', {}, el('button', { type: 'button', class: 'entry', onclick: () => showEntry(entry, home) },
    el('span', { class: `entry-icon ${entry.status}` }, icon(TYPE_ICONS[entry.entryType])),
    el('span', { class: 'entry-text' },
      el('strong', {}, entry.text),
      el('small', {}, showHome ? home.title : t(`type_${entry.entryType}`))),
    badge(entry.status)));
}

// ---- Employer: inbox ----

export function answerEntry(entryId, title, dispute = false) {
  employerCall({ entryId, title, dispute, onEnd: refreshApp });
}

async function employerInbox() {
  const { homes } = state;
  const invited = pendingInvite();
  const items = await api(`inbox?lang=${state.lang}`);
  return [
    invited && el('section', { class: 'alert-card' }, icon('link'),
      el('div', {}, el('strong', {}, t('invited', { name: invited.workerName })), el('p', {}, t('invite_text'))),
      button(t('accept_invite'), 'primary', action(async () => {
        await api('invites/accept', { code: invited.code });
        clearInvite();
        toast(t('linked', { name: invited.workerName }), 'good');
        refreshApp();
      }), 'check')),
    ...termsAlerts(homes),
    pageTitle(t('inbox')),
    el('p', { class: 'lead' }, t('inbox_text')),
    items.length
      ? el('div', { class: 'cards' }, items.map((entry) => el('article', { class: 'panel inbox-card' },
        el('p', { class: 'who' }, icon('person'), el('strong', {}, entry.workerName)),
        el('h2', {}, entry.text),
        state.lang !== 'en' && el('p', { class: 'muted', lang: 'en' }, entry.english),
        button(t('listen_answer'), 'primary wide', reply(async () => answerEntry(entry.entryId, entry.workerName)), 'sound'),
        el('div', { class: 'yes-no', role: 'group', 'aria-label': t('or_tap') },
          button(t('yes'), 'yes-btn', action(() => tapReply(entry, [t('yes')])), 'check'),
          button(t('no'), 'no-btn', () => askReason(entry), 'close')))))
      : empty('check', t(homes.length ? 'inbox_empty' : 'inbox_no_worker')),
    !homes.length && !invited && joinForm(),
  ];
}

// The Yes and No buttons are a backup for voice. They follow the same steps,
// and the record says the reply was tapped, not spoken.
async function tapReply(entry, answers) {
  let result = await api('reply/start', { lang: state.lang, entryId: entry.entryId });
  for (const text of answers) result = await api('reply/turn', { sessionId: result.sessionId, text, typed: true });
  toast(result.lines.at(-1).text, result.outcome === 'confirmed' ? 'good' : '');
  refreshApp();
}

function askReason(entry) {
  const { input, node } = voiceInput({ maxLength: 400, 'aria-label': t('what_is_wrong') });
  const { close } = sheet(t('what_is_wrong'), el('p', {}, entry.text), el('form', {
    class: 'form',
    onsubmit: action(async () => {
      await tapReply(entry, [t('no'), input.value.trim()]);
      close();
    }),
  }, field(t('reason'), node), el('button', { type: 'submit', class: 'btn primary big wide' }, t('send'))));
}

function joinForm() {
  const input = el('input', { type: 'text', required: true, maxLength: 14, autocomplete: 'off', class: 'code-input' });
  return el('form', {
    class: 'panel form',
    onsubmit: action(async () => {
      await api('invites/accept', { code: input.value });
      refreshApp();
    }),
  }, field(t('invite_code'), input, t('invite_code_hint')), el('button', { type: 'submit', class: 'btn primary' }, t('accept_invite')));
}

// ---- Record: pay, calendar and entries ----

function homePicker(home) {
  return el('div', { class: 'picker', role: 'group', 'aria-label': t('homes') }, state.homes.map((item) => el('button', {
    type: 'button', 'aria-pressed': String(item.id === home.id), onclick: () => openRecord(item.id, state.recordMonth || state.month),
  }, item.title)));
}

async function recordScreen() {
  const home = state.homes.find((h) => h.id === state.recordHome);
  if (!home) return [pageTitle(t('record')), empty('calendar', t(isWorker() ? 'first_home' : 'inbox_no_worker'))];
  const month = state.recordMonth || state.month;
  const [record, chain] = await Promise.all([
    api(`homes/${home.id}/record?month=${month}&lang=${state.lang}`),
    isWorker() ? api('record/verify') : null,
  ]);
  const { pay } = record;
  const pickDay = (day) => {
    selectedDay = day;
    refreshApp();
  };
  const entries = selectedDay ? record.entries.filter((e) => e.date === selectedDay) : record.entries;
  const canCertify = isWorker() && record.entries.some((e) => e.status !== 'private' && (e.entryType === 'work' || e.entryType === 'leave'));

  return [
    pageTitle(t('record'), button(t('read_aloud'), 'primary', action(async () => {
      Voice.unlock();
      await Voice.speak(record.line.text, state.lang);
    }), 'sound')),
    el('div', { class: 'filters' },
      homePicker(home),
      el('select', { 'aria-label': t('month'), onchange: (event) => openRecord(home.id, event.target.value) },
        [...new Set([month, ...record.months])].sort().reverse().map((m) => el('option', { value: m, selected: m === month }, monthName(m))))),
    el('section', { class: 'summary-card' },
      el('div', { class: 'summary-top' }, el('h2', {}, monthName(month)),
        chain && el('p', { class: `integrity ${chain.ok ? 'ok' : 'bad'}`, role: 'status' }, icon(chain.ok ? 'shield' : 'alert'),
          el('span', {}, el('strong', {}, t(chain.ok ? 'integrity_ok' : 'integrity_bad', { n: chain.brokenSeq })),
            chain.ok && el('small', {}, t('integrity_count', { n: chain.count }))))),
      el('dl', { class: 'summary-numbers' },
        tile(t('days_worked'), pay.workDays),
        tile(t('leave_short'), pay.leaveDays),
        tile(t('pay_advances'), rupees(pay.advances)),
        el('div', { class: 'pay-hero' }, el('dt', {}, t(pay.balance < 0 ? 'pay_over' : month < record.today.slice(0, 7) ? 'amount_due' : 'pay_balance')),
          el('dd', {}, el('strong', {}, pay.balance === null ? '—' : rupees(Math.abs(pay.balance))))))),
    el('div', { class: 'record-grid' },
      el('section', { class: 'panel' }, el('h2', {}, t('pay_title')),
        pay.terms ? payChart(pay) : empty('handshake', t('no_terms'), button(t('set_terms'), 'primary', () => termsSheet(home), 'handshake'))),
      el('section', { class: 'panel' }, el('h2', {}, t('calendar')),
        calendar(record, selectedDay, pickDay),
        el('dl', { class: 'tiles' },
          tile(t('days_confirmed'), pay.workDays),
          tile(t('leave_used'), pay.terms ? `${pay.leaveDays} / ${pay.terms.paidLeaveDays}` : pay.leaveDays),
          tile(t('hours'), pay.hours)))),
    el('section', { class: 'panel' },
      el('div', { class: 'section-top' }, el('h2', {}, selectedDay ? dayName(selectedDay) : t('entries')),
        selectedDay && button(t('show_all'), 'quiet small', () => pickDay(null))),
      !selectedDay && statusChart(pay.counts),
      entries.length
        ? [...new Set(entries.map((entry) => entry.date))].map((date) => el('div', { class: 'day-group' },
          el('h3', {}, dayName(date)),
          el('ul', { class: 'entry-list' }, entries.filter((entry) => entry.date === date).map((entry) => entryRow(entry, null, false)))))
        : empty('calendar', t('no_entries'))),
    canCertify && el('section', { class: 'panel certify' },
      icon('certificate'), el('div', {}, el('h2', {}, t('certificate')), el('p', {}, t('certificate_text'))),
      button(t('make_certificate'), 'primary', action(() => certificateSheet(home, month)), 'send')),
  ];
}

const tile = (label, value) => el('div', {}, el('dt', {}, label), el('dd', {}, String(value)));

async function certificateSheet(home, month) {
  const { preview: p, line } = await api('certificates/preview', { homeId: home.id, month, lang: state.lang });
  const row = (label, value) => el('div', {}, el('dt', {}, label), el('dd', {}, String(value)));
  const { close } = sheet(t('certificate_preview'),
    el('dl', { class: 'figures' },
      row(t('role_worker'), p.worker), row(t('role_employer'), p.home), row(t('month'), monthName(p.month)),
      row(t('cert_days'), p.daysConfirmed), row(t('cert_leave'), p.leaveConfirmed),
      row(t('cert_waiting'), p.daysWaiting), row(t('cert_disputed'), p.daysDisputed)),
    el('p', { class: 'note' }, icon('lock'), t('certificate_note')),
    button(t('continue_voice'), 'primary wide', reply(async () => {
      close();
      certificateCall({ homeId: home.id, month, line, onEnd: (result) => {
        refreshApp();
        if (result?.outcome === 'created') showCertificateReady(result.id);
      } });
    }), 'mic'));
}

function showCertificateReady(id) {
  sheet(t('certificate_ready'), el('p', {}, t('certificate_cancel_note')),
    el('a', { class: 'btn primary wide', href: `certificate.html?id=${id}`, target: '_blank', rel: 'noopener' }, icon('certificate'), el('span', {}, t('open_certificate'))));
}

// ---- Homes, invites and terms ----

function homesScreen() {
  return [
    pageTitle(t('homes'), isWorker() && button(t('add_home'), 'primary', addHomeSheet, 'plus')),
    state.homes.length
      ? el('div', { class: 'cards wide-cards' }, state.homes.map(homeCard))
      : empty('home', t(isWorker() ? 'first_home' : 'inbox_no_worker')),
    !isWorker() && joinForm(),
  ];
}

function homeCard(home) {
  const { agreed, upcoming, proposed } = home.terms;
  return el('article', { class: 'panel' },
    el('div', { class: 'entry-top' }, el('h2', {}, icon(isWorker() ? 'home' : 'person'), home.title),
      isWorker() && el('span', { class: `link-state ${home.linked ? 'on' : ''}` }, icon(home.linked ? 'link' : 'lock'),
        home.linked ? t('linked_to', { name: home.employerName }) : t('not_linked'))),
    el('div', { class: 'terms' }, el('h3', {}, t('terms_title')),
      agreed ? [termsLine(agreed), el('p', { class: 'agreed' }, icon('check'), t('terms_agreed', { date: timeName(agreed.answeredAt) }))]
        : el('p', { class: 'muted' }, t('no_terms')),
      upcoming && el('div', { class: 'pending' }, el('strong', {}, t('terms_next')), termsLine(upcoming)),
      proposed && el('div', { class: 'pending' }, el('strong', {}, t(proposed.canAnswer ? 'terms_need_you' : 'terms_sent')), termsLine(proposed))),
    isWorker() && home.linked && field(t('sharing'), el('select', {
      onchange: action(async (event) => {
        await api(`homes/${home.id}/sharing`, { sharing: event.target.value });
        toast(t('saved'), 'good');
        refreshApp();
      }),
    }, ['ask', 'always', 'private'].map((value) => el('option', { value, selected: value === home.sharing }, t(`sharing_${value}`))))),
    el('div', { class: 'actions' },
      proposed?.canAnswer && button(t('listen_answer'), 'primary', reply(() => termsCall(home, refreshApp)), 'sound'),
      !home.linked && button(t('invite_employer'), 'primary', action(() => inviteSheet(home)), 'link'),
      home.linked && button(t(agreed ? 'change_terms' : 'set_terms'), 'quiet', () => termsSheet(home), 'handshake'),
      button(t('open_record'), 'quiet', () => openRecord(home.id), 'calendar'),
      home.linked && button(t('unlink'), 'text-danger', () => confirmSheet(t('unlink'), t('unlink_text', { name: home.title }), t('unlink'), async () => {
        await api(`homes/${home.id}/unlink`, {});
        refreshApp();
      }))));
}

function addHomeSheet() {
  let spokenName = null;
  const { input, node } = voiceInput({ maxLength: 40 }, (words) => { spokenName = words.slice(0, 40); });
  const { close } = sheet(t('add_home'), el('form', {
    class: 'form',
    onsubmit: action(async () => {
      const { id } = await api('homes', { name: input.value, spokenName });
      close();
      await loadMe();
      refreshApp();
      inviteSheet(state.homes.find((home) => home.id === id)).catch((error) => toast(error.message, 'bad'));
    }),
  }, field(t('home_name'), node, t('home_name_hint')), el('button', { type: 'submit', class: 'btn primary big wide' }, t('save'))));
}

async function inviteSheet(home) {
  const { code, url, qr } = await api(`homes/${home.id}/invite`, {});
  const message = t('invite_message', { name: state.user.name });
  sheet(t('invite_employer'),
    el('p', {}, t('invite_how', { name: home.title })),
    el('img', { class: 'invite-qr', src: qr, alt: t('invite_qr'), width: 220, height: 220 }),
    el('p', { class: 'invite-code' }, `${code.slice(0, 5)}-${code.slice(5)}`),
    el('div', { class: 'actions' },
      navigator.share && button(t('share_link'), 'primary', action(async () => {
        try {
          await navigator.share({ title: 'Saakshi', text: message, url });
        } catch (error) {
          if (error.name !== 'AbortError') throw new Error(t('error'));
        }
      }), 'send'),
      button(t('copy_link'), navigator.share ? 'quiet' : 'primary', action(async () => {
        await copyText(url);
        toast(t('copied'), 'good');
      }), 'link')),
    el('p', { class: 'note' }, icon('lock'), t('invite_note')));
}

async function copyText(text) {
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const box = el('textarea', { value: text, class: 'off-screen' }); // plain http pages
  (document.querySelector('dialog[open]') || document.body).append(box);
  box.select();
  document.execCommand('copy');
  box.remove();
}

function termsSheet(home) {
  const { agreed } = home.terms;
  const number = (value, min, max) => el('input', { type: 'number', inputMode: 'numeric', required: true, step: '1', min, max, value: value ?? '' });
  const pay = number(agreed?.monthlyPay, '1', '500000');
  const days = number(agreed?.scheduledDays, '1', '31');
  const leave = number(agreed?.paidLeaveDays, '0', '31');
  const { close } = sheet(t('terms_title'), el('form', {
    class: 'form',
    onsubmit: action(async () => {
      await api(`homes/${home.id}/terms`, { monthlyPay: Number(pay.value), scheduledDays: Number(days.value), paidLeaveDays: Number(leave.value) });
      close();
      toast(t('terms_sent'), 'good');
      refreshApp();
    }),
  }, home.linked ? [
    el('p', {}, t('terms_text', { name: home.title })),
    field(t('terms_pay'), pay), field(t('terms_days'), days, t('terms_days_hint')), field(t('terms_leave'), leave, t('terms_leave_hint')),
    agreed && el('p', { class: 'note' }, icon('calendar'), t('terms_later')),
    el('button', { type: 'submit', class: 'btn primary big wide' }, t('terms_send')),
  ] : [
    el('p', {}, t('terms_need_link')),
    button(t('invite_employer'), 'primary wide', action(async () => {
      close();
      await inviteSheet(home);
    }), 'link'),
  ]));
}

// ---- Me ----

async function meScreen() {
  const { user } = state;
  const certificates = isWorker() ? await api('certificates') : [];
  return [
    pageTitle(user.name),
    el('div', { class: 'profile' }, el('span', { class: 'avatar', 'aria-hidden': 'true' }, [...user.name][0]),
      el('p', {}, el('strong', {}, t(`role_${user.role}`)), el('span', { class: 'muted' }, user.phone || 'Demo account'))),
    el('div', { class: 'cards wide-cards' },
      el('section', { class: 'panel form' }, el('h2', {}, t('language')),
        el('div', { class: 'picker' }, Object.entries(LANGS).map(([lang, name]) => el('button', {
          type: 'button', lang, 'aria-pressed': String(lang === state.lang),
          onclick: action(async () => {
            await api('me/settings', { lang });
            saveLang(lang);
            refreshApp();
          }),
        }, name))),
        el('label', { class: 'check' },
          el('input', { type: 'checkbox', checked: isHighContrast(), onchange: (event) => setContrast(event.target.checked) }),
          el('span', {}, t('high_contrast'))),
        state.canPhone && el('label', { class: 'check' },
          el('input', { type: 'checkbox', checked: user.phoneCalls, onchange: action((event) => api('me/settings', { phoneCalls: event.target.checked }).then(refreshApp)) }),
          el('span', {}, t('phone_calls'))),
        state.canPhone && isWorker() && [el('p', { class: 'muted' }, t('check_text')),
          button(t('check_call'), 'quiet', action(() => giveMissedCall(true, true)), 'phone')],
        state.canPhone && el('p', { class: 'note' }, t('phone_note'))),
      isWorker() && el('section', { class: 'panel' }, el('h2', {}, t('my_certificates')),
        certificates.length ? el('ul', { class: 'plain-list' }, certificates.map(certificateRow)) : el('p', { class: 'muted' }, t('no_certificates'))),
      el('section', { class: 'panel' }, el('h2', {}, t('services')), el('ul', { class: 'service-list' }, serviceList())),
      isWorker() && state.status.supportOn && el('section', { class: 'panel' }, el('h2', {}, t('support'), el('span', { class: 'practice-tag' }, t('practice_only'))),
        el('p', {}, t('support_text')), button(t('open_settings'), 'quiet', supportSheet, 'lock')),
      el('section', { class: 'panel' }, el('h2', {}, t('my_data')), el('p', {}, t('my_data_text')),
        el('div', { class: 'actions' },
          el('a', { class: 'btn quiet', href: '/api/me/export', download: 'saakshi-my-data.json' }, icon('download'), el('span', {}, t('download'))),
          el('a', { class: 'btn quiet', href: 'mic.html' }, icon('mic'), el('span', {}, t('voice_check'))),
          el('a', { class: 'btn quiet', href: 'check.html' }, icon('shield'), el('span', {}, t('system_check'))),
          button(t('sign_out'), 'quiet', action(async () => {
            await api('auth/signout', {});
            window.location.reload();
          }), 'exit'),
          !user.demo && button(t('delete_account'), 'text-danger', deleteSheet)))),
  ];
}

function certificateRow(certificate) {
  return el('li', {},
    el('a', { href: `certificate.html?id=${certificate.id}`, target: '_blank', rel: 'noopener' }, `${certificate.home}, ${monthName(certificate.month)}`),
    button(t('cancel_certificate'), 'text-danger', () => confirmSheet(t('cancel_certificate'), t('cancel_certificate_text'), t('cancel_certificate'), async () => {
      await api(`certificates/${certificate.id}/cancel`, {});
      refreshApp();
    })));
}

const pinInput = () => el('input', { type: 'password', inputMode: 'numeric', maxLength: 6, required: true, autocomplete: 'off' });

// This form is always blank and always replies the same way. Someone looking
// at the phone cannot tell whether support is on, or what the sentence is.
function supportSheet() {
  const first = voiceInput({ maxLength: 200 });
  const again = voiceInput({ maxLength: 200 });
  const phone = el('input', { type: 'tel', required: true, maxLength: 15, autocomplete: 'off' });
  const time = el('input', { type: 'time', required: true });
  const pin = pinInput();
  const offPin = pinInput();
  const done = () => {
    close();
    toast(t('saved'), 'good');
  };
  const { close } = sheet(t('support'),
    el('p', { class: 'practice' }, icon('alert'), el('strong', {}, t('support_practice'))),
    el('p', {}, t('support_how')),
    el('form', {
      class: 'form',
      onsubmit: action(async () => {
        await api('support', { pin: pin.value, sentence: first.input.value, again: again.input.value, phone: phone.value, time: time.value });
        done();
      }),
    },
    field(t('support_sentence'), first.node, t('support_sentence_hint')),
    field(t('support_again'), again.node),
    field(t('support_phone'), phone),
    field(t('support_time'), time),
    field(t('your_pin'), pin),
    el('button', { type: 'submit', class: 'btn primary wide' }, t('save'))),
    el('details', {}, el('summary', {}, t('support_off')), el('form', {
      class: 'form',
      onsubmit: action(async () => {
        await api('support/off', { pin: offPin.value });
        done();
      }),
    }, field(t('your_pin'), offPin), el('button', { type: 'submit', class: 'btn quiet wide' }, t('support_off')))));
}

function deleteSheet() {
  const pin = pinInput();
  sheet(t('delete_account'), el('p', {}, t(isWorker() ? 'delete_text_worker' : 'delete_text_employer')), el('form', {
    class: 'form',
    onsubmit: action(async () => {
      await api('me/delete', { pin: pin.value });
      window.location.reload();
    }),
  }, field(t('your_pin'), pin), el('button', { type: 'submit', class: 'btn danger wide' }, t('delete_account'))));
}
