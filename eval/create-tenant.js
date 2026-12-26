// Creates a TMS sandbox key: npm run tenant
const base = process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
export async function createTenant() {
  let why = '';
  for (let i = 1; i <= 12; i++) {
    const res = await fetch(`${base}/v1/sandbox/tenants`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'ndr-rescue' }) }).catch((e) => ({ status: e.message }));
    if (res.ok) {
      const j = await res.json();
      const key = j.api_key || j.key || j.token || j.data?.api_key || j.tenant?.api_key;
      if (!key) throw new Error(`Key created, but in an unknown field. Fields: ${Object.keys(j)}`);
      return key;
    }
    why = res.status;
    await new Promise((r) => { setTimeout(r, Math.min(8000, 500 * 2 ** i)); });
  }
  throw new Error(`The sandbox did not create a key after 12 tries (last answer: ${why}). Try again later.`);
}
if (process.argv[1]?.endsWith('create-tenant.js')) createTenant().then((k) => console.log(`TMS_API_KEY=${k}`)).catch((e) => { console.error(e.message); process.exitCode = 1; });
