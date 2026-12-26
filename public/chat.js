const token = location.hash.slice(1);
const box = document.getElementById('thread');
const SLOT = { morning: 'morning', afternoon: 'afternoon', evening: 'evening' };
const WHAT = { rto: 'Going back to the seller', prepaid: 'Switched to online payment', address_update: 'Address updated' };
let shown = ''; let busy = false; let last = [];
function el(tag, cls, ...kids) { const n = document.createElement(tag); if (cls) n.className = cls; n.append(...kids.filter(Boolean)); return n; }
function draw(messages, waiting) {
  const key = JSON.stringify([messages, waiting]); if (key === shown) return; shown = key;
  box.replaceChildren(...messages.map((m) => {
    const time = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return el('div', `msg ${m.sender === 'customer' ? 'right' : m.sender}`, m.text, el('time', '', `${m.sender === 'human' ? 'Team member, ' : ''}${time}`));
  }));
  if (waiting) box.append(el('div', 'msg typing', 'typing…'));
  box.scrollTop = box.scrollHeight;
}
function parcel(p) {
  const s = p.slot;
  const now = p.status === 'opted_out' && !s ? 'Messages are off' : s ? `${new Date(s.date).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })}, ${SLOT[s.slot]}` : WHAT[p.outcome] || 'Waiting for your reply';
  const fact = (k, v) => v && [el('dt', '', k), el('dd', '', String(v))];
  const facts = el('dl', 'facts more'); facts.append(...[fact('Item', p.item), fact('Amount', p.amount && `₹${p.amount}`), fact('AWB', p.awb)].filter(Boolean).flat());
  document.getElementById('parcel').replaceChildren(el('div', '', el('div', 'soft small', `${p.brand} order`), el('h1', 'display', s ? 'Next delivery' : 'Your parcel')), el('span', `badge ${s ? 'ok' : p.outcome ? 'hot' : 'warn'}`, now), facts);
  document.querySelector('.parcel h1').style.fontSize = '24px'; document.querySelector('.parcel .badge').style.justifySelf = 'start';
  const off = p.status === 'opted_out';
  document.getElementById('form').hidden = off;
  document.getElementById('notice').hidden = !off;
  document.getElementById('notice').textContent = 'You asked us to stop. We will not message you again.';
}
function take(j) { last = j.messages; draw(last); parcel(j.parcel); }
async function load() {
  if (busy) return;
  try {
    const r = await fetch(`api/chat/${encodeURIComponent(token || 'none')}`); const j = await r.json();
    if (busy) return;
    if (!r.ok) { clearInterval(timer); location.replace('customer'); return; }
    take(j);
  } catch { /* offline: the next poll tries again */ }
}
document.getElementById('form').onsubmit = async (e) => {
  e.preventDefault();
  const input = document.getElementById('text'); const text = input.value.trim();
  if (!text || busy) return;
  busy = true; input.value = ''; draw([...last, { sender: 'customer', text, at: Date.now() }], true);
  try {
    const r = await fetch(`api/chat/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error); take(j);
  } catch (x) { input.value = text; draw([...last, { sender: 'agent', text: `Not sent: ${x.message}`, at: Date.now() }]); } finally { busy = false; input.focus(); }
};
const timer = setInterval(load, 3000); load();
