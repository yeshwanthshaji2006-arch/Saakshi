'use strict';
// Monthly pay. Plain arithmetic on purpose: no AI ever touches money.
//
//   daily rate = monthly pay / agreed days
//   earned     = daily rate x (work days + paid leave days), up to the monthly pay
//   balance    = earned - advances - payments
//
// This gives the same answer at the end of a month as taking a day's pay off
// for each absence. It is also right part way through, and in a first month.

// `entries` must already be limited to one home and one month. `terms` is null
// until both people have agreed, and then no pay is worked out.
function calculatePay({ terms, entries }) {
  const withStatus = (status) => entries.filter((e) => e.status === status);
  const confirmed = withStatus('confirmed');
  const days = (list) => new Set(list.map((e) => e.date));
  const total = (type) => confirmed.filter((e) => e.entryType === type).reduce((sum, e) => sum + e.amount, 0);

  // Count days, not entries: two entries for one day are still one day of work.
  const workDays = days(confirmed.filter((e) => e.entryType === 'work'));
  const leaveDays = days(confirmed.filter((e) => e.entryType === 'leave' && e.paid && !workDays.has(e.date)));
  const advances = total('advance');
  const payments = total('payment');
  const paidDays = workDays.size + leaveDays.size;
  const pay = terms ? {
    monthlyPay: terms.monthlyPay,
    scheduledDays: terms.scheduledDays,
    paidLeaveDays: terms.paidLeaveDays,
    dailyRate: Math.round((terms.monthlyPay / terms.scheduledDays) * 100) / 100,
    earned: Math.round(Math.min(terms.monthlyPay, (terms.monthlyPay / terms.scheduledDays) * paidDays)),
  } : null;

  return {
    terms: pay,
    workDays: workDays.size,
    leaveDays: leaveDays.size,
    hours: Math.round(confirmed.reduce((sum, e) => sum + (e.hours || 0), 0) * 100) / 100,
    advances,
    payments,
    balance: pay ? pay.earned - advances - payments : null,
    counts: {
      confirmed: confirmed.length,
      recorded: withStatus('recorded').length,
      disputed: withStatus('disputed').length,
      private: withStatus('private').length,
    },
  };
}

module.exports = { calculatePay };
