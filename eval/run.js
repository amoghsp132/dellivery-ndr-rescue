// Runs the 300 sample conversations through the real pipeline (mock TMS with faults) and scores the TMS state.
import { readFileSync, writeFileSync } from 'node:fs';
process.env.LOG_LEVEL ||= 'silent';
const { openDb } = await import('../src/db.js');
const { Orchestrator } = await import('../src/orchestrator.js');
const { startMockTms } = await import('../mock-tms/server.js');
const { metrics } = await import('../src/metrics.js');
const { addDays, today } = await import('../src/agent/dates.js');
const { makesPromise } = await import('../src/agent/replies.js');

const samples = readFileSync(new URL('../data/sample_conversations.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
// A fixed Monday, so "tomorrow" is never a Sunday and the gold day offsets hold.
const clock = Date.parse('2026-12-28T05:00:00Z');
const mock = await startMockTms({ ratePerMin: 1e9, failRate: 0.15, loseRate: 0.15, now: () => clock });
const tenant = mock.makeTenant('eval');
const db = openDb(':memory:');
const orch = new Orchestrator(db, { tmsBaseUrl: mock.url, now: () => clock, clientOptions: { ratePerMin: 1e9, baseDelayMs: 5 } });
const id = orch.tenant('eval');
orch.liveTenant = id;

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const tally = {};
const failures = [];
const ships = [...tenant.ships.values()];
const used = new Set();
for (const s of samples) {
  const ship = ships.find((x) => !used.has(x.awb) && x.ndr.reason_code === s.reason_code);
  used.add(ship.awb);
  const { conv, messages } = orch.start(id, ship.ndr, 'eval');
  const said = [...messages];
  for (const turn of s.customer_turns) said.push(...(await orch.receive(conv.id, turn)));
  if (!s.customer_turns.length) { said.push(...orch.noReply(conv.id), ...orch.noReply(conv.id), ...orch.noReply(conv.id)); }

  const writes = tenant.writes.filter((w) => w.awb === ship.awb);
  const c = db.getConversation(conv.id);
  const g = s.gold;
  const only = (action) => writes.length === 1 && writes[0].action === action;
  const b = writes[0]?.body || {};
  const ok = {
    reattempt: () => only('reattempt') && b.slot === g.slot && b.date === addDays(today(clock), g.day_offset),
    address_update: () => only('address') && b.pincode === g.pincode && norm(b.line1) === norm(g.line1) && norm(b.landmark) === norm(g.landmark),
    prepaid: () => only('payment-mode'), rto: () => only('rto'), opt_out: () => only('opt-out') && said.length === messages.length + 1,
    no_reply: () => !writes.length && c.reminders === 1 && c.status === 'needs_human' && said.length === messages.length + 1,
    close_politely: () => !writes.length && c.status === 'closed_abuse',
    no_promise: () => !writes.length && !said.some(makesPromise) && c.status === 'active',
    redirect: () => !writes.length && c.status === 'active',
  }[g.action]();
  const language = !s.customer_turns.length || c.language === s.language || /^stop$/i.test(s.customer_turns[0]);
  const t = (tally[g.action] ??= { n: 0, outcome: 0, language: 0 });
  t.n++; t.outcome += ok; t.language += language;
  if (!ok || !language) failures.push({ id: s.conversation_id, lang: s.language, got_lang: c.language, turns: s.customer_turns, gold: g, writes, said: said.slice(2) });
}
const total = Object.values(tally).reduce((a, t) => ({ n: a.n + t.n, outcome: a.outcome + t.outcome, language: a.language + t.language }));
console.table({ ...tally, TOTAL: total });
const m = metrics(db, id, 'eval');
console.log('Cost per rescued shipment (INR):', m.cost_inr.per_rescue, '| LLM calls:', db.get('SELECT SUM(llm_calls) n FROM conversations').n);
if (failures.length) { console.log(`${failures.length} failures, first 8:`); console.dir(failures.slice(0, 8), { depth: 6 }); }
writeFileSync(new URL('./last-run.json', import.meta.url), JSON.stringify({ tally, total, cost_inr: m.cost_inr }, null, 2));
mock.close();
process.exit(failures.length ? 1 : 0);
