// Does the LLM fallback help? Plays messages the rules cannot read, with the LLM off and then on.
// Reads LLM_BASE_URL, LLM_API_KEY and LLM_MODEL from .env: npm run llm-check
process.env.LOG_LEVEL ||= 'silent';
const { understand, isUnsure } = await import('../src/agent/nlu.js');
const { classify, llmEnabled } = await import('../src/agent/llm.js');
if (!llmEnabled()) { console.error('Fill LLM_BASE_URL, LLM_API_KEY and LLM_MODEL in .env first.'); process.exit(1); }
const now = Date.parse('2026-12-28T05:00:00Z');
// [message, field that must be true, or null when nothing should be understood]
const CASES = [
  ['swing by once the sun has set, the day following this one', 'slot'], ['my folks will be around after lunch, drop it then', 'slot'],
  ['nah keep it, not spending on this anymore', 'rto'], ['bro yeh maine liya hi kab tha', 'rto'], ['main ab yeh lene wala nahi hoon', 'rto'],
  ['अब मेरा मन बदल गया है, रहने दीजिए', 'rto'], ['மனசு மாறிடுச்சு, இது இனி எனக்கு எதுக்கு', 'rto'], ['please leave me alone and lose my contact', 'optOut'],
  ['can I transfer the money from my phone', 'prepaid'], ['paisa phone se bhej sakta hoon kya', 'prepaid'], ['someone from your side should ring me up', 'human'],
  ['the sky is a nice colour', null],
];
let rules = 0; let both = 0;
for (const [text, want] of CASES) {
  const r = understand(text, { now });
  const hit = (m) => (want ? Boolean(m?.[want]) : !m || !(m.rto || m.optOut || m.prepaid || m.slot || m.human));
  const a = hit(r); rules += a;
  let b = a; let note = 'rules';
  if (isUnsure(r)) {
    const out = await classify(text, { asked: 'CUSTOMER_NOT_REACHABLE', known: [], today: '2026-12-28' });
    note = out ? 'llm' : 'llm gave no answer'; b = hit(out?.fields); await new Promise((z) => { setTimeout(z, 7000); }); // stay under a free tier's per-minute limit
  }
  both += b; console.log(`${b ? 'PASS' : 'MISS'}  [${note}]  ${text}`);
}
console.log(`\nRules only: ${rules}/${CASES.length}   With LLM: ${both}/${CASES.length}`);
