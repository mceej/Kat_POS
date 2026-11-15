import { describe, expect, it } from 'vitest';
import { cartTotals, discountLimit, quickCashAmounts } from './money';

describe('cartTotals', () => {
  it('adds lines in cents without floating-point drift', () => {
    const t = cartTotals(
      [
        { productId: 'a', price: 0.1, quantity: 3 },
        { productId: 'b', price: 33.33, quantity: 3 },
      ],
      'none',
      0,
    );
    expect(t).toEqual({ subtotal: 10029, discount: 0, total: 10029 });
  });

  it('rounds a percentage discount like the database (half away from zero)', () => {
    // 45.00 x 10% = 4.50; 33.33 x 12.5% = 4.16625 -> 4.17
    expect(cartTotals([{ productId: 'a', price: 45, quantity: 1 }], 'percent', 10).discount).toBe(450);
    expect(cartTotals([{ productId: 'a', price: 33.33, quantity: 1 }], 'percent', 12.5).discount).toBe(417);
  });

  it('never discounts more than the subtotal', () => {
    const t = cartTotals([{ productId: 'a', price: 5, quantity: 1 }], 'amount', 9);
    expect(t).toEqual({ subtotal: 500, discount: 500, total: 0 });
  });

  it('matches the database example used in the tests', () => {
    const t = cartTotals(
      [
        { productId: 'a', price: 45, quantity: 1 },
        { productId: 'c', price: 33.33, quantity: 3 },
      ],
      'amount',
      10,
    );
    expect(t).toEqual({ subtotal: 14499, discount: 1000, total: 13499 });
  });
});

describe('discountLimit', () => {
  it('works out the cashier limit in cents', () => {
    expect(discountLimit(4500, 10)).toBe(450);
  });
});

describe('quickCashAmounts', () => {
  it('offers the exact amount and round amounts above it', () => {
    expect(quickCashAmounts(18300)).toEqual([18300, 20000, 50000, 100000]);
    expect(quickCashAmounts(10000)).toEqual([10000, 50000, 100000]);
  });
});
