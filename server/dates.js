'use strict';
// Every date in Saakshi is a calendar day in India. Containers usually run in
// UTC, so the day is worked out from IST (UTC+5:30), never the server clock.

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function todayIST(now = Date.now()) {
  return new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function monthOf(date) {
  return date.slice(0, 7);
}

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function isMonth(value) {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

module.exports = { todayIST, addDays, monthOf, isDate, isMonth };
