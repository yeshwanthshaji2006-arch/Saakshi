'use strict';
// Demo history: October 2026 at Mrs Joshi's home. Every day is its own event.

const { addDays } = require('./dates');

const SEED_MONTH = '2026-10';
const PAID_LEAVE = ['2026-10-14', '2026-10-28'];
const HOLIDAY = '2026-10-02'; // Gandhi Jayanti. Sundays are off too, leaving 26 days.
const ADVANCE_DATE = '2026-10-10';

function buildSeed() {
  const items = [];
  let n = 0;
  const add = (date, data, workerWords, replyWords) => {
    n += 1;
    const entryId = `seed-${String(n).padStart(3, '0')}`;
    items.push({
      type: 'entry_created', at: `${date}T13:${String(n).padStart(2, '0')}:00.000Z`, entryId,
      employer: 'joshi', date, task: null, hours: null, amount: null, paid: null, ...data, workerWords,
    });
    items.push({ type: 'employer_confirmed', at: `${date}T15:${String(n).padStart(2, '0')}:00.000Z`, entryId, replyWords });
  };

  for (let date = `${SEED_MONTH}-01`; date.startsWith(SEED_MONTH); date = addDays(date, 1)) {
    const isSunday = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
    if (!isSunday && date !== HOLIDAY) {
      if (PAID_LEAVE.includes(date)) {
        add(date, { entryType: 'leave', paid: true }, 'आज छुट्टी है, जोशी जी के घर, पैसे नहीं कटेंगे', 'हाँ, सही है');
      } else {
        add(date, { entryType: 'work', task: 'cooking', hours: 1.5 }, 'जोशी जी के घर खाना बनाया, डेढ़ घंटा', 'हाँ, सही है');
      }
    }
    if (date === ADVANCE_DATE) {
      add(date, { entryType: 'advance', amount: 1000 }, 'जोशी जी से एक हज़ार रुपये एडवांस लिया', 'हाँ, दिया था');
    }
  }
  return items;
}

module.exports = { buildSeed, SEED_MONTH };
