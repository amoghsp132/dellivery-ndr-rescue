import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.LOG_LEVEL = 'silent';
const { openDb } = await import('../src/db.js');
const { Orchestrator } = await import('../src/orchestrator.js');
const { startMockTms } = await import('../mock-tms/server.js');
const { makesPromise, say, opening, LANGS } = await import('../src/agent/replies.js');
const { maskText, looksLikeAddress } = await import('../src/pii.js');

let clock = Date.parse('2026-12-28T05:00:00Z'); // Monday 10:30 IST
let mock, t, db, orch, id;
before(async () => {
  mock = await startMockTms({ ratePerMin: 1e9, failRate: 0, loseRate: 0, now: () => clock });
  t = mock.makeTenant('k');
  db = openDb(':memory:');
  orch = new Orchestrator(db, { tmsBaseUrl: mock.url, now: () => clock, clientOptions: { ratePerMin: 1e9, baseDelayMs: 2, timeoutMs: 1000 } });
  id = orch.tenant('k');
  orch.liveTenant = id;
});
after(() => mock.close());

const used = new Set();
function begin(reason, source = 'eval') {
  const s = [...t.ships.values()].find((x) => x.ndr.reason_code === reason && !used.has(x.awb));
  used.add(s.awb);
  const { conv } = orch.start(id, s.ndr, source);
  return { conv, ship: s, say: (x) => orch.receive(conv.id, x), writes: () => t.writes.filter((w) => w.awb === s.awb), row: () => db.getConversation(conv.id) };
}

test('Sunday is refused and Monday offered; one yes books Monday', async () => {
  const saved = clock;
  clock = Date.parse('2026-12-26T05:00:00Z'); // Saturday
  const c = begin('CUSTOMER_NOT_REACHABLE');
  const [r] = await c.say('tomorrow evening');
  assert.match(r, /Sunday/); assert.match(r, /Monday, 28 Dec/);
  await c.say('yes');
  assert.deepEqual(c.writes().map((w) => [w.body.date, w.body.slot]), [['2026-12-28', 'evening']]);
  clock = saved;
});

test('nothing is written before the customer confirms', async () => {
  const c = begin('CUSTOMER_NOT_REACHABLE');
  await c.say('tomorrow evening');
  assert.equal(c.writes().length, 0);
});

test('two simultaneous confirmations book once', async () => {
  const c = begin('CUSTOMER_NOT_REACHABLE');
  await c.say('tomorrow evening');
  await Promise.all([c.say('yes'), c.say('yes'), c.say('yes')]);
  assert.equal(c.writes().length, 1);
});

test('a second conversation for the same shipment cannot double-book', async () => {
  const c = begin('CUSTOMER_NOT_REACHABLE');
  await c.say('tomorrow evening'); await c.say('yes');
  const again = orch.start(id, c.ship.ndr, 'eval');
  await orch.receive(again.conv.id, 'day after tomorrow morning');
  const [r] = await orch.receive(again.conv.id, 'yes');
  assert.match(r, /already booked/);
  assert.equal(c.writes().length, 1);
});

test('lost responses and 500s never cause a second write', async () => {
  Object.assign(mock.opts, { failRate: 0.3, loseRate: 0.6 });
  for (let i = 0; i < 25; i++) {
    const c = begin('CUSTOMER_NOT_REACHABLE');
    await c.say('tomorrow evening'); await c.say('yes');
    assert.equal(c.writes().length, 1);
    assert.equal(c.ship.reattempts.length, 1);
  }
  Object.assign(mock.opts, { failRate: 0, loseRate: 0 });
});

test('TMS down: the customer is told the truth and the write is finished later, once', async () => {
  const c = begin('CUSTOMER_NOT_REACHABLE');
  await c.say('tomorrow evening');
  mock.opts.failRate = 1;
  const [r] = await c.say('yes');
  assert.doesNotMatch(r, /Done/);
  assert.equal(c.row().status, 'needs_human');
  mock.opts.failRate = 0;
  db.run("UPDATE writes SET created_at = created_at - 60000 WHERE status='pending'");
  await orch.tick();
  assert.equal(c.writes().length, 1);
  assert.equal(c.row().status, 'resolved');
});

test('address: an unserviceable or short pincode is never written', async () => {
  const c = begin('ADDRESS_ISSUE');
  let [r] = await c.say('Flat 5, Sai Kunj, Baner Road, near DMart, pincode 41104');
  assert.match(r, /41104 is not a valid/);
  [r] = await c.say('999999');
  assert.match(r, /do not deliver to pincode 999999/);
  await c.say('yes');
  assert.equal(c.writes().length, 0);
  await c.say('411045'); await c.say('yes');
  assert.equal(c.writes()[0].body.pincode, '411045');
});

test('STOP is final: confirmed once, then silence, also for the desk and the reminder', async () => {
  const c = begin('CUSTOMER_NOT_REACHABLE', 'live');
  assert.equal((await c.say('STOP')).length, 1);
  assert.deepEqual(await c.say('hello?'), []);
  assert.deepEqual(orch.noReply(c.conv.id), []);
  assert.throws(() => orch.takeover(c.conv.id, 'ops', true), /opted out/);
  assert.equal(c.ship.opted_out, true);
  assert.deepEqual(orch.start(id, c.ship.ndr, 'live').messages, []);
});

test('after our database is lost, a STOP or a booking in the TMS is still respected', async () => {
  const a = begin('CUSTOMER_NOT_REACHABLE'); await a.say('STOP');
  const b = begin('CUSTOMER_NOT_REACHABLE'); await b.say('tomorrow evening'); await b.say('yes');
  const fresh = new Orchestrator(openDb(':memory:'), { tmsBaseUrl: mock.url, now: () => clock, clientOptions: { ratePerMin: 1e9, baseDelayMs: 2 } });
  fresh.liveTenant = fresh.tenant('k');
  const one = await fresh.ensure(id, a.ship.ndr, 'live');
  assert.deepEqual(one.messages, []); assert.equal(one.conv.status, 'opted_out');
  const two = await fresh.startFromTms(id, b.ship.awb, 'eval');
  assert.match(two.messages[0], /already booked for Tuesday, 29 Dec, evening/);
  await fresh.receive(two.conv.id, 'wednesday morning'); await fresh.receive(two.conv.id, 'yes');
  assert.equal(b.writes().length, 1);
});

test('a STOP recorded elsewhere stops us at the next write, without a reply', async () => {
  const c = begin('CUSTOMER_NOT_REACHABLE');
  await c.say('tomorrow evening');
  c.ship.opted_out = true;
  assert.deepEqual(await c.say('yes'), []);
  assert.equal(c.row().status, 'opted_out');
  assert.deepEqual(await c.say('hello?'), []);
});

test('ten triggers for one NDR open one chat', async () => {
  const s = [...t.ships.values()].find((x) => x.ndr.reason_code === 'COD_NOT_READY' && !used.has(x.awb)); used.add(s.awb);
  const all = await Promise.all(Array.from({ length: 10 }, () => orch.ensure(id, s.ndr, 'live')));
  assert.equal(new Set(all.map((x) => x.conv.id)).size, 1);
});

test('no reply: exactly one reminder, then the desk', () => {
  const c = begin('CUSTOMER_NOT_REACHABLE');
  assert.equal(orch.noReply(c.conv.id).length, 1);
  assert.equal(orch.noReply(c.conv.id).length, 0);
  assert.equal(orch.noReply(c.conv.id).length, 0);
  assert.equal(c.row().status, 'needs_human');
});

test('human takeover silences the agent and blocks promises', async () => {
  const c = begin('CUSTOMER_REFUSED', 'live');
  orch.takeover(c.conv.id, 'ops', true);
  assert.deepEqual(await c.say('kal subah bhej do'), []);
  assert.throws(() => orch.opsMessage(c.conv.id, 'ops', 'I can give you 10% off'), /Blocked/);
  orch.opsMessage(c.conv.id, 'ops', 'We will come tomorrow morning');
  await orch.opsOutcome(c.conv.id, 'ops', { action: 'reattempt', date: '2026-12-29', slot: 'morning' });
  await assert.rejects(orch.opsOutcome(c.conv.id, 'ops', { action: 'reattempt', date: '2026-12-30', slot: 'morning' }), /already exists/);
  assert.equal(c.writes().length, 1);
});

test('requests for a person, and cases only a person can solve, reach the desk', async () => {
  for (const [text, why] of [['I want to talk to a person', 'customer_asked'], ['I want to talk to a human', 'customer_asked'], ['mujhe kisi se baat karni hai', 'customer_asked'],
    ['मुझे इंसान से बात करनी है', 'customer_asked'], ['manager se baat karwao', 'customer_asked'], ['மேனேஜர் கிட்ட பேசணும்', 'customer_asked'],
    ['please call me', 'customer_asked'], ['parcel mil gaya hai', 'says_received'], ['wrong number', 'wrong_number']]) {
    const c = begin('CUSTOMER_NOT_REACHABLE');
    await c.say(text);
    assert.equal(c.row().status, 'needs_human', text);
    assert.equal(c.row().state.handoff, why, text);
    assert.equal(c.writes().length, 0);
  }
});

test('replies follow the language of the customer', async () => {
  const c = begin('CUSTOMER_NOT_REACHABLE');
  assert.match((await c.say('நாளை மாலை வாருங்கள்'))[0], /[\u0B80-\u0BFF]/);
  assert.match((await c.say('नहीं, कल सुबह'))[0], /[\u0900-\u097F]/);
  assert.match((await c.say('haan'))[0], /Ho gaya/);
});

test('no template makes a promise, and every language has every template', () => {
  for (const l of LANGS) {
    for (const k of ['noOffer', 'noOfferChoice', 'optOut', 'abuse', 'askPin', 'human', 'pending', 'dRto', 'dPrepaid']) {
      assert.ok(say(l, k), `${l}.${k}`); assert.equal(makesPromise(say(l, k)), false, `${l}.${k}`);
    }
    for (const r of ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY']) assert.ok(opening(l, r));
  }
  assert.equal(makesPromise('You will get a refund'), true);
});

test('PII is masked and addresses are kept away from the LLM', () => {
  const m = maskText('I am Kavya, call +91 98765 43210 or a@b.com about DLVX1001', ['Kavya Sharma']);
  assert.doesNotMatch(m, /Kavya|98765|43210|a@b|DLVX1001/);
  assert.equal(looksLikeAddress('Flat 302, Shanti Apartments'), true);
  assert.equal(looksLikeAddress('when will it come'), false);
});
