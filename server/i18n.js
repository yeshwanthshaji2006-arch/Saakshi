'use strict';
// Every line Saakshi speaks, in Hindi, Tamil and English. Native script is used
// because Hindi and Tamil voices read it far better than Roman spelling. Lines
// suit a person of any gender. (The safety question is kept in safety.js.)

const { toWords, hoursToWords } = require('./numbers');
const { addDays } = require('./dates');

const LANGS = ['hi', 'ta', 'en'];
const asLang = (lang) => (LANGS.includes(lang) ? lang : 'hi');
const LOCALES = { hi: 'hi-IN', ta: 'ta-IN', en: 'en-IN' };
const AND = { hi: ' और ', ta: ', ', en: ' and ' };
const STOP = { hi: '।', ta: '.', en: '.' };

const TASK_NAMES = {
  hi: { cooking: 'खाना', cleaning: 'सफ़ाई', dishes: 'बर्तन', laundry: 'कपड़े', childcare: 'बच्चे की देखभाल', eldercare: 'बुज़ुर्ग की देखभाल' },
  ta: { cooking: 'சமையல்', cleaning: 'சுத்தம்', dishes: 'பாத்திரம்', laundry: 'துணி', childcare: 'குழந்தை பராமரிப்பு', eldercare: 'முதியோர் பராமரிப்பு' },
  en: { cooking: 'cooking', cleaning: 'cleaning', dishes: 'dishes', laundry: 'laundry', childcare: 'childcare', eldercare: 'elder care' },
};

const taskNames = (lang, task) => task.split('+').map((t) => TASK_NAMES[lang][t]).join(AND[lang]);
const rupees = (amount, lang) => `${toWords(amount, lang)} ${{ hi: 'रुपये', ta: 'ரூபாய்', en: 'rupees' }[lang]}`;

function dayName(date, today, lang) {
  if (date === today) return { hi: 'आज', ta: 'இன்று', en: 'today' }[lang];
  // Hindi "kal" alone could also mean tomorrow, so say "beete kal".
  if (date === addDays(today, -1)) return { hi: 'बीते कल', ta: 'நேற்று', en: 'yesterday' }[lang];
  return new Intl.DateTimeFormat(LOCALES[lang], { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

const monthName = (month, lang) => new Intl.DateTimeFormat(LOCALES[lang], { month: 'long', year: 'numeric', timeZone: 'UTC' })
  .format(new Date(`${month}-01T00:00:00Z`));

// What happened, without the home: "khana, dedh ghanta, aaj"
function describe(entry, today, lang) {
  const day = dayName(entry.date, today, lang);
  if (entry.entryType === 'work') return [taskNames(lang, entry.task), hoursToWords(entry.hours, lang), day].join(', ');
  if (entry.entryType === 'leave') {
    return [entry.paid
      ? { hi: 'छुट्टी, पैसे नहीं कटेंगे', ta: 'சம்பளத்துடன் விடுப்பு', en: 'paid leave' }[lang]
      : { hi: 'छुट्टी, पैसे कटेंगे', ta: 'சம்பளம் இல்லாத விடுப்பு', en: 'unpaid leave' }[lang], day].join(', ');
  }
  const kind = entry.entryType === 'advance'
    ? { hi: 'एडवांस मिला', ta: 'முன்பணம் பெற்றது', en: 'advance received' }[lang]
    : { hi: 'तनख्वाह मिली', ta: 'சம்பளம் பெற்றது', en: 'salary received' }[lang];
  return [kind, rupees(entry.amount, lang), day].join(', ');
}

const atHome = (name, lang) => ({ hi: `${name} के यहाँ`, ta: `${name} வீடு`, en: `${name}'s home` }[lang]);

function readback({ entry, homeName, today, duplicate }, lang) {
  const ask = { hi: 'सही है या बदलना है?', ta: 'சரியா, அல்லது மாற்ற வேண்டுமா?', en: 'Is this right, or should I change it?' }[lang];
  const again = duplicate ? {
    hi: 'ऐसी एक एंट्री इस दिन के लिए पहले से है।', ta: 'இந்த நாளுக்கு இதே போன்ற பதிவு ஏற்கனவே உள்ளது.', en: 'There is already an entry like this for that day.',
  }[lang] : '';
  return [again, `${atHome(homeName, lang)}: ${describe(entry, today, lang)}${STOP[lang]}`, ask].filter(Boolean).join(' ');
}

function numbered(homes) {
  return homes.map((home, i) => `${i + 1}, ${home.name}.`).join(' ');
}

function termsText(terms, lang) {
  const pay = rupees(terms.monthlyPay, lang);
  const days = toWords(terms.scheduledDays, lang);
  const leave = toWords(terms.paidLeaveDays, lang);
  const month = monthName(terms.fromMonth, lang);
  return {
    hi: `${month} से: महीने की तनख्वाह ${pay}। महीने में ${days} दिन। पैसे वाली छुट्टी ${leave} दिन, इन्हीं दिनों में शामिल।`,
    ta: `${month} முதல்: மாதச் சம்பளம் ${pay}. மாதத்தில் ${days} நாட்கள். அதில் சம்பளத்துடன் விடுப்பு ${leave} நாட்கள்.`,
    en: `From ${month}: pay is ${pay} a month, for ${days} days. That includes paid leave of ${leave} days.`,
  }[lang];
}

function summary({ pay, homeName, month }, lang) {
  const money = (amount) => rupees(Math.abs(amount), lang);
  const { counts } = pay;
  const parts = [`${homeName}, ${monthName(month, lang)}${STOP[lang]}`];
  if (!counts.confirmed && !counts.recorded && !counts.disputed) {
    parts.push({ hi: 'अभी कोई शेयर की हुई एंट्री नहीं है।', ta: 'பகிரப்பட்ட பதிவு இன்னும் இல்லை.', en: 'There are no shared entries yet.' }[lang]);
    return parts.join(' ');
  }
  parts.push({
    hi: `दोनों ने माना: ${pay.workDays} दिन काम, ${pay.leaveDays} दिन पैसे वाली छुट्टी।`,
    ta: `இருவரும் ஒப்புக்கொண்டது: ${pay.workDays} நாள் வேலை, ${pay.leaveDays} நாள் சம்பள விடுப்பு.`,
    en: `Confirmed by both: ${pay.workDays} days worked, ${pay.leaveDays} days of paid leave.`,
  }[lang]);
  if (pay.terms) {
    parts.push({ hi: `अब तक की कमाई ${money(pay.terms.earned)}।`, ta: `இதுவரை சம்பாதித்தது ${money(pay.terms.earned)}.`, en: `Earned so far: ${money(pay.terms.earned)}.` }[lang]);
  } else {
    parts.push({ hi: 'तनख्वाह की शर्तें अभी तय नहीं हैं।', ta: 'சம்பள விவரம் இன்னும் ஒப்புக்கொள்ளப்படவில்லை.', en: 'Pay terms have not been agreed yet.' }[lang]);
  }
  if (pay.advances) parts.push({ hi: `एडवांस ${money(pay.advances)}।`, ta: `முன்பணம் ${money(pay.advances)}.`, en: `Advances: ${money(pay.advances)}.` }[lang]);
  if (pay.payments) parts.push({ hi: `मिल चुका ${money(pay.payments)}।`, ta: `ஏற்கனவே பெற்றது ${money(pay.payments)}.`, en: `Already paid: ${money(pay.payments)}.` }[lang]);
  if (pay.terms) {
    parts.push(pay.balance < 0
      ? { hi: `कमाई से ${money(pay.balance)} ज़्यादा मिल चुके हैं।`, ta: `சம்பாதித்ததை விட ${money(pay.balance)} அதிகம் பெறப்பட்டுள்ளது.`, en: `${money(pay.balance)} more has been received than earned so far.` }[lang]
      : { hi: `बाकी ${money(pay.balance)}।`, ta: `பாக்கி ${money(pay.balance)}.`, en: `Balance: ${money(pay.balance)}.` }[lang]);
  }
  if (counts.recorded) parts.push({ hi: `जवाब बाकी: ${counts.recorded}।`, ta: `பதில் வராதவை: ${counts.recorded}.`, en: `Waiting for a reply: ${counts.recorded}.` }[lang]);
  if (counts.disputed) parts.push({ hi: `बात अलग: ${counts.disputed}।`, ta: `கருத்து வேறுபாடு: ${counts.disputed}.`, en: `Disputed: ${counts.disputed}.` }[lang]);
  return parts.join(' ');
}

const LINES = {
  greeting: ({ name }, l) => ({ hi: `नमस्ते ${name}। अपने काम के बारे में बताइए।`, ta: `வணக்கம் ${name}. உங்கள் வேலையைப் பற்றிச் சொல்லுங்கள்.`, en: `Hello ${name}. Please tell me about your work.` }[l]),
  check_in: ({ name }, l) => ({ hi: `नमस्ते ${name}। दो दिन से कोई एंट्री नहीं है। क्या कुछ लिखना है?`, ta: `வணக்கம் ${name}. இரண்டு நாட்களாகப் பதிவு இல்லை. ஏதாவது எழுத வேண்டுமா?`, en: `Hello ${name}. There have been no entries for two days. Is there anything to record?` }[l]),
  no_homes: { hi: 'पहले ऐप में अपना एक काम का घर जोड़िए।', ta: 'முதலில் செயலியில் நீங்கள் வேலை செய்யும் வீட்டைச் சேருங்கள்.', en: 'First, add a home you work at in the app.' },
  ask_work: { hi: 'अपने काम के बारे में बताइए।', ta: 'உங்கள் வேலையைப் பற்றிச் சொல்லுங்கள்.', en: 'Please tell me about your work.' },
  ask_type: { hi: 'क्या लिखना है? काम, छुट्टी, एडवांस या तनख्वाह?', ta: 'எதை எழுத வேண்டும்? வேலை, விடுப்பு, முன்பணம் அல்லது சம்பளம்?', en: 'What should I write: work, leave, an advance or salary?' },
  ask_home: { hi: 'किस घर में?', ta: 'எந்த வீட்டில்?', en: 'At which home?' },
  ask_home_again: ({ homes }, l) => `${{ hi: 'नाम या नंबर बोलिए।', ta: 'பெயர் அல்லது எண்ணைச் சொல்லுங்கள்.', en: 'Say the name or number.' }[l]} ${numbered(homes)}`,
  ask_task: { hi: 'कौन सा काम किया?', ta: 'என்ன வேலை செய்தீர்கள்?', en: 'Which work did you do?' },
  ask_hours: { hi: 'कितने घंटे?', ta: 'எத்தனை மணி நேரம்?', en: 'How many hours?' },
  ask_amount: { hi: 'कितने रुपये?', ta: 'எத்தனை ரூபாய்?', en: 'How many rupees?' },
  ask_paid: { hi: 'क्या इस छुट्टी के पैसे मिलेंगे?', ta: 'இந்த விடுப்புக்குச் சம்பளம் உண்டா?', en: 'Is this a paid leave?' },
  ask_date: { hi: 'किस दिन का? आज या बीता हुआ कल?', ta: 'எந்த நாள்? இன்றா, நேற்றா?', en: 'Which day was it, today or yesterday?' },
  month_closed: { hi: 'पिछला महीना बंद हो चुका है। इस महीने का कौन सा दिन?', ta: 'கடந்த மாதப் பதிவு முடிந்துவிட்டது. இந்த மாதத்தில் எந்த நாள்?', en: 'Last month is closed. Which day this month?' },
  shared_fixed: { hi: 'यह एंट्री शेयर हो चुकी है, इसलिए घर नहीं बदल सकता।', ta: 'இது ஏற்கனவே பகிரப்பட்டது, அதனால் வீட்டை மாற்ற முடியாது.', en: 'This entry is already shared, so its home cannot change.' },
  ask_change: { hi: 'क्या बदलना है?', ta: 'எதை மாற்ற வேண்டும்?', en: 'What should I change?' },
  readback,
  saved_private: { hi: 'लिख लिया। यह सिर्फ़ आपके रिकॉर्ड में है।', ta: 'எழுதிக்கொண்டேன். இது உங்கள் பதிவில் மட்டும் உள்ளது.', en: 'Saved. This is only in your own record.' },
  saved_changes: { hi: 'बदलाव लिख लिया।', ta: 'மாற்றம் பதிவானது.', en: 'Your change is saved.' },
  ask_share: ({ name }, l) => ({ hi: `लिख लिया। क्या ${name} से पुष्टि करवाऊँ?`, ta: `எழுதிக்கொண்டேன். ${name} உறுதிப்படுத்தக் கேட்கலாமா?`, en: `Saved. Should I ask ${name} to confirm it?` }[l]),
  shared: ({ name }, l) => ({ hi: `ठीक है, ${name} से पूछ रही हूँ।`, ta: `சரி, ${name} அவர்களிடம் கேட்கிறேன்.`, en: `Okay, I am asking ${name} now.` }[l]),
  kept_private: { hi: 'ठीक है, यह सिर्फ़ आपके रिकॉर्ड में रहेगा।', ta: 'சரி, இது உங்கள் பதிவில் மட்டும் இருக்கும்.', en: 'Okay, this stays only in your own record.' },
  ask_more: { hi: 'क्या कुछ और लिखना है?', ta: 'வேறு ஏதாவது எழுத வேண்டுமா?', en: 'Is there anything else to record?' },
  goodbye: { hi: 'धन्यवाद। नमस्ते।', ta: 'நன்றி. வணக்கம்.', en: 'Thank you. Goodbye.' },
  not_registered: { hi: 'नमस्ते। माफ़ कीजिए, यह नंबर साक्षी में रजिस्टर नहीं है। पहले ऐप में खाता बनाइए। धन्यवाद।', ta: 'வணக்கம். மன்னிக்கவும், இந்த எண் சாட்சியில் பதிவு செய்யப்படவில்லை. முதலில் செயலியில் கணக்கு தொடங்குங்கள். நன்றி.', en: 'Hello. Sorry, this number is not registered with Saakshi. Please make an account in the app first. Thank you.' },
  nothing_waiting: { hi: 'नमस्ते। अभी जवाब के लिए कोई एंट्री बाकी नहीं है। धन्यवाद।', ta: 'வணக்கம். பதிலுக்காக எந்தப் பதிவும் காத்திருக்கவில்லை. நன்றி.', en: 'Hello. No entries are waiting for your reply. Thank you.' },
  not_heard: { hi: 'आवाज़ साफ़ नहीं आई, एक बार फिर बोलिए।', ta: 'சரியாகக் கேட்கவில்லை, மீண்டும் ஒருமுறை சொல்லுங்கள்.', en: 'I could not hear that clearly. Please say it once more.' },
  not_saved: { hi: 'कुछ नया नहीं लिखा गया। फिर से मिस्ड कॉल दीजिए।', ta: 'புதிதாக எதுவும் எழுதப்படவில்லை. மீண்டும் மிஸ்டு கால் கொடுங்கள்.', en: 'Nothing new was saved. Please give a missed call again.' },
  employer_prompt: ({ entry, workerName, today }, l) => ({
    hi: `${workerName} की एंट्री: ${describe(entry, today, l)}। क्या यह सही है?`,
    ta: `${workerName} பதிவு: ${describe(entry, today, l)}. இது சரியா?`,
    en: `${workerName} recorded: ${describe(entry, today, l)}. Is this correct?`,
  }[l]),
  employer_yes: { hi: 'धन्यवाद। दोनों की सहमति लिख ली है।', ta: 'நன்றி. இருவரும் ஒப்புக்கொண்டதாகப் பதிவு செய்தேன்.', en: 'Thank you. This is now confirmed by both of you.' },
  employer_reason: { hi: 'क्या गलत है?', ta: 'என்ன தவறு?', en: 'What is wrong?' },
  employer_no: { hi: 'ठीक है। दोनों की बात लिख ली है।', ta: 'சரி. இருவர் சொன்னதையும் எழுதிக்கொண்டேன்.', en: 'Okay. I have written down both accounts.' },
  employer_unclear: { hi: 'कृपया हाँ या नहीं बोलिए।', ta: 'ஆம் அல்லது இல்லை என்று சொல்லுங்கள்.', en: 'Please say yes or no.' },
  employer_none: { hi: 'कोई जवाब नहीं लिखा गया। चुप रहने का मतलब हाँ नहीं है।', ta: 'பதில் எதுவும் பதிவாகவில்லை. பதில் இல்லை என்றால் ஒப்புதல் ஆகாது.', en: 'No reply was saved. Silence does not count as yes.' },
  worker_confirmed: ({ name }, l) => ({ hi: `${name} ने हाँ कहा। दोनों ने मान लिया।`, ta: `${name} ஆம் என்றார். இருவரும் ஒப்புக்கொண்டனர்.`, en: `${name} said yes. It is confirmed by both of you.` }[l]),
  worker_disputed: ({ name }, l) => ({ hi: `${name} की बात अलग है। दोनों की बात रिकॉर्ड में है।`, ta: `${name} வேறு விதமாகச் சொல்கிறார். இருவர் சொன்னதும் பதிவில் உள்ளது.`, en: `${name} disagreed. Both accounts are in the record.` }[l]),
  terms_prompt: ({ terms, from }, l) => `${{ hi: `${from} की बताई शर्तें।`, ta: `${from} சொன்ன விவரங்கள்.`, en: `Terms from ${from}.` }[l]} ${termsText(terms, l)} ${{ hi: 'क्या आप राज़ी हैं?', ta: 'நீங்கள் ஒப்புக்கொள்கிறீர்களா?', en: 'Do you agree?' }[l]}`,
  terms_yes: { hi: 'ठीक है। ये शर्तें दोनों ने मान ली हैं।', ta: 'சரி. இருவரும் ஒப்புக்கொண்டனர்.', en: 'Okay. You have both agreed to these terms.' },
  terms_no: { hi: 'ठीक है। ये शर्तें नहीं मानी गईं।', ta: 'சரி. இவை ஏற்கப்படவில்லை.', en: 'Okay. These terms were not agreed.' },
  share_ask: ({ preview: p }, l) => ({
    hi: `${monthName(p.month, l)}, ${p.home}। दोनों ने माना: ${p.daysConfirmed} दिन काम, ${p.leaveConfirmed} दिन छुट्टी। क्या यह प्रमाण पत्र बनाऊँ?`,
    ta: `${monthName(p.month, l)}, ${p.home}. இருவரும் ஒப்புக்கொண்டது: ${p.daysConfirmed} நாள் வேலை, ${p.leaveConfirmed} நாள் விடுப்பு. இந்தச் சான்றிதழை உருவாக்கலாமா?`,
    en: `${monthName(p.month, l)}, ${p.home}. Confirmed by both: ${p.daysConfirmed} days worked, ${p.leaveConfirmed} days of leave. Should I make this certificate?`,
  }[l]),
  share_yes: { hi: 'आपका प्रमाण पत्र तैयार है।', ta: 'உங்கள் சான்றிதழ் தயார்.', en: 'Your certificate is ready.' },
  share_no: { hi: 'ठीक है, कुछ शेयर नहीं किया।', ta: 'சரி, எதுவும் பகிரப்படவில்லை.', en: 'Okay, nothing was shared.' },
  summary,
};

// Returns the spoken line, plus its English meaning.
function say(key, lang, data = {}) {
  const line = LINES[key];
  if (!line) throw new Error(`Unknown line: ${key}`);
  const render = (l) => (typeof line === 'function' ? line(data, l) : line[l]);
  return { text: render(asLang(lang)), english: render('en') };
}

module.exports = { LANGS, LINES, asLang, say, describe, monthName };
