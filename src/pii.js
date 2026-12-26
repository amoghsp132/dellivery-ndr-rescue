// Masking for anything that leaves our database: logs and LLM prompts.
const ADDRESS_HINT = /\b(flat|house|h\.?\s?no|plot|door|floor|block|tower|sector|street|road|nagar|colony|lane|gali|cross|main|layout|apartments?|apt|society|villa|near|opposite|landmark|address|pata)\b|पता|मकान|गली|नगर|के पास|முகவரி|தெரு|அருகில்|நகர்/i;

/** Mask digits, contacts, known names and the shipment id inside free text. */
export function maskText(text, known = []) {
  let out = String(text ?? '');
  for (const value of known) {
    if (!value) continue;
    for (const part of [String(value), ...String(value).split(/\s+/)]) {
      if (part.length < 3) continue;
      out = out.replace(new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '<NAME>');
    }
  }
  return out
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)?/g, '<CONTACT>')
    .replace(/\bDLV\w+/gi, '<AWB>')
    .replace(/(\+?\d[\s-]?){10,14}/g, '<PHONE> ')
    .replace(/\d{4,}/g, '<NUM>');
}

/** True when text may hold a postal address. Such text is never sent to an LLM. */
export function looksLikeAddress(text) {
  const t = String(text).replace(/(\+?\d[\s-]?){10,14}/g, ' '); // phone numbers are masked separately
  return (ADDRESS_HINT.test(t) && /\d/.test(t)) || /\b\d{5,6}\b/.test(t) || /\b[a-z]-?\d+\s*,/i.test(t);
}

export function log(event, fields = {}) {
  const safe = {};
  for (const [k, v] of Object.entries(fields)) {
    safe[k] = typeof v === 'string' ? maskText(v) : v;
  }
  if (process.env.LOG_LEVEL !== 'silent') console.log(JSON.stringify({ t: new Date().toISOString(), event, ...safe }));
}
