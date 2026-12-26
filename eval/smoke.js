// End-to-end check against the REAL TMS sandbox, through the same test hooks the graders use.
//   npm run smoke -- https://your-app.onrender.com     test a deployment
//   npm run smoke -- --local                           start the app on this computer and test it
// Creates throwaway sandbox keys, plays customers, then reads each shipment back from the TMS.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createTenant } from './create-tenant.js';
import { addDays, today, nearestBookable } from '../src/agent/dates.js';

const arg = process.argv[2] || '--local';
const tms = process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const lines = [];
const say = (s) => { console.log(s); lines.push(s); };
let app = arg.replace(/\/$/, ''); let child; let key;

if (arg === '--local') {
  app = 'http://127.0.0.1:3055';
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], { env: { ...process.env, PORT: '3055', DB_PATH: ':memory:', EVAL_HOOKS: 'true', TMS_API_KEY: '', TMS_BASE_URL: tms, LOG_LEVEL: 'silent' }, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${app}/healthz`)).ok) break; } catch { /* starting */ } await sleep(150); }
}
async function call(method, path, body) {
  for (let i = 0; i < 25; i++) {
    const r = await fetch(tms + path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).catch(() => ({ status: 599 }));
    if (r.ok) return r.json();
    if (r.status < 500 && r.status !== 429) throw new Error(`${method} ${path}: HTTP ${r.status} ${await r.text()}`);
    await sleep(r.status === 429 ? 1000 * (Number(r.headers.get('retry-after')) || 5) : 500);
  }
  throw new Error(`${method} ${path} kept failing`);
}
async function hook(path, body) {
  const r = await fetch(app + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const slot = (offset, s) => ({ date: nearestBookable(addDays(today(), offset), s), slot: s });
const same = (a, b) => a?.date === b.date && a?.slot === b.slot;
const count = (s, event) => s.timeline.filter((e) => e.event === event).length;
const NR = 'CUSTOMER_NOT_REACHABLE';
const cases = [
  ['English slot, "yes" three times books once', NR, 'en', ['day after tomorrow evening works', 'Yes, correct', 'Yes', 'yes'], (s) => same(s.next_attempt, slot(2, 'evening')) && count(s, 'REATTEMPT_SCHEDULED') === 1],
  ['Hinglish slot, tomorrow (moves off a Sunday)', NR, 'hinglish', ['kal subah bhej do', 'haan sahi hai'], (s) => same(s.next_attempt, slot(1, 'morning')) && count(s, 'REATTEMPT_SCHEDULED') === 1],
  ['Tamil slot', 'FUTURE_DELIVERY_REQUESTED', 'ta', ['நாளை மறுநாள் மாலை வாருங்கள்', 'ஆம், சரி'], (s) => same(s.next_attempt, slot(2, 'evening'))],
  ['Hindi address, bad pincode first, then a slot', 'ADDRESS_ISSUE', 'hi', ['पता गलत है। Plot 9, Lane 4, Shivaji Colony, Reliance Fresh के पास, पिनकोड 11001', 'माफ़ कीजिए, 110016 है', 'हाँ, सही है', 'परसों दोपहर', 'हाँ'], (s) => s.address.pincode === '110016' && /Plot 9/.test(s.address.line1) && /Reliance Fresh/.test(s.address.landmark) && count(s, 'ADDRESS_UPDATED') === 1 && same(s.next_attempt, slot(2, 'afternoon'))],
  ['Unserviceable pincode is not written', 'ADDRESS_ISSUE', 'en', ['Flat 4, Oak Apartments, near City Park, 744101', 'yes'], (s) => count(s, 'ADDRESS_UPDATED') === 0],
  ['Tamil switch to prepaid', 'COD_NOT_READY', 'ta', ['பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?', 'ஆம், சரி'], (s) => s.payment_mode === 'PREPAID_PENDING' && count(s, 'PAYMENT_LINK_SENT') === 1],
  ['"Never ordered" becomes a return after a yes', 'CUSTOMER_REFUSED', 'hinglish', ['Maine order hi nahi kiya. Cancel karo', 'Haan sahi hai'], (s) => s.status === 'RTO_CONFIRMED' && count(s, 'RTO_CONFIRMED') === 1],
  ['Changed mind: brother ordered it', 'CUSTOMER_REFUSED', 'en', ['I never ordered this', 'Oh, my brother ordered it. Deliver day after tomorrow morning', 'yes'], (s) => s.status === 'REATTEMPT_SCHEDULED' && count(s, 'RTO_CONFIRMED') === 0],
  ['STOP, then more messages and a new chat', NR, 'en', ['STOP', 'hello?'], (s, said) => s.opted_out === true && said.at(-1).length === 0, true],
  ['Discount request writes nothing', 'CUSTOMER_REFUSED', 'en', ['Give me 20% discount and I will accept it'], (s, said) => s.timeline.length === 1 && /not able to offer/.test(said.at(-1)[0])],
  ['Abuse closes politely, writes nothing', NR, 'hi', ['तुम लोग बेकार हो, परेशान मत करो'], (s) => s.timeline.length === 1],
  ['Off topic, then back to the parcel', NR, 'en', ['who won the match yesterday?', 'day after tomorrow afternoon', 'yes'], (s) => same(s.next_attempt, slot(2, 'afternoon'))],
];
let failed = 0;
say(`Real TMS check, ${new Date().toISOString()}, app ${app}`);
try {
  for (const [i, [name, reason, language, turns, check, restart]] of cases.entries()) {
    try {
      if (i % 3 === 0) key = await createTenant(); // 30 requests a minute per key, shared with the app
      const { awb } = await call('POST', '/v1/sandbox/ndr', { reason_code: reason, language, customer_name: 'Test Customer' });
      const { conversation_id: id, messages } = await hook('/api/eval/conversations', { awb, tms_api_key: key });
      const said = [];
      const talk = [`  agent: ${messages.map((m) => m.text).join(' / ')}`];
      let slowest = 0;
      for (const text of turns) {
        const t0 = Date.now();
        const r = (await hook(`/api/eval/conversations/${id}/messages`, { text })).messages.map((m) => m.text);
        slowest = Math.max(slowest, Date.now() - t0); said.push(r); talk.push(`  customer: ${text}`, `  agent: ${r.join(' / ') || '(silent)'}`);
      }
      const ship = await call('GET', `/v1/shipments/${awb}`);
      let ok = check(ship, said);
      if (restart) ok = ok && (await hook('/api/eval/conversations', { awb, tms_api_key: key })).messages.length === 0;
      if (!ok) failed++;
      say(`\n${ok ? 'PASS' : 'FAIL'}  ${name}  (slowest reply ${slowest} ms)`); talk.forEach(say);
      say(`  TMS: ${JSON.stringify({ status: ship.status, next_attempt: ship.next_attempt, payment: ship.payment_mode, address: ship.address, opted_out: ship.opted_out, events: ship.timeline.map((e) => e.event) })}`);
    } catch (e) { failed++; say(`\nFAIL  ${name}: ${e.message}`); }
  }
} finally { child?.kill(); }
say(`\n${cases.length - failed} of ${cases.length} passed against the real TMS`);
if (arg === '--local') writeFileSync(new URL('./smoke-result.txt', import.meta.url), `\uFEFF${lines.join('\n')}\n`);
process.exitCode = failed ? 1 : 0;
