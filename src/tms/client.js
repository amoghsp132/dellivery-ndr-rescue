import { log } from '../pii.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Sliding-window limiter: at most `limit` request starts in any 60 s, per API key. */
export class RateLimiter {
  constructor(limit, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.starts = [];
    this.blockedUntil = 0;
    this.urgent = [];
    this.normal = [];
    this.running = false;
  }
  /** Customer-facing calls pass urgent=true and overtake background polling. */
  acquire(urgent = true) {
    return new Promise((resolve) => {
      (urgent ? this.urgent : this.normal).push(resolve);
      this.#drain();
    });
  }
  pause(ms) {
    this.blockedUntil = Math.max(this.blockedUntil, Date.now() + ms);
  }
  async #drain() {
    if (this.running) return;
    this.running = true;
    while (this.urgent.length || this.normal.length) {
      const now = Date.now();
      this.starts = this.starts.filter((t) => t > now - this.windowMs);
      // Background work leaves a quarter of the window free for live chats.
      const cap = this.urgent.length ? this.limit : Math.floor(this.limit * 0.75);
      const wait = Math.max(this.blockedUntil - now,
        this.starts.length >= cap ? this.starts[this.starts.length - cap] + this.windowMs - now : 0);
      if (wait > 0) { await sleep(Math.min(wait, 250)); continue; }
      this.starts.push(now);
      (this.urgent.shift() || this.normal.shift())();
    }
    this.running = false;
  }
}

export class TmsError extends Error {
  /** `uncertain` = the write may or may not have been applied. */
  constructor(message, { status = 0, code = '', uncertain = false } = {}) {
    super(message);
    Object.assign(this, { status, code, uncertain });
  }
}

const limiters = new Map(); // api key -> limiter, shared by every client of that key

export class TmsClient {
  constructor({ baseUrl, apiKey, ratePerMin = 28, maxAttempts = 8, timeoutMs = 8000, baseDelayMs = 250 }) {
    Object.assign(this, { baseUrl, apiKey, maxAttempts, timeoutMs, baseDelayMs });
    const id = `${baseUrl}|${apiKey}`;
    if (!limiters.has(id)) limiters.set(id, new RateLimiter(ratePerMin));
    this.limiter = limiters.get(id);
    this.pincodes = new Map();
  }

  /**
   * One logical request. Retries network errors, timeouts, 429 and 5xx with
   * exponential backoff and jitter. Every retry of a write carries the SAME
   * Idempotency-Key, so a write whose response was lost is not applied twice.
   */
  async request(method, path, { body, idemKey, urgent = true, onAttempt } = {}) {
    if (method !== 'GET' && !idemKey) throw new Error('TMS writes need an idempotency key');
    let last;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      await this.limiter.acquire(urgent);
      onAttempt?.(attempt);
      try {
        const res = await fetch(this.baseUrl + path, {
          method,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(idemKey ? { 'Idempotency-Key': idemKey } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text(); // may throw if the connection drops mid-body
        let json = {};
        try { json = text ? JSON.parse(text) : {}; } catch { if (res.ok) throw new Error('truncated response'); }
        if (res.ok) return { status: res.status, json, attempt };
        const code = json.error?.code || json.code || '';
        last = new TmsError(json.error?.message || `HTTP ${res.status}`,
          { status: res.status, code, uncertain: res.status >= 500 });
        if (res.status === 429) {
          const secs = Number(res.headers.get('retry-after'));
          this.limiter.pause((Number.isFinite(secs) && secs > 0 ? secs : 2) * 1000);
          attempt--; // being throttled is not a failure of this request
          this.throttled = (this.throttled || 0) + 1;
          if (this.throttled > 50) { this.throttled = 0; throw last; }
          continue;
        }
        if (res.status < 500) throw last; // a real rejection: do not retry
      } catch (err) {
        if (err === last) throw err;
        last = new TmsError(err.name === 'TimeoutError' ? 'timeout' : `network: ${err.message}`, { uncertain: true });
      }
      log('tms.retry', { method, path: path.replace(/DLV\w+/i, '<AWB>'), attempt, why: last.message });
      if (attempt < this.maxAttempts) {
        const cap = Math.min(4000, this.baseDelayMs * 2 ** (attempt - 1));
        await sleep(cap / 2 + Math.random() * (cap / 2));
      }
    }
    throw last;
  }

  /** Walk every page of the NDR feed. */
  async *ndrPages(status = 'open') {
    let page = 1;
    const seen = new Set();
    while (page && !seen.has(page)) {
      seen.add(page);
      const { json } = await this.request('GET', `/v1/ndr?status=${status}&page=${page}&per_page=50`, { urgent: false });
      yield firstArray(json);
      page = json.next_page ?? json.pagination?.next_page ?? json.meta?.next_page ?? null;
    }
  }

  async getNdr(awb) {
    const { json } = await this.request('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    return firstArray(json).find((n) => n.awb === awb) || (json.awb === awb ? json : null);
  }

  /** Current truth for one parcel: status, next_attempt, payment_mode, opted_out, timeline. */
  async getShipment(awb) {
    const { json } = await this.request('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
    return json.shipment || json.data || json;
  }

  /** -> { serviceable, city }. Results are cached; an API failure is thrown, never guessed. */
  async checkPincode(pin) {
    if (!/^[1-9]\d{5}$/.test(pin)) return { serviceable: false, city: null };
    if (this.pincodes.has(pin)) return this.pincodes.get(pin);
    let result;
    try {
      const { json } = await this.request('GET', `/v1/pincodes/${pin}`);
      const d = json.pincode && typeof json.pincode === 'object' ? json.pincode : json.data || json;
      const flag = d.serviceable ?? d.is_serviceable ?? d.serviced ?? d.available;
      result = { serviceable: flag === undefined ? true : flag === true || flag === 'true', city: d.city || null };
    } catch (err) {
      if (![400, 404, 422].includes(err.status)) throw err;
      result = { serviceable: false, city: null };
    }
    this.pincodes.set(pin, result);
    return result;
  }
}

/** The docs do not name the list field, so accept a bare array or the first array property. */
function firstArray(json) {
  if (Array.isArray(json)) return json;
  return Object.values(json || {}).find(Array.isArray) || [];
}
