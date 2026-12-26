import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
process.env.LOG_LEVEL = 'silent';
const { TmsClient, RateLimiter } = await import('../src/tms/client.js');
const { idempotencyKey } = await import('../src/tms/writer.js');
const { startMockTms } = await import('../mock-tms/server.js');

const serve = async (handler) => {
  const s = http.createServer(handler);
  await new Promise((r) => { s.listen(0, '127.0.0.1', r); });
  return { url: `http://127.0.0.1:${s.address().port}`, close: () => s.close() };
};

test('walks every page of the feed through random 500s', async () => {
  const mock = await startMockTms({ ratePerMin: 1e9, failRate: 0.2, loseRate: 0 });
  mock.makeTenant('p');
  const c = new TmsClient({ baseUrl: mock.url, apiKey: 'p', ratePerMin: 1e9, baseDelayMs: 1 });
  const seen = new Set();
  for await (const page of c.ndrPages()) page.forEach((n) => seen.add(n.awb));
  assert.equal(seen.size, 2000);
  mock.close();
});

test('retries keep the same idempotency key; 4xx is not retried', async () => {
  const keys = []; let mode = 'flaky';
  const s = await serve((req, res) => {
    keys.push(req.headers['idempotency-key']);
    if (mode === 'reject') { res.statusCode = 422; return res.end('{"error":{"code":"INVALID"}}'); }
    if (keys.length === 1) { res.statusCode = 500; return res.end('{}'); }
    if (keys.length === 2) return req.socket.destroy();
    return res.end('{"ok":true}');
  });
  const c = new TmsClient({ baseUrl: s.url, apiKey: 'x', ratePerMin: 1e9, baseDelayMs: 1 });
  await c.request('POST', '/w', { body: {}, idemKey: 'abc' });
  assert.deepEqual(keys, ['abc', 'abc', 'abc']);
  mode = 'reject';
  await assert.rejects(c.request('POST', '/w', { body: {}, idemKey: 'z' }), (e) => e.status === 422 && !e.uncertain);
  assert.equal(keys.length, 4);
  await assert.rejects(c.request('POST', '/w', { body: {} }), /idempotency key/);
  s.close();
});

test('honours Retry-After on 429', async () => {
  let n = 0;
  const s = await serve((req, res) => { if (n++ === 0) { res.writeHead(429, { 'Retry-After': '1' }); return res.end('{}'); } return res.end('{}'); });
  const c = new TmsClient({ baseUrl: s.url, apiKey: 'r', ratePerMin: 1e9, baseDelayMs: 1 });
  const t0 = Date.now();
  await c.request('GET', '/x');
  assert.ok(Date.now() - t0 >= 950);
  s.close();
});

test('limiter never exceeds its window and lets live chats overtake polling', async () => {
  const l = new RateLimiter(4, 400);
  const order = [];
  const jobs = [];
  for (let i = 0; i < 6; i++) jobs.push(l.acquire(false).then(() => order.push(['poll', Date.now()])));
  jobs.push(l.acquire(true).then(() => order.push(['chat', Date.now()])));
  await Promise.all(jobs);
  assert.ok(order.findIndex((o) => o[0] === 'chat') <= 3);
  for (const [, at] of order) assert.ok(order.filter(([, x]) => x >= at && x < at + 390).length <= 4);
});

test('idempotency key is stable across key order and differs by payload', () => {
  assert.equal(idempotencyKey('N1', 'reattempt', { date: 'd', slot: 's' }), idempotencyKey('N1', 'reattempt', { slot: 's', date: 'd' }));
  assert.notEqual(idempotencyKey('N1', 'reattempt', { date: 'd' }), idempotencyKey('N1', 'reattempt', { date: 'e' }));
});
