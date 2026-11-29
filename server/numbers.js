'use strict';
// Numbers to spoken words, and spoken words back to numbers, in Hindi, Tamil
// and English (plus Roman spellings of Hindi and Tamil).

const { normalise } = require('./text');

const HI = ('शून्य एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस '
  + 'बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस '
  + 'चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ '
  + 'साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी '
  + 'अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे').split(' ');

const EN_SMALL = ('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen '
  + 'fifteen sixteen seventeen eighteen nineteen').split(' ');
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

const TA_SMALL = ('பூஜ்யம் ஒன்று இரண்டு மூன்று நான்கு ஐந்து ஆறு ஏழு எட்டு ஒன்பது பத்து பதினொன்று பன்னிரண்டு '
  + 'பதிமூன்று பதினான்கு பதினைந்து பதினாறு பதினேழு பதினெட்டு பத்தொன்பது').split(' ');
const TA_TENS = ['', '', 'இருபது', 'முப்பது', 'நாற்பது', 'ஐம்பது', 'அறுபது', 'எழுபது', 'எண்பது', 'தொண்ணூறு'];
const TA_TENS_JOIN = ['', '', 'இருபத்தி', 'முப்பத்தி', 'நாற்பத்தி', 'ஐம்பத்தி', 'அறுபத்தி', 'எழுபத்தி', 'எண்பத்தி', 'தொண்ணூற்றி'];
const TA_HUNDREDS = ['', 'நூறு', 'இருநூறு', 'முந்நூறு', 'நானூறு', 'ஐநூறு', 'அறுநூறு', 'எழுநூறு', 'எண்ணூறு', 'தொள்ளாயிரம்'];
const TA_THOUSANDS = ['', 'ஆயிரம்', 'இரண்டாயிரம்', 'மூவாயிரம்', 'நாலாயிரம்', 'ஐயாயிரம்', 'ஆறாயிரம்', 'ஏழாயிரம்', 'எட்டாயிரம்', 'ஒன்பதாயிரம்', 'பத்தாயிரம்'];

// Tamil joins a round number to what follows: ஆயிரம் -> ஆயிரத்து, நூறு -> நூற்று.
function taJoin(word) {
  return word.replace(/ாயிரம்$/, 'ாயிரத்து').replace(/^ஆயிரம்$/, 'ஆயிரத்து').replace(/நூறு$/, 'நூற்று').replace(/ணூறு$/, 'ணூற்று');
}

function toWords(n, lang) {
  if (!Number.isInteger(n) || n < 0 || n > 99999) return String(n);
  if (lang === 'hi') return wordsHi(n);
  if (lang === 'ta') return wordsTa(n);
  return wordsEn(n);
}

function wordsHi(n) {
  if (n < 100) return HI[n];
  const parts = [];
  if (n >= 1000) parts.push(HI[Math.floor(n / 1000)], 'हज़ार');
  const rest = n % 1000;
  if (rest >= 100) parts.push(HI[Math.floor(rest / 100)], 'सौ');
  if (rest % 100) parts.push(HI[rest % 100]);
  return parts.join(' ');
}

function wordsEn(n) {
  if (n < 20) return EN_SMALL[n];
  if (n < 100) return EN_TENS[Math.floor(n / 10)] + (n % 10 ? ` ${EN_SMALL[n % 10]}` : '');
  if (n < 1000) return `${EN_SMALL[Math.floor(n / 100)]} hundred${n % 100 ? ` ${wordsEn(n % 100)}` : ''}`;
  return `${wordsEn(Math.floor(n / 1000))} thousand${n % 1000 ? ` ${wordsEn(n % 1000)}` : ''}`;
}

function wordsTa(n) {
  if (n < 20) return TA_SMALL[n];
  if (n < 100) {
    const tens = Math.floor(n / 10);
    return n % 10 ? `${TA_TENS_JOIN[tens]} ${TA_SMALL[n % 10]}` : TA_TENS[tens];
  }
  if (n < 1000) {
    const word = TA_HUNDREDS[Math.floor(n / 100)];
    return n % 100 ? `${taJoin(word)} ${wordsTa(n % 100)}` : word;
  }
  const thousands = Math.floor(n / 1000);
  const word = thousands <= 10 ? TA_THOUSANDS[thousands] : `${wordsTa(thousands)} ஆயிரம்`;
  if (!(n % 1000)) return word;
  const joined = thousands <= 10 ? taJoin(word) : `${wordsTa(thousands)} ஆயிரத்து`;
  return `${joined} ${wordsTa(n % 1000)}`;
}

function hoursToWords(hours, lang) {
  const whole = Math.floor(hours);
  const minutes = Math.round((hours - whole) * 60);
  if (lang === 'hi') {
    if (hours === 0.5) return 'आधा घंटा';
    if (hours === 1) return 'एक घंटा';
    if (hours === 1.5) return 'डेढ़ घंटा';
    if (hours === 2.5) return 'ढाई घंटे';
    if (minutes === 30) return `साढ़े ${toWords(whole, lang)} घंटे`;
    const h = whole ? `${toWords(whole, lang)} ${whole === 1 ? 'घंटा' : 'घंटे'}` : '';
    return [h, minutes ? `${toWords(minutes, lang)} मिनट` : ''].filter(Boolean).join(' ');
  }
  if (lang === 'ta') {
    const halves = { 0.5: 'அரை', 1.5: 'ஒன்றரை', 2.5: 'இரண்டரை', 3.5: 'மூன்றரை', 4.5: 'நாலரை', 5.5: 'ஐந்தரை' };
    if (halves[hours]) return `${halves[hours]} மணி நேரம்`;
    const h = whole ? `${whole === 1 ? 'ஒரு' : toWords(whole, lang)} மணி நேரம்` : '';
    return [h, minutes ? `${toWords(minutes, lang)} நிமிடம்` : ''].filter(Boolean).join(' ');
  }
  if (hours === 0.5) return 'half an hour';
  if (hours === 1) return 'one hour';
  if (minutes === 30) return `${toWords(whole, 'en')} and a half hours`;
  const h = whole ? `${toWords(whole, 'en')} ${whole === 1 ? 'hour' : 'hours'}` : '';
  return [h, minutes ? `${toWords(minutes, 'en')} minutes` : ''].filter(Boolean).join(' ');
}

// ---- words -> numbers ----

const NUM = new Map();
const MULT = new Map();
const MODIFIER = new Map();
const put = (map, value, words) => words.split(' ').forEach((w) => map.set(normalise(w), value));

HI.forEach((w, i) => put(NUM, i, w));
EN_SMALL.forEach((w, i) => put(NUM, i, w));
TA_SMALL.forEach((w, i) => put(NUM, i, w));
EN_TENS.forEach((w, i) => w && put(NUM, i * 10, w));
TA_TENS.forEach((w, i) => w && put(NUM, i * 10, w));
TA_TENS_JOIN.forEach((w, i) => w && put(NUM, i * 10, `${w} ${w.replace(/த்தி$/, 'த்து')}`));
TA_HUNDREDS.forEach((w, i) => i > 1 && put(NUM, i * 100, `${w} ${taJoin(w)}`));
TA_THOUSANDS.forEach((w, i) => i > 1 && put(NUM, i * 1000, `${w} ${taJoin(w)}`));

Object.entries({
  0.5: 'aadha aadhaa adha aadhe half arai आधा आधे அரை',
  1: 'ek onnu ondru oru ஒரு ஒண்ணு',
  1.5: 'dedh dedhh derh deadh onnara onnarai ondrarai डेढ़ ஒன்றரை ஒன்னரை ஒண்ணரை',
  2: 'do rendu irandu ரெண்டு',
  2.5: 'dhai dhaai adhai rendara rendarai irandarai ढाई இரண்டரை ரெண்டரை',
  3: 'teen tin moonu moondru மூணு',
  3.5: 'moonara moonarai மூன்றரை மூணரை',
  4: 'chaar char naalu naangu நாலு',
  4.5: 'naalara naalarai நாலரை',
  5: 'paanch panch paach anju ainthu aindhu पांच அஞ்சு',
  5.5: 'anjara anjarai ஐந்தரை அஞ்சரை',
  6: 'chhe chhah chah chhai aaru छः छ छे',
  7: 'saat ezhu yezhu elu',
  8: 'aath ettu',
  9: 'nau onbadhu onbathu ombadhu ombathu ஒம்பது',
  10: 'das dus pathu paththu',
  11: 'gyarah gyaarah', 12: 'barah baarah', 13: 'terah', 14: 'chaudah',
  15: 'pandrah pandra पन्द्रह padhinanju', 16: 'solah', 17: 'satrah', 18: 'atharah', 19: 'unnis',
  20: 'bees bis irupathu irupadhu irubadhu irupathi',
  25: 'pachees pachchees pachis pachchis', 30: 'tees tis muppathu muppadhu muppathi', 35: 'paintees',
  40: 'chaalis chalis chaalees naapathu naarpathu narpathu', 45: 'paintalis',
  50: 'pachaas pachas ambadhu ambathu aimbathu aimpathu ampathi', 60: 'arupathu arubadhu', 70: 'sattar ezhupathu',
  75: 'pachattar pachhattar पिचहत्तर', 80: 'assi enbathu', 90: 'nabbe thonnooru',
  200: 'irunooru irunoothu irunootru', 300: 'munnooru munnoothu munnootru முன்னூறு முன்னூற்று',
  400: 'naanooru naanoothu naanootru', 500: 'ainooru ainnooru anjooru ainoothu ainootru ஐந்நூறு அஞ்சூறு',
  600: 'arunooru arunoothu', 700: 'ezhunooru elunooru ezhunoothu', 800: 'ennooru ennoothu',
  900: 'thollayiram thollaayiram',
  2000: 'rendaayiram rendayiram irandaayiram irandayiram rendaayirathu ரெண்டாயிரம் ரெண்டாயிரத்து',
  3000: 'moovaayiram moovayiram moonaayiram moovaayirathu மூணாயிரம்', 4000: 'naalaayiram naalayiram naalaayirathu நான்காயிரம்',
  5000: 'aiyaayiram ayyayiram anjaayiram aiyaayirathu ஐந்தாயிரம் அஞ்சாயிரம்', 6000: 'aaraayiram aarayiram aaraayirathu',
  7000: 'ezhaayiram ezhayiram elaayiram ezhaayirathu ezhayirathu', 8000: 'ettaayiram ettayiram ettaayirathu',
  9000: 'onbadhaayiram onbathaayiram', 10000: 'pathaayiram pathayiram pathaayirathu',
}).forEach(([value, words]) => put(NUM, Number(value), words));

put(MULT, 100, 'sau hundred nooru noothi nootru noothu सौ நூறு நூற்று நூத்தி');
put(MULT, 1000, 'hazaar hazar hajar hajaar thousand aayiram ayiram aayirathu ayirathu हज़ार हजार ஆயிரம் ஆயிரத்து');
put(MULT, 100000, 'lakh लाख லட்சம் latcham');
put(MODIFIER, 0.5, 'saadhe sadhe saade साढ़े');
put(MODIFIER, 0.25, 'sawa sava सवा');
put(MODIFIER, -0.25, 'paune pone पौने');

const AFTER_SIXTY = new Set(['sau', 'hazaar', 'hazar', 'rupaye', 'rupees', 'rupay', 'minute', 'minutes']);

function numberAt(tokens, i) {
  const token = tokens[i];
  if (/^\d+(\.\d+)?$/.test(token)) return { value: Number(token), digits: true };
  // "saath" is both "sixty" and "with". Only a unit after it makes it a number.
  if ((token === 'saath' || token === 'sath') && AFTER_SIXTY.has(tokens[i + 1])) return { value: 60 };
  return NUM.has(token) ? { value: NUM.get(token) } : null;
}

function canJoin(current, next) {
  if (!Number.isInteger(current) || !Number.isInteger(next) || next <= 0) return false;
  if (current >= 1000 && current % 1000 === 0) return next < 1000;
  if (current >= 100 && current % 100 === 0) return next < 100;
  return current % 100 >= 20 && current % 10 === 0 && next < 10;
}

function readNumber(tokens, start) {
  let total = 0;
  let current = null;
  let currentDigits = false;
  let modifier = 0;
  let smallest = Infinity;
  let end = start;
  let i = start;
  for (; i < tokens.length; i += 1) {
    const token = tokens[i];
    const number = numberAt(tokens, i);
    if (MODIFIER.has(token)) {
      if (current !== null || total || modifier) break;
      modifier = MODIFIER.get(token);
      continue;
    }
    if (number) {
      const value = number.value + modifier;
      if (value >= smallest) break;
      if (current === null) {
        current = value;
        currentDigits = Boolean(number.digits);
      } else if (!number.digits && !currentDigits && canJoin(current, value)) current += value;
      else break;
      modifier = 0;
      end = i + 1;
      continue;
    }
    if (token === 'plushalf' && current !== null) {
      current += 0.5;
      end = i + 1;
      continue;
    }
    if (MULT.has(token)) {
      const mult = MULT.get(token);
      if (mult >= smallest) break;
      if (mult === 100) {
        if (current === null) current = (1 + modifier) * 100;
        else if (current >= 1000 && current % 1000 === 0 && !currentDigits) current += 100;
        else if (current < 100) current *= 100;
        else break;
      } else {
        if (current === null) current = 1 + modifier;
        if (current >= 1000) break;
        total += current * mult;
        current = null;
        smallest = mult;
      }
      modifier = 0;
      currentDigits = false;
      end = i + 1;
      continue;
    }
    break;
  }
  if (end === start) return null;
  return { value: total + (current || 0), start, end };
}

function findNumbers(tokens) {
  const found = [];
  let i = 0;
  while (i < tokens.length) {
    const number = readNumber(tokens, i);
    if (number) {
      found.push(number);
      i = number.end;
    } else i += 1;
  }
  return found;
}

module.exports = { toWords, hoursToWords, findNumbers };
