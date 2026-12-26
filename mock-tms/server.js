// A stand-in for the TMS sandbox. Its answers mirror the real one, probed on 26 Dec 2026. Harsher on purpose:
// it fails at random, drops responses to writes that succeeded, and only de-duplicates
// when an Idempotency-Key is sent. Used by demo mode, tests and the eval harness.
import express from 'express';
import { readFileSync } from 'node:fs';
import { today, diffDays, weekday } from '../src/agent/dates.js';

const EVENTS = readFileSync(new URL('../data/ndr_events.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

export async function startMockTms({ port = 0, failRate = 0.1, loseRate = 0.1, ratePerMin = 30, now = () => Date.now(), unserved = ['999999', '744101'] } = {}) {
  const app = express();
  app.use(express.json());
  const tenants = new Map();
  const opts = { failRate, loseRate, ratePerMin };
  let n = 0;

  const addNdr = (t, ndr) => {
    t.ships.set(ndr.awb, { awb: ndr.awb, status: 'NDR', ndr, address: ndr.address, payment_mode: 'COD', timeline: [{ event: 'DELIVERY_FAILED', detail: ndr.reason_code, at: ndr.attempted_at }], reattempts: [], next_attempt: null, payment_link: null, opted_out: false, brand: ndr.brand, cod_amount: ndr.cod_amount });
    return ndr;
  };
  const makeTenant = (key) => {
    const prefix = String(++n).padStart(3, '0');
    const t = { key, prefix, ships: new Map(), idem: new Map(), hits: [], writes: [] };
    EVENTS.forEach((e, i) => addNdr(t, { ...e, awb: `DLVM${prefix}${100000 + i}`, ndr_id: `NDRM${prefix}${10000 + i}`, attempted_at: new Date(now() - i * 60_000).toISOString() }));
    tenants.set(key, t);
    return t;
  };

  app.post('/v1/sandbox/tenants', (req, res) => { const t = makeTenant(`mock_${Math.random().toString(36).slice(2)}`); res.status(201).json({ api_key: t.key }); });
  app.use('/v1', (req, res, next) => {
    const t = tenants.get((req.headers.authorization || '').replace('Bearer ', ''));
    if (!t) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid API key' } });
    const at = Date.now();
    t.hits = t.hits.filter((x) => x > at - 60_000);
    if (t.hits.length >= opts.ratePerMin) return res.set('Retry-After', String(Math.ceil((t.hits[0] + 60_000 - at) / 1000))).status(429).json({ error: { code: 'RATE_LIMITED' } });
    t.hits.push(at);
    if (Math.random() < opts.failRate) return res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected error' } });
    req.t = t;
    next();
  });

  app.get('/v1/ndr', (req, res) => {
    const isClosed = (s) => ['REATTEMPT_SCHEDULED', 'RTO_CONFIRMED'].includes(s.status); // address, prepaid and opt-out leave it open
    let list = [...req.t.ships.values()].filter((s) => (req.query.status === 'closed') === isClosed(s) || req.query.awb)
      .map((s) => (req.query.awb ? { ...s.ndr, status: isClosed(s) ? 'closed' : 'open' } : s.ndr));
    if (req.query.awb) list = list.filter((x) => x.awb === req.query.awb);
    const page = Number(req.query.page) || 1; const per = Math.min(50, Number(req.query.per_page) || 50);
    res.json({ data: list.slice((page - 1) * per, page * per), page, next_page: page * per < list.length ? page + 1 : null });
  });
  app.get('/v1/shipments/:awb', (req, res) => {
    const s = req.t.ships.get(req.params.awb);
    return s ? res.json({ ...s, ndr: undefined, reattempts: undefined }) : res.status(404).json({ error: { code: 'NOT_FOUND' } });
  });
  const served = (p) => /^[1-9]\d{5}$/.test(p) && !unserved.includes(p);
  app.get('/v1/pincodes/:pin', (req, res) => res.json({ pincode: req.params.pin, valid: /^[1-9]\d{5}$/.test(req.params.pin), serviceable: served(req.params.pin) }));
  app.post('/v1/webhooks', (req, res) => res.json({ ok: true }));
  app.post('/v1/sandbox/ndr', (req, res) => {
    const i = req.t.ships.size;
    const base = EVENTS[i % EVENTS.length];
    res.status(201).json(addNdr(req.t, { ...base, awb: `DLVM${req.t.prefix}${100000 + i}`, ndr_id: `NDRM${req.t.prefix}${10000 + i}`, reason_code: req.body.reason_code || base.reason_code,
      courier_remark: req.body.courier_remark || '', attempted_at: new Date(now()).toISOString(), customer: { ...EVENTS[0].customer, name: req.body.customer_name || base.customer.name, preferred_language: req.body.language ?? null } }));
  });

  const bad = (res, message) => res.status(422).json({ error: { code: 'INVALID', message } });
  app.post('/v1/shipments/:awb/:action', (req, res) => {
    const { t, body } = req;
    const { awb, action } = req.params;
    const s = t.ships.get(awb);
    if (!s) return res.status(404).json({ error: { code: 'NOT_FOUND' } });
    const key = req.headers['idempotency-key'];
    if (key && t.idem.has(key)) return res.json(t.idem.get(key)); // a replay: same answer, nothing applied again
    if (s.opted_out && action !== 'opt-out') return res.status(409).json({ error: { code: 'OPTED_OUT', message: 'Customer opted out of messages' } });
    if (action === 'reattempt') {
      const d = diffDays(today(now()), body.date);
      if (!(d >= 0 && d <= 3) || weekday(body.date) === 0) return bad(res, 'date must be today to 3 days ahead, not Sunday');
      if (!['morning', 'afternoon', 'evening'].includes(body.slot)) return bad(res, 'bad slot');
      s.reattempts.push({ date: body.date, slot: body.slot }); s.next_attempt = { date: body.date, slot: body.slot }; s.status = 'REATTEMPT_SCHEDULED';
    } else if (action === 'address') {
      if (!body.line1 || !served(body.pincode)) return bad(res, 'pincode not serviceable');
      s.address = { ...body, landmark: body.landmark || null };
    } else if (action === 'payment-mode') { s.payment_mode = 'PREPAID_PENDING'; s.payment_link = `https://pay.dellivery.example/${awb}`; }
    else if (action === 'rto') { if (!body.reason) return bad(res, 'reason required'); s.status = 'RTO_CONFIRMED'; }
    else if (action === 'opt-out') s.opted_out = true;
    else return res.status(404).end();
    t.writes.push({ awb, action, body, key });
    s.timeline.push({ event: { reattempt: 'REATTEMPT_SCHEDULED', address: 'ADDRESS_UPDATED', 'payment-mode': 'PAYMENT_LINK_SENT', rto: 'RTO_CONFIRMED', 'opt-out': 'CUSTOMER_OPTED_OUT' }[action], at: new Date(now()).toISOString() });
    const answer = { awb, status: s.status, next_attempt: s.next_attempt, address: s.address, payment_mode: s.payment_mode, payment_link: s.payment_link, opted_out: s.opted_out };
    if (key) t.idem.set(key, answer);
    if (Math.random() < opts.loseRate) return req.socket.destroy(); // applied, but the caller never hears back
    res.json(answer);
  });

  const server = await new Promise((r) => { const x = app.listen(port, '127.0.0.1', () => r(x)); });
  return { url: `http://127.0.0.1:${server.address().port}`, opts, tenants, makeTenant, close: () => server.close() };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').slice(-2).join('/'))) {
  const m = await startMockTms({ port: Number(process.env.MOCK_PORT || 4010) });
  console.log(`Mock TMS on ${m.url}`);
}
