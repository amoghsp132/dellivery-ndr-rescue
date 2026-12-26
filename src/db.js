import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS shipments (
  tenant TEXT, awb TEXT, ndr_id TEXT, brand TEXT, reason_code TEXT, attempted_at TEXT,
  ndr TEXT NOT NULL, first_seen INTEGER, PRIMARY KEY (tenant, awb));
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, tenant TEXT, awb TEXT, ndr_id TEXT, brand TEXT, reason_code TEXT,
  source TEXT, chat_token TEXT UNIQUE, status TEXT, outcome TEXT, language TEXT, human INTEGER DEFAULT 0,
  state TEXT NOT NULL, reminders INTEGER DEFAULT 0, templates_sent INTEGER DEFAULT 0,
  llm_calls INTEGER DEFAULT 0, llm_cost_inr REAL DEFAULT 0,
  created_at INTEGER, last_in_at INTEGER, last_out_at INTEGER, resolved_at INTEGER);
CREATE INDEX IF NOT EXISTS conv_awb ON conversations(tenant, awb);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, conversation_id TEXT, sender TEXT, text TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS msg_conv ON messages(conversation_id);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, tenant TEXT, awb TEXT, conversation_id TEXT, type TEXT, detail TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS ev_awb ON events(tenant, awb);
-- One row per intended TMS write, saved BEFORE the first request goes out.
-- (tenant, ndr_id, action) is unique, so an NDR can never hold two re-attempts.
CREATE TABLE IF NOT EXISTS writes (
  idem_key TEXT PRIMARY KEY, tenant TEXT, awb TEXT, ndr_id TEXT, action TEXT, payload TEXT,
  status TEXT, attempts INTEGER DEFAULT 0, error TEXT, created_at INTEGER, done_at INTEGER,
  UNIQUE (tenant, ndr_id, action));
CREATE TABLE IF NOT EXISTS opt_outs (tenant TEXT, subject TEXT, at INTEGER, PRIMARY KEY (tenant, subject));
`;

export function openDb(path) {
  const raw = new DatabaseSync(path);
  raw.exec(SCHEMA);
  const cache = new Map();
  const stmt = (sql) => {
    if (!cache.has(sql)) cache.set(sql, raw.prepare(sql));
    return cache.get(sql);
  };
  const db = {
    raw,
    all: (sql, ...p) => stmt(sql).all(...p),
    get: (sql, ...p) => stmt(sql).get(...p),
    run: (sql, ...p) => stmt(sql).run(...p),

    saveShipment(tenant, n) {
      return db.run(
        `INSERT INTO shipments VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(tenant, awb) DO UPDATE SET ndr_id=excluded.ndr_id, reason_code=excluded.reason_code,
           attempted_at=excluded.attempted_at, ndr=excluded.ndr`,
        tenant, n.awb, n.ndr_id, n.brand, n.reason_code, n.attempted_at ?? null, JSON.stringify(n), Date.now());
    },
    getNdr(tenant, awb) {
      const row = db.get('SELECT ndr FROM shipments WHERE tenant=? AND awb=?', tenant, awb);
      return row ? JSON.parse(row.ndr) : null;
    },
    getConversation(id) {
      const c = db.get('SELECT * FROM conversations WHERE id=?', id);
      return c ? { ...c, state: JSON.parse(c.state) } : null;
    },
    /** Update named columns; `state` is serialised here. */
    patch(id, fields) {
      const keys = Object.keys(fields);
      db.run(`UPDATE conversations SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`,
        ...keys.map((k) => (k === 'state' ? JSON.stringify(fields[k]) : fields[k])), id);
    },
    addMessage(id, sender, text) {
      const at = Date.now();
      db.run('INSERT INTO messages(conversation_id, sender, text, at) VALUES (?,?,?,?)', id, sender, text, at);
      db.patch(id, sender === 'customer' ? { last_in_at: at } : { last_out_at: at });
    },
    /** Timeline entry. Keep detail free of addresses and phone numbers. */
    event(conv, type, detail = {}) {
      db.run('INSERT INTO events(tenant, awb, conversation_id, type, detail, at) VALUES (?,?,?,?,?,?)',
        conv.tenant, conv.awb, conv.id ?? null, type, JSON.stringify(detail), Date.now());
    },
  };
  return db;
}
