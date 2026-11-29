'use strict';
// Every line Haazri speaks, in Hindi, Tamil and English. Native script is used
// because Hindi and Tamil voices read it far better than Roman spelling.
// (The reserved safety question is kept apart, in safety.js.)

const { toWords, hoursToWords } = require('./numbers');
const { addDays } = require('./dates');

const LANGS = ['hi', 'ta', 'en'];
const asLang = (lang) => (LANGS.includes(lang) ? lang : 'hi');

const NAMES = {
  hi: { joshi: 'जोशी जी', sharma: 'शर्मा जी', mehta: 'मेहता जी', sunita: 'सुनीता' },
  ta: { joshi: 'ஜோஷி அம்மா', sharma: 'ஷர்மா அம்மா', mehta: 'மேத்தா ஐயா', sunita: 'சுனிதா' },
  en: { joshi: 'Mrs Joshi', sharma: 'Mrs Sharma', mehta: 'Mr Mehta', sunita: 'Sunita' },
};

const TASK_NAMES = {
  hi: { cooking: 'खाना', cleaning: 'सफ़ाई', dishes: 'बर्तन', laundry: 'कपड़े', childcare: 'बच्चे की देखभाल' },
  ta: { cooking: 'சமையல்', cleaning: 'சுத்தம்', dishes: 'பாத்திரம்', laundry: 'துணி', childcare: 'குழந்தை பராமரிப்பு' },
  en: { cooking: 'cooking', cleaning: 'cleaning', dishes: 'dishes', laundry: 'laundry', childcare: 'childcare' },
};

const TASKS_DONE = {
  hi: { cooking: 'खाना बनाया', cleaning: 'सफ़ाई की', dishes: 'बर्तन धोए', laundry: 'कपड़े धोए', childcare: 'बच्चे की देखभाल की' },
  ta: { cooking: 'சமையல் செய்தார்', cleaning: 'சுத்தம் செய்தார்', dishes: 'பாத்திரம் கழுவினார்', laundry: 'துணி துவைத்தார்', childcare: 'குழந்தையைப் பார்த்துக்கொண்டார்' },
  en: { cooking: 'cooked', cleaning: 'cleaned', dishes: 'washed the dishes', laundry: 'did the laundry', childcare: 'looked after the child' },
};

const AND = { hi: ' और ', ta: ', ', en: ' and ' };
const LOCALES = { hi: 'hi-IN', ta: 'ta-IN', en: 'en-IN' };

function tasks(table, lang, task) {
  return task.split('+').map((t) => table[lang][t]).join(AND[lang]);
}

function rupees(amount, lang) {
  const words = toWords(amount, lang);
  return { hi: `${words} रुपये`, ta: `${words} ரூபாய்`, en: `${words} rupees` }[lang];
}

function figure(amount, lang) {
  const digits = Math.abs(amount).toLocaleString('en-IN');
  return { hi: `${digits} रुपये`, ta: `${digits} ரூபாய்`, en: `${digits} rupees` }[lang];
}

function dayName(date, today, lang) {
  if (date === today) return { hi: 'आज', ta: 'இன்று', en: 'today' }[lang];
  // Hindi "kal" alone could also mean tomorrow, so say "beete kal".
  if (date === addDays(today, -1)) return { hi: 'बीते कल', ta: 'நேற்று', en: 'yesterday' }[lang];
  return new Intl.DateTimeFormat(LOCALES[lang], { day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`));
}

function monthName(month, lang) {
  return new Intl.DateTimeFormat(LOCALES[lang], { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${month}-01T00:00:00Z`));
}

// "Joshi ji ke ghar, khana, dedh ghanta, aaj"
function describe(entry, today, lang) {
  const name = NAMES[lang][entry.employer];
  const day = dayName(entry.date, today, lang);
  const home = { hi: `${name} के घर`, ta: `${name} வீட்டில்`, en: `At ${name}'s home` }[lang];
  const from = { hi: `${name} से`, ta: `${name} கொடுத்த`, en: `From ${name}` }[lang];
  switch (entry.entryType) {
    case 'work':
      return [home, tasks(TASK_NAMES, lang, entry.task), hoursToWords(entry.hours, lang), day].join(', ');
    case 'leave':
      return [home, entry.paid
        ? { hi: 'छुट्टी, पैसे नहीं कटेंगे', ta: 'சம்பளத்துடன் விடுப்பு', en: 'paid leave' }[lang]
        : { hi: 'छुट्टी, पैसे कटेंगे', ta: 'சம்பளம் இல்லாத விடுப்பு', en: 'unpaid leave' }[lang], day].join(', ');
    case 'advance':
      return [from, { hi: 'एडवांस', ta: 'முன்பணம்', en: 'an advance' }[lang], rupees(entry.amount, lang), day].join(', ');
    default:
      return [from, { hi: 'तनख्वाह', ta: 'சம்பளம்', en: 'salary' }[lang], rupees(entry.amount, lang), day].join(', ');
  }
}

function employerPrompt({ entry, today }, lang) {
  const day = dayName(entry.date, today, lang);
  const who = NAMES[lang].sunita;
  const name = NAMES[lang][entry.employer];
  if (entry.entryType === 'work') {
    const done = tasks(TASKS_DONE, lang, entry.task);
    const hours = hoursToWords(entry.hours, lang);
    return {
      hi: `${who} ने ${day} आपके घर ${done}, ${hours}। क्या यह सही है?`,
      ta: `${who} ${day} உங்கள் வீட்டில் ${done}, ${hours}. இது சரியா?`,
      en: `${who} says she ${done} at your home ${day}, for ${hours}. Is this correct?`,
    }[lang];
  }
  if (entry.entryType === 'leave') {
    return entry.paid ? {
      hi: `${name}, ${who} ने ${day} छुट्टी ली, और पैसे नहीं कटेंगे। क्या यह सही है?`,
      ta: `${name}, ${who} ${day} சம்பளத்துடன் விடுப்பு எடுத்தார். இது சரியா?`,
      en: `${name}, ${who} says she took paid leave ${day}. Is this correct?`,
    }[lang] : {
      hi: `${name}, ${who} ने ${day} बिना पैसे की छुट्टी ली। क्या यह सही है?`,
      ta: `${name}, ${who} ${day} சம்பளம் இல்லாத விடுப்பு எடுத்தார். இது சரியா?`,
      en: `${name}, ${who} says she took unpaid leave ${day}. Is this correct?`,
    }[lang];
  }
  const money = rupees(entry.amount, lang);
  return entry.entryType === 'advance' ? {
    hi: `${who} ने ${day} आपसे ${money} एडवांस लिया। क्या यह सही है?`,
    ta: `${who} ${day} உங்களிடம் ${money} முன்பணம் வாங்கினார். இது சரியா?`,
    en: `${who} says you gave her an advance of ${money} ${day}. Is this correct?`,
  }[lang] : {
    hi: `${who} को ${day} आपसे ${money} तनख्वाह मिली। क्या यह सही है?`,
    ta: `${who} ${day} உங்களிடம் ${money} சம்பளம் பெற்றார். இது சரியா?`,
    en: `${who} says you paid her ${money} ${day}. Is this correct?`,
  }[lang];
}

const SUMMARY = {
  hi: {
    empty: (p) => `${p.month} में ${p.name} के घर का कोई रिकॉर्ड नहीं है।`,
    days: (p) => `${p.workDays} दिन काम, ${p.paidLeaveDays} दिन छुट्टी।`,
    pay: (p, f) => `तनख्वाह ${f(p.monthlyPay)}।`,
    absent: (p, f) => `${p.unpaidAbsences} दिन गैरहाज़िरी के ${f(p.absenceDeduction)} कटे।`,
    due: (p, f, minus) => `${minus ? `${minus} के बाद ` : ''}${f(p.amountDue)} बाकी।`,
    over: (p, f) => `${f(p.amountDue)} ज़्यादा मिल चुके हैं।`,
    advance: (a) => `${a} एडवांस`,
    payment: (a) => `${a} भुगतान`,
    soFar: 'यह महीना अभी चल रहा है। बाकी रकम महीना पूरा होने पर बताएँगे।',
    waiting: (p) => `${p.waitingCount} एंट्री पर ${p.name} का जवाब अभी बाकी है।`,
    disputed: (p) => `${p.disputedCount} एंट्री पर दोनों की बात अलग है।`,
  },
  ta: {
    empty: (p) => `${p.month} மாதத்தில் ${p.name} வீட்டிற்கு பதிவு எதுவும் இல்லை.`,
    days: (p) => `${p.workDays} நாள் வேலை, ${p.paidLeaveDays} நாள் விடுப்பு.`,
    pay: (p, f) => `சம்பளம் ${f(p.monthlyPay)}.`,
    absent: (p, f) => `${p.unpaidAbsences} நாள் வராததற்கு ${f(p.absenceDeduction)} கழிக்கப்பட்டது.`,
    due: (p, f, minus) => `${minus ? `${minus} போக ` : ''}${f(p.amountDue)} பாக்கி.`,
    over: (p, f) => `${f(p.amountDue)} அதிகமாகக் கிடைத்துள்ளது.`,
    advance: (a) => `${a} முன்பணம்`,
    payment: (a) => `${a} செலுத்தியது`,
    soFar: 'இந்த மாதம் இன்னும் முடியவில்லை. பாக்கித் தொகையை மாத இறுதியில் சொல்கிறோம்.',
    waiting: (p) => `${p.waitingCount} பதிவுக்கு ${p.name} இன்னும் பதில் சொல்லவில்லை.`,
    disputed: (p) => `${p.disputedCount} பதிவில் இருவர் சொல்வதும் வேறுபடுகிறது.`,
  },
  en: {
    empty: (p) => `There are no records for ${p.name}'s home in ${p.month}.`,
    days: (p) => `${p.workDays} days worked, ${p.paidLeaveDays} days of paid leave.`,
    pay: (p, f) => `Pay is ${f(p.monthlyPay)}.`,
    absent: (p, f) => `${f(p.absenceDeduction)} was deducted for days not worked: ${p.unpaidAbsences}.`,
    due: (p, f, minus) => `${minus ? `After ${minus}, ` : ''}${f(p.amountDue)} due.`,
    over: (p, f) => `${f(p.amountDue)} has been paid in excess.`,
    advance: (a) => `an advance of ${a}`,
    payment: (a) => `a payment of ${a}`,
    soFar: 'This month is still in progress. The amount due will be given when it ends.',
    waiting: (p) => `Entries still waiting for ${p.name}: ${p.waitingCount}.`,
    disputed: (p) => `Entries where the two accounts differ: ${p.disputedCount}.`,
  },
};

function summary(pay, lang) {
  const t = SUMMARY[lang];
  const money = (amount) => figure(amount, lang);
  const p = { ...pay, name: NAMES[lang][pay.employer], month: monthName(pay.month, lang) };
  if (!p.entryCount) return t.empty(p);
  const minus = [p.advances && t.advance(money(p.advances)), p.payments && t.payment(money(p.payments))].filter(Boolean).join(AND[lang]);
  const parts = [t.days(p)];
  if (p.inProgress) {
    if (minus) parts.push(`${minus}${lang === 'hi' ? '।' : '.'}`);
    parts.push(t.soFar);
  } else {
    parts.push(t.pay(p, money));
    if (p.unpaidAbsences) parts.push(t.absent(p, money));
    parts.push(p.amountDue < 0 ? t.over(p, money) : t.due(p, money, minus));
  }
  if (p.waitingCount) parts.push(t.waiting(p));
  if (p.disputedCount) parts.push(t.disputed(p));
  return parts.join(' ');
}

const ASK_CORRECT = { hi: 'सही है या बदलना है?', ta: 'சரியா, அல்லது மாற்ற வேண்டுமா?', en: 'Is this right, or should I change it?' };

const LINES = {
  greeting: { hi: 'नमस्ते सुनीता। आज का काम बताइए।', ta: 'வணக்கம் சுனிதா. இன்றைய வேலையைச் சொல்லுங்கள்.', en: 'Hello Sunita. Please tell me about your work today.' },
  ask_work: { hi: 'अपने काम के बारे में बताइए।', ta: 'உங்கள் வேலையைப் பற்றிச் சொல்லுங்கள்.', en: 'Please tell me about your work.' },
  ask_type: {
    hi: 'क्या लिखना है? काम, छुट्टी, एडवांस या तनख्वाह?',
    ta: 'எதை எழுத வேண்டும்? வேலை, விடுப்பு, முன்பணம் அல்லது சம்பளம்?',
    en: 'What should I write: work, leave, an advance or salary?',
  },
  ask_employer: { hi: 'किस घर में?', ta: 'எந்த வீட்டில்?', en: 'At which home?' },
  ask_employer_again: {
    hi: 'जोशी जी, शर्मा जी या मेहता जी? एक नाम बोलिए।',
    ta: 'ஜோஷி, ஷர்மா அல்லது மேத்தா? ஒரு பெயரைச் சொல்லுங்கள்.',
    en: 'Joshi, Sharma or Mehta? Please say one name.',
  },
  ask_task: { hi: 'कौन सा काम किया?', ta: 'என்ன வேலை செய்தீர்கள்?', en: 'Which work did you do?' },
  ask_hours: { hi: 'कितने घंटे?', ta: 'எத்தனை மணி நேரம்?', en: 'How many hours?' },
  ask_amount: { hi: 'कितने रुपये?', ta: 'எத்தனை ரூபாய்?', en: 'How many rupees?' },
  ask_paid: { hi: 'क्या इस छुट्टी के पैसे मिलेंगे?', ta: 'இந்த விடுப்புக்குச் சம்பளம் உண்டா?', en: 'Is this a paid leave?' },
  ask_date: { hi: 'किस दिन का? आज या बीता हुआ कल?', ta: 'எந்த நாள்? இன்றா, நேற்றா?', en: 'Which day was it, today or yesterday?' },
  month_closed: {
    hi: 'पिछला महीना बंद हो चुका है। इस महीने का कौन सा दिन?',
    ta: 'கடந்த மாதப் பதிவு முடிந்துவிட்டது. இந்த மாதத்தில் எந்த நாள்?',
    en: 'Last month is closed. Which day this month?',
  },
  ask_change: { hi: 'क्या बदलना है?', ta: 'எதை மாற்ற வேண்டும்?', en: 'What should I change?' },
  readback: ({ entry, today }, lang) => `${describe(entry, today, lang)}${lang === 'hi' ? '।' : '.'} ${ASK_CORRECT[lang]}`,
  saved: { hi: 'ठीक है, लिख लिया। धन्यवाद।', ta: 'சரி, எழுதிக்கொண்டேன். நன்றி.', en: 'Okay, noted. Thank you.' },
  not_heard: { hi: 'आवाज़ साफ़ नहीं आई, एक बार फिर बोलिए।', ta: 'சரியாகக் கேட்கவில்லை, மீண்டும் ஒருமுறை சொல்லுங்கள்.', en: 'I could not hear that clearly. Please say it once more.' },
  not_saved: { hi: 'कुछ नहीं लिखा गया। आप फिर से मिस्ड कॉल दे सकती हैं।', ta: 'எதுவும் எழுதப்படவில்லை. மீண்டும் மிஸ்டு கால் கொடுக்கலாம்.', en: 'Nothing was saved. You can give a missed call again.' },
  employer_prompt: employerPrompt,
  employer_yes: { hi: 'धन्यवाद। दोनों की सहमति लिख ली है।', ta: 'நன்றி. இருவரும் ஒப்புக்கொண்டதாகப் பதிவு செய்தேன்.', en: 'Thank you. This is now confirmed by both of you.' },
  employer_reason: { hi: 'क्या गलत है?', ta: 'என்ன தவறு?', en: 'What is wrong?' },
  employer_no: { hi: 'ठीक है। दोनों की बात लिख ली है।', ta: 'சரி. இருவர் சொன்னதையும் எழுதிக்கொண்டேன்.', en: 'Okay. I have written down both accounts.' },
  employer_unclear: { hi: 'कृपया हाँ या नहीं बोलिए।', ta: 'ஆம் அல்லது இல்லை என்று சொல்லுங்கள்.', en: 'Please say yes or no.' },
  employer_none: { hi: 'कोई जवाब नहीं लिखा गया।', ta: 'பதில் எதுவும் பதிவாகவில்லை.', en: 'No reply was saved.' },
  share_ask: ({ preview: p }, lang) => ({
    hi: `${monthName(p.month, lang)} में ${NAMES.hi[p.employer]} के घर का काम का रिकॉर्ड दिखाया जाएगा। दोनों ने माना: ${p.daysConfirmed} दिन काम, ${p.leaveConfirmed} दिन छुट्टी। क्या इसे शेयर करें?`,
    ta: `${monthName(p.month, lang)}, ${NAMES.ta[p.employer]} வீட்டு வேலைப் பதிவு காட்டப்படும். இருவரும் ஒப்புக்கொண்டது: ${p.daysConfirmed} நாள் வேலை, ${p.leaveConfirmed} நாள் விடுப்பு. இதைப் பகிரலாமா?`,
    en: `This shares your ${monthName(p.month, lang)} work record with ${NAMES.en[p.employer]}. Confirmed by both: ${p.daysConfirmed} days worked, ${p.leaveConfirmed} days of leave. Should I share it?`,
  }[lang]),
  share_yes: { hi: 'आपका प्रमाण पत्र तैयार है।', ta: 'உங்கள் சான்றிதழ் தயார்.', en: 'Your certificate is ready.' },
  share_no: { hi: 'ठीक है, कुछ शेयर नहीं किया।', ta: 'சரி, எதுவும் பகிரப்படவில்லை.', en: 'Okay, nothing was shared.' },
  monthly_summary: summary,
};

// Returns the spoken line, plus its English meaning for people who do not
// speak the chosen language.
function say(key, lang, data = {}) {
  const line = LINES[key];
  if (!line) throw new Error(`Unknown line: ${key}`);
  const render = (l) => (typeof line === 'function' ? line(data, l) : line[l]);
  return { text: render(asLang(lang)), english: render('en') };
}

module.exports = { LANGS, LINES, asLang, say, describe, monthName };
