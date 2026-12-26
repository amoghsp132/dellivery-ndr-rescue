const $ = (id) => document.getElementById(id);
const STATUS = { active: 'In progress', needs_human: 'Needs a person', resolved: 'Resolved', opted_out: 'Opted out', closed_abuse: 'Closed politely' };
const REASON = { CUSTOMER_NOT_REACHABLE: 'Not reachable', ADDRESS_ISSUE: 'Address issue', COD_NOT_READY: 'Cash not ready', CUSTOMER_REFUSED: 'Refused', FUTURE_DELIVERY_REQUESTED: 'Asked for later' };
const OUTCOME = { reattempt: 'Re-attempt booked', address_update: 'Address updated', prepaid: 'Switched to prepaid', rto: 'Return confirmed', opt_out: 'Opted out', closed: 'Closed' };
const WHY = { no_reply: 'no reply after the reminder', change_after_booking: 'wants to change a booking', customer_asked: 'asked for a person', write_pending: 'TMS write not finished', write_rejected: 'TMS rejected the write', says_received: 'says parcel was received', wrong_number: 'wrong number', not_understood: 'agent did not understand', slot_missing: 'fixed, but no delivery slot yet', pincode_check_down: 'pincode check failed', not_allowed_for_brand: 'action not allowed for this brand' };
const LANG = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
const EVENT = { ndr_received: 'Delivery failed (NDR)', conversation_started: 'Agent messaged the customer', customer_message: 'Customer replied', reminder_sent: 'Reminder sent', handed_to_desk: 'Handed to the desk', human_takeover: 'Taken over', returned_to_agent: 'Returned to the agent', desk_message: 'Desk replied', desk_outcome: 'Desk set the outcome', opted_out: 'Customer opted out', not_contacted_opted_out: 'Not contacted: opted out', message_after_opt_out: 'Message after opt-out (no reply sent)', message_after_close: 'Message after close (no reply sent)' };
const WRITE = { reattempt: 'Re-attempt', address: 'Address', prepaid: 'Prepaid switch', rto: 'Return', opt_out: 'Opt-out' };
let me; let current = null; let shownConvo = ''; let shownList = '';

/** Build an element. Children are always text or nodes, so customer text can never become HTML. */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v === undefined || v === null) continue; if (k in n && k !== 'list') n[k] = v; else n.setAttribute(k, v); }
  n.append(...kids.flat().filter((k) => k !== null && k !== undefined));
  return n;
}
async function api(path, body) {
  const r = await fetch(`/api/ops${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (r.status === 401 && path !== '/login') { showLogin(); throw new Error('Please sign in'); }
  if (!r.ok) throw new Error(j.error);
  return j;
}
function toast(text) { document.querySelector('.toast')?.remove(); const t = el('div', { className: 'toast', role: 'status' }, text); document.body.append(t); setTimeout(() => t.remove(), 4500); }
const act = (fn) => async (e) => { e?.preventDefault?.(); try { await fn(e); await refresh(); } catch (x) { toast(x.message); } };
const clock = (at) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const span = (ms) => (ms === null ? 'n/a' : ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const tag = (s) => el('span', { className: `tag ${s}` }, STATUS[s] || s);

function showLogin() { $('app').hidden = true; $('login').hidden = false; }
$('login').onsubmit = async (e) => { e.preventDefault(); try { await api('/login', Object.fromEntries(new FormData(e.target))); await boot(); } catch (x) { $('loginErr').textContent = x.message; } };

async function boot() {
  me = await api('/me');
  $('login').hidden = true; $('app').hidden = false;
  $('mode').textContent = me.mode === 'mock' ? 'Built-in mock TMS' : 'TMS sandbox';
  await refresh();
}
function query() { return new URLSearchParams([...$('filters').querySelectorAll('input,select')].filter((x) => x.value).map((x) => [x.name, x.value])); }

async function refresh() {
  const q = query();
  const [m, rows] = await Promise.all([api(`/metrics?source=${q.get('source') || ''}`), api(`/conversations?${q}`)]);
  const cost = m.cost_inr;
  const cells = [['Contacted', m.contacted], ['Resolved', m.resolved], ['Rescued', m.rescued_pct === null ? 'n/a' : `${m.rescued} (${m.rescued_pct}%)`, 1], ['Need a person', m.needs_human], ['Returns', m.rto], ['Opted out', m.opted_out], ['Median time to resolve', span(m.median_resolve_ms)], ['Cost per rescue', cost.per_rescue === null ? 'n/a' : `₹${cost.per_rescue.toFixed(2)}`], ['Not contacted yet', m.queued]];
  $('metrics').replaceChildren(...cells.map(([k, v, hero]) => el('div', { className: `metric${hero ? ' hero' : ''}` }, el('b', {}, String(v)), el('span', {}, k))));
  const key = JSON.stringify([rows, current]);
  if (key !== shownList) {
    shownList = key;
    const top = $('list').scrollTop;
    $('list').replaceChildren(...(rows.length ? rows.map(rowView) : [el('p', { className: 'empty' }, 'No conversations match.')]));
    $('list').scrollTop = top;
  }
  if (current) await openConvo(current);
}
function rowView(c) {
  return el('button', { className: 'row', type: 'button', 'aria-current': String(c.id === current), onclick: () => { current = c.id; shownConvo = ''; $('work').classList.add('open'); refresh().catch((x) => toast(x.message)); } },
    el('span', { className: 'top' }, el('b', {}, c.customer || 'Customer'), c.human ? el('span', { className: 'tag active' }, 'With the desk') : tag(c.status)),
    el('div', { className: 'meta' }, [c.brand, REASON[c.reason_code] || c.reason_code, c.outcome && OUTCOME[c.outcome], c.source === 'simulated' && 'sample customer'].filter(Boolean).join(', ')),
    el('div', { className: 'last' }, c.status === 'needs_human' && WHY[c.handoff] ? `Why: ${WHY[c.handoff]}` : c.last_text || ''));
}

async function openConvo(id) {
  const c = await api(`/conversations/${id}`);
  const key = JSON.stringify(c);
  if (key === shownConvo || id !== current) return;
  const typed = document.querySelector('.desk input[name=text]')?.value || '';
  shownConvo = key;
  const n = c.ndr;
  const thread = el('div', { className: 'thread' }, c.messages.map((m) => el('div', { className: `msg ${m.sender}` }, m.text, el('time', {}, `${{ agent: 'Agent', human: 'Desk', customer: 'Customer' }[m.sender]}, ${clock(m.at)}`))));
  const post = (path, body = {}) => api(`/conversations/${id}/${path}`, body);
  const closed = c.status === 'opted_out';
  const head = el('div', { className: 'head' },
    el('button', { className: 'back', type: 'button', onclick: () => { $('work').classList.remove('open'); current = null; } }, 'Back'),
    el('div', { className: 'grow' }, el('b', {}, n.customer?.name || 'Customer'), el('div', { className: 'muted' }, `${LANG[c.language]}, ${c.awb}`)), tag(c.status),
    closed ? null : c.human ? el('button', { type: 'button', onclick: act(() => post('release')) }, 'Return to agent') : el('button', { className: 'primary', type: 'button', onclick: act(() => post('takeover')) }, 'Take over'));
  const parts = [head, thread];
  if (closed) parts.push(el('div', { className: 'desk muted' }, 'This customer opted out. Nobody can message them.'));
  else if (c.human) {
    const done = c.state.done || {};
    parts.push(el('div', { className: 'desk' },
      el('form', { onsubmit: act(async (e) => { const i = e.target.elements.text; if (!i.value.trim()) return; await post('messages', { text: i.value }); i.value = ''; }) }, el('input', { name: 'text', placeholder: 'Write to the customer', value: typed, autocomplete: 'off', 'aria-label': 'Message' }), el('button', { className: 'primary' }, 'Send')),
      done.reattempt || done.rto ? null : el('form', { onsubmit: act((e) => post('outcome', { action: 'reattempt', date: e.target.elements.date.value, slot: e.target.elements.slot.value })) },
        el('select', { name: 'date', 'aria-label': 'Date' }, me.dates.map((d) => el('option', { value: d }, new Date(d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })))),
        el('select', { name: 'slot', 'aria-label': 'Slot' }, ['morning', 'afternoon', 'evening'].map((s) => el('option', { value: s }, s))),
        el('button', {}, 'Book re-attempt'),
        el('button', { type: 'button', onclick: act(async () => { if (confirm('Mark this parcel for return to the seller?')) await post('outcome', { action: 'rto' }); }) }, 'Mark return'))));
  }
  $('convo').replaceChildren(...parts);
  thread.scrollTop = thread.scrollHeight;

  const a = n.address || {};
  const facts = [['Reason', REASON[c.reason_code] || c.reason_code], ['Courier note', n.courier_remark], ['Outcome', OUTCOME[c.outcome] || 'None yet'], ['Item', (n.items || []).map((i) => `${i.name} x${i.qty}`).join(', ')], ['Cash due', `₹${n.cod_amount}`], ['Attempts', n.attempt_no], ['Phone', n.customer?.phone], ['Address at failure', [a.line1, a.city, a.pincode].filter(Boolean).join(', ')]];
  $('side').replaceChildren(
    el('div', {}, el('h3', {}, `${n.brand} parcel`), el('dl', { className: 'facts' }, facts.filter(([, v]) => v).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, String(v))]))),
    el('div', {}, el('h3', {}, 'Timeline'), el('ul', { className: 'timeline' }, c.events.map(eventView))));
}
function eventView(e) {
  const d = e.detail; let title = EVENT[e.type]; let cls = ''; const w = e.type.match(/^tms_(\w+)_(ok|pending|rejected)$/);
  if (w) { title = `${WRITE[w[1]]} ${{ ok: 'saved in the TMS', pending: 'not confirmed by the TMS, will retry', rejected: 'rejected by the TMS' }[w[2]]}`; cls = { ok: 'ok', pending: 'warn', rejected: 'bad' }[w[2]]; }
  if (e.type === 'handed_to_desk') cls = 'warn'; if (e.type === 'opted_out') cls = 'bad';
  const more = [d.date && `${d.date} ${d.slot}`, d.pincode && `pincode ${d.pincode}`, d.why && (WHY[d.why] || d.why), d.by && `by ${d.by}`, d.attempts > 1 && `${d.attempts} tries`, d.error].filter(Boolean).join(', ');
  return el('li', { className: cls }, title || e.type, el('small', {}, [clock(e.at), more].filter(Boolean).join(' · ')));
}
$('filters').oninput = () => refresh().catch((x) => toast(x.message));
$('simulate').onclick = act(async () => { const r = await api('/simulate', { count: 40 }); toast(`Playing ${r.started} sample customers from the pilot pack`); });
setInterval(() => { if (!$('app').hidden && !document.hidden) refresh().catch(() => {}); }, 3000);
boot().catch(showLogin);
