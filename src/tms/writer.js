import { createHash } from 'node:crypto';
import { TmsError } from './client.js';

const PATHS = { reattempt: 'reattempt', address: 'address', prepaid: 'payment-mode', rto: 'rto', opt_out: 'opt-out' };

/** Same NDR + same action + same payload always gives the same key, even after a restart. */
export function idempotencyKey(ndrId, action, payload) {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  return `ndr-${createHash('sha256').update(`${ndrId}|${action}|${canonical}`).digest('hex').slice(0, 40)}`;
}

/**
 * Write-back with a local ledger (outbox pattern):
 *   1. record the intent, 2. send with a fixed idempotency key, 3. record the result.
 * Returns { status: 'ok' | 'pending' | 'rejected' | 'conflict' }.
 */
export async function writeBack(db, tms, conv, action, payload) {
  const existing = db.get('SELECT * FROM writes WHERE tenant=? AND ndr_id=? AND action=?', conv.tenant, conv.ndr_id, action);
  const body = JSON.stringify(payload);
  if (existing && existing.status !== 'rejected') {
    if (existing.payload === body && existing.status === 'ok') return { status: 'ok', duplicate: true };
    // Correcting an address again is harmless; a second re-attempt is a double booking.
    if (existing.payload !== body && !(action === 'address' && existing.status === 'ok')) {
      return { status: 'conflict', existing: JSON.parse(existing.payload) };
    }
  }
  if (!existing || existing.status === 'rejected' || existing.payload !== body) {
    if (existing) db.run('DELETE FROM writes WHERE idem_key=?', existing.idem_key);
    db.run('INSERT INTO writes(idem_key, tenant, awb, ndr_id, action, payload, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
      idempotencyKey(conv.ndr_id, action, payload), conv.tenant, conv.awb, conv.ndr_id, action, body, 'pending', Date.now());
  }
  return send(db, tms, conv, action, payload);
}

async function send(db, tms, conv, action, payload) {
  const key = idempotencyKey(conv.ndr_id, action, payload);
  let attempts = 0;
  const finish = (status, error = null) => {
    db.run('UPDATE writes SET status=?, attempts=attempts+?, error=?, done_at=? WHERE idem_key=?',
      status, attempts, error, status === 'pending' ? null : Date.now(), key);
    db.event(conv, `tms_${action}_${status}`, { attempts, ...(error ? { error } : {}), ...safeDetail(action, payload) });
    return { status, error };
  };
  try {
    await tms.request('POST', `/v1/shipments/${encodeURIComponent(conv.awb)}/${PATHS[action]}`,
      { body: payload, idemKey: key, onAttempt: (n) => { attempts = n; } });
    return finish('ok');
  } catch (err) {
    if (!(err instanceof TmsError)) throw err;
    // "Already done" right after a lost response means our first try landed. Check before trusting it.
    if ((err.status === 409 || (attempts > 1 && err.status >= 400 && err.status < 500)) && (await alreadyApplied(tms, conv, action, payload))) return finish('ok');
    if (err.uncertain || err.status === 429 || err.status === 401) return finish('pending', err.message); // retried by the worker
    return { ...finish('rejected', err.message), optedOut: err.code === 'OPTED_OUT' };
  }
}

async function alreadyApplied(tms, conv, action, payload) {
  try {
    const s = await tms.getShipment(conv.awb);
    if (action === 'reattempt') return s.next_attempt?.date === payload.date && s.next_attempt?.slot === payload.slot;
    if (action === 'address') return s.address?.pincode === payload.pincode && s.address?.line1 === payload.line1;
    if (action === 'prepaid') return /^PREPAID/.test(s.payment_mode || '');
    if (action === 'rto') return /^RTO/.test(s.status || '');
    return s.opted_out === true;
  } catch { return false; }
}

/** Background worker: finish writes that ran out of retries, with their original keys. */
export async function flushPending(db, clientFor) {
  const rows = db.all("SELECT * FROM writes WHERE status='pending' AND created_at < ? ORDER BY created_at LIMIT 10", Date.now() - 30_000);
  const done = [];
  for (const w of rows) {
    const tms = clientFor(w.tenant);
    if (!tms) continue;
    const conv = db.get('SELECT * FROM conversations WHERE tenant=? AND ndr_id=? ORDER BY created_at DESC', w.tenant, w.ndr_id);
    if (!conv) continue;
    const result = await send(db, tms, conv, w.action, JSON.parse(w.payload));
    done.push({ conv, action: w.action, result });
  }
  return done;
}

/** The timeline shows that an address changed, not the address itself. */
function safeDetail(action, payload) {
  if (action === 'reattempt') return { date: payload.date, slot: payload.slot };
  if (action === 'address') return { pincode: payload.pincode, landmark: Boolean(payload.landmark) };
  if (action === 'rto') return { reason: payload.reason };
  return {};
}
