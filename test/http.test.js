// Boots the real server with the env flags used in production and calls the test hooks over HTTP.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { startMockTms } from '../mock-tms/server.js';

let mock, tenant, child;
const base = 'http://127.0.0.1:3987';
const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
before(async () => {
  mock = await startMockTms({ ratePerMin: 1e9, failRate: 0.1, loseRate: 0.3 });
  tenant = mock.makeTenant('tk');
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: '3987', DB_PATH: ':memory:', EVAL_HOOKS: 'true', TMS_BASE_URL: mock.url, TMS_API_KEY: '', OPS_PASSWORD: 'pw', LOG_LEVEL: 'silent' }, stdio: 'inherit' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/healthz`)).ok) return; } catch { /* starting */ } await new Promise((r) => { setTimeout(r, 100); }); }
  throw new Error('server did not start');
});
after(() => { child.kill(); mock.close(); });

test('eval hooks: exact contract, and the write is finished when the reply arrives', async () => {
  const ship = [...tenant.ships.values()].find((s) => s.ndr.reason_code === 'CUSTOMER_REFUSED');
  const a = await (await post('/api/eval/conversations', { awb: ship.awb, tms_api_key: 'tk' })).json();
  assert.ok(a.conversation_id); assert.ok(a.messages.every((m) => typeof m.text === 'string'));
  const url = `/api/eval/conversations/${a.conversation_id}/messages`;
  await post(url, { text: 'Maine order hi nahi kiya. Cancel karo' });
  const b = await (await post(url, { text: 'Haan sahi hai' })).json();
  assert.match(b.messages[0].text, /Ho gaya/);
  assert.equal(tenant.writes.filter((w) => w.awb === ship.awb && w.action === 'rto').length, 1);
});

test('bad input gives clean errors', async () => {
  assert.equal((await post('/api/eval/conversations', {})).status, 400);
  assert.equal((await post('/api/eval/conversations', { awb: 'NOPE', tms_api_key: 'tk' })).status, 404);
  assert.equal((await post('/api/eval/conversations', { awb: 'x', tms_api_key: 'wrong' })).status, 401);
  assert.equal((await post('/api/eval/conversations/none/messages', { text: 'hi' })).status, 404);
});

test('pages: welcome with both logins, theme switch on each page, old /ops address still works', async () => {
  const page = async (p) => (await fetch(base + p)).text();
  const home = await page('/');
  assert.match(home, /Login as customer/); assert.match(home, /Login as admin/);
  for (const p of ['/', '/customer', '/chat', '/admin', '/ops']) assert.match(await page(p), /data-theme-toggle/, p);
});

test('ops console needs a login; the customer chat works end to end', async () => {
  assert.equal((await fetch(`${base}/api/ops/conversations`)).status, 401);
  assert.equal((await post('/api/ops/login', { user: 'ops', password: 'no' })).status, 401);
  const login = await post('/api/ops/login', { user: 'ops', password: 'pw' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  let demo = [];
  for (let i = 0; i < 80 && demo.length < 5; i++) { demo = await (await fetch(`${base}/api/customer/demo`)).json(); await new Promise((r) => { setTimeout(r, 150); }); }
  const pick = demo.find((d) => d.reason_code === 'COD_NOT_READY');
  const wrong = String((Number(pick.last4) + 1) % 10000).padStart(4, '0');
  const bad = await post('/api/customer/login', { awb: pick.awb, last4: wrong });
  const none = await post('/api/customer/login', { awb: 'DLV0000000', last4: pick.last4 });
  assert.deepEqual([bad.status, none.status], [401, 401]);
  assert.equal((await bad.json()).error, (await none.json()).error); // does not reveal which AWBs exist
  assert.equal((await post('/api/customer/login', { awb: "x' OR 1=1", last4: 'abcd' })).status, 400);
  const { token } = await (await post('/api/customer/login', { awb: ` ${pick.awb.toLowerCase()} `, last4: pick.last4, language: 'hi' })).json();
  const again = await (await post('/api/customer/login', { awb: pick.awb, last4: pick.last4 })).json();
  assert.equal(again.token, token); // logging in twice returns to the same chat
  await post(`/api/chat/${token}`, { text: 'UPI link bhej do' });
  const chat = await (await post(`/api/chat/${token}`, { text: 'haan' })).json();
  assert.match(chat.messages.at(-1).text, /online payment/);
  assert.equal(chat.parcel.outcome, 'prepaid');
  const get = async (p) => (await fetch(base + p, { headers: { cookie } })).json();
  const [c] = await get('/api/ops/conversations?source=customer');
  assert.equal(c.outcome, 'prepaid');
  const full = await get(`/api/ops/conversations/${c.id}`);
  assert.ok(full.events.some((e) => e.type === 'tms_prepaid_ok'));
  assert.equal(full.chat_token, undefined);
  assert.ok((await get('/api/ops/metrics')).rescued >= 1);
  const dash = await get('/api/ops/dashboard');
  assert.equal(dash.double_bookings, 0);
  assert.ok(dash.by_reason.some((r) => r.name === 'COD_NOT_READY' && r.rescued >= 1));
  assert.ok((await get('/api/ops/writes')).rows.some((w) => w.action === 'prepaid' && w.status === 'ok'));
  const queue = await get('/api/ops/queue?reason=ADDRESS_ISSUE&page=9999');
  assert.equal(queue.page, queue.pages); assert.ok(queue.rows.every((n) => n.reason_code === 'ADDRESS_ISSUE'));
  assert.equal((await get('/api/ops/rules')).brands[0].name, 'default');
  assert.ok((await get('/api/ops/report')).groups.Brand.length >= 1);
});
