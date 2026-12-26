// Local address reader. Address text never goes to an LLM.

/** Devanagari and Tamil digits to ASCII. */
export function normaliseDigits(text) {
  return text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/[௦-௯]/g, (d) => String(d.charCodeAt(0) - 0x0be6));
}

const PIN_WORD = /(?:pin\s?-?\s?code|pincode|\bpin\b|zip(?: code)?|पिन\s?कोड|पिन|பின்\s?கோடு|பின்)\s*(?:is|hai|no\.?|number|है|:|-|=)*\s*/i;
const HOUSE = /\b(flat|house|h\.?\s?no\.?|plot|door|d\.?\s?no\.?|floor|block|tower|sector|street|road|rd|nagar|colony|lane|gali|cross|\d(?:st|nd|rd|th) main|layout|apartments?|apts?|society|villa|vihar|enclave|extension|phase|stage|chowk|marg|bazaa?r|makaa?n)\b|मकान|फ्लैट|फ़्लैट|गली|नगर|कॉलोनी|सेक्टर|रोड|வீட்டு|தெரு|நகர்|பிளாட்|சாலை/i;

// A leading complaint such as "The address is wrong. It is ..." or "पता गलत है।"
const LEAD = new RegExp([
  /^.{0,45}?\b(?:wrong|incorrect|incomplete|missing|not correct|galat|adhura|changed|thappu)\b(?:\s+(?:hai|tha|thi|diya|hua|h))*\s*[.,:;!\-]*\s*/.source,
  /^.{0,40}?(?:गलत|ग़लत|अधूरा)(?:\s*(?:है|था|हैं))*\s*[।.,:;!\-]*\s*/.source,
  /^.{0,40}?(?:தவறு|தப்பு|தவறானது)\s*[.,:;!\-]*\s*/.source,
].join('|'), 'i');
const PREFIX = /^\s*(?:(?:sorry|ok|okay|yes|haa?n|hi|hello|please|pls|and|it'?s|it is|its|this is|here is|note|use|update (?:it )?to|change (?:it )?to|(?:my |the |new |full |complete |correct |right |sahi |naya |mera |actual |delivery )*(?:address|pata|mugavari)(?: is| hai|:|-)*|सही पता|पूरा पता|नया पता|मेरा पता|पता|(?:சரியான |புதிய |முழு )?முகவரி|है|:|-)(?![a-z])\s*[,:.\-]*\s*)+/i;
const NO_LANDMARK = /\b(no|without|koi|not any)\s+(?:nearby\s+)?landmark(\s+nahi\w*)?\b|\blandmark (nahi|nahin|none|na|illa)\b|कोई लैंडमार्क नहीं|लैंडमार्क नहीं|லேண்ட்மார்க் இல்லை/i;
const DATEISH = /\b(tomorrow|today|day after|kal|parso|aaj|subah|shaam|dopahar|morning|afternoon|evening|deliver|bhej|please|pls|thanks?|thank you|discount|refund|upi|online|pay)\b|कल|परसों|सुबह|शाम|दोपहर|நாளை|காலை|மாலை|மதியம்/i;

function findPincode(t, contextual) {
  const phoneFree = t.replace(/(\+?91[\s-]?)?\b[6-9]\d{9}\b/g, (m) => ' '.repeat(m.length));
  const good = [...phoneFree.matchAll(/(?<!\d)([1-9]\d{2})\s?(\d{3})(?!\d)/g)]
    .filter((m) => !/\b(not|nahi|instead of)\s*$/i.test(phoneFree.slice(0, m.index)) && !/^\s*(nahi|नहीं|இல்லை)/i.test(phoneFree.slice(m.index + m[0].length)));
  if (good.length) { const m = good.at(-1); return { pin: m[1] + m[2], valid: true, start: m.index, end: m.index + m[0].length }; }
  const tagged = phoneFree.match(new RegExp(`(?:${PIN_WORD.source})(\\d[\\d ]{1,8}\\d)`, 'i'));
  if (tagged) return { pin: tagged[1].replace(/ /g, ''), valid: false, start: tagged.index, end: tagged.index + tagged[0].length };
  if (contextual) {
    const loose = [...phoneFree.matchAll(/(?<!\d)\d{5,8}(?!\d)/g)].at(-1) || (/^\D*\d{3,8}\D*$/.test(phoneFree) && contextual === 'pincode' ? phoneFree.match(/\d{3,8}/) : null);
    if (loose) return { pin: loose[0], valid: false, start: loose.index, end: loose.index + loose[0].length };
  }
  return null;
}

function findLandmark(t) {
  const STOP = '(?=\\s*(?:[,.;।\\n]|$|\\bpin|\\bpincode|पिन|பின்|\\b\\d{5,6}\\b))';
  const tries = [
    [new RegExp(`\\bland\\s?mark\\s*(?:is|hai|:|-)*\\s*(?:near\\s+)?([^,.;।\\n]+?)(?:\\s+hai)?${STOP}`, 'i'), ''],
    [new RegExp(`(?:लैंडमार्क|லேண்ட்மார்க்)\\s*[:-]?\\s*([^,.;।\\n]+?)${STOP}`), ''],
    [new RegExp(`\\b(?:near(?:by)?(?: to)?|close to|next to|beside)\\s+(?:the\\s+)?([^,.;।\\n]+?)${STOP}`, 'i'), ''],
    [new RegExp(`\\b(?:opposite|opp\\.?)\\s*(?:to\\s+)?(?:the\\s+)?([^,.;।\\n]+?)${STOP}`, 'i'), 'Opposite '],
    [new RegExp(`\\bbehind\\s+(?:the\\s+)?([^,.;।\\n]+?)${STOP}`, 'i'), 'Behind '],
    [/([^,.;।\n]+?)\s+(?:ke|k)\s+(?:paas|pas|bagal|nazdeek|nazdik)(?:\s+(?:mein|me))?(?:\s+hai)?/i, ''],
    [/([^,.;।\n]+?)\s+ke\s+(?:saamne|samne)(?:\s+hai)?/i, 'Opposite '],
    [/([^,.;।\n]+?)\s+ke\s+(?:peeche|piche)(?:\s+hai)?/i, 'Behind '],
    [/([^,.;।\n]+?)\s+(?:के पास|के नज़दीक|के बगल)(?:\s*में)?(?:\s*है)?/, ''],
    [/([^,.;।\n]+?)\s+के सामने(?:\s*है)?/, 'Opposite '],
    [/([^,.;।\n]+?)\s+के पीछे(?:\s*है)?/, 'Behind '],
    [/([^,.;।\n]+?)\s*(?:அருகில்|பக்கத்தில்|பக்கம்|கிட்ட|pakkathula)/i, ''],
    [/([^,.;।\n]+?)\s*(?:எதிரில்|எதிரே)/, 'Opposite '],
  ];
  for (const [re, label] of tries) {
    const m = t.match(re);
    if (!m) continue;
    const name = m[1].replace(PREFIX, '').trim();
    if (name.length >= 2) return { value: label + name, start: m.index, end: m.index + m[0].length };
  }
  return null;
}

/**
 * -> null when the text holds no address, else
 * { line1?, landmark?, pincode?, badPincode?, noLandmark?, rest } where `rest` is the text left for other rules.
 */
export function parseAddress(text, { expected = false, wrong = false } = {}) {
  const pin = findPincode(text, expected === 'pincode' ? 'pincode' : expected || wrong || HOUSE.test(text));
  const strong = Boolean(pin) || wrong || (HOUSE.test(text) && /\d/.test(text) && /,/.test(text));
  if (!strong && !expected) return null;

  const out = { rest: '' };
  if (pin) out[pin.valid ? 'pincode' : 'badPincode'] = pin.pin;
  if (NO_LANDMARK.test(text)) out.noLandmark = true;

  // Work sentence by sentence so "Deliver tomorrow evening." is left for the date rules.
  let body = pin ? `${text.slice(0, pin.start)} ; ${text.slice(pin.end)}` : text;
  body = body.replace(new RegExp(`${PIN_WORD.source}(?=\\s*;|\\s*$|[,.])`, 'gi'), ' ');
  body = body.replace(NO_LANDMARK, ' ');
  if (LEAD.test(body)) body = body.replace(LEAD, '');

  const kept = [];
  const others = [];
  for (const part of body.split(/(?<=[।!?\n;])|(?<=[a-z\u0900-\u0BFF]{3}\.)\s|\s+(?:and|aur|और)\s+(?=(?:deliver|please|kal|parso|come|send|bhej))/i)) {
    if (!part) continue;
    (DATEISH.test(part) && !(HOUSE.test(part) && /\d/.test(part)) ? others : kept).push(part);
  }
  let addr = kept.join(' ');
  // "Flat 3, MG Road, deliver tomorrow evening": cut the trailing request off the address
  const cut = addr.split(',').findIndex((p, i) => i > 0 && DATEISH.test(p) && !HOUSE.test(p));
  if (cut > 0) { const bits = addr.split(','); others.push(bits.slice(cut).join(',')); addr = bits.slice(0, cut).join(','); }

  const lm = findLandmark(addr);
  if (lm && !out.noLandmark) {
    out.landmark = clean(lm.value);
    addr = `${addr.slice(0, lm.start)} , ${addr.slice(lm.end)}`;
  }
  const line = clean(addr.replace(PREFIX, ''));
  const plausible = /\d/.test(line) ? /[a-z\u0900-\u0BFF]/i.test(line) || expected === 'line1' : HOUSE.test(line) && line.split(/\s+/).length >= 2;
  if (plausible && line.length >= 3 && line.length <= 200) out.line1 = line;
  else if (expected === 'landmark' && !out.landmark && !pin && !out.noLandmark && line && !DATEISH.test(line)
    && line.split(/\s+/).length <= 6 && !/^(yes|no|ok|haa?n|nahi|हाँ|नहीं|ஆம்|இல்லை|sahi|correct|why|what|kya|who)\b/i.test(line) && !/[?]/.test(text)) out.landmark = line;
  else others.push(addr);

  out.rest = others.join(' ').replace(/[;\s]+/g, ' ').trim();
  if (!out.line1 && !out.landmark && !out.pincode && !out.badPincode && !out.noLandmark) return null;
  return out;
}

function clean(s) {
  return s.replace(/[;\n]+/g, ',').replace(/\s+/g, ' ').replace(/(\s*,\s*)+/g, ', ').replace(/^[\s,.:\-।]+|[\s,.:\-।]+$/g, '')
    .replace(/\s+(hai|है|h)$/i, '').trim();
}
