const REASON = { CUSTOMER_NOT_REACHABLE: 'Nobody at the door', ADDRESS_ISSUE: 'Address not found', COD_NOT_READY: 'Cash was not ready', CUSTOMER_REFUSED: 'Parcel refused', FUTURE_DELIVERY_REQUESTED: 'Asked to come later' };
const form = document.getElementById('form');
const err = document.getElementById('err');
form.onsubmit = async (e) => {
  e.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true; err.textContent = '';
  try {
    const r = await fetch('api/customer/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    location.href = `chat#${j.token}`;
  } catch (x) { err.textContent = x.message; button.disabled = false; }
};
let tries = 0;
async function demo() {
  const list = await fetch('api/customer/demo').then((r) => r.json()).catch(() => []);
  if (!Array.isArray(list)) return;
  if (!list.length) { if (tries++ < 20) setTimeout(demo, 3000); return; } // shipments still loading
  document.getElementById('demo').hidden = false;
  document.getElementById('picks').replaceChildren(...list.map((d) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'pick';
    const s = document.createElement('span'); const t = document.createElement('b'); t.textContent = REASON[d.reason_code];
    const m = document.createElement('small'); m.textContent = `${d.name}, ${d.brand}`; s.append(t, m);
    const a = document.createElement('small'); a.textContent = d.awb; b.append(s, a);
    b.onclick = () => { form.awb.value = d.awb; form.last4.value = d.last4; err.textContent = ''; form.querySelector('button').focus(); };
    return b;
  }));
}
demo();
