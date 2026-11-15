let currencySymbol = '₱';
let timeZone = 'UTC';

export function configureFormat(opts: { currency?: string; timezone?: string }) {
  if (opts.currency !== undefined) currencySymbol = opts.currency;
  if (opts.timezone) timeZone = opts.timezone;
}

const number2 = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 1234.5 -> "₱1,234.50" */
export function money(amount: number | string | null | undefined): string {
  const n = Number(amount ?? 0);
  const s = number2.format(Math.abs(n));
  return `${n < 0 ? '−' : ''}${currencySymbol}${s}`;
}

/** Amount without the currency symbol, for tables and exports. */
export function amount(n: number | string | null | undefined): string {
  return number2.format(Number(n ?? 0));
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso));
}

export function timeOnly(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone }).format(new Date(iso));
}

/** "2026-11-15" -> "15 Nov 2026" (dates are already store dates; no time-zone shift). */
export function dateOnly(d: string | null | undefined): string {
  if (!d) return '';
  const [y, m, day] = d.slice(0, 10).split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, day)));
}

/** Today's date in the store's time zone, as yyyy-mm-dd. */
export function storeToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export function startOfWeek(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  const dow = (t.getUTCDay() + 6) % 7; // Monday = 0, matching the database
  return addDays(isoDate, -dow);
}

export function startOfMonth(isoDate: string): string {
  return `${isoDate.slice(0, 7)}-01`;
}

export function endOfMonth(isoDate: string): string {
  const [y, m] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function receiptNo(n: number | string): string {
  return String(n).padStart(6, '0');
}
