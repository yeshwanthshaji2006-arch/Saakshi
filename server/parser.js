'use strict';
// Understands Hindi, Tamil, English and mixed speech with fixed rules.
// No key, no network. The main rule: if something is unclear, leave it
// empty so Saakshi asks. Never guess.

const { normalise, compileTerms, findTerms } = require('./text');
const { findNumbers } = require('./numbers');
const { findHomes } = require('./names');
const { todayIST, addDays, monthOf, isDate } = require('./dates');
const { TASKS, ENTRY_TYPES, FIELDS_BY_TYPE, validHours, validAmount } = require('./store');

const TASK_TERMS = {
  cooking: compileTerms(['khana', 'khaana', 'khane', 'cook', 'cooked', 'cooking', 'rasoi', 'roti',
    'खाना', 'खाने', 'रसोई', 'कुकिंग', 'रोटी',
    'samayal*', 'samaich*', 'samaith*', 'samach*', 'சமையல்*', 'சமைய*', 'சமைத்*', 'சமைச்*', 'சமச்*', 'குக்கிங்']),
  cleaning: compileTerms(['safai', 'saafai', 'jhadu', 'jhaadu', 'pocha', 'pochha', 'cleaning', 'sweeping', 'swept', 'mopping', 'mopped',
    'सफाई', 'झाड़ू', 'झाडु', 'पोछा', 'पोंछा', 'क्लीनिंग', 'suttham*', 'sutham*', 'சுத்தம்*', 'சுத்தப்*', 'க்ளீனிங்']),
  dishes: compileTerms(['bartan', 'bartano', 'dishes', 'utensils', 'vessels', 'बर्तन', 'बरतन', 'बर्तनों',
    'paathiram*', 'pathiram*', 'பாத்திர*']),
  laundry: compileTerms(['kapde', 'kapade', 'kapdo', 'laundry', 'clothes', 'कपड़े', 'कपड़ों', 'thuni*', 'துணி*']),
  childcare: compileTerms(['baccha*', 'bachcha*', 'bacche', 'bachche', 'bachchon', 'bacchon', 'childcare', 'child', 'children', 'baby', 'babysitting',
    'बच्चा', 'बच्चे', 'बच्चों', 'kuzhandhai*', 'kuzhanthai*', 'kulandhai*', 'குழந்தை*']),
  eldercare: compileTerms(['bujurg*', 'buzurg*', 'dadaji', 'dadiji', 'elder care', 'eldercare', 'elderly', 'patient', 'बुजुर्ग*', 'मरीज*',
    'muthiyor*', 'vayadhana*', 'முதியோர்*', 'முதியவர்*', 'வயதான*']),
};
// "bartan saaf kiye" is dishes. These words mean cleaning only when no other task is said.
const WEAK_CLEANING = compileTerms(['saaf', 'saf', 'clean', 'cleaned', 'साफ']);

const LEAVE_TERMS = compileTerms(['chhutti*', 'chutti*', 'chhuti*', 'छुट्टी*', 'छुटटी*', 'leave', 'day off', 'holiday', 'leevu*',
  'லீவு*', 'விடுப்பு*', 'விடுமுறை*',
  'nahi gayi', 'nahin gayi', 'nahi gaya', 'nahi ja payi', 'nahi aayi', 'नहीं गई', 'नहीं गयी', 'नही गई', 'नहीं जा पाई', 'नहीं आई',
  'didnt go', 'did not go', 'did not work', 'didnt work', 'couldnt go', 'could not go', 'absent',
  'pogala*', 'pogavillai', 'போகல*', 'போகவில்லை']);
const ADVANCE_TERMS = compileTerms(['advance', 'advans', 'एडवांस', 'अडवांस', 'udhaar', 'udhar', 'उधार', 'munpanam*',
  'முன்பண*', 'அட்வான்ஸ்*', 'loan', 'peshgi', 'पेशगी']);
const PAYMENT_TERMS = compileTerms(['paid', 'payment', 'got my salary', 'received my salary', 'got salary', 'received salary', 'पेमेंट',
  'sambalam*', 'சம்பள*', 'பேமெண்ட்']);
const MONEY_WORDS = compileTerms(['paise', 'paisa', 'salary', 'tankhwah', 'tankha', 'tankhah', 'pagaar', 'pagar', 'wages',
  'पैसे', 'पैसा', 'सैलरी', 'तनख्वाह', 'तनखा', 'पगार', 'வேதன*']);
const RECEIVED_WORDS = compileTerms(['mile', 'mili', 'mila', 'mil', 'diye', 'received', 'got', 'मिले', 'मिली', 'मिला', 'मिल', 'दिए', 'दिये',
  'vanthathu', 'vandhadhu', 'வந்த*', 'கிடைத்த*', 'கிடைச்ச*']);
const WORK_WORDS = compileTerms(['kaam', 'worked', 'work', 'काम', 'velai*', 'வேலை*']);

const AFTER_NEGATIONS = new Set(['nahi', 'nahin', 'nai', 'नहीं', 'नही', 'illa', 'illai', 'இல்லை', 'இல்ல'].map(normalise));

const DAY_TERMS = [ // longer phrases first, so "day before yesterday" wins over "yesterday"
  [-2, compileTerms(['day before yesterday', 'parso', 'parson', 'परसों', 'munthanaal', 'mundhanaal', 'முந்தாநாள்', 'முந்தாநாளு', 'முந்தைய நாள்'])],
  [1, compileTerms(['tomorrow', 'aane wale kal', 'आने वाले कल', 'naalai*', 'நாளை*'])],
  [-1, compileTerms(['yesterday', 'kal', 'कल', 'netru*', 'nethu*', 'netrikku', 'நேற்று*', 'நேத்து*', 'நேற்றைக்கு'])],
  [0, compileTerms(['today', 'aaj', 'aj', 'आज', 'innaikku', 'innikku', 'indru', 'இன்று*', 'இன்னைக்கு', 'இன்னிக்கு', 'இன்றைக்கு'])],
];
// "kal" is both yesterday and tomorrow. A future verb means it is tomorrow.
const FUTURE_ENDING = /(ungi|unga|oongi|ूंगी|ूंगा|ुंगी)$/u;

const HOUR_UNITS = compileTerms(['ghanta', 'ghante', 'ghanto', 'घंटा', 'घंटे', 'घंटों', 'घण्टा', 'घण्टे', 'hour', 'hours', 'hr', 'hrs',
  'mani neram*', 'mani', 'manineram*', 'மணி நேர*', 'மணி', 'மணிநேர*']);
const MINUTE_UNITS = compileTerms(['minute', 'minutes', 'min', 'mins', 'मिनट', 'நிமிட*', 'nimidam*', 'nimisham*']);
const MONEY_UNITS = compileTerms(['rupaye', 'rupay', 'rupaya', 'rupaiye', 'rupiya', 'rupees', 'rupee', 'rs', 'roobai*', 'rubai*', 'roopai*',
  'रुपये', 'रुपए', 'रूपये', 'रुपया', 'ரூபா*']);
const DATE_UNITS = compileTerms(['tareekh', 'tarikh', 'तारीख', 'thethi', 'தேதி*', 'st', 'nd', 'rd', 'th']);
// Numbers followed by these are never hours or money: "6 baje", "2 din".
const OTHER_UNITS = compileTerms(['baje', 'बजे', 'oclock', 'am', 'pm', 'மணிக்கு', 'manikku', 'din', 'days', 'दिन', 'நாள்']);

const UNPAID_TERMS = compileTerms(['unpaid', 'not paid', 'without pay', 'without salary', 'no pay', 'bina paise', 'bina tankhwah', 'bina pagaar',
  'paid nahi', 'paise kat*', 'बिना पैसे', 'बिना तनख्वाह', 'बिना पगार', 'पैसे कट*', 'पेड नहीं',
  'sambalam illamal', 'sambalam illaama', 'sambalam illai', 'sambalam illa',
  'சம்பளம் இல்ல*', 'சம்பளமில்ல*']);
const PAID_TERMS = compileTerms(['paid', 'with pay', 'पेड', 'paise nahi katenge', 'पैसे नहीं कट*', 'tankhwah ke saath', 'तनख्वाह के साथ',
  'sambalathudan', 'சம்பளத்துடன்', 'சம்பளத்தோட*']);

// Drop the thing she is ruling out: "Joshi nahi, Sharma" means Sharma.
function withoutNegated(tokens, hits) {
  const kept = hits.filter((hit) => !AFTER_NEGATIONS.has(tokens[hit.end]) && tokens[hit.start - 1] !== 'not');
  return kept.length ? kept : hits;
}

function prepare(text) {
  return normalise(text)
    .replace(/\band a half\b|\band half\b/g, 'plushalf')
    .replace(/\bhalf an hour\b/g, 'half hour')
    .replace(/\ban hour\b/g, 'one hour')
    .split(' ')
    .filter(Boolean);
}

function findGroup(tokens, groups) {
  const hits = [];
  for (const [value, terms] of Object.entries(groups)) {
    for (const hit of findTerms(tokens, terms)) hits.push({ ...hit, value });
  }
  return [...new Set(withoutNegated(tokens, hits).map((hit) => hit.value))];
}

// Two names: ask which one. `expect` allows "1" or "do" to pick from the list.
function findHome(tokens, homes, expect) {
  const found = [...new Set(withoutNegated(tokens, findHomes(tokens, homes)).map((hit) => hit.value))];
  if (found.length) return found.length === 1 ? found[0] : null;
  if (expect !== 'home') return null;
  const number = single(findNumbers(tokens).map((n) => n.value));
  return Number.isInteger(number) && homes[number - 1] ? homes[number - 1].id : null;
}

function findTask(tokens) {
  const found = findGroup(tokens, TASK_TERMS);
  if (!found.length && findTerms(tokens, WEAK_CLEANING).length) found.push('cleaning');
  return found.length ? TASKS.filter((t) => found.includes(t)).join('+') : null;
}

// How many words of a unit ("mani neram" = 2) start at this position.
function unitLength(tokens, index, terms) {
  const lengths = findTerms(tokens, terms).filter((hit) => hit.start === index).map((hit) => hit.end - hit.start);
  return lengths.length ? Math.max(...lengths) : 0;
}

function readQuantities(tokens) {
  const kinds = [['money', MONEY_UNITS], ['other', OTHER_UNITS], ['hours', HOUR_UNITS], ['minutes', MINUTE_UNITS], ['date', DATE_UNITS]];
  return findNumbers(tokens).map((number) => {
    for (const [kind, terms] of kinds) {
      const length = unitLength(tokens, number.end, terms);
      if (length) return { ...number, kind, unitEnd: number.end + length };
    }
    const afterSymbol = number.start > 0 && findTerms([tokens[number.start - 1]], MONEY_UNITS).length > 0; // ₹500
    return { ...number, kind: afterSymbol ? 'money' : null, unitEnd: number.end };
  });
}

function single(values) {
  const unique = [...new Set(values)];
  return unique.length === 1 ? unique[0] : null;
}

function findHours(tokens, quantities, expect) {
  const spans = [];
  quantities.forEach((q, i) => {
    const next = quantities[i + 1];
    const previous = quantities[i - 1];
    const joined = (a, b) => a && b && a.kind === 'hours' && b.kind === 'minutes' && b.start - a.unitEnd <= 1;
    if (q.kind === 'hours') {
      spans.push({ start: q.start, end: q.unitEnd, value: q.value + (joined(q, next) ? next.value / 60 : 0) });
    } else if (q.kind === 'minutes' && !joined(previous, q)) {
      spans.push({ start: q.start, end: q.unitEnd, value: q.value / 60 });
    }
  });
  if (!spans.length && expect === 'hours') {
    for (const q of quantities) if (!q.kind) spans.push({ start: q.start, end: q.unitEnd, value: q.value });
  }
  const value = single(withoutNegated(tokens, spans).map((s) => Math.round(s.value * 100) / 100));
  return value !== null && validHours(value) ? value : null;
}

function findAmount(tokens, quantities, expect) {
  let found = quantities.filter((q) => q.kind === 'money');
  if (!found.length) found = quantities.filter((q) => !q.kind && (expect === 'amount' || q.value >= 10));
  const spans = found.map((q) => ({ start: q.start, end: q.unitEnd, value: q.value }));
  const value = single(withoutNegated(tokens, spans).map((s) => s.value));
  return value !== null && validAmount(value) ? value : null;
}

// Returns { said, date }. `said` is true when she named a day, even if it was
// unclear or in the future. In that case date is null and Saakshi asks.
function findDay(tokens, quantities, today) {
  const numbered = quantities.filter((q) => q.kind === 'date').map((q) => q.value);
  if (numbered.length) {
    const day = single(numbered);
    const date = `${monthOf(today)}-${String(day).padStart(2, '0')}`;
    return { said: true, date: isDate(date) && date <= today ? date : null };
  }
  const hits = [];
  const used = new Set();
  for (const [value, terms] of DAY_TERMS) {
    for (const hit of findTerms(tokens, terms)) {
      const positions = Array.from({ length: hit.end - hit.start }, (_, k) => hit.start + k);
      if (positions.some((p) => used.has(p))) continue;
      positions.forEach((p) => used.add(p));
      hits.push({ ...hit, value });
    }
  }
  if (!hits.length) return { said: false, date: null };
  const offset = single(withoutNegated(tokens, hits).map((hit) => hit.value));
  const isFuture = offset > 0 || (offset < 0 && tokens.some((t) => FUTURE_ENDING.test(t)));
  return { said: true, date: offset === null || isFuture ? null : addDays(today, offset) };
}

function findType(tokens, { task, hours }) {
  const says = (terms) => findTerms(tokens, terms).some((hit) => !AFTER_NEGATIONS.has(tokens[hit.end]));
  if (says(LEAVE_TERMS)) return 'leave';
  if (says(ADVANCE_TERMS)) return 'advance';
  const negated = tokens.some((t) => AFTER_NEGATIONS.has(t) || t === 'not' || t === 'didnt' || t === 'hasnt');
  if (!negated && (says(PAYMENT_TERMS) || (says(MONEY_WORDS) && says(RECEIVED_WORDS)))) return 'payment';
  if (task || hours || says(WORK_WORDS)) return 'work';
  return null;
}

function findPaid(tokens, expect) {
  if (findTerms(tokens, UNPAID_TERMS).length) return false;
  if (findTerms(tokens, PAID_TERMS).length) return true;
  if (expect !== 'paid') return null;
  return { yes: true, no: false }[classifyReply(tokens.join(' '))] ?? null;
}

function missingFields(entry) {
  if (!entry.type) return ['type'];
  return FIELDS_BY_TYPE[entry.type].filter((field) => entry[field] === null || entry[field] === undefined);
}

function finish(result) {
  const missing = missingFields(result);
  const needed = result.type ? FIELDS_BY_TYPE[result.type].length : 1;
  return { ...result, missing, confidence: Math.round(((needed - missing.length) / needed) * 100) / 100 };
}

// `homes` is this worker's own list: [{ id, names }].
// `expect` is the one detail Saakshi just asked for, so "do" can mean 2 hours.
function parse(text, { today = todayIST(), expect = null, homes = [] } = {}) {
  const tokens = prepare(text);
  const quantities = readQuantities(tokens);
  const task = findTask(tokens);
  const hours = findHours(tokens, quantities, expect);
  let type = findType(tokens, { task, hours });
  // When Saakshi asks "work, leave, advance or salary?", one word is enough.
  if (!type && expect === 'type' && findTerms(tokens, MONEY_WORDS).length) type = 'payment';
  const day = findDay(tokens, quantities, today);
  const isWork = type === 'work' || type === null;
  const wantsAmount = type === 'advance' || type === 'payment' || expect === 'amount';
  return finish({
    type,
    home: findHome(tokens, homes, expect),
    task: isWork ? task : null,
    hours: isWork ? hours : null,
    amount: wantsAmount ? findAmount(tokens, quantities, expect) : null,
    paid: type === 'work' || type === 'advance' ? null : findPaid(tokens, expect),
    date: day.said || expect === 'date' ? day.date : today,
    dateSaid: day.said,
  });
}

// Checks anything an LLM returned against the same rules. Returns null when it
// is not usable, so the caller falls back to parse(). The home is never asked
// of an LLM, so a worker's list of employers is never sent to one.
function validateParsed(raw, { today = todayIST() } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { type = null, task = null, hours = null, amount = null, paid = null, date = null } = raw;
  const ok = (type === null || ENTRY_TYPES.includes(type))
    && (task === null || (typeof task === 'string' && task.split('+').every((t) => TASKS.includes(t))))
    && (hours === null || validHours(hours))
    && (amount === null || validAmount(amount))
    && (paid === null || typeof paid === 'boolean')
    && (date === null || (isDate(date) && date <= today));
  if (!ok) return null;
  return finish({
    type,
    home: null,
    task: type === 'work' ? task : null,
    hours: type === 'work' ? hours : null,
    amount: type === 'advance' || type === 'payment' ? amount : null,
    paid: type === 'leave' ? paid : null,
    date,
    dateSaid: date !== today,
  });
}

// ---- yes / no / change ----

const YES_STRONG = compileTerms(['haan', 'haa', 'han', 'haanji', 'yes', 'yeah', 'yep', 'aamaa', 'aama', 'aamam', 'aam',
  'हाँ', 'हा', 'यस', 'ஆமா', 'ஆமாம்', 'ஆம்', 'யெஸ்']);
const YES_WEAK = compileTerms(['ji', 'sahi', 'theek', 'thik', 'correct', 'right', 'ok', 'okay', 'sari', 'seri', 'bilkul',
  'जी', 'सही', 'ठीक', 'बिल्कुल', 'ओके', 'சரி', 'சரிதான்', 'சரியா', 'சரியாக', 'ஓகே']);
const NO = compileTerms(['nahi', 'nahin', 'nai', 'no', 'nope', 'galat', 'wrong', 'incorrect', 'illa', 'illai', 'thappu', 'vendam', 'venaam',
  'नहीं', 'नही', 'ना', 'नो', 'गलत', 'இல்லை', 'இல்ல', 'தப்பு', 'தவறு', 'வேண்டாம்', 'சரியில்லை', 'சரியில்ல', 'sariyilla', 'sariyillai']);
const ENGLISH_NOT = new Set(['not', 'isnt', 'wasnt', 'arent', 'never']);
const CHANGE = compileTerms(['badal*', 'badlo', 'badlna', 'change', 'changes', 'edit', 'maathu*', 'maatha*', 'maatra*', 'maatru*',
  'बदल*', 'चेंज', 'மாற்*', 'மாத்*']);
// Double negatives and "I don't know" sound like an answer but are not one.
const UNCLEAR_PHRASES = compileTerms(['no change', 'no changes', 'dont change', 'do not change', 'nothing to change',
  'kuch nahi badalna', 'mat badlo', 'badalna nahi', 'कुछ नहीं बदलना', 'मत बदलो', 'बदलना नहीं',
  'maatha vendam', 'maatra vendam', 'மாற்ற வேண்டாம்', 'மாத்த வேண்டாம்',
  'galat nahi', 'गलत नहीं', 'not wrong', 'not incorrect', 'thappu illa', 'thappu illai', 'தப்பு இல்லை', 'தவறு இல்லை',
  'dont know', 'do not know', 'not sure', 'no problem', 'no idea', 'pata nahi', 'पता नहीं', 'theriyala', 'theriyadhu',
  'தெரியாது', 'தெரியல', 'தெரியவில்லை', 'nahi suna', 'sunai nahi', 'सुनाई नहीं', 'नहीं सुना',
  'samajh nahi', 'समझ नहीं', 'puriyala', 'புரியல', 'புரியவில்லை']);

// "Yes, but only one hour" is not agreement.
const BUT = compileTerms(['but', 'lekin', 'magar', 'लेकिन', 'मगर', 'aanaal', 'aana', 'ஆனால்', 'ஆனா']);

// Returns 'yes', 'no', 'change' or 'unclear'. Mixed signals are unclear.
function classifyReply(text) {
  const tokens = normalise(text).split(' ').filter(Boolean);
  const has = (terms) => findTerms(tokens, terms).length > 0;
  if (!tokens.length || has(UNCLEAR_PHRASES)) return 'unclear';
  const strongYes = has(YES_STRONG);
  // "na" is "no" when it comes first, but only a tag in "sahi hai na".
  const no = has(NO) || tokens[0] === 'na';
  if (has(CHANGE)) return strongYes && no ? 'unclear' : 'change';
  if (no) return strongYes ? 'unclear' : 'no';
  const yes = strongYes || has(YES_WEAK);
  if (tokens.some((t) => ENGLISH_NOT.has(t))) return yes ? 'no' : 'unclear';
  return yes && !has(BUT) ? 'yes' : 'unclear';
}

// Which detail does she want to change, when she names it without a new value?
const FIELD_WORDS = {
  home: compileTerms(['ghar', 'home', 'house', 'naam', 'name', 'घर', 'नाम', 'veedu', 'வீடு', 'வீட்டை']),
  task: compileTerms(['kaam', 'task', 'work', 'काम', 'velai', 'வேலை', 'வேலையை']),
  hours: compileTerms(['ghanta', 'ghante', 'hours', 'time', 'samay', 'घंटा', 'घंटे', 'समय', 'टाइम', 'neram', 'நேரம்', 'நேரத்தை']),
  amount: compileTerms(['amount', 'paise', 'rupaye', 'पैसे', 'रकम', 'रुपये', 'panam', 'thogai', 'பணம்', 'தொகை']),
  date: compileTerms(['din', 'date', 'day', 'tareekh', 'दिन', 'तारीख', 'naal', 'நாள்', 'தேதி']),
};

function findFieldName(text) {
  const tokens = normalise(text).split(' ');
  return single(Object.keys(FIELD_WORDS).filter((field) => findTerms(tokens, FIELD_WORDS[field]).length));
}

const CANCEL = compileTerms(['cancel', 'nothing', 'leave it', 'rehne do', 'rehne dijiye', 'kuch nahi', 'रहने दो', 'रहने दीजिए', 'कुछ नहीं', 'कैंसिल',
  'vendam', 'venaam', 'வேண்டாம்', 'ஒன்றுமில்லை', 'onnum illa']);

function isCancel(text) {
  return findTerms(normalise(text).split(' '), CANCEL).length > 0;
}

module.exports = { parse, findHome: (text, homes) => findHome(prepare(text), homes, null), validateParsed, missingFields, classifyReply, findFieldName, isCancel };
