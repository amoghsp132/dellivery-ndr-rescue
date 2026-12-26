import { config } from './config.js';

const RESCUED = ['reattempt', 'address_update', 'prepaid'];

/** "Rescued" = a saving outcome was accepted by the TMS. Real rescue needs the courier's delivery scan. */
export function metrics(db, tenant, source) {
  const filter = source ? 'AND source=?' : "AND source<>'eval'";
  const rows = db.all(`SELECT status, outcome, templates_sent, llm_calls, llm_cost_inr, created_at, resolved_at FROM conversations WHERE tenant=? ${filter}`, ...[tenant, source].filter(Boolean));
  const contacted = rows.filter((r) => r.templates_sent > 0);
  const resolved = contacted.filter((r) => r.outcome);
  const rescued = contacted.filter((r) => RESCUED.includes(r.outcome));
  const times = resolved.map((r) => r.resolved_at - r.created_at).sort((a, b) => a - b);
  const llm = contacted.reduce((s, r) => s + r.llm_cost_inr, 0);
  const wa = contacted.reduce((s, r) => s + r.templates_sent, 0) * config.waInrPerTemplate;
  const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
  return {
    queued: db.get('SELECT COUNT(*) n FROM shipments s WHERE tenant=? AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant=s.tenant AND c.ndr_id=s.ndr_id)', tenant).n,
    contacted: contacted.length, resolved: resolved.length, rescued: rescued.length,
    rescued_pct: pct(rescued.length, contacted.length), resolved_pct: pct(resolved.length, contacted.length),
    needs_human: rows.filter((r) => r.status === 'needs_human').length,
    rto: rows.filter((r) => r.outcome === 'rto').length, opted_out: rows.filter((r) => r.status === 'opted_out').length,
    median_resolve_ms: times.length ? times[Math.floor(times.length / 2)] : null,
    cost_inr: { llm: round(llm), messages: round(wa), per_rescue: rescued.length ? round((llm + wa) / rescued.length) : null },
  };
}
const round = (n) => Math.round(n * 1000) / 1000;
