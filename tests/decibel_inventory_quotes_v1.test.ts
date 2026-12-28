import { describe, expect, it } from 'vitest';

import { calculateDecibelInventoryQuotesV1 } from '../src/strategy/decibel_inventory_quotes_v1.js';

const input = {
  bestBid: 99,
  bestAsk: 101,
  midpoint: 100,
  tickSize: 0.5,
  halfSpreadBps: 60,
  inventoryBase: 0,
  maximumAbsPositionBase: 2,
  maximumPriceSkewBps: 4,
};

describe('calculateDecibelInventoryQuotesV1', () => {
  it('rounds the half spread up to whole ticks on both sides while flat', () => {
    expect(calculateDecibelInventoryQuotesV1(input)).toEqual({
      state: 'FLAT',
      bidPrice: 98,
      askPrice: 102,
      pressure: 0,
      priceSkewBps: 0,
    });
  });

  it.each([
    [1, 'LONG_RECYCLE', 98, 102, 0.5],
    [-1, 'SHORT_RECYCLE', 98, 102, -0.5],
    [2, 'HARD_LONG', null, 102, 1],
    [-3, 'HARD_SHORT', 98, null, -1],
  ] as const)(
    'inventory %s is %s and never prices growth past the cap',
    (inventoryBase, state, bidPrice, askPrice, pressure) => {
      expect(calculateDecibelInventoryQuotesV1({ ...input, inventoryBase })).toEqual({
        state,
        bidPrice,
        askPrice,
        pressure,
        priceSkewBps: pressure * 4,
      });
    },
  );

  it.each([
    { maximumAbsPositionBase: 0 },
    { maximumAbsPositionBase: Number.NaN },
    { halfSpreadBps: Number.NaN },
    { maximumPriceSkewBps: -1 },
  ])('rejects %o', (invalid) => {
    expect(() => calculateDecibelInventoryQuotesV1({ ...input, ...invalid })).toThrow(
      'DECIBEL_INVENTORY_QUOTES_INVALID_INPUT',
    );
  });
});
