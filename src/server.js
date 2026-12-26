import express from 'express';
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, brandConfig, allBrandNames } from './config.js';
import { openDb } from './db.js';
import { Orchestrator, HttpError } from './orchestrator.js';
import { metrics, breakdown } from './metrics.js';
import { TmsError } from './tms/client.js';
import { llmEnabled } from './agent/llm.js';
import { bookableDates } from './agent/dates.js';
import { log } from './pii.js';

const secret = config.sessionSecret || randomBytes(32).toString('hex');
// The mock forgets everything on restart, so its conversations must not outlive it either.
const db = openDb(config.tmsApiKey ? config.dbPath : ':memory:');

// With no TMS key, run against the bundled mock so the live link always works.
let { tmsBaseUrl, tmsApiKey } = config;
const demoMode = !tmsApiKey;
let live = new Orchestrator(db, { tmsBaseUrl });
if (demoMode) {
  const { startMockTms } = await import('../mock-tms/server.js');
  const mock = await startMockTms({ ratePerMin: 600, failRate: 0.1, loseRate: 0.1 });
  tmsApiKey = 'built-in-mock';
  mock.makeTenant(tmsApiKey);
  live = new Orchestrator(db, { tmsBaseUrl: mock.url, clientOptions: { ratePerMin: 500 } });
}
live.liveTenant = live.tenant(tmsApiKey);
// The test hooks always talk to the real sandbox, with the key they are given.
const hooks = new Orchestrator(db, { tmsBaseUrl });

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'" }); next(); });
const route = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };

app.get('/healthz', (req, res) => res.json({ ok: true, tms: demoMode ? 'mock' : 'sandbox', eval_hooks: config.evalHooks, llm: llmEnabled() }));

// ---------------------------------------------------------------- test hooks
if (config.evalHooks) {
  app.post('/api/eval/conversations', route(async (req, res) => {
    const { awb, tms_api_key: key } = req.body || {};
    if (!awb || !key) throw new HttpError(400, 'awb and tms_api_key are required');
    const { conv, messages } = await hooks.startFromTms(hooks.tenant(String(key)), String(awb), 'eval');
    res.json({ conversation_id: conv.id, messages: messages.map((text) => ({ text })) });
  }));
  app.post('/api/eval/conversations/:id/messages', route(async (req, res) => {
    const { text } = req.body || {};
    if (typeof text !== 'string') throw new HttpError(400, 'text is required');
    // An empty text stands for "the customer did not reply": reminder first, then the desk.
    const out = text.trim() ? await hooks.receive(req.params.id, text) : hooks.noReply(req.params.id);
    res.json({ messages: out.map((t) => ({ text: t })) });
  }));
}

// ---------------------------------------------------------------- customer chat
const hits = new Map();
/** Small per-IP limiter for the public endpoints. */
const limit = (max, windowMs) => (req, res, next) => {
  const k = `${req.ip}|${req.route?.path}`;
  const now = Date.now();
  const list = (hits.get(k) || []).filter((t) => t > now - windowMs);
  if (list.length >= max) return res.status(429).json({ error: 'Too many requests, please wait a little' });
  hits.set(k, [...list, now]);
  if (hits.size > 5000) hits.clear();
  next();
};
const byToken = (token) => {
  const c = db.get("SELECT id, brand, status, human FROM conversations WHERE chat_token=? AND source<>'eval'", String(token));
  if (!c) throw new HttpError(404, 'Chat not found');
  return c;
};
const thread = (id) => db.all('SELECT sender, text, at FROM messages WHERE conversation_id=? ORDER BY id', id);

/** What the customer may see about their own parcel. */
function chatView(id) {
  const c = db.getConversation(id);
  const n = db.getNdr(c.tenant, c.awb);
  const item = n.items?.[0];
  return {
    messages: thread(id),
    parcel: { awb: c.awb, brand: c.brand, item: item ? `${item.name}${item.qty > 1 ? ` x${item.qty}` : ''}` : '', amount: n.cod_amount, status: c.status, outcome: c.outcome, slot: c.state.done.reattempt || null },
  };
}
app.get('/api/chat/:token', route((req, res) => res.json(chatView(byToken(req.params.token).id))));
app.post('/api/chat/:token', limit(40, 60_000), route(async (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (!text) throw new HttpError(400, 'Empty message');
  const c = byToken(req.params.token);
  await live.receive(c.id, text);
  res.json(chatView(c.id));
}));

// ---------------------------------------------------------------- customer login
const NO_MATCH = 'We could not find a parcel with this AWB and phone number. Please check both.';
app.post('/api/customer/login', limit(15, 600_000), route(async (req, res) => {
  const awb = String(req.body?.awb || '').trim().toUpperCase();
  const last4 = String(req.body?.last4 || '').trim();
  const language = ['en', 'hinglish', 'hi', 'ta'].includes(req.body?.language) ? req.body.language : null;
  if (!/^[A-Z0-9-]{4,40}$/.test(awb) || !/^\d{4}$/.test(last4)) throw new HttpError(400, 'Enter your AWB number and the last 4 digits of your phone');
  const tenant = live.liveTenant;
  const ndr = db.getNdr(tenant, awb) || (await live.clients.get(tenant).getNdr(awb));
  // Same answer for a wrong AWB and a wrong phone, so nobody can test which AWBs exist.
  if (!ndr || !String(ndr.customer?.phone || '').endsWith(last4)) throw new HttpError(401, NO_MATCH);
  const { conv } = await live.ensure(tenant, ndr, 'customer', { language });
  db.event(conv, 'customer_login');
  res.json({ token: conv.chat_token });
}));
/** Sample logins for visitors. The data is synthetic; set DEMO_LOGINS=false for real customers. */
app.get('/api/customer/demo', route((req, res) => {
  if (!config.demoLogins) return res.json([]);
  // Oldest first, because automatic outreach takes the newest and would grab the same parcels.
  const reasons = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'COD_NOT_READY', 'CUSTOMER_REFUSED', 'FUTURE_DELIVERY_REQUESTED'];
  return res.json(reasons.flatMap((r) => live.uncontacted('AND reason_code=?', [r], 1, true)).map((n) => ({ awb: n.awb, last4: n.customer.phone.slice(-4), name: n.customer.name, brand: n.brand, reason_code: n.reason_code })));
}));

// ---------------------------------------------------------------- TMS webhook
const hookSecret = createHmac('sha256', secret).update('webhook').digest('hex').slice(0, 24);
app.post('/api/webhooks/tms/:secret', route(async (req, res) => {
  if (req.params.secret !== hookSecret) throw new HttpError(404, 'Not found');
  const b = req.body || {};
  const awb = b.awb || b.data?.awb || b.ndr?.awb;
  res.json({ ok: true }); // answer fast, work after
  if (awb) live.onWebhook(String(awb)).catch((e) => log('webhook.failed', { why: e.message }));
}));

// ---------------------------------------------------------------- ops console
const sign = (v) => createHmac('sha256', secret).update(v).digest('base64url');
const same = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
app.post('/api/ops/login', limit(20, 600_000), route((req, res) => {
  const { user, password } = req.body || {};
  if (!same(user, config.opsUser) || !same(password, config.opsPassword)) throw new HttpError(401, 'Wrong user name or password');
  const value = `${config.opsUser}.${Date.now() + 12 * 3_600_000}`;
  res.cookie('ops', `${value}.${sign(value)}`, { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: 12 * 3_600_000 });
  res.json({ user: config.opsUser });
}));
app.post('/api/ops/logout', (req, res) => { res.clearCookie('ops'); res.json({ ok: true }); });
const ops = express.Router();
ops.use((req, res, next) => {
  const raw = decodeURIComponent((req.headers.cookie || '').match(/(?:^|;\s*)ops=([^;]+)/)?.[1] || '');
  const [user, exp, mac] = raw.split('.');
  if (!mac || !same(mac, sign(`${user}.${exp}`)) || Number(exp) < Date.now()) return res.status(401).json({ error: 'Please sign in' });
  req.user = user;
  next();
});
ops.get('/me', (req, res) => res.json({ user: req.user, mode: demoMode ? 'mock' : 'sandbox', llm: llmEnabled(), dates: bookableDates(null) }));
ops.get('/metrics', (req, res) => res.json(metrics(db, live.liveTenant, req.query.source || null)));
ops.get('/rules', (req, res) => res.json({ reminder_minutes: config.reminderMinutes, handoff_minutes: config.handoffMinutes, llm: llmEnabled(),
  brands: ['default', ...allBrandNames()].map((name) => ({ name, ...brandConfig(name) })) }));
const LIST = `SELECT c.id, c.awb, c.brand, c.reason_code, c.status, c.outcome, c.language, c.human, c.source, c.created_at,
      json_extract(s.ndr,'$.customer.name') AS customer, json_extract(c.state,'$.handoff') AS handoff,
      (SELECT text FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_text, MAX(COALESCE(c.last_in_at,0), COALESCE(c.last_out_at,0)) AS last_at
    FROM conversations c JOIN shipments s USING (tenant, awb)`;
ops.get('/dashboard', (req, res) => res.json({
  metrics: metrics(db, live.liveTenant),
  by_reason: breakdown(db, live.liveTenant, 'reason_code'),
  // Counted from the ledger: accepted re-attempts per NDR beyond the first.
  double_bookings: db.get("SELECT COALESCE(SUM(n-1),0) n FROM (SELECT COUNT(*) n FROM writes WHERE tenant=? AND action='reattempt' AND status='ok' GROUP BY ndr_id)", live.liveTenant).n,
  waiting: db.all(`${LIST} WHERE c.tenant=? AND c.source<>'eval' AND c.status='needs_human' ORDER BY last_at DESC LIMIT 8`, live.liveTenant),
}));
ops.get('/report', (req, res) => res.json({ metrics: metrics(db, live.liveTenant),
  groups: Object.fromEntries([['Brand', 'brand'], ['Reason', 'reason_code'], ['Language', 'language'], ['Outcome', 'outcome']].map(([k, col]) => [k, breakdown(db, live.liveTenant, col)])) }));
ops.get('/queue', (req, res) => {
  const where = ['s.tenant=?', 'NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant=s.tenant AND c.ndr_id=s.ndr_id)']; const p = [live.liveTenant];
  if (req.query.reason) { where.push('s.reason_code=?'); p.push(String(req.query.reason)); }
  if (req.query.q) { where.push("(s.awb LIKE ? OR json_extract(s.ndr,'$.customer.name') LIKE ?)"); p.push(`%${req.query.q}%`, `%${req.query.q}%`); }
  const total = db.get(`SELECT COUNT(*) n FROM shipments s WHERE ${where.join(' AND ')}`, ...p).n;
  const pages = Math.max(1, Math.ceil(total / 25)); const page = Math.min(pages, Math.max(1, Number(req.query.page) || 1));
  res.json({ total, page, pages, rows: db.all(`SELECT ndr FROM shipments s WHERE ${where.join(' AND ')} ORDER BY attempted_at DESC LIMIT 25 OFFSET ?`, ...p, (page - 1) * 25).map((r) => JSON.parse(r.ndr)) });
});
ops.post('/queue/:awb/start', route(async (req, res) => {
  const ndr = db.getNdr(live.liveTenant, req.params.awb);
  if (!ndr) throw new HttpError(404, 'Parcel not found');
  const { conv } = await live.ensure(live.liveTenant, ndr, 'live');
  res.json({ id: conv.id });
}));
ops.get('/writes', (req, res) => {
  const sum = db.get('SELECT COUNT(*) total, COALESCE(SUM(attempts>1),0) retried FROM writes WHERE tenant=?', live.liveTenant);
  const detail = (w) => { const b = JSON.parse(w.payload); return { reattempt: `${b.date} ${b.slot}`, address: `pincode ${b.pincode}`, prepaid: 'cash to online', rto: b.reason, opt_out: 'no more messages' }[w.action]; };
  res.json({ ...sum, rows: db.all('SELECT * FROM writes WHERE tenant=? ORDER BY created_at DESC LIMIT 100', live.liveTenant).map((w) => ({ awb: w.awb, action: w.action, status: w.status, attempts: w.attempts, error: w.error, created_at: w.created_at, idem_key: w.idem_key, detail: detail(w) })) });
});
ops.get('/conversations', (req, res) => {
  const where = ["c.source<>'eval'"]; const p = [];
  for (const [col, name] of [['status', 'status'], ['reason_code', 'reason'], ['language', 'language'], ['brand', 'brand'], ['source', 'source'], ['outcome', 'outcome']]) {
    if (req.query[name]) { where.push(`c.${col}=?`); p.push(String(req.query[name])); }
  }
  if (req.query.q) { where.push("(c.awb LIKE ? OR json_extract(s.ndr,'$.customer.name') LIKE ?)"); p.push(`%${req.query.q}%`, `%${req.query.q}%`); }
  res.json(db.all(`${LIST} WHERE c.tenant=? AND ${where.join(' AND ')}
    ORDER BY (c.status='needs_human') DESC, last_at DESC LIMIT 200`, live.liveTenant, ...p));
});
ops.get('/conversations/:id', route((req, res) => {
  const c = db.getConversation(req.params.id);
  if (!c) throw new HttpError(404, 'Conversation not found');
  const events = db.all('SELECT type, detail, at FROM events WHERE tenant=? AND awb=? ORDER BY id', c.tenant, c.awb).map((e) => ({ ...e, detail: JSON.parse(e.detail) }));
  const { chat_token: token, tenant, ...safe } = c;
  res.json({ ...safe, ndr: db.getNdr(tenant, c.awb), messages: thread(c.id), events });
}));
ops.post('/conversations/:id/takeover', route((req, res) => { live.takeover(req.params.id, req.user, true); res.json({ ok: true }); }));
ops.post('/conversations/:id/release', route((req, res) => { live.takeover(req.params.id, req.user, false); res.json({ ok: true }); }));
ops.post('/conversations/:id/messages', route((req, res) => { live.opsMessage(req.params.id, req.user, String(req.body?.text || '').trim()); res.json({ ok: true }); }));
ops.post('/conversations/:id/outcome', route(async (req, res) => { const r = await live.opsOutcome(req.params.id, req.user, req.body || {}); res.json(r); }));
ops.get('/shipments/:awb/tms', route(async (req, res) => { res.json(await live.clients.get(live.liveTenant).getShipment(req.params.awb)); }));

// Plays sample customers from the pilot pack through the real pipeline. Tagged "simulated" everywhere.
let simulating = false;
const samples = readFileSync(new URL('../data/sample_conversations.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
ops.post('/simulate', route((req, res) => {
  if (simulating) throw new HttpError(409, 'A simulation is already running');
  const count = Math.min(demoMode ? 60 : 12, Number(req.body?.count) || 12);
  simulating = true;
  res.json({ started: count });
  (async () => {
    for (const s of [...samples].sort(() => Math.random() - 0.5).slice(0, count)) {
      const [ndr] = live.uncontacted('AND reason_code=?', [s.reason_code], 1);
      if (!ndr) continue;
      const { conv } = live.start(live.liveTenant, ndr, 'simulated');
      for (const turn of s.customer_turns) await live.receive(conv.id, turn);
    }
  })().catch((e) => log('simulate.failed', { why: e.message })).finally(() => { simulating = false; });
}));
app.use('/api/ops', ops);

app.get('/ops', (req, res) => res.redirect('/admin')); // old address
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url)), { extensions: ['html'] }));
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status && !(err instanceof TmsError) ? err.status : err instanceof TmsError ? (err.status === 401 ? 401 : 502) : 500;
  if (status >= 500) log('http.error', { path: req.path, why: err.message });
  res.status(status).json({ error: err instanceof TmsError ? `TMS: ${err.message}` : status === 500 ? 'Internal error' : err.message });
});

app.listen(config.port, () => log('server.up', { port: config.port, tms: demoMode ? 'mock' : 'sandbox', eval_hooks: config.evalHooks }));

// ---------------------------------------------------------------- background work
const every = (ms, name, fn) => { let busy = false; const run = async () => { if (busy) return; busy = true; try { await fn(); } catch (e) { log(`${name}.failed`, { why: e.message }); } finally { busy = false; } }; run(); setInterval(run, ms).unref(); };
every(config.pollSeconds * 1000, 'poll', () => live.poll());
every(15_000, 'tick', () => live.tick());
every(15_000, 'hooks.tick', () => hooks.tick());
if (!demoMode && config.publicUrl) {
  live.clients.get(live.liveTenant).request('POST', '/v1/webhooks', { body: { url: `${config.publicUrl}/api/webhooks/tms/${hookSecret}` }, idemKey: `webhook-${hookSecret}` })
    .then(() => log('webhook.registered')).catch((e) => log('webhook.not_registered', { why: e.message }));
}
