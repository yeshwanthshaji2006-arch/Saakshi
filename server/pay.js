'use strict';
// Monthly pay. Plain arithmetic on purpose: no AI ever touches money.

// `entries` must already be limited to one employer and one month.
function calculatePay({ monthlyPay, scheduledDays, entries }) {
  const confirmed = entries.filter((e) => e.status === 'confirmed');
  const days = (list) => new Set(list.map((e) => e.date));
  const total = (type) => confirmed.filter((e) => e.entryType === type).reduce((sum, e) => sum + e.amount, 0);

  // Count days, not entries: two entries for one day are still one day of work.
  const workDays = days(confirmed.filter((e) => e.entryType === 'work'));
  const leaveDays = days(confirmed.filter((e) => e.entryType === 'leave' && e.paid && !workDays.has(e.date)));
  const unpaidLeaveDays = days(confirmed.filter((e) => e.entryType === 'leave' && !e.paid
    && !workDays.has(e.date) && !leaveDays.has(e.date)));

  const unpaidAbsences = Math.max(0, scheduledDays - workDays.size - leaveDays.size);
  const dailyRate = monthlyPay / scheduledDays;
  const advances = total('advance');
  const payments = total('payment');
  const byStatus = (status) => entries.filter((e) => e.status === status);
  const waiting = byStatus('recorded');
  const disputed = byStatus('disputed');

  return {
    monthlyPay,
    scheduledDays,
    dailyRate: Math.round(dailyRate * 100) / 100,
    workDays: workDays.size,
    paidLeaveDays: leaveDays.size,
    unpaidLeaveDays: unpaidLeaveDays.size,
    unpaidAbsences,
    absenceDeduction: Math.round(dailyRate * unpaidAbsences),
    advances,
    payments,
    amountDue: Math.round(monthlyPay - advances - payments - dailyRate * unpaidAbsences),
    entryCount: entries.length,
    waitingCount: waiting.length,
    waitingDays: days(waiting.filter((e) => e.entryType === 'work' || e.entryType === 'leave')).size,
    disputedCount: disputed.length,
  };
}

module.exports = { calculatePay };
