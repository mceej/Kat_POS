// Cart arithmetic in whole cents, matching the database's rounding exactly.
// The database recalculates everything at checkout; this is for display.
import type { DiscountType } from './types';

export const toCents = (amount: number | string): number => Math.round(Number(amount) * 100);
export const fromCents = (cents: number): number => cents / 100;

export interface CartLine {
  productId: string;
  price: number; // in currency units, as stored
  quantity: number;
}

export interface CartTotals {
  subtotal: number; // cents
  discount: number; // cents
  total: number; // cents
}

export function cartTotals(lines: CartLine[], type: DiscountType, value: number): CartTotals {
  const subtotal = lines.reduce((s, l) => s + toCents(l.price) * l.quantity, 0);
  let discount = 0;
  if (type === 'percent' && value > 0) {
    const basisPoints = Math.round(Math.min(Math.max(value, 0), 100) * 100); // 12.5% -> 1250
    discount = Math.round((subtotal * basisPoints) / 10000);
  } else if (type === 'amount' && value > 0) {
    discount = Math.min(toCents(value), subtotal);
  }
  return { subtotal, discount, total: subtotal - discount };
}

/** The largest discount a cashier may give on this subtotal, in cents. */
export function discountLimit(subtotalCents: number, limitPercent: number): number {
  return Math.round((subtotalCents * Math.round(limitPercent * 100)) / 10000);
}

/** Quick cash buttons: the exact amount, then the next round amounts above it. */
export function quickCashAmounts(totalCents: number): number[] {
  const out = new Set<number>([totalCents]);
  for (const step of [2000, 5000, 10000, 50000, 100000]) {
    const next = Math.ceil(totalCents / step) * step;
    if (next > totalCents) out.add(next);
    if (out.size >= 4) break;
  }
  return [...out].sort((a, b) => a - b);
}
