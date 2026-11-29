// Charts of the real saved record. Every colour also has an icon or a label,
// and every figure in a chart is also shown as text.

import { el, icon, state, t, rupees, dayName, statusIcon } from './core.js';

// When a day has several entries, show the one that most needs attention.
const PRIORITY = ['disputed', 'recorded', 'confirmed', 'private'];
const LEGEND_ORDER = ['confirmed', 'recorded', 'disputed', 'private'];
const daySeries = [
  { key: 'advances', className: 'series-1' },
  { key: 'payments', className: 'series-2' },
  { key: 'balance', className: 'series-3' },
];

function legend(items) {
  return el('ul', { class: 'legend' }, items.map(({ className, label, mark }) => (
    el('li', {}, mark || el('i', { class: `swatch ${className}` }), label))));
}

// A short label that appears on hover, keyboard focus or touch.
function withTip(node, text) {
  const tip = document.getElementById('tip');
  const show = () => {
    const box = node.getBoundingClientRect();
    tip.textContent = text;
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    const middle = box.left + box.width / 2;
    tip.style.left = `${Math.min(Math.max(middle, half + 8), document.documentElement.clientWidth - half - 8)}px`;
    tip.style.top = `${Math.max(8, box.top - tip.offsetHeight - 8)}px`;
  };
  const hide = () => { tip.hidden = true; };
  node.addEventListener('pointerenter', show);
  node.addEventListener('focus', show);
  for (const event of ['pointerleave', 'blur', 'click']) node.addEventListener(event, hide);
  return node;
}

// ---- The month, one square for each day ----

export function calendar(record, selectedDay, onPick) {
  const [year, month] = record.month.split('-').map(Number);
  const dayCount = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const firstWeekday = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7; // Monday first
  const weekday = new Intl.DateTimeFormat(`${state.lang}-IN`, { weekday: 'narrow', timeZone: 'UTC' });
  const headings = Array.from({ length: 7 }, (_, i) => (
    el('span', { class: 'cal-head', 'aria-hidden': 'true' }, weekday.format(new Date(Date.UTC(2024, 0, 1 + i))))));

  const cells = Array.from({ length: dayCount }, (_, i) => {
    const date = `${record.month}-${String(i + 1).padStart(2, '0')}`;
    const entries = record.entries.filter((e) => e.date === date);
    const isToday = date === record.today;
    const column = i === 0 ? `start-${firstWeekday + 1}` : '';
    if (!entries.length) {
      return el('span', { class: `day ${column} ${date > record.today ? 'future' : ''} ${isToday ? 'today' : ''}` }, String(i + 1));
    }
    const status = PRIORITY.find((s) => entries.some((e) => e.status === s));
    const onlyLeave = entries.every((e) => e.entryType === 'leave');
    const summary = entries.map((e) => `${e.text} (${t(`status_${e.status}`)})`).join('; ');
    return withTip(el('button', {
      type: 'button',
      class: `day ${column} has ${status} ${isToday ? 'today' : ''}`,
      'aria-pressed': String(date === selectedDay),
      'aria-label': `${dayName(date)}: ${summary}`,
      onclick: () => onPick(date === selectedDay ? null : date),
    }, el('span', {}, String(i + 1)), onlyLeave ? icon('leaf') : statusIcon(status)), summary);
  });

  const shown = LEGEND_ORDER.filter((status) => status !== 'private' || state.user.role === 'worker');
  return el('div', { class: 'calendar-box' },
    el('div', { class: 'calendar' }, headings, cells),
    legend([
      ...shown.map((status) => ({ mark: el('i', { class: `swatch ${status}` }, statusIcon(status)), label: t(`status_${status}`) })),
      { mark: el('i', { class: 'swatch plain' }, icon('leaf')), label: t('leave_day') },
    ]));
}

// ---- Where the money earned so far has gone ----

export function payChart(pay) {
  const { terms, balance } = pay;
  const parts = daySeries.map((s) => ({ ...s, value: pay[s.key], label: t(`pay_${s.key}`) })).filter((s) => s.value > 0);
  const canDraw = terms.earned > 0 && balance >= 0;
  const bar = canDraw && el('div', {
    class: 'split',
    role: 'img',
    'aria-label': parts.map((p) => `${p.label}: ${rupees(p.value)}`).join(', '),
  }, parts.map((part) => {
    const share = part.value / terms.earned;
    const block = el('span', { class: part.className }, share >= 0.22 ? rupees(part.value) : '');
    block.style.flexGrow = String(part.value);
    return withTip(block, `${part.label}: ${rupees(part.value)} (${Math.round(share * 100)}%)`);
  }));
  const progress = Math.min(100, Math.round((terms.earned / terms.monthlyPay) * 100));
  const fill = el('span', {});
  fill.style.width = `${progress}%`;
  const row = (label, value, className) => el('div', {}, el('dt', {}, className && el('i', { class: `swatch ${className}` }), label), el('dd', {}, value));

  return el('div', { class: 'pay' },
    el('div', { class: 'pay-hero' },
      el('p', {}, t(balance < 0 ? 'pay_over' : 'pay_balance')),
      el('strong', {}, rupees(Math.abs(balance)))),
    bar,
    el('dl', { class: 'figures' },
      row(t('pay_earned'), rupees(terms.earned)),
      row(t('pay_advances'), rupees(pay.advances), canDraw && 'series-1'),
      row(t('pay_payments'), rupees(pay.payments), canDraw && 'series-2'),
      balance >= 0 && row(t('pay_balance'), rupees(balance), canDraw && 'series-3')),
    el('div', { class: 'progress-box' },
      el('p', {}, t('pay_progress', { earned: rupees(terms.earned), total: rupees(terms.monthlyPay) })),
      el('div', { class: 'progress', role: 'img', 'aria-label': `${progress}%` }, fill)),
    el('p', { class: 'note' }, t('pay_how', { rate: `₹${terms.dailyRate.toLocaleString('en-IN')}`, days: pay.workDays + pay.leaveDays })));
}

// ---- How many entries are confirmed, waiting, disputed or private ----

export function statusChart(counts) {
  const statuses = ['confirmed', 'recorded', 'disputed', ...(state.user.role === 'worker' ? ['private'] : [])];
  const total = statuses.reduce((sum, status) => sum + counts[status], 0);
  if (!total) return null;
  const items = statuses.map((status) => ({ status, count: counts[status], label: t(`status_${status}`) }));
  return el('div', { class: 'status-chart' },
    el('div', { class: 'thin-split', role: 'img', 'aria-label': items.map((i) => `${i.label}: ${i.count}`).join(', ') },
      items.filter((item) => item.count).map((item) => {
        const block = el('span', { class: item.status });
        block.style.flexGrow = String(item.count);
        return withTip(block, `${item.label}: ${item.count}`);
      })),
    el('ul', { class: 'status-counts' }, items.map((item) => (
      el('li', {}, el('i', { class: `swatch ${item.status}` }, statusIcon(item.status)), el('strong', {}, String(item.count)), item.label)))));
}
