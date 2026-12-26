import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { config, brandConfig } from './config.js';
import { log } from './pii.js';
import { TmsClient } from './tms/client.js';
import { writeBack, flushPending } from './tms/writer.js';
import { understand, isUnsure } from './agent/nlu.js';
import { classify } from './agent/llm.js';
import { decide, afterWrites, newState, openingMessages, resumeMessage, outcomeOf } from './agent/policy.js';
import { say, opening, makesPromise, LANGS } from './agent/replies.js';
import { addDays, today, whyNotBookable } from './agent/dates.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const SOFT_OUTCOMES = ['address_update', 'prepaid']; // rescued, but the courier still needs a slot

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export class Orchestrator {
  constructor(db, { tmsBaseUrl, now = () => Date.now(), clientOptions = {} }) {
    Object.assign(this, { db, tmsBaseUrl, now, clientOptions });
    this.clients = new Map(); // tenant -> TmsClient. API keys live in memory only, never in the DB or logs.
    this.locks = new Map();
    this.liveTenant = null;
  }

  /** Register an API key and return its tenant id (a hash, safe to store). */
  tenant(apiKey) {
    const id = sha(apiKey).slice(0, 16);
    if (!this.clients.has(id)) {
      this.clients.set(id, new TmsClient({ baseUrl: this.tmsBaseUrl, apiKey, ratePerMin: config.tmsRatePerMin, ...this.clientOptions }));
    }
    return id;
  }

  /** Run tasks for one key strictly in order, so two quick messages cannot double-book. */
  async lock(key, task) {
    const prev = this.locks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    this.locks.set(key, run);
    try { return await run; } finally { if (this.locks.get(key) === run) this.locks.delete(key); }
  }

  // ------------------------------------------------------------ conversations
  #optOutSubject(source, ndr) {
    // Live: the person (phone hash). Test hook: the shipment, so test runs do not affect each other.
    return source === 'eval' || !ndr.customer?.phone ? `awb:${ndr.awb}` : `phone:${sha(ndr.customer.phone)}`;
  }
  #isOptedOut(tenant, source, ndr) {
    return ndr.opted_out === true || ndr.customer?.opted_out === true
      || Boolean(this.db.get('SELECT 1 FROM opt_outs WHERE tenant=? AND subject=?', tenant, this.#optOutSubject(source, ndr)));
  }

  async startFromTms(tenant, awb, source) {
    const ndr = await this.clients.get(tenant).getNdr(awb);
    if (!ndr) throw new HttpError(404, 'No NDR found for this AWB');
    // An open NDR has no booking yet, so the extra read is only needed for a closed one.
    const shipment = ndr.status === 'closed' ? await this.clients.get(tenant).getShipment(awb) : null;
    return this.start(tenant, ndr, source, { shipment });
  }

  /**
   * Find or open the one chat for an NDR. Reads the shipment first: after STOP the TMS keeps the NDR in the
   * open feed, so the feed alone cannot tell us that a customer must not be messaged.
   */
  ensure(tenant, ndr, source, options = {}) {
    return this.lock(`${tenant}|${ndr.awb}`, async () => {
      const old = this.db.get("SELECT * FROM conversations WHERE tenant=? AND ndr_id=? AND source<>'eval' ORDER BY created_at DESC", tenant, ndr.ndr_id);
      if (old) return { conv: old, messages: [], existing: true };
      const shipment = await this.clients.get(tenant).getShipment(ndr.awb);
      return this.start(tenant, ndr, source, { ...options, shipment });
    });
  }

  start(tenant, ndr, source, { shipment = null, language = null } = {}) {
    this.db.saveShipment(tenant, ndr);
    const brand = brandConfig(ndr.brand);
    const pref = language || ndr.customer?.preferred_language || ndr.language;
    const lang = LANGS.includes(pref) && brand.languages.includes(pref) ? pref : 'en';
    const optedOut = shipment?.opted_out === true || this.#isOptedOut(tenant, source, ndr);
    const state = newState();
    if (/^RTO/.test(shipment?.status || '')) state.done.rto = true;
    else if (shipment?.next_attempt?.date) state.done.reattempt = { date: shipment.next_attempt.date, slot: shipment.next_attempt.slot };
    if (/^PREPAID/.test(shipment?.payment_mode || '')) state.done.prepaid = true;
    const settled = Boolean(state.done.rto || state.done.reattempt);
    const conv = {
      id: randomUUID(), tenant, awb: ndr.awb, ndr_id: ndr.ndr_id || `awb-${ndr.awb}`, brand: ndr.brand, reason_code: ndr.reason_code, source,
      chat_token: randomBytes(18).toString('base64url'), status: optedOut ? 'opted_out' : settled ? 'resolved' : 'active', outcome: settled ? outcomeOf(state.done) : null, language: lang,
      state: JSON.stringify(state), created_at: Date.now(), resolved_at: settled ? Date.now() : null,
    };
    this.db.run(`INSERT INTO conversations(${Object.keys(conv).join(',')}) VALUES (${Object.keys(conv).map(() => '?').join(',')})`, ...Object.values(conv));
    this.db.event(conv, 'ndr_received', { reason: ndr.reason_code, attempt: ndr.attempt_no });
    if (optedOut) { this.db.event(conv, 'not_contacted_opted_out'); return { conv, messages: [] }; }
    const info = this.#info(ndr, brand);
    const messages = settled ? [resumeMessage(lang, state.done, info)] : openingMessages(lang, ndr, info);
    this.db.patch(conv.id, { templates_sent: 1 });
    this.db.event(conv, 'conversation_started', { language: lang, source });
    this.#send(conv.id, messages);
    return { conv, messages };
  }

  #info(ndr, brand) {
    const item = ndr.items?.[0];
    return {
      name: String(ndr.customer?.name || '').split(' ')[0] || 'there', brand: ndr.brand || 'Dellivery', amount: ndr.cod_amount ?? '-',
      item: item ? `${item.name}${item.qty > 1 ? ` x${item.qty}` : ''}` : 'your parcel', formal: brand.tone === 'formal',
    };
  }

  #send(id, texts, sender = 'agent') {
    for (const text of texts) this.db.addMessage(id, sender, text);
  }

  /** One customer message in, the agent's replies out. Returns only after TMS writes have finished. */
  receive(id, text) {
    const first = this.db.getConversation(id);
    if (!first) throw new HttpError(404, 'Conversation not found');
    // Locked per shipment, not per conversation: two chats for one parcel must not race.
    return this.lock(`${first.tenant}|${first.awb}`, () => this.#receive(id, String(text).slice(0, 2000)));
  }

  async #receive(id, text) {
    const { db } = this;
    const conv = db.getConversation(id);
    const ndr = db.getNdr(conv.tenant, conv.awb);
    const brand = brandConfig(conv.brand);
    const tms = this.clients.get(conv.tenant);
    if (!tms) throw new HttpError(409, 'TMS key for this conversation is no longer loaded. Start it again.');
    const { state } = conv;
    db.addMessage(id, 'customer', text);

    const now = this.now();
    const expectAddress = state.stage === 'open' && ['address', 'line1', 'landmark', 'pincode'].includes(state.asked) ? state.asked
      : conv.reason_code === 'ADDRESS_ISSUE' && !state.done.address && state.stage === 'open' ? 'address' : false;
    let msg = understand(text, { now, expectAddress });

    if (conv.status === 'opted_out') return this.#quiet(conv, 'message_after_opt_out');
    if (conv.human && !msg.optOut) { db.event(conv, 'customer_message', { to: 'human' }); return []; }

    if (isUnsure(msg, state.stage)) {
      const second = await classify(text, { asked: state.asked || conv.reason_code, known: [ndr.customer?.name], today: today(now) });
      if (second) {
        db.run('UPDATE conversations SET llm_calls=llm_calls+1, llm_cost_inr=llm_cost_inr+? WHERE id=?', second.cost, id);
        if (second.fields) {
          // Keep what the rules saw; the second reader only adds to it.
          for (const [k, v] of Object.entries(second.fields)) if (v !== null && (v || !msg[k])) msg[k] = v;
          if (msg.dayOffset !== null && msg.dayOffset !== undefined) msg.date = addDays(today(now), msg.dayOffset);
        }
      }
    }

    let lang = conv.language;
    if (msg.language && brand.languages.includes(msg.language)) lang = msg.language;
    const concrete = msg.date || msg.slot || msg.address || msg.prepaid || msg.rto || msg.want || msg.human || msg.optOut;
    if (conv.status === 'closed_abuse' && !concrete) return this.#quiet(conv, 'message_after_close');
    db.event(conv, 'customer_message', { language: lang, understood: Object.keys(msg).filter((k) => msg[k] === true).join(', ') || undefined });

    const ctx = { lang, ndr, info: this.#info(ndr, brand), allow: brand.allow, now, checkPincode: (p) => tms.checkPincode(p) };
    const plan = await decide(state, msg, ctx);
    let replies = plan.replies.filter(Boolean);
    let { handoff } = plan;
    const patch = { language: lang };

    if (plan.close === 'opted_out') {
      // Stop locally first: legal must hold even when the TMS is down.
      this.#optOut(conv, ndr);
      await writeBack(db, tms, conv, 'opt_out', {});
      Object.assign(patch, { status: 'opted_out', outcome: conv.outcome || 'opt_out', resolved_at: conv.resolved_at || Date.now() });
    } else if (plan.actions.length) {
      const results = [];
      for (const a of plan.actions) {
        const r = await writeBack(db, tms, conv, a.type, a.payload);
        results.push({ ...a, ...r });
        if (r.status === 'rejected') break; // do not book a re-attempt to an address the TMS refused
      }
      if (results.some((r) => r.optedOut)) { // the TMS knows about a STOP that we did not
        this.#optOut(conv, ndr);
        db.patch(id, { status: 'opted_out', resolved_at: conv.resolved_at || Date.now() });
        return [];
      }
      const after = afterWrites(state, results, ctx);
      replies = [after.text];
      handoff = after.handoff;
      if (after.outcome) Object.assign(patch, { status: 'resolved', outcome: after.outcome, resolved_at: conv.resolved_at || Date.now() });
    } else if (plan.close) {
      Object.assign(patch, { status: plan.close, outcome: conv.outcome || 'closed', resolved_at: conv.resolved_at || Date.now() });
    } else if (conv.status === 'closed_abuse') {
      Object.assign(patch, { status: 'active', outcome: null, resolved_at: null }); // they came back with a real request
    }
    if (handoff) { patch.status = 'needs_human'; db.event(conv, 'handed_to_desk', { why: handoff }); state.handoff = handoff; }

    // Last line of defence. Templates cannot trip this; a future edit to them could.
    if (replies.some(makesPromise)) { log('guard.blocked', { id }); replies = [say(lang, 'noOffer')]; }
    db.patch(id, { ...patch, state });
    this.#send(id, replies);
    return replies;
  }

  #quiet(conv, type) { this.db.event(conv, type); return []; }

  #optOut(conv, ndr) {
    const subject = this.#optOutSubject(conv.source, ndr);
    this.db.run('INSERT OR IGNORE INTO opt_outs VALUES (?,?,?)', conv.tenant, subject, Date.now());
    this.db.event(conv, 'opted_out');
    if (!subject.startsWith('phone:')) return;
    for (const other of this.db.all("SELECT c.*, s.ndr FROM conversations c JOIN shipments s USING (tenant, awb) WHERE c.tenant=? AND c.id<>? AND c.source<>'eval' AND c.status<>'opted_out'", conv.tenant, conv.id)) {
      if (JSON.parse(other.ndr).customer?.phone === ndr.customer.phone) this.db.patch(other.id, { status: 'opted_out' });
    }
  }

  // ------------------------------------------------------------ no reply
  /** One reminder, then the desk. Also used by the test hook for an empty message. */
  noReply(id) {
    const c = this.db.getConversation(id);
    if (!c) throw new HttpError(404, 'Conversation not found');
    if (c.human || ['opted_out', 'closed_abuse'].includes(c.status)) return [];
    if (c.status === 'active' && c.reminders === 0) {
      const ndr = this.db.getNdr(c.tenant, c.awb);
      const text = `${say(c.language, 'remind')} ${opening(c.language, ndr.reason_code)}`;
      this.db.patch(id, { reminders: 1, templates_sent: c.templates_sent + 1 });
      this.db.event(c, 'reminder_sent');
      this.#send(id, [text]);
      return [text];
    }
    if (c.status === 'active' || (c.status === 'resolved' && SOFT_OUTCOMES.includes(c.outcome))) {
      c.state.handoff = c.status === 'active' ? 'no_reply' : 'slot_missing';
      this.db.patch(id, { status: 'needs_human', state: c.state });
      this.db.event(c, 'handed_to_desk', { why: c.state.handoff });
    }
    return [];
  }

  /** Called every few seconds: reminders, hand-offs, unfinished writes. */
  async tick() {
    const cut = (min) => Date.now() - min * 60_000;
    const due = this.db.all(`SELECT id FROM conversations WHERE human=0 AND source<>'eval' AND last_out_at >= COALESCE(last_in_at, 0) AND (
        (status='active' AND reminders=0 AND last_out_at < ?) OR (status='active' AND reminders>0 AND last_out_at < ?)
        OR (status='resolved' AND outcome IN ('address_update','prepaid') AND last_out_at < ?)) LIMIT 200`,
      cut(config.reminderMinutes), cut(config.handoffMinutes), cut(config.handoffMinutes));
    for (const { id } of due) this.noReply(id);
    for (const { conv, result } of await flushPending(this.db, (t) => this.clients.get(t))) {
      if (result.status === 'ok' && conv.status === 'needs_human' && JSON.parse(conv.state).handoff === 'write_pending') {
        this.db.patch(conv.id, { status: 'resolved' });
      }
    }
  }

  // ------------------------------------------------------------ live feed
  async poll() {
    const tenant = this.liveTenant;
    const tms = this.clients.get(tenant);
    let count = 0;
    for await (const page of tms.ndrPages('open')) {
      for (const ndr of page) if (ndr?.awb) { this.db.saveShipment(tenant, ndr); count++; }
    }
    log('poll.done', { count });
    await this.outreach();
    return count;
  }

  /** Newest failures first, capped so a demo deployment does not open 2,000 chats at once. */
  async outreach() {
    const { n } = this.db.get("SELECT COUNT(*) n FROM conversations WHERE source='live'");
    const room = config.autoOutreachMax - n;
    if (room <= 0) return;
    for (const ndr of this.uncontacted('', [], room)) {
      await this.ensure(this.liveTenant, ndr, 'live').catch((e) => log('outreach.failed', { why: e.message })); // next poll tries again
    }
  }

  uncontacted(where, params, limit, oldestFirst = false) {
    return this.db.all(`SELECT ndr FROM shipments s WHERE tenant=? AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant=s.tenant AND c.ndr_id=s.ndr_id)
      ${where} ORDER BY attempted_at ${oldestFirst ? 'ASC' : 'DESC'} LIMIT ?`, this.liveTenant, ...params, limit).map((r) => JSON.parse(r.ndr));
  }

  /** The webhook body is only a hint. The event itself is always read back from the TMS. */
  async onWebhook(awb) {
    const ndr = await this.clients.get(this.liveTenant).getNdr(awb);
    if (!ndr) return;
    this.db.saveShipment(this.liveTenant, ndr);
    await this.ensure(this.liveTenant, ndr, 'live');
  }

  // ------------------------------------------------------------ ops desk
  takeover(id, who, on) {
    const c = this.#need(id);
    if (c.status === 'opted_out') throw new HttpError(409, 'This customer has opted out');
    this.db.patch(id, { human: on ? 1 : 0, ...(on ? {} : c.status === 'needs_human' ? { status: c.outcome ? 'resolved' : 'active' } : {}) });
    this.db.event(c, on ? 'human_takeover' : 'returned_to_agent', { by: who });
  }

  opsMessage(id, who, text) {
    const c = this.#need(id);
    if (c.status === 'opted_out') throw new HttpError(409, 'This customer has opted out and must not be messaged');
    if (!c.human) throw new HttpError(409, 'Take over the conversation first');
    if (makesPromise(text)) throw new HttpError(422, 'Blocked: this message seems to offer a discount, refund or free delivery');
    this.#send(id, [text], 'human');
    this.db.event(c, 'desk_message', { by: who });
  }

  /** Desk outcome. Goes through the same ledger, so it cannot double-book either. */
  opsOutcome(id, who, { action, date, slot }) {
    const first = this.#need(id);
    return this.lock(`${first.tenant}|${first.awb}`, async () => {
      const c = this.#need(id);
      const tms = this.clients.get(c.tenant);
      if (!tms) throw new HttpError(409, 'TMS key for this conversation is no longer loaded');
      let payload;
      if (action === 'reattempt') {
        if (c.state.done.rto) throw new HttpError(409, 'This parcel is already marked for return');
        if (!['morning', 'afternoon', 'evening'].includes(slot) || !/^\d{4}-\d\d-\d\d$/.test(date || '')) throw new HttpError(400, 'Pick a date and a slot');
        if (whyNotBookable(date, slot, this.now())) throw new HttpError(400, 'Date must be today to 3 days ahead, not a Sunday, and the slot must not be over');
        payload = { date, slot, note: 'Booked by NDR desk' };
      } else if (action === 'rto') {
        if (c.state.done.reattempt) throw new HttpError(409, 'A re-attempt is already booked for this parcel');
        payload = { reason: 'confirmed_by_desk' };
      } else throw new HttpError(400, 'Unknown action');
      const r = await writeBack(this.db, tms, c, action, payload);
      if (r.status === 'conflict') throw new HttpError(409, 'A different write already exists for this parcel');
      if (r.status === 'rejected') throw new HttpError(422, `TMS rejected it: ${r.error}`);
      c.state.done[action] = action === 'reattempt' ? { date, slot } : true;
      this.db.event(c, 'desk_outcome', { by: who, action });
      this.db.patch(id, { state: c.state, outcome: outcomeOf(c.state.done), status: c.status === 'opted_out' ? 'opted_out' : 'resolved', resolved_at: c.resolved_at || Date.now() });
      return r;
    });
  }
  #need(id) {
    const c = this.db.getConversation(id);
    if (!c) throw new HttpError(404, 'Conversation not found');
    return c;
  }
}
