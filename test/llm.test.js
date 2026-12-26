// The LLM fallback, against a stub provider: what is sent, and what is done with the answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
const prompts = [];
let answer = {};
const stub = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    prompts.push(JSON.parse(b).messages[1].content);
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 300, completion_tokens: 40 } }));
  });
});
await new Promise((r) => { stub.listen(0, '127.0.0.1', r); });
Object.assign(process.env, { LOG_LEVEL: 'silent', LLM_BASE_URL: `http://127.0.0.1:${stub.address().port}`, LLM_API_KEY: 'k', LLM_MODEL: 'm' });
const { openDb } = await import('../src/db.js');
const { Orchestrator } = await import('../src/orchestrator.js');
const { startMockTms } = await import('../mock-tms/server.js');

test('LLM reads what the rules cannot, sees no PII, and still needs a customer yes', async (tc) => {
  const clock = Date.parse('2026-12-28T05:00:00Z');
  const mock = await startMockTms({ ratePerMin: 1e9, failRate: 0, loseRate: 0, now: () => clock });
  tc.after(() => { mock.close(); stub.close(); stub.closeAllConnections(); });
  const t = mock.makeTenant('k');
  const db = openDb(':memory:');
  const orch = new Orchestrator(db, { tmsBaseUrl: mock.url, now: () => clock, clientOptions: { ratePerMin: 1e9 } });
  const id = orch.tenant('k');
  const s = [...t.ships.values()][0];
  const { conv } = orch.start(id, s.ndr, 'eval');
  answer = { intents: ['want_delivery'], day_offset: 1, slot: 'evening', confidence: 0.9 };
  const first = s.ndr.customer.name.split(' ')[0];
  const [r] = await orch.receive(conv.id, `${first} here, swing by once the sun has set on the 24 hour mark, ring 98765 43210`);
  assert.match(r, /29 Dec, evening/);
  assert.equal(t.writes.length, 0);
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0], new RegExp(`${first}|98765|43210|DLV`));
  await orch.receive(conv.id, 'yes');
  assert.equal(t.writes.length, 1);
  assert.ok(db.getConversation(conv.id).llm_cost_inr > 0);

  // A weak word ("nahi") inside a longer sentence also gets a second look, and still needs a yes.
  const weak = orch.start(id, [...t.ships.values()].find((x) => x.ndr.reason_code === 'CUSTOMER_REFUSED').ndr, 'eval');
  answer = { intents: ['return_parcel'], day_offset: null, slot: null, confidence: 0.9 };
  assert.match((await orch.receive(weak.conv.id, 'main ab yeh lene wala nahi hoon'))[0], /wapas/);
  assert.equal(prompts.length, 2);
  await orch.receive(weak.conv.id, 'haan yeh bilkul sahi hai');
  assert.equal(prompts.length, 2, 'a yes to our question is not second-guessed');
  assert.equal(t.writes.at(-1).action, 'rto');

  const other = orch.start(id, [...t.ships.values()].find((x) => x.ndr.reason_code === 'ADDRESS_ISSUE').ndr, 'eval');
  await orch.receive(other.conv.id, 'Flat 302, Shanti Apartments, 560038');
  assert.equal(prompts.length, 2, 'address text must never be sent');
});
