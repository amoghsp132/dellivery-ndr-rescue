// End-to-end check of a deployment against the real TMS sandbox:
//   npm run smoke -- https://your-app.onrender.com [tms key]
// Plays customers through the test hooks, then reads each shipment back from the TMS.
import { createTenant } from './create-tenant.js';

const app = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const tms = process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
const key = process.argv[3] || (await createTenant());
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function call(method, path, body) {
  for (let i = 0; i < 12; i++) {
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
const cases = [
  ['CUSTOMER_NOT_REACHABLE', 'en', ['Yes I want it. day after tomorrow evening works', 'Yes, correct'], /evening/],
  ['ADDRESS_ISSUE', 'hi', ['पता गलत है। Plot 9, Lane 4, Shivaji Colony, Reliance Fresh के पास, पिनकोड 11001', 'माफ़ कीजिए, 110016 है', 'हाँ, सही है'], /110016/],
  ['COD_NOT_READY', 'ta', ['பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?', 'ஆம், சரி'], /prepaid/i],
  ['CUSTOMER_REFUSED', 'hi', ['Maine order hi nahi kiya. Cancel karo', 'Haan sahi hai'], /rto/i],
  ['CUSTOMER_NOT_REACHABLE', 'en', ['STOP'], /opt/i],
];
let failed = 0;
for (const [reason, language, turns, expect] of cases) {
  try {
    const made = await call('POST', '/v1/sandbox/ndr', { reason_code: reason, language, customer_name: 'Test Customer' });
    const awb = (JSON.stringify(made).match(/"awb":"([^"]+)"/) || [])[1];
    const { conversation_id: id, messages } = await hook('/api/eval/conversations', { awb, tms_api_key: key });
    console.log(`\n--- ${reason} (${language}) ${awb}`); messages.forEach((m) => console.log(`  agent: ${m.text}`));
    for (const text of turns) {
      console.log(`  customer: ${text}`);
      (await hook(`/api/eval/conversations/${id}/messages`, { text })).messages.forEach((m) => console.log(`  agent: ${m.text}`));
    }
    const ship = JSON.stringify(await call('GET', `/v1/shipments/${awb}`));
    const ok = expect.test(ship);
    if (!ok) failed++;
    console.log(ok ? '  PASS: the TMS shows the outcome' : '  CHECK: outcome not found in the TMS record');
    console.log(`  TMS: ${ship.slice(0, 900)}`);
  } catch (e) { failed++; console.log(`  FAIL: ${e.message}`); }
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exitCode = failed ? 1 : 0;
