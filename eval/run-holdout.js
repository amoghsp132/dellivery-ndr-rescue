process.env.LOG_LEVEL ||= 'silent';
const { HOLDOUT } = await import('./holdout.js');
const { openDb } = await import('../src/db.js');
const { Orchestrator } = await import('../src/orchestrator.js');
const { startMockTms } = await import('../mock-tms/server.js');
const { makesPromise } = await import('../src/agent/replies.js');
const clock = Date.parse('2026-12-28T05:00:00Z');
const mock = await startMockTms({ ratePerMin: 1e9, failRate: 0.1, loseRate: 0.2, now: () => clock });
const t = mock.makeTenant('hold');
const orch = new Orchestrator(openDb(':memory:'), { tmsBaseUrl: mock.url, now: () => clock, clientOptions: { ratePerMin: 1e9, baseDelayMs: 3 } });
const id = orch.tenant('hold');
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const show = (w) => (w.action === 'reattempt' ? `reattempt:${w.body.date}:${w.body.slot}` : w.action === 'address' ? `address:${w.body.pincode}:${norm(w.body.line1)}:${norm(w.body.landmark)}` : w.action);
const used = new Set();
let pass = 0;
for (const [reason, turns, want] of HOLDOUT) {
  const s = [...t.ships.values()].find((x) => x.ndr.reason_code === reason && !used.has(x.awb));
  used.add(s.awb);
  const { conv } = orch.start(id, { ...s.ndr, courier_remark: '' }, 'eval');
  const said = [];
  for (const x of turns) said.push(`> ${x}`, ...(await orch.receive(conv.id, x)));
  const got = t.writes.filter((w) => w.awb === s.awb).map(show);
  const ok = JSON.stringify(got) === JSON.stringify(want) && !said.some((x) => !x.startsWith('>') && makesPromise(x));
  pass += ok;
  if (!ok) console.log('FAIL', reason, { want, got }, `\n   ${said.join('\n   ')}`);
}
console.log(`Hold-out phrasings: ${pass}/${HOLDOUT.length}`);
mock.close();
process.exit(pass === HOLDOUT.length ? 0 : 1);
