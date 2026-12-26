const $ = (id) => document.getElementById(id);
const STATUS = { active: ['In progress', 'info'], needs_human: ['Needs a person', 'warn'], resolved: ['Resolved', 'ok'], opted_out: ['Opted out', 'bad'], closed_abuse: ['Closed politely', 'bad'] };
const REASON = { CUSTOMER_NOT_REACHABLE: 'Not reachable', ADDRESS_ISSUE: 'Address issue', COD_NOT_READY: 'Cash not ready', CUSTOMER_REFUSED: 'Refused', FUTURE_DELIVERY_REQUESTED: 'Asked for later' };
const OUTCOME = { reattempt: 'Re-attempt booked', address_update: 'Address updated', prepaid: 'Switched to prepaid', rto: 'Return confirmed', opt_out: 'Opted out', closed: 'Closed' };
const WHY = { no_reply: 'no reply after the reminder', change_after_booking: 'wants to change a booking', customer_asked: 'asked for a person', write_pending: 'TMS write not finished', write_rejected: 'TMS rejected the write', says_received: 'says parcel was received', wrong_number: 'wrong number', not_understood: 'agent did not understand', slot_missing: 'fixed, but no delivery slot yet', pincode_check_down: 'pincode check failed', not_allowed_for_brand: 'action not allowed for this brand' };
const LANG = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
const EVENT = { ndr_received: 'Delivery failed (NDR)', conversation_started: 'Agent messaged the customer', customer_message: 'Customer replied', reminder_sent: 'Reminder sent', handed_to_desk: 'Handed to the desk', human_takeover: 'Taken over', returned_to_agent: 'Returned to the agent', desk_message: 'Desk replied', desk_outcome: 'Desk set the outcome', opted_out: 'Customer opted out', not_contacted_opted_out: 'Not contacted: opted out', message_after_opt_out: 'Message after opt-out (no reply sent)', message_after_close: 'Message after close (no reply sent)', customer_login: 'Customer logged in' };
const WRITE = { reattempt: 'Re-attempt', address: 'Address', prepaid: 'Prepaid switch', rto: 'Return', opt_out: 'Opt-out' };
const ICON = {
  dash: '<path d="M3 3h8v10H3zM13 3h8v6h-8zM13 13h8v8h-8zM3 17h8v4H3z"/>', inbox: '<path d="M3 13h5l2 3h4l2-3h5M5 5h14l2 8v6H3v-6z"/>', queue: '<path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/>',
  report: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>', tms: '<path d="M20 11a8 8 0 0 0-14-4L3 10M4 13a8 8 0 0 0 14 4l3-3M3 4v6h6M21 20v-6h-6"/>', agent: '<path d="M5 9h14v10H5zM12 9V5M9 14h.01M15 14h.01M2 13v3M22 13v3"/><circle cx="12" cy="4" r="1"/>',
};
const PAGES = { '': ['Dashboard', 'dash', dashboard], inbox: ['Inbox', 'inbox', inbox], queue: ['NDR queue', 'queue', queue], reports: ['Reports', 'report', reports], tms: ['TMS write-backs', 'tms', writes], agent: ['Agent rules', 'agent', agentRules] };
let me; let page = null; let current = null; let shownConvo = ''; let shownList = ''; let shownPage = '';

/** Build an element. Children are always text or nodes, so customer text can never become HTML. */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v === undefined || v === null) continue; if (k in n && k !== 'list') n[k] = v; else n.setAttribute(k, v); }
  n.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return n;
}
function icon(name) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = ICON[name]; return s; }
async function api(path, body) {
  const r = await fetch(`api/ops${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (r.status === 401 && path !== '/login') { showLogin(); throw new Error('Please log in'); }
  if (!r.ok) throw new Error(j.error);
  return j;
}
function toast(text) { document.querySelector('.toast')?.remove(); const t = el('div', { className: 'toast', role: 'status' }, text); document.body.append(t); setTimeout(() => t.remove(), 4500); }
const act = (fn) => async (e) => { e?.preventDefault?.(); try { await fn(e); await refresh(); } catch (x) { toast(x.message); } };
const clock = (at) => new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const span = (ms) => (ms === null ? 'n/a' : ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : ms < 172_800_000 ? `${(ms / 3_600_000).toFixed(1)} h` : `${Math.round(ms / 86_400_000)} days`);
const badge = (text, tone = '') => el('span', { className: `badge ${tone}` }, text);
const statusBadge = (c) => (c.human ? badge('With the desk', 'hot') : badge(...(STATUS[c.status] || [c.status])));
const pct = (n) => (n === null ? 'n/a' : `${n}%`);
const inr = (n) => (n === null ? 'n/a' : `₹${n.toFixed(2)}`);
const go = (hash) => { location.hash = hash; };
const table = (heads, rows) => el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, heads.map((h) => el('th', { className: h.startsWith('#') ? 'num' : '' }, h.replace('#', ''))))), el('tbody', {}, rows)));
const card = (title, body, right) => el('section', { className: 'card glass' }, el('header', {}, el('h2', {}, title), right), body);
const head = (title, sub, ...right) => el('div', { className: 'head' }, el('div', {}, el('h1', { className: 'display' }, title), el('p', { className: 'soft' }, sub)), el('div', { className: 'btns' }, right));
const empty = (text) => el('p', { className: 'empty' }, text);

// ---------------------------------------------------------------- shell
function showLogin() { $('shell').hidden = true; $('login').hidden = false; }
$('loginForm').onsubmit = async (e) => { e.preventDefault(); $('loginErr').textContent = ''; try { await api('/login', Object.fromEntries(new FormData(e.target))); e.target.reset(); await boot(); } catch (x) { $('loginErr').textContent = x.message; } };
$('logout').onclick = async () => { await api('/logout', {}).catch(() => {}); location.reload(); };
$('burger').onclick = () => $('shell').classList.add('open');
$('scrim').onclick = () => $('shell').classList.remove('open');
$('simulate').onclick = act(async () => { const r = await api('/simulate', { count: 40 }); toast(`Playing ${r.started} sample customers from the pilot pack`); });

async function boot() {
  me = await api('/me');
  $('login').hidden = true; $('shell').hidden = false;
  $('who').textContent = me.user; $('initial').textContent = me.user.slice(0, 2).toUpperCase();
  $('mode').textContent = me.mode === 'mock' ? 'Built-in mock TMS' : 'TMS sandbox';
  route();
}
function route() {
  const [name, id] = location.hash.replace(/^#\/?/, '').split('/');
  page = PAGES[name] ? name : '';
  current = page === 'inbox' && id ? id : null;
  shownConvo = ''; shownList = ''; shownPage = '';
  $('shell').classList.remove('open');
  $('crumb').textContent = PAGES[page][0];
  $('menu').replaceChildren(...Object.entries(PAGES).map(([k, [label, ic]]) => el('a', { href: `#/${k}`, 'aria-current': k === page ? 'page' : null }, icon(ic), label, k === 'inbox' ? el('span', { className: 'count', id: 'waiting', hidden: true }) : null)));
  $('view').replaceChildren();
  scrollTo(0, 0);
  refresh().catch((x) => toast(x.message));
}
window.addEventListener('hashchange', route);
async function refresh() {
  const at = page;
  const d = await api('/dashboard');
  const w = $('waiting'); w.textContent = d.metrics.needs_human; w.hidden = !d.metrics.needs_human; w.title = 'Needs a person';
  if (at === page) await PAGES[page][2](d);
}
/** Redraw a page only when its data changed, so clicks and scrolling are not disturbed. */
function paint(data, build) {
  const key = JSON.stringify(data);
  if (key === shownPage) return;
  shownPage = key;
  $('view').replaceChildren(el('div', { className: 'page' }, build()));
}

// ---------------------------------------------------------------- dashboard
function dashboard(d) {
  const m = d.metrics; const h = new Date().getHours();
  const kpi = (title, value, sub, hash, first) => el('button', { className: `kpi glass${first ? ' first' : ''}`, type: 'button', onclick: () => go(hash) }, el('h3', {}, title), el('b', {}, String(value)), el('small', {}, sub));
  const goal = (name, value, ok, target) => el('div', {}, el('span', {}, name, el('span', { className: 'soft' }, ` (${target})`)), badge(value, ok === null ? '' : ok ? 'ok' : 'warn'));
  paint([d, h], () => [
    el('section', { className: 'hero' }, el('div', { className: 'small' }, new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })),
      el('h1', { className: 'display' }, `Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}, `, el('em', { className: 'hot' }, me.user)),
      el('p', {}, `${m.rescued} of ${m.contacted} contacted parcels rescued. ${m.needs_human ? `${m.needs_human} ${m.needs_human === 1 ? 'chat needs' : 'chats need'} a person.` : 'No chat is waiting for a person.'}`),
      el('div', { className: 'btns' }, el('a', { className: 'btn fill', href: '#/inbox' }, 'Open inbox'), el('a', { className: 'btn', href: '#/queue' }, `NDR queue (${m.queued})`))),
    el('div', { className: 'kpis' },
      kpi('Rescued', pct(m.rescued_pct), `${m.rescued} parcels saved from return`, '#/reports', true),
      kpi('Contacted', m.contacted, `${m.resolved} resolved, ${m.rto} returns`, '#/inbox'),
      kpi('Time to resolve', span(m.median_resolve_ms), 'median, first message to result', '#/reports'),
      kpi('Cost per rescue', inr(m.cost_inr.per_rescue), 'messages and LLM, without desk time', '#/reports')),
    el('div', { className: 'cols' },
      card('Rescued by failure reason', el('div', { className: 'in bars' }, d.by_reason.length ? d.by_reason.map((r) => el('div', { className: 'bar' }, el('p', {}, el('span', {}, REASON[r.name] || r.name), el('span', { className: 'soft' }, `${r.rescued} of ${r.contacted}`)), track(r.contacted, r.rescued, Math.max(...d.by_reason.map((x) => x.contacted))))) : empty('No chats yet.'))),
      card('Pilot targets', el('div', { className: 'goals' },
        goal('Median time to resolve', span(m.median_resolve_ms), m.median_resolve_ms === null ? null : m.median_resolve_ms < 7_200_000, 'under 2 h'),
        goal('Cost per rescue', inr(m.cost_inr.per_rescue), m.cost_inr.per_rescue === null ? null : m.cost_inr.per_rescue < 10, 'under ₹10'),
        goal('Messaged within 30 min', m.within_30_pct === null ? 'no new NDRs yet' : pct(m.within_30_pct), m.within_30_pct === null ? null : m.within_30_pct >= 95, 'every new NDR'),
        goal('Double bookings', String(d.double_bookings), d.double_bookings === 0, 'zero'),
        goal('RTO rate, re-attempt success', 'needs delivery scans', null, 'below 24%, above 70%')))),
    card('Waiting for a person', d.waiting.length ? table(['Customer', 'Why', 'Reason', '#Last message'], d.waiting.map(chatRow)) : empty('Nobody is waiting.'), el('a', { className: 'btn sm', href: '#/inbox' }, 'Open all')),
  ]);
}
function track(total, part, max) { const t = el('div', { className: 'track' }, el('i'), el('i')); t.children[0].style.width = `${(100 * total) / max}%`; t.children[1].style.width = `${(100 * part) / max}%`; return t; }
const chatRow = (c) => el('tr', { className: 'link', onclick: () => go(`#/inbox/${c.id}`) }, el('td', {}, el('a', { href: `#/inbox/${c.id}` }, c.customer)), el('td', {}, badge(WHY[c.handoff] || 'handed over', 'warn')), el('td', {}, REASON[c.reason_code] || c.reason_code), el('td', { className: 'num soft' }, clock(c.last_at)));

// ---------------------------------------------------------------- queue
let queueState = { q: '', reason: '', page: 1 };
async function queue() {
  if (!$('queueBody')) {
    const change = (k) => (e) => { queueState = { ...queueState, [k]: e.target.value, page: 1 }; refresh().catch((x) => toast(x.message)); };
    $('view').replaceChildren(el('div', { className: 'page' }, head('NDR queue', 'Failed deliveries from the TMS that nobody has messaged yet, newest first'),
      el('section', { className: 'card glass' }, el('div', { className: 'filters' }, el('input', { placeholder: 'Search name or AWB', 'aria-label': 'Search', value: queueState.q, oninput: change('q') }), options('Any reason', REASON, queueState.reason, change('reason')), el('span')), el('div', { id: 'queueBody' }))));
    shownPage = '';
  }
  const d = await api(`/queue?${new URLSearchParams(queueState)}`);
  const key = JSON.stringify(d); if (key === shownPage || !$('queueBody')) return; shownPage = key;
  const move = (n) => () => { queueState.page += n; refresh().catch((x) => toast(x.message)); };
  $('queueBody').replaceChildren(d.rows.length ? table(['Customer', 'Brand', 'Reason', 'Courier note', '#Cash due', 'Failed at', ''], d.rows.map((n) => el('tr', {}, el('td', {}, el('b', {}, n.customer?.name), el('div', { className: 'soft small' }, n.awb)), el('td', {}, n.brand), el('td', {}, REASON[n.reason_code] || n.reason_code), el('td', { className: 'soft' }, n.courier_remark), el('td', { className: 'num' }, `₹${n.cod_amount}`), el('td', { className: 'soft' }, clock(n.attempted_at)),
    el('td', { className: 'num' }, el('button', { className: 'btn sm', type: 'button', onclick: async (e) => { e.target.disabled = true; try { const r = await api(`/queue/${n.awb}/start`, {}); go(`#/inbox/${r.id}`); } catch (x) { toast(x.message); e.target.disabled = false; } } }, 'Message now'))))) : empty('Nothing in the queue.'),
  el('div', { className: 'chead' }, el('span', { className: 'grow soft' }, `${d.total} parcels, page ${d.page} of ${d.pages}`), el('button', { className: 'btn sm', type: 'button', disabled: d.page <= 1, onclick: move(-1) }, 'Previous'), el('button', { className: 'btn sm', type: 'button', disabled: d.page >= d.pages, onclick: move(1) }, 'Next')));
}
function options(all, map, value, onchange, name) { return el('select', { name, 'aria-label': all, onchange }, el('option', { value: '' }, all), Object.entries(map).map(([v, l]) => el('option', { value: v, selected: v === value }, Array.isArray(l) ? l[0] : l))); }

// ---------------------------------------------------------------- reports
async function reports() {
  const d = await api('/report');
  const csv = () => {
    const safe = (v) => { const s = String(v ?? ''); return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
    const lines = [['Group', 'Name', 'Contacted', 'Rescued', 'Rescued %', 'Returns', 'Needs a person']];
    for (const [g, rows] of Object.entries(d.groups)) for (const r of rows) lines.push([g, label(g, r.name), r.contacted, r.rescued, r.rescued_pct ?? '', r.rto, r.needs_human]);
    const a = el('a', { href: URL.createObjectURL(new Blob([`\uFEFF${lines.map((l) => l.map(safe).join(',')).join('\r\n')}`], { type: 'text/csv' })), download: 'ndr-rescue-report.csv' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const label = (g, n) => (g === 'Reason' ? REASON[n] : g === 'Language' ? LANG[n] : g === 'Outcome' ? OUTCOME[n] || 'No result yet' : n) || n;
  const m = d.metrics;
  paint(d, () => [
    head('Rescue reports', 'Counts every chat in this workspace, sample customers included', el('button', { className: 'btn', type: 'button', onclick: csv }, 'Download CSV')),
    el('div', { className: 'kpis' }, [['Rescued', pct(m.rescued_pct)], ['Resolved', pct(m.resolved_pct)], ['Messages cost', inr(m.cost_inr.messages)], ['LLM cost', inr(m.cost_inr.llm)]].map(([k, v]) => el('div', { className: 'kpi glass' }, el('h3', {}, k), el('b', {}, v)))),
    el('div', { className: 'cols even' }, ['Brand', 'Reason', 'Language', 'Outcome'].map((g) => card(`By ${g.toLowerCase()}`, d.groups[g].length ? table(g === 'Outcome' ? [g, '#Chats'] : [g, '#Contacted', '#Rescued', '#Rate', '#Returns'], d.groups[g].map((r) => el('tr', {}, el('td', {}, label(g, r.name)), (g === 'Outcome' ? [r.contacted] : [r.contacted, r.rescued, pct(r.rescued_pct), r.rto]).map((v) => el('td', { className: 'num' }, String(v)))))) : empty('No chats yet.'))))]);
}

// ---------------------------------------------------------------- TMS writes
async function writes() {
  const d = await api('/writes');
  const tone = { ok: ['Saved', 'ok'], pending: ['Retrying', 'warn'], rejected: ['Rejected', 'bad'] };
  paint(d, () => [head('TMS write-backs', 'Every change sent to the TMS. Each one is stored before it is sent, with a fixed key, so a retry cannot book twice.'),
    card(`${d.total} writes, ${d.retried} needed a retry`, d.rows.length ? table(['When', 'AWB', 'Change', 'Detail', '#Tries', 'Result', 'Idempotency key'], d.rows.map((w) => el('tr', {}, el('td', { className: 'soft' }, clock(w.created_at)), el('td', {}, w.awb), el('td', {}, WRITE[w.action]), el('td', { className: 'soft' }, w.detail), el('td', { className: 'num' }, String(w.attempts)), el('td', {}, badge(...tone[w.status]), w.error && w.status !== 'ok' ? el('div', { className: 'soft small' }, w.error) : null), el('td', { className: 'soft small' }, `${w.idem_key.slice(0, 16)}…`)))) : empty('No writes yet.'))]);
}

// ---------------------------------------------------------------- agent rules
async function agentRules() {
  const d = await api('/rules');
  const li = (k, v) => el('div', {}, el('span', {}, k), el('b', {}, v));
  paint(d, () => [head('Agent rules', 'What the agent may do. Change brand rules in config/brands.json and timings in the environment settings.'),
    el('div', { className: 'cols even' },
      card('Timing and safety', el('div', { className: 'goals' }, li('Reminder', `once, after ${d.reminder_minutes} min`), li('No reply after the reminder', `to the desk after ${d.handoff_minutes} min`), li('Delivery days', 'today to 3 days ahead, no Sunday'), li('Discounts, refunds, free delivery', 'never offered'), li('STOP', 'final, for the desk too'), li('LLM fallback', d.llm ? 'on, masked text only' : 'off, rules only'))),
      card('Brands', table(['Brand', 'Tone', 'Languages', 'Allowed'], d.brands.map((b) => el('tr', {}, el('td', {}, b.name === 'default' ? 'All other brands' : b.name), el('td', {}, b.tone), el('td', {}, b.languages.map((l) => LANG[l]).join(', ')), el('td', {}, Object.entries(b.allow).filter(([, v]) => v).map(([k]) => WRITE[k]).join(', ')))))))]);
}

// ---------------------------------------------------------------- inbox
function inboxQuery() { return new URLSearchParams([...($('filters')?.querySelectorAll('input,select') || [])].filter((x) => x.value).map((x) => [x.name, x.value])); }
async function inbox() {
  if (!$('list')) {
    const re = () => refresh().catch((x) => toast(x.message));
    $('view').replaceChildren(el('div', { className: 'inbox', id: 'inbox' },
      el('section', { className: 'pane left' }, el('div', { className: 'filters', id: 'filters' }, el('input', { name: 'q', placeholder: 'Search name or AWB', 'aria-label': 'Search', oninput: re }), options('Any status', STATUS, '', re, 'status'), options('Any reason', REASON, '', re, 'reason'), options('Any language', LANG, '', re, 'language'), options('Any source', { live: 'Live feed', customer: 'Customer login', simulated: 'Sample customers' }, '', re, 'source')), el('div', { className: 'list', id: 'list' })),
      el('section', { className: 'pane convo', id: 'convo' }, empty('Pick a chat to read it or take over.')), el('aside', { className: 'pane detail', id: 'detail' })));
  }
  const rows = await api(`/conversations?${inboxQuery()}`);
  if (!$('list')) return;
  $('inbox').classList.toggle('picked', Boolean(current));
  const key = JSON.stringify([rows, current]);
  if (key !== shownList) {
    shownList = key; const top = $('list').scrollTop;
    $('list').replaceChildren(...(rows.length ? rows.map(rowView) : [empty('No chats match.')]));
    $('list').scrollTop = top;
  }
  if (current) await openConvo(current);
}
function pick(id) { current = id; shownConvo = ''; history.replaceState(null, '', `#/inbox${id ? `/${id}` : ''}`); $('inbox').classList.remove('info'); refresh().catch((x) => toast(x.message)); }
function rowView(c) {
  return el('button', { className: 'row', type: 'button', 'aria-current': String(c.id === current), onclick: () => pick(c.id) }, el('span', { className: 'top' }, el('b', {}, c.customer || 'Customer'), statusBadge(c)),
    el('small', {}, [c.brand, REASON[c.reason_code] || c.reason_code, c.outcome && OUTCOME[c.outcome], c.source === 'simulated' && 'sample customer'].filter(Boolean).join(', ')),
    el('small', {}, c.status === 'needs_human' && WHY[c.handoff] ? `Why: ${WHY[c.handoff]}` : c.last_text || ''));
}
async function openConvo(id) {
  const c = await api(`/conversations/${id}`);
  const key = JSON.stringify(c);
  if (key === shownConvo || id !== current || !$('convo')) return;
  const field = document.querySelector('.desk input[name=text]'); const typed = field?.value || ''; const focused = field && document.activeElement === field;
  shownConvo = key;
  const n = c.ndr; const closed = c.status === 'opted_out';
  const post = (path, body = {}) => api(`/conversations/${id}/${path}`, body);
  const thread = el('div', { className: 'thread' }, c.messages.map((m) => el('div', { className: `msg ${m.sender === 'customer' ? '' : 'right'} ${m.sender}` }, m.text, el('time', {}, `${{ agent: 'Agent', human: 'Desk', customer: 'Customer' }[m.sender]}, ${clock(m.at)}`))));
  const parts = [el('div', { className: 'chead' }, el('button', { className: 'round back', type: 'button', 'aria-label': 'Back to list', onclick: () => pick(null) }, '←'), el('div', { className: 'grow' }, el('b', {}, n.customer?.name || 'Customer'), el('div', { className: 'soft small' }, `${LANG[c.language]}, ${c.awb}`)), statusBadge(c),
    el('button', { className: 'btn sm infobtn', type: 'button', onclick: () => $('inbox').classList.toggle('info') }, 'Details'),
    closed ? null : c.human ? el('button', { className: 'btn sm', type: 'button', onclick: act(() => post('release')) }, 'Return to agent') : el('button', { className: 'btn sm fill', type: 'button', onclick: act(() => post('takeover')) }, 'Take over')), thread];
  if (closed) parts.push(el('p', { className: 'notice' }, 'This customer opted out. Nobody can message them.'));
  else if (c.human) {
    const done = c.state.done || {};
    parts.push(el('div', { className: 'desk' },
      el('form', { onsubmit: act(async (e) => { const i = e.target.elements.text; if (!i.value.trim()) return; await post('messages', { text: i.value }); i.value = ''; }) }, el('input', { name: 'text', placeholder: 'Write to the customer', value: typed, autocomplete: 'off', 'aria-label': 'Message' }), el('button', { className: 'btn fill' }, 'Send')),
      done.reattempt || done.rto ? null : el('form', { className: 'book', onsubmit: act((e) => post('outcome', { action: 'reattempt', date: e.target.elements.date.value, slot: e.target.elements.slot.value })) },
        el('select', { name: 'date', 'aria-label': 'Date' }, me.dates.map((d) => el('option', { value: d }, new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })))),
        el('select', { name: 'slot', 'aria-label': 'Slot' }, ['morning', 'afternoon', 'evening'].map((s) => el('option', { value: s }, s))),
        el('button', { className: 'btn sm' }, 'Book re-attempt'), el('button', { className: 'btn sm bad', type: 'button', onclick: act(async () => { if (confirm('Mark this parcel for return to the seller?')) await post('outcome', { action: 'rto' }); }) }, 'Mark return'))));
  }
  $('convo').replaceChildren(...parts);
  thread.scrollTop = thread.scrollHeight;
  if (focused) document.querySelector('.desk input[name=text]')?.focus();
  const a = n.address || {};
  const facts = [['Reason', REASON[c.reason_code] || c.reason_code], ['Courier note', n.courier_remark], ['Outcome', OUTCOME[c.outcome] || 'None yet'], ['Item', (n.items || []).map((i) => `${i.name} x${i.qty}`).join(', ')], ['Cash due', `₹${n.cod_amount}`], ['Attempts', n.attempt_no], ['Phone', n.customer?.phone], ['Address at failure', [a.line1, a.city, a.pincode].filter(Boolean).join(', ')]];
  const live = el('div', { className: 'soft small' });
  $('detail').replaceChildren(
    el('div', {}, el('div', { className: 'chead infobtn' }, el('button', { className: 'btn sm', type: 'button', onclick: () => $('inbox').classList.remove('info') }, 'Close')), el('h3', {}, `${n.brand} parcel`), el('dl', { className: 'facts' }, facts.filter(([, v]) => v).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, String(v))]))),
    el('div', {}, el('button', { className: 'btn sm', type: 'button', onclick: async () => { live.textContent = 'Checking…'; try { const s = await api(`/shipments/${c.awb}/tms`); live.textContent = [`TMS status: ${s.status}`, s.next_attempt && `next attempt ${s.next_attempt.date} ${s.next_attempt.slot}`, `payment ${s.payment_mode}`, `address ${[s.address?.line1, s.address?.landmark, s.address?.pincode].filter(Boolean).join(', ')}`, s.opted_out && 'opted out'].filter(Boolean).join('; '); } catch (x) { live.textContent = x.message; } } }, 'Compare with TMS'), live),
    el('div', {}, el('h3', {}, 'Timeline'), el('ul', { className: 'timeline' }, c.events.map(eventView))));
}
function eventView(e) {
  const d = e.detail; let title = EVENT[e.type]; let cls = ''; const w = e.type.match(/^tms_(\w+)_(ok|pending|rejected)$/);
  if (w) { title = `${WRITE[w[1]]} ${{ ok: 'saved in the TMS', pending: 'not confirmed by the TMS, will retry', rejected: 'rejected by the TMS' }[w[2]]}`; cls = { ok: 'ok', pending: 'warn', rejected: 'bad' }[w[2]]; }
  if (e.type === 'handed_to_desk') cls = 'warn'; if (e.type === 'opted_out') cls = 'bad';
  const more = [d.date && `${d.date} ${d.slot}`, d.pincode && `pincode ${d.pincode}`, d.why && (WHY[d.why] || d.why), d.by && `by ${d.by}`, d.attempts > 1 && `${d.attempts} tries`, d.error].filter(Boolean).join(', ');
  return el('li', { className: cls }, title || e.type, el('small', {}, [clock(e.at), more].filter(Boolean).join(', ')));
}
setInterval(() => { if (!$('shell').hidden && !document.hidden) refresh().catch(() => {}); }, 3500);
boot().catch(showLogin);
