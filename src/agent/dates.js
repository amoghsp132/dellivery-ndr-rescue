// All dates are IST calendar days, written YYYY-MM-DD.
const DAY = 86_400_000;
const IST = 5.5 * 3_600_000;
export const SLOTS = ['morning', 'afternoon', 'evening'];
// Same-day booking closes at these IST hours (assumption, to be confirmed with Dellivery).
const SAME_DAY_CUTOFF = { morning: 10, afternoon: 15, evening: 19 };

export const today = (now = Date.now()) => new Date(now + IST).toISOString().slice(0, 10);
export const hourIst = (now = Date.now()) => new Date(now + IST).getUTCHours();
export const addDays = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
export const weekday = (date) => new Date(date).getUTCDay();
export const diffDays = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** null when bookable, otherwise why not: 'past' | 'too_far' | 'sunday' | 'slot_over'. */
export function whyNotBookable(date, slot, now = Date.now()) {
  const d = diffDays(today(now), date);
  if (d < 0) return 'past';
  if (d > 3) return 'too_far';
  if (weekday(date) === 0) return 'sunday';
  if (d === 0 && slot && hourIst(now) >= SAME_DAY_CUTOFF[slot]) return 'slot_over';
  return null;
}

export function bookableDates(slot, now = Date.now()) {
  return [0, 1, 2, 3].map((n) => addDays(today(now), n)).filter((d) => !whyNotBookable(d, slot || 'evening', now));
}

/** The bookable day closest to the one asked for, preferring a later day. */
export function nearestBookable(date, slot, now = Date.now()) {
  const options = bookableDates(slot, now);
  return options.find((d) => d >= date) || options.at(-1);
}

const LOCALE = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' };
export function dateLabel(date, lang) {
  return new Intl.DateTimeFormat(LOCALE[lang] || 'en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(date));
}
