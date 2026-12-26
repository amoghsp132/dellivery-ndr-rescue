import express from 'express';
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, brandConfig, allBrandNames } from './config.js';
import { openDb } from './db.js';
import { Orchestrator, HttpError } from './orchestrator.js';
import { metrics } from './metrics.js';
import { TmsError } from './tms/client.js';
import { llmEnabled } from './agent/llm.js';
import { bookableDates } from './agent/dates.js';
import { log } from './pii.js';

const secret = config.sessionSecret || randomBytes(32).toString('hex');
const db = openDb(config.dbPath);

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
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }); next(); });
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

app.get('/api/chat/:token', route((req, res) => { const c = byToken(req.params.token); res.json({ brand: c.brand, messages: thread(c.id) }); }));
app.post('/api/chat/:token', limit(40, 60_000), route(async (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (!text) throw new HttpError(400, 'Empty message');
  const c = byToken(req.params.token);
  await live.receive(c.id, text);
  res.json({ messages: thread(c.id) });
}));
app.post('/api/demo/start', limit(30, 3_600_000), route((req, res) => {
  const { reason_code: reason, language } = req.body || {};
  const [ndr] = live.uncontacted('AND reason_code=?', [String(reason)], 1);
  if (!ndr) throw new HttpError(503, 'Shipments are still loading from the TMS. Try again in a minute.');
  // The visitor picks the opening language here; in production it comes from the NDR.
  const { conv } = live.start(live.liveTenant, { ...ndr, customer: { ...ndr.customer, preferred_language: language || ndr.customer.preferred_language } }, 'demo');
  res.json({ token: conv.chat_token });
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
ops.get('/brands', (req, res) => res.json(['default', ...allBrandNames()].map((name) => ({ name, ...brandConfig(name) }))));
ops.get('/conversations', (req, res) => {
  const where = ["c.source<>'eval'"]; const p = [];
  for (const [col, name] of [['status', 'status'], ['reason_code', 'reason'], ['language', 'language'], ['brand', 'brand'], ['source', 'source'], ['outcome', 'outcome']]) {
    if (req.query[name]) { where.push(`c.${col}=?`); p.push(String(req.query[name])); }
  }
  if (req.query.q) { where.push("(c.awb LIKE ? OR json_extract(s.ndr,'$.customer.name') LIKE ?)"); p.push(`%${req.query.q}%`, `%${req.query.q}%`); }
  res.json(db.all(`SELECT c.id, c.awb, c.brand, c.reason_code, c.status, c.outcome, c.language, c.human, c.source, c.created_at,
      json_extract(s.ndr,'$.customer.name') AS customer, json_extract(c.state,'$.handoff') AS handoff,
      (SELECT text FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_text, MAX(COALESCE(c.last_in_at,0), COALESCE(c.last_out_at,0)) AS last_at
    FROM conversations c JOIN shipments s USING (tenant, awb) WHERE c.tenant=? AND ${where.join(' AND ')}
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
