// The conversation state machine: (state, understood message) -> replies + actions.
// It decides; it does no I/O except the pincode check that is passed in.
import { say, when, addressLine, opening } from './replies.js';
import { dateLabel, whyNotBookable, nearestBookable, bookableDates } from './dates.js';

export const newState = () => ({ stage: 'open', draft: {}, done: {}, asked: null, unclear: 0 });

// Fallback when the pincode API gives no city. Covers the pilot cities only.
const CITY = { 110: 'Delhi', 226: 'Lucknow', 302: 'Jaipur', 400: 'Mumbai', 411: 'Pune', 500: 'Hyderabad', 560: 'Bengaluru', 600: 'Chennai', 641: 'Coimbatore', 800: 'Patna' };
const WHY = { sunday: 'noSunday', too_far: 'tooFar', slot_over: 'slotOver', past: 'past' };

/**
 * ctx: { lang, ndr, info, allow, now, checkPincode }
 * returns { replies: string[], actions: [{ type, payload }], close?, handoff? }
 * `actions` are TMS writes, only ever filled after the customer says yes.
 */
export async function decide(state, msg, ctx) {
  const { lang, ndr, allow, now } = ctx;
  const t = (key, ...a) => say(lang, key, ...a);
  const reply = (...r) => ({ replies: [r.filter(Boolean).join(' ')], actions: [] });

  if (msg.optOut) return { ...reply(t('optOut')), actions: [{ type: 'opt_out', payload: {} }], close: 'opted_out' };

  const { draft, done } = state;
  const before = JSON.stringify(draft);
  const wantsSomething = msg.date || msg.slot || msg.address || msg.addressWrong || msg.prepaid || msg.rto || msg.want || msg.notPrepaid;

  // --- a booking or a return already exists: never write a second one ---
  if (done.rto || done.reattempt) {
    const booked = done.reattempt;
    const sameSlot = booked && (!msg.date || msg.date === booked.date) && (!msg.slot || msg.slot === booked.slot);
    const change = msg.rto || msg.no || (booked && !sameSlot) || (done.rto && (msg.want || msg.date || msg.slot || msg.prepaid));
    if (msg.human || msg.received || msg.wrongNumber) return { ...reply(t('human')), handoff: 'customer_asked' };
    if (change && !(done.rto && msg.rto)) return { ...reply(done.rto ? t('alreadyRto') : t('already', when(booked, lang)), t('changeDesk')), handoff: 'change_after_booking' };
    if (msg.offer) return reply(t('noOffer'), done.rto ? t('alreadyRto') : t('already', when(booked, lang)));
    const extra = booked && ((msg.prepaid && !done.prepaid) || msg.address || msg.addressWrong) || state.stage === 'confirm';
    if (!extra) {
      if (msg.thanks || msg.abuse) return reply(t('bye'));
      return reply(msg.question ? t('info', ctx.info) : null, done.rto ? t('alreadyRto') : t('already', when(booked, lang)));
    }
  }

  // "I want to talk to a person" also reads as "I want it", so only concrete details outrank it.
  const concrete = msg.date || msg.slot || msg.address || msg.prepaid || msg.rto;
  if (msg.human && !concrete) return { ...reply(t('human')), handoff: 'customer_asked' };
  if (msg.received) return { ...reply(t('received')), handoff: 'says_received' };
  if (msg.wrongNumber) return { ...reply(t('wrongNumber')), handoff: 'wrong_number' };
  // Abuse with a real request inside ("idiots, come tomorrow evening") is still served.
  if (msg.abuse && !msg.date && !msg.slot && !msg.address && !msg.prepaid && !msg.rto && !msg.offer && !msg.addressWrong) {
    return { ...reply(t('abuse')), close: 'closed_abuse' };
  }

  // --- merge what the customer said into the draft ---
  const notes = [];
  if (msg.rto) {
    for (const k of Object.keys(draft)) delete draft[k];
    draft.rto = msg.denied ? 'customer_denies_order' : 'customer_refused';
  } else if (wantsSomething) {
    delete draft.rto;
  }
  if (msg.prepaid && !done.prepaid) draft.prepaid = true;
  if (msg.notPrepaid) delete draft.prepaid;
  if (msg.handover) draft.handover = msg.handover;

  if (!msg.rto) mergeSlot();
  if (!msg.rto) await mergeAddress();
  const changed = JSON.stringify(draft) !== before;

  // --- answer the message ---
  if (msg.offer) notes.unshift(t('noOffer'));
  if (msg.question && !wantsSomething) notes.unshift(t('info', ctx.info));
  if (notes.pinDown) { state.stage = 'open'; delete draft.address; return { ...reply(t('pinDown')), handoff: 'pincode_check_down' }; }

  const next = nextQuestion();
  if (state.stage === 'confirm' && msg.yes && !changed && !msg.offer && next.stage === 'confirm') return execute();
  if (msg.no && !changed && state.stage === 'confirm') {
    state.draft = {}; state.stage = 'open'; state.asked = null; state.unclear = 0;
    return reply(t('askChange'), done.address || done.prepaid ? null : options());
  }

  // "No" to "do you still want it?" is a request to return it. We still confirm.
  if (msg.no && !changed && !wantsSomething && ndr.reason_code === 'CUSTOMER_REFUSED' && !Object.keys(draft).length) {
    draft.rto = 'customer_refused';
    return ask(nextQuestion());
  }
  if ((done.address || done.prepaid) && !changed && !notes.length && (msg.thanks || msg.no) && !Object.keys(draft).length) return reply(t('bye'));

  const progress = changed || wantsSomething || notes.length || msg.yes || msg.greeting || msg.thanks;
  state.unclear = progress || msg.offTopic ? 0 : state.unclear + 1;
  if (state.unclear >= 3) return { ...reply(t('human')), handoff: 'not_understood' };
  if (msg.offer && next.stage !== 'confirm') return reply(...notes, t('noOfferChoice'));
  if (!progress) notes.unshift(t('redirect'));
  return ask(next);

  // ---------------------------------------------------------------- helpers
  function ask(q) {
    state.stage = q.stage;
    state.asked = q.asked;
    return reply(...notes, q.text);
  }

  function mergeSlot() {
    if (!msg.date && !msg.slot) return;
    const s = { ...draft.slot };
    if (msg.date) s.date = msg.date;
    if (msg.slot) s.slot = msg.slot === 'any' ? s.slot || 'morning' : msg.slot;
    if (s.date) {
      const why = whyNotBookable(s.date, s.slot, now);
      if (why) {
        notes.push(t(WHY[why]));
        if (why === 'too_far') delete s.date; // far from what they asked: let them pick
        else s.date = nearestBookable(s.date, s.slot, now);
      }
    }
    draft.slot = s;
  }

  async function mergeAddress() {
    const a = msg.address;
    if (!a && !msg.addressWrong) return;
    const d = (draft.address ??= {});
    if (!a) return;
    if (a.line1) d.line1 = a.line1;
    if (a.landmark) d.landmark = a.landmark;
    if (a.noLandmark) d.landmark = d.landmark || null;
    if (a.badPincode) { delete d.pincode; notes.push(t('badPin', a.badPincode)); d.pinAsked = true; }
    if (a.pincode) {
      const res = await ctx.checkPincode(a.pincode).catch(() => null);
      if (!res) { notes.pinDown = true; return; }
      if (res.serviceable) { d.pincode = a.pincode; d.city = res.city || CITY[a.pincode.slice(0, 3)] || ndr.address?.city || ''; delete d.pinAsked; }
      else { delete d.pincode; notes.push(t('unservedPin', a.pincode)); d.pinAsked = true; }
    }
  }

  /** What is still missing? Returns the next question, or the confirmation when nothing is. */
  function nextQuestion() {
    if (draft.rto) {
      return { stage: 'confirm', asked: 'confirm',
        text: `${draft.rto === 'customer_denies_order' ? `${t('familyHint')} ` : ''}${t('confirm', t('pRto'))}` };
    }
    const d = draft.address;
    const needAddress = ndr.reason_code === 'ADDRESS_ISSUE' && !done.address && !msg.addressOk && !state.addressOk;
    if (msg.addressOk) { state.addressOk = true; delete draft.address; }
    if (d && !msg.addressOk) {
      const remark = ndr.courier_remark || '';
      // Only reuse the part of the old address that the courier did not complain about.
      if (!d.line1 && d.landmark && /landmark/i.test(remark)) d.line1 = ndr.address?.line1;
      if (!d.line1 && d.pincode && /pincode/i.test(remark)) d.line1 = ndr.address?.line1;
      if (!d.line1) return { stage: 'open', asked: 'line1', text: t('askLine') };
      if (d.landmark === undefined) return { stage: 'open', asked: 'landmark', text: t('askLandmark') };
      if (!d.pincode) return { stage: 'open', asked: 'pincode', text: d.pinAsked && notes.length ? null : t('askPin') };
    } else if (needAddress) {
      return { stage: 'open', asked: 'address', text: opening(lang, 'ADDRESS_ISSUE') };
    }
    const s = draft.slot;
    if (s && !s.date) return { stage: 'open', asked: 'date', text: t('askDay', dayList()) };
    if (s && !s.slot) return { stage: 'open', asked: 'slot', text: t('askSlot', dateLabel(s.date, lang)) };

    const parts = [];
    if (d) parts.push(t('pAddress', addressLine(d)));
    if (draft.prepaid) parts.push(t('pPrepaid'));
    if (s) parts.push(t('pSlot', when(s, lang)));
    if (parts.length) return { stage: 'confirm', asked: 'confirm', text: t('confirm', parts.join('; ')) };
    if (msg.notPrepaid || msg.want || msg.addressOk || done.address || done.prepaid || (msg.yes && ndr.reason_code !== 'CUSTOMER_REFUSED' && ndr.reason_code !== 'COD_NOT_READY')) {
      return { stage: 'open', asked: 'date', text: [msg.notPrepaid && t('cashOk'), t('thenSlot')].filter(Boolean).join(' ') };
    }
    return { stage: 'open', asked: 'open', text: options() };
  }

  function options() { return opening(lang, ndr.reason_code); }
  function dayList() { return bookableDates(null, now).map((d) => dateLabel(d, lang)).join(' / '); }

  function execute() {
    const actions = [];
    const d = draft;
    if (d.rto) actions.push({ type: 'rto', payload: { reason: d.rto } });
    if (d.address) actions.push({ type: 'address', payload: { line1: d.address.line1, landmark: d.address.landmark || '', city: d.address.city, pincode: d.address.pincode } });
    if (d.prepaid) actions.push({ type: 'prepaid', payload: { mode: 'prepaid' } });
    if (d.slot) {
      // Time may have passed between the question and the "yes".
      const why = whyNotBookable(d.slot.date, d.slot.slot, now);
      if (why) { d.slot.date = nearestBookable(d.slot.date, d.slot.slot, now); notes.push(t(WHY[why])); return ask(nextQuestion()); }
      actions.push({ type: 'reattempt', payload: { date: d.slot.date, slot: d.slot.slot, note: d.handover ? `Customer asks: hand over to ${d.handover}` : 'Confirmed by customer on chat' } });
    }
    if (actions.some((a) => allow[a.type] === false)) return { ...reply(t('notAllowed')), handoff: 'not_allowed_for_brand' };
    return { replies: [], actions };
  }
}

/** Fold the TMS results back into the state and say what really happened. */
export function afterWrites(state, results, ctx) {
  const t = (key, ...a) => say(ctx.lang, key, ...a);
  const out = [];
  let handoff = null;
  for (const { type, payload, status, existing } of results) {
    if (status === 'ok') {
      state.done[type] = type === 'reattempt' ? { date: payload.date, slot: payload.slot } : true;
      out.push(type === 'reattempt' ? t('dSlot', when(payload, ctx.lang)) : t({ address: 'dAddress', prepaid: 'dPrepaid', rto: 'dRto' }[type]));
    } else if (status === 'conflict') {
      if (type === 'reattempt') { state.done.reattempt = { date: existing.date, slot: existing.slot }; out.push(t('already', when(existing, ctx.lang))); }
      out.push(t('changeDesk')); handoff = 'change_after_booking';
    } else {
      if (status === 'pending') state.done[type] = type === 'reattempt' ? { date: payload.date, slot: payload.slot } : true; // intent is saved, block a second one
      out.push(t(status === 'pending' ? 'pending' : 'rejected')); handoff = status === 'pending' ? 'write_pending' : 'write_rejected';
    }
  }
  state.draft = {}; state.stage = 'open'; state.asked = null; state.unclear = 0;
  const { done } = state;
  if (!handoff && !done.reattempt && !done.rto) { out.push(t('thenSlot')); state.asked = 'date'; }
  return { text: [...new Set(out)].join(' '), handoff, outcome: outcomeOf(done) };
}

export const outcomeOf = (d) => (d.rto ? 'rto' : d.reattempt ? 'reattempt' : d.address ? 'address_update' : d.prepaid ? 'prepaid' : null);

/** First message when the TMS already holds a result, e.g. after our own database was lost. */
export function resumeMessage(lang, done, info) {
  return `${say(lang, 'hello', info)} ${done.rto ? say(lang, 'alreadyRto') : say(lang, 'already', when(done.reattempt, lang))}`;
}

export function openingMessages(lang, ndr, info) {
  return [`${say(lang, 'hello', info)} ${opening(lang, ndr.reason_code)}`, say(lang, 'footer')];
}
