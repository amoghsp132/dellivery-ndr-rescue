// Rule-based reader for English, Hinglish, Hindi and Tamil (script and romanised).
// It runs locally, costs nothing, and is the only reader that ever sees an address.
import { addDays, today, weekday } from './dates.js';
import { parseAddress, normaliseDigits } from './address.js';

// \b does not work next to Indic letters, so Latin and Indic patterns are kept apart.
const any = (latin, indic) => (t) => (latin && latin.test(t)) || (indic && indic.test(t)) || false;

const is = {
  offer: any(/\b(discount\w*|refund\w*|cash\s?back|coupon|voucher|compensat\w+|money back|free delivery|free me|sasta|kam (karo|kar do)|(paise|paisa|paise) (wapas|vapas)|\d+\s?%|percent off|less price|reduce (the )?(price|amount)|thallupadi)\b|\d+\s?%/i,
    /छूट|डिस्काउंट|रिफंड|रिफ़ंड|कम करो|कम कर दो|पैसे वापस|पैसा वापस|मुफ्त|मुफ़्त|कैशबैक|தள்ளுபடி|ரீஃபண்ட்|ரீபண்ட்|பணத்தை திரு|பணம் திரும்ப|இலவச/),
  human: any(/\b(human|real person|agent se|an agent|representative|customer (care|support|service)|manager|supervisor|talk to (some|a|your)|speak (to|with)|call me|insaan|kisi se baat|baat kar(ni|na|wao|o)|call kar(o|na|iye) mujhe|mujhe call)\b/i,
    /इंसान|किसी से बात|बात करनी|बात कराओ|मुझे कॉल|मैनेजर|மனிதர்|பேச வேண்டும்|பேசணும்|மேனேஜர்|கால் பண்ணுங்க/),
  received: any(/\b(already (received|got|delivered)|(have|i) received (it|the|my)|got (it|the parcel) (already|yesterday)|mil (gaya|gya|chuka|gayi)|kidaichiduchu)\b/i, /मिल (गया|चुका|गई)|கிடைத்துவிட்டது|கிடைச்சிடுச்சு/),
  wrongNumber: any(/\b(wrong (number|person)|galat number|not my number|i am not \w+$)\b/i, /गलत नंबर|ग़लत नंबर|தவறான எண்|ராங் நம்பர்/),
  prepaid: any(/\b(pay(ing)?|payment)\b[^.!?]{0,25}\b(online|now|upi|card|link)\b|\bonline\b[^.!?]{0,20}\b(pay|payment|kar (sakta|sakti|dunga|doon|deta))|\b(upi|gpay|g pay|google pay|phone\s?pe|paytm|prepaid|pre-paid|net ?banking|qr code|payment link|debit card|credit card)\b|\blink (bhej|send|do|anupp)|\bsend\b[^.!?]{0,15}\blink\b|^\W*(pay )?online( only| please)?\W*$/i,
    /ऑनलाइन[^।.]{0,20}(भुगतान|पेमेंट|पे|पैसे)|(भुगतान|पेमेंट)[^।.]{0,20}(ऑनलाइन|लिंक|अभी)|यूपीआई|यू पी आई|लिंक भेज|गूगल पे|फोनपे|फ़ोनपे|पेटीएम|ஆன்லைன|யுபிஐ|லிங்க|கூகுள் பே|ஜிபே/),
  notPrepaid: any(/\b(no|not|don'?t (want|have|use|do)|can'?t( do| use)?|cannot( do| use)?) (to )?(pay )?(by |via |through )?(any )?(upi|online|gpay|link|prepaid|card)\b|\b(upi|online|gpay|paytm|link|prepaid)\b[^.!?,]{0,18}\b(nahi|nahin|not|illa|illai)\b|\bonly cash\b|\bcash (hi|only|dunga|dungi|ready|taiyar|de dunga|on delivery)\b|\b(will|can|i'?ll|now) (have|keep|arrange|give|pay)( the| in| by)? cash\b|\bi have (the )?cash\b/i,
    /(ऑनलाइन|यूपीआई)[^।.]{0,12}नहीं|नकद (ही|दूँगा|दूंगा|तैयार)|கேஷ் மட்டும்|பணம் தயார்|ரொக்கமாக/),
  want: any(/(?:\b|^)(i (still )?(do )?(want|need) (it|this|the|my)|(yes|still) (want|need)|deliver (it|again)|please deliver|re-?deliver|send (it )?again|try again|re-?attempt|reschedule|chahiye|chaiye|chahie|bhej (do|dijiye|dena)|le lunga|le lungi|(re)?deliver kar|venum|vendum|^deliver|^redeliver|anuppunga|i will (take|accept|be))\b/i,
    /चाहिए|भेज (दीजिए|दो|दें)|आ जाइए|ले लूँगा|ले लूंगी|வேண்டும்|வேணும்|அனுப்புங்கள்|அனுப்புங்க|வாருங்கள்|வாங்க/),
  addressWrong: any(/\b(address|pata|location|pin ?code|house (no|number)|ghar ka number|mugavari)\b[^.!?]{0,25}\b(wrong|incorrect|incomplete|missing|galat|change|changed|update|badal\w*|different|adhura|thappu|shift\w*|moved)\b|\b(wrong|incorrect|incomplete|change|update|new|naya|galat)\b[^.!?]{0,15}\b(address|pata|pin ?code)\b|\b(shifted|moved) (house|to)\b/i,
    /(पता|पिनकोड|पिन कोड)[^।.]{0,15}(गलत|ग़लत|बदल|अधूरा|नया)|(गलत|नया) पता|முகவரி[^.]{0,12}(தவறு|மாற்ற|தப்பு)|புதிய முகவரி/),
  addressOk: any(/\b(address|pata|location)\b[^.!?,]{0,12}\b(is |hai )?(correct|right|same|fine|ok|sahi|theek)\b|\bsame address\b/i, /पता (तो )?(सही|ठीक|वही)|முகவரி சரி/),
  abuse: any(/\b(idiots?|useless|stupid|worst|go to hell|bloody|f+u+c+k+\w*|sh[i1]t\w*|bastards?|morons?|shut up|nonsense|pathetic|rubbish|ass ?holes?|crap|fools?|dumb|screw you|bekaa?r|bekar|pagal|chutiy\w+|madar\w+|bh?eh?nch\w+|bsdk|gaa?ndu?|haram\w+|kutt[ae]|kami?n[ae]|saa?l[ae]|dimaa?g mat|bakwaa?s|faltu|pareshan|ullu|loosu|muttal|naaye|thevdiya|punda|poda)\b|\bbewakoof (ho|hai|log)\b/i,
    /बेकार|पागल|मूर्ख|बेवकूफ|बेवकूफ़|परेशान|हरामी|कुत्ते|साले|कमीने|चुप रह|बकवास|फालतू|दिमाग मत|चूतिय|मादर|बहनचोद|भेनचोद|பயனற்ற|முட்டாள்|தொல்லை|லூசு|நாயே|பொறுக்கி|மடைய|கேவல/),
  offTopic: any(/\b(cricket|ipl|match|score|weather|mausam|recommend\w*|suggest\w*|joke|news|movie|film|song|gaana|who won|kaun jeeta|(phone|mobile|laptop) (batao|bata)|capital of|write (a|me)|poem|homework|horoscope|stock|bitcoin|prime minister|president)\b/i,
    /मैच|क्रिकेट|मौसम|चुटकुला|फिल्म|फ़िल्म|गाना|समाचार|खबर|स्कोर|(फोन|मोबाइल) बताओ|மேட்ச்|கிரிக்கெட்|வானிலை|சினிமா|படம் |பாட்டு|ஜோக்|ஸ்கோர்|யார் ஜெயித்/),
  question: any(/\b(who (are|is) (you|this)|kaun (ho|hai|bol)|which (order|parcel|product|item)|what (is this|order|parcel|product|item|did i)|kaunsa|kon ?sa|kya (hai|order|saman|parcel)|how much|kitna|kitne|amount|price|is this (real|genuine|a scam|spam|fraud)|scam|fraud|yaar (nee|neenga)|enna order)\b/i,
    /कौन (हो|है|हैं|सा|बोल)|कितना|कितने|क्या (है|ऑर्डर|सामान|पार्सल)|யார் நீங்க|என்ன ஆர்டர்|எவ்வளவு|எந்த ஆர்டர்/),
  thanks: any(/\b(thanks?|thank you|thx|ty|shukriya|dhanyava?d|nandri|great|perfect|bye)\b/i, /धन्यवाद|शुक्रिया|நன்றி/),
  greeting: any(/^\s*(hi+|hello+|hey+|namaste|namaskar|vanakkam|good (morning|afternoon|evening))[\s!.,]*$/i, /^\s*(नमस्ते|नमस्कार|हेलो|வணக்கம்|ஹலோ)[\s!.,]*$/),
};

const RTO = any(
  /^\W*(please )?return( it| please| kar do| karo)?\W*$|\b(never|did ?n[o']?t|did not|have ?n[o']?t|haven'?t|not) (order|ordered|place|placed|buy|bought)|\bnot my (order|parcel)|\bnot mine\b|\border(ed)?\b[^.!?]{0,15}\bby mistake\b|\bby mistake order|\bgalti se order|\bstop (sending|the|my|this) ?(parcels?|orders?|delivery|products?|items?|it)?\b|\bnot ordered|\bno longer (want|need)|\b(do ?n[o']?t|do not|dont) (want|need) (it|this|that|the|any|to (receive|take|accept))|\b(do ?n[o']?t|do not|dont) (want|need)\s*[.!]*$|\bnot interested|\bcancel|\breturn (it|this|the|my|to)|\b(send|take) (it |this )?back|\brefuse|\brto\b|\b(order|manga\w*)\b[^.!?]{0,12}\b(nahi|nahin|nai|nhi) ?(kiya|kia|ki|kari|diya|tha|manga\w*)?|\b(nahi|nahin|nai|nhi) (manga\w*|chahiye|chaiye|chahie|lena|leni|order)|\b(wapas|vapas|vaapas|wapis) (le|kar|bhej|karo)|\breturn kar|\blena nahi|\bzaroorat nahi\w*|\bzarurat nahi\w*|\border pannal\w*|\bvend(a|aa)m\b|\bvenam\b|\bvena\b|\bthirup+i/i,
  /ऑर्डर (ही )?नहीं|ऑर्डर (मैंने|मैने|हमने) नहीं|गलती से ऑर्डर|தவறுதலாக ஆர்டர்|नहीं (मंगा|मँगा|मंगवा|मँगवा|चाहिए|लेना|किया)|(ज़रूरत|ज़रूरत|जरूरत) नहीं|रद्द|कैंसल|कैंसिल|वापस (ले|कर|भेज)|लौटा|ஆர்டர் (செய்ய|பண்ண)(வில்லை|ல)|தேவையில்லை|தேவை இல்லை|வேண்டாம்|வேணாம்|ரத்து|திருப்பி|கேன்சல்/);
const NOT_RTO = any(/\b(do ?n[o']?t|do not|dont|mat|not to|never) (cancel|return|send it back|wapas)|\b(cancel|return|wapas) (mat|nahi|na) ?(kar\w*)?/i, /(रद्द|वापस|कैंसल|कैंसिल) (मत|ना|न) |(ரத்து|கேன்சல்) (செய்ய|பண்ண) ?(வேண்டாம்|ாதீர்கள்)/);

function wantsOptOut(t) {
  const bare = t.replace(/[^\p{L}\p{M}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (/^(please |pls |plz )?stop( it| this| now| please| pls| plz| all| messages?| messaging| texting| msg)*$/i.test(bare)) return true;
  if (/\bSTOP\b/.test(t) && !/\b(don'?t|do not|never) stop\b/i.test(t) && t !== t.toUpperCase()) return true;
  if (/\bunsubscribe\b|\bopt[ -]?(me )?out\b|\bdo not (contact|message|text|disturb) me\b|\bdon'?t (ever )?(contact|message|text|msg) me\b|\b(remove|delete) (me|my number)\b/i.test(t)) return true;
  if (/\bstop (sending|messaging|texting|contacting|these|the|your|all)?\s*(me\b|messages?|messaging|msgs?|texts?)/i.test(t)) return true;
  // "Stop sending parcels" is about the order, not about messages.
  if (/\bstop (sending|messaging|texting|contacting|calling|whatsapping|bhej\w*|kar\w*)\b/i.test(t) && !/\b(parcels?|orders?|products?|items?|delivery|it)\b/i.test(t)) return true;
  if (/\bno (more )?(messages?|msgs?|texts?|calls?|whatsapps?)\b/i.test(t)) return true;
  if (/\b(message|msg|messages|sms|whatsapp)\b[^.!?]{0,15}\b(mat|band|bandh|na) ?(bhej\w*|kar\w*)?\b/i.test(t) && !/kyu/i.test(t)) return true;
  if (/\bband kar\w*[^.!?]{0,12}\b(messages?|msgs?|whatsapp)\b|\bbhejna (band|bandh)\b|\bmessage (anuppa|panna)(dh?eenga|the|atheenga)/i.test(t)) return true;
  if (/^(स्टॉप|बंद करो|बंद कीजिए|நிறுத்து|நிறுத்துங்கள்|நிறுத்துங்க|ஸ்டாப்)$/.test(bare)) return true;
  if (/(मैसेज|मेसेज|संदेश|सन्देश)[^।.]{0,12}(मत|बंद|ना) ?(भेज|कर)?|भेजना बंद|(मैसेज|मेसेज) (नहीं|न) भेज/.test(t)) return true;
  return /(மெசேஜ்|மெசேஜ|செய்தி|குறுஞ்செய்தி)[^.]{0,20}(அனுப்பாதீ|அனுப்பாத|அனுப்ப வேண்டாம்|நிறுத்த)/.test(t);
}

const DAYS = [
  [2, /\bday after( tomorrow)?\b|\bparson?\b|\bparso\b|\bna+la+i? ?(ku )?ma?ru?na+l\w*|\boverm?orrow\b/i, /परसों|परसो|நாளை ?மறுநாள்|நாளை ?மறுதினம்|நாளன்னைக்கு|நாளான்னைக்கு|நாளை கழித்து|மறுநாள்/],
  [1, /\b(tomorrow|tmrw?|tmrow|tomorow|tommorow|tommorrow|2morrow|2mrw|2moro|kal|nala+i(ku)?|naa?lai(kku|ku)?|next day)\b/i, /कल|நாளை|நாளைக்கு/],
  [0, /\b(today|tonight|aa?j|innaiku|indru|inniku|abhi bhej|right now)\b/i, /आज|இன்று|இன்னைக்கு/],
];
const WEEKDAYS = [
  /\bsunday\b|\bsun\b(?=\s*(?:$|[,.!?]|morning|afternoon|evening|works|is|ok|pls|please|ko|after|before|at|\d))|\bravivar\b|\bitwaa?r\b|रविवार|इतवार|ஞாயிற/i, /\bmonday\b|\bmon\b(?=\s*(?:$|[,.!?]|morning|afternoon|evening|works|is|ok|pls|please|ko|after|before|at|\d))|\bsomwaa?r\b|सोमवार|திங்க/i, /\btue(s|sday)?\b|\bmangal\w*|मंगलवार|செவ்வா/i,
  /\bwednesday\b|\bwed\b(?=\s*(?:$|[,.!?]|morning|afternoon|evening|works|is|ok|pls|please|ko|after|before|at|\d))|\bbudh\w*|बुधवार|புதன்/i, /\bthu(rs?|rsday)?\b|\bguruwaa?r\b|\bbrihaspati\w*|\bveer ?waa?r\b|गुरुवार|बृहस्पति|வியாழ/i,
  /\bfri(day)?\b|\bshukr?a?waa?r\b|शुक्रवार|வெள்ளி/i, /\bsaturday\b|\bsat\b(?=\s*(?:$|[,.!?]|morning|afternoon|evening|works|is|ok|pls|please|ko|after|before|at|\d))|\bshaniwaa?r\b|शनिवार|சனி/i];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SLOT_WORDS = {
  morning: /\b(morning|mrng|mrg|subah|subha|savere|kaa?lai(la|yil)?|before noon|forenoon)\b|सुबह|सवेरे|காலை/i,
  afternoon: /\b(after ?noon|aftn|noon|lunch ?time|do?pa?haa?r|dopeher|dupahar|mad(h)?iyam|mathiyam)\b|दोपहर|மதிய|பிற்பகல்/i,
  evening: /\b(evening|evng|evg|eve|tonight|night|shaa?m|sham|raat|maa?lai(la|yil)?|saa?yangaa?lam|after (work|office))\b|शाम|रात|மாலை|சாயங்கால|இரவு|சாயந்த/i,
};
const NEG_AFTER = /^\s*(ko |me |mein |को |में )?(nahi|nahin|nhi|mat|(is |will )?not (possible|ok|okay|good|work\w*|convenient)|(does|will|wo)n'?t work|won'?t|नहीं|मत|வேண்டாம்|முடியாது|vend?aa?m)/i;
const NEG_BEFORE = /\b(not|no|except|can'?t do|isn'?t|other than|(?:do ?n[o']?t|dont|do not) (?:want|need|send|deliver|come|bring)(?: it| this| delivery| the parcel)?)( in| on| the| possible)*\s*(tomorrow )?$/i;

/** Matches of `re` that are not negated ("kal nahi, parso" keeps only parso). */
function positiveHit(t, re) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of t.matchAll(g)) {
    if (!NEG_AFTER.test(t.slice(m.index + m[0].length)) && !NEG_BEFORE.test(t.slice(0, m.index))) return m;
  }
  return null;
}

export function parseDate(text, now = Date.now()) {
  const t0 = today(now);
  // Talking about the past is not a request: "kal aaye the", "came yesterday"
  if (/\bkal\b[^.!?,]{0,20}\b(aaye?|aya|aaya) (tha|the|thi)\b/i.test(text)) text = text.replace(/\bkal\b/i, '');
  if (/\bnext week\b|\bagle hafte\b|\bnext month\b|अगले (हफ्ते|हफ़्ते|सप्ताह|महीने)|அடுத்த (வாரம்|மாதம்)|\badutha vaa?ram\b/i.test(text)) return addDays(t0, 7);

  const words = { ek: 1, one: 1, do: 2, two: 2, teen: 3, three: 3, char: 4, chaar: 4, four: 4, five: 5, paanch: 5, एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, ஒரு: 1, இரண்டு: 2, மூன்று: 3, நான்கு: 4 };
  const rel = text.match(/(?:\b(?:in|after)\s+)(\d+|one|two|three|four|five)\s+days?\b/i)
    || text.match(/(?:^|\s)(\d+|ek|do|teen|chaa?r|paanch|एक|दो|तीन|चार|पांच)\s*(?:din|दिन)\s*(?:baad|ke baad|mein|me|में|बाद|के बाद)/i)
    || text.match(/(\d+|ஒரு|இரண்டு|மூன்று|நான்கு)\s*(?:நாள்|நாட்கள்|நாளில்)/);
  if (rel) return addDays(t0, Number(rel[1]) || words[rel[1].toLowerCase()] || 0);

  let m = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i);
  if (!m) { const r = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/i); if (r) m = [r[0], r[2], r[1]]; }
  if (m) return withYear(Number(m[1]), MONTHS.indexOf(m[2].toLowerCase()) + 1, t0);
  m = text.match(/(?:^|\s)(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?(?=\s|$|[.,])/);
  if (m && +m[1] >= 1 && +m[1] <= 31 && +m[2] >= 1 && +m[2] <= 12) return withYear(+m[1], +m[2], t0);
  m = text.match(/\b(\d{1,2})(?:st|nd|rd|th|\s*(?:tarikh|taarikh|तारीख|தேதி))/i);
  if (m && +m[1] >= 1 && +m[1] <= 31) {
    for (let i = 0; i < 31; i++) { const d = addDays(t0, i); if (Number(d.slice(8)) === +m[1]) return d; }
  }
  let rest = text;
  for (const [offset, latin, indic] of DAYS) {
    const re = new RegExp(`${latin.source}|${indic.source}`, 'gi');
    if (positiveHit(rest, re)) return addDays(t0, offset);
    rest = rest.replace(re, ' '); // so "day after tomorrow, no" does not also read as "tomorrow"
  }
  for (let i = 0; i < 7; i++) {
    if (positiveHit(text, WEEKDAYS[i])) return addDays(t0, (i - weekday(t0) + 7) % 7 || 7);
  }
  return null;
}

function withYear(day, month, t0) {
  const make = (y) => `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const y = Number(t0.slice(0, 4));
  if (Number.isNaN(Date.parse(make(y)))) return null;
  // On 30 Dec, "2 Jan" means next year
  return Date.parse(make(y)) < Date.parse(t0) - 60 * 86_400_000 ? make(y + 1) : make(y);
}

export function parseSlot(text) {
  for (const s of ['afternoon', 'morning', 'evening']) if (positiveHit(text, SLOT_WORDS[s])) return s;
  const m = text.match(/\b(\d{1,2})(?:[:.]\d{2})?\s*(am|pm|a\.m|p\.m|baje|bje|o'?clock|बजे|மணி|mani)/i)
    || text.match(/\b(?:after|before|by|around|at|between)\s+(\d{1,2})\b(?!\s*(?:days?|din|st|nd|rd|th|%))/i);
  if (m && +m[1] >= 1 && +m[1] <= 23) {
    let h = +m[1];
    const unit = (m[2] || '').toLowerCase();
    if (unit.startsWith('p') && h < 12) h += 12;
    else if (!unit.startsWith('a') && h < 8) h += 12; // "5 baje" means 5 pm for a courier
    return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
  }
  if (/\b(any ?time|whole day|all day|full day|kabhi bhi|koi bhi time|eppo vena\w*)\b|कभी भी|எப்போது வேண்டுமானாலும்|எப்ப வேணா/i.test(text)) return 'any';
  return null;
}

const YES = /(^|[\s,.!])(yes|y|yeah|yep|yup|ya|ok|okay|okey|k|sure|correct|right|confirm(ed)?|fine|done|perfect|go ahead|please do|haa?n|haa?nji|ha|haa|ji|sahi|theek|thee?k|thik|bilkul|kar do|aa?maa?m?|sari|seri|okie|works|good)(?=$|[\s,.!])|👍|✅|हाँ|हां|जी|सही|ठीक|बिल्कुल|ஆம்|ஆமா|ஆமாம்|சரி|ஓகே|ओके/iu;
const NO = /(^|[\s,.!])(no|nope|nah|nahi|nahin|nhi|nai|not (correct|right|ok|okay|this|that)|wrong|incorrect|galat|illa|illai|vend?aa?m|mat|change)(?=$|[\s,.!])|नहीं|नही|गलत|ग़लत|இல்லை|வேண்டாம்|தவறு|👎|❌/iu;

const HINGLISH = /\b(hai|hain|nahi|nahin|nhi|haa?n|kal|parson?|parso|subah|shaa?m|dopa?ha?r|bhej\w*|karo|kar|karna|chahiye|mera|meri|mujhe|main|mein|ghar|tha|thi|ko|ka|ki|ke|aa ?jao|bhaiya|bhai|wapas|galat|pata|theek|thik|sahi|abhi|kya|kyu\w*|kaun|batao|toh|aaj|ho|hoon|raha|dunga|lunga|do|mat|aur|paas|band|baje|din|log|bekaa?r|accha|paise)\b/gi;
const TANGLISH = /\b(nala+i(ku)?|naa?lai(kku|ku)?|kaa?lai(la)?|maa?lai(la)?|mad(h)?iyam|vend?aa?m|venam|venum|vendum|^deliver|^redeliver|anuppunga|anuppu|pannunga|pannala|panren|illa|illai|aama+m?|seri|sari|enna|yaar|naan|ennoda|mugavari|veedu|vaanga|irukk?en|nandri|vanakkam|inniku|innaiku|pakkathula|panam|kudunga|unga|neenga)\b/gi;

/** 'hi' | 'ta' | 'hinglish' | 'en', or null when the text is too thin to tell ("ok", "STOP", "560001"). */
export function detectLanguage(text) {
  const tamil = (text.match(/[\u0B80-\u0BFF]/g) || []).length;
  const deva = (text.match(/[\u0900-\u097F]/g) || []).length;
  if (tamil || deva) return tamil >= deva ? 'ta' : 'hi';
  const words = text.toLowerCase().match(/[a-z']+/g) || [];
  if (!words.length) return null;
  const ta = (text.match(TANGLISH) || []).length;
  const hing = (text.match(HINGLISH) || []).filter((w) => !/^(do|main|kar|ho)$/i.test(w) || words.length < 3 || !/\b(i|the|you|is|to)\b/i.test(text)).length;
  if (ta && ta >= hing) return 'ta';
  if (hing && hing / words.length >= 0.15) return 'hinglish';
  if (words.length === 1 && !/^(yes|yeah|yep|no|tomorrow|today|cancel|morning|afternoon|evening|thanks|hello|hi|correct)$/.test(words[0])) return null;
  return 'en';
}

/**
 * Should a second reader look at this? Yes when the rules found nothing, or only a weak word such as
 * "nahi" inside a longer sentence. A plain yes to our confirmation is never second-guessed.
 */
export function isUnsure(m, stage = 'open') {
  if (m.optOut) return false;
  if (m.empty) return true;
  const solid = m.date || m.slot || m.address || m.addressWrong || m.addressOk || m.prepaid || m.notPrepaid || m.rto || m.human
    || m.received || m.wrongNumber || m.offer || m.abuse || m.offTopic || m.greeting;
  return !solid && m.text.split(/\s+/).length >= 4 && !(stage === 'confirm' && m.yes);
}

/** Read one customer message. `ctx.expectAddress` loosens the address rules while we are asking for one. */
export function understand(rawText, ctx = {}) {
  const text = normaliseDigits(String(rawText).normalize('NFC')).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/[’‘]/g, "'").trim();
  const now = ctx.now ?? Date.now();
  const r = { text, language: detectLanguage(text), optOut: wantsOptOut(text) };
  if (r.optOut) return r;

  r.offer = is.offer(text);
  const core = text.replace(/\b(paise|paisa|money)\s+(wapas|vapas|back)( kar\w*)?\b/gi, ' ').replace(/पैसे वापस( कर\S*)?/g, ' ');
  r.addressOk = is.addressOk(text);
  r.addressWrong = !r.addressOk && is.addressWrong(text);
  r.address = parseAddress(text, { expected: ctx.expectAddress, wrong: r.addressWrong, known: ctx.knownAddress });
  // Address words such as "Church Street, 2nd Cross" must not be read as dates or slots.
  const plain = r.address ? r.address.rest : core;

  r.date = parseDate(plain, now);
  r.slot = parseSlot(plain);
  r.human = is.human(plain);
  r.received = is.received(plain);
  r.wrongNumber = is.wrongNumber(plain);
  r.notPrepaid = is.notPrepaid(plain);
  r.prepaid = !r.notPrepaid && is.prepaid(plain);
  r.keep = NOT_RTO(plain);
  r.denied = /\b(never|did ?n[o']?t|did not|not) (order|ordered|place|placed)|order (hi )?(nahi|nahin|nhi|nai)|(nahi|nahin|nhi) manga|order pannal/i.test(plain) || /ऑर्डर (ही )?नहीं|ऑर्डर नहीं|नहीं (मंगा|मँगा)|ஆர்டர் (செய்ய|பண்ண)(வில்லை|ல)/.test(plain);
  r.rto = !r.keep && RTO(plain.replace(/\b(online|upi|link|discount|call)\b[^.!?,]{0,10}\b(nahi|nahin) chahiye/gi, ' ')) && !(r.date && r.slot);
  r.want = !r.rto && (r.keep || is.want(plain) || /\bi want\b/i.test(plain));
  r.abuse = is.abuse(plain);
  r.offTopic = is.offTopic(plain);
  r.question = is.question(plain);
  r.thanks = is.thanks(plain);
  r.greeting = is.greeting(text);
  const calm = plain.replace(/\b(no (problem|issue|worries)|koi baat nahi|dikkat nahi)\b/gi, ' ok ');
  r.no = NO.test(calm) && !/^\s*(yes|haa?n|ஆம்|हाँ|हां)/i.test(calm);
  r.yes = !r.no && YES.test(calm) && calm.split(/\s+/).length <= 12;
  const helper = plain.match(/\b(?:give|leave|hand|de do|de dena|dena)\b.*\b(security|guard|neighbou?r|brother|sister|wife|husband|mother|father|padosi|bhai|watchman|reception)\b|\b(security|guard|neighbou?r|padosi|watchman|reception)\b.*\b(ko|with|de do|dena|leave)\b/i);
  r.handover = helper ? (helper[1] || helper[2]).toLowerCase() : null;

  r.empty = !(r.offer || r.address || r.addressWrong || r.addressOk || r.date || r.slot || r.human || r.received || r.wrongNumber
    || r.notPrepaid || r.prepaid || r.rto || r.want || r.abuse || r.offTopic || r.question || r.thanks || r.greeting || r.yes || r.no);
  return r;
}
