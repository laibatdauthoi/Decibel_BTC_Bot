import { clampNumberV1 as clamp } from '../shared/decibel_math_v1.js';

export type decibel_inventory_state_v1 =
  'FLAT' | 'LONG_RECYCLE' | 'SHORT_RECYCLE' | 'HARD_LONG' | 'HARD_SHORT';

/**
 * Passive price of each side and the inventory pressure of a cycle whose market data, metadata
 * and position cap the caller has already validated. A side that would grow a position already
 * at the cap has no price.
 */
export function calculateDecibelInventoryQuotesV1(
  input: Readonly<{
    bestBid: number;
    bestAsk: number;
    midpoint: number;
    tickSize: number;
    halfSpreadBps: number;
    inventoryBase: number;
    maximumAbsPositionBase: number;
    maximumPriceSkewBps: number;
  }>,
): Readonly<{
  state: decibel_inventory_state_v1;
  bidPrice: number | null;
  askPrice: number | null;
  /** Position as a signed fraction of the cap, limited to [-1, 1]. */
  pressure: number;
  priceSkewBps: number;
}> {
  const halfSpreadTicks = Math.max(
    0,
    Math.ceil((input.halfSpreadBps * input.midpoint) / 10_000 / input.tickSize),
  );
  if (
    !Number.isSafeInteger(halfSpreadTicks) ||
    !(input.maximumAbsPositionBase > 0) ||
    !Number.isFinite(input.maximumPriceSkewBps) ||
    input.maximumPriceSkewBps < 0
  )
    throw new Error('DECIBEL_INVENTORY_QUOTES_INVALID_INPUT');
  const { inventoryBase } = input;
  const atCap = Math.abs(inventoryBase) >= input.maximumAbsPositionBase;
  const pressure = clamp(inventoryBase / input.maximumAbsPositionBase, -1, 1);
  return Object.freeze({
    state:
      inventoryBase === 0
        ? 'FLAT'
        : inventoryBase > 0
          ? atCap
            ? 'HARD_LONG'
            : 'LONG_RECYCLE'
          : atCap
            ? 'HARD_SHORT'
            : 'SHORT_RECYCLE',
    bidPrice: atCap && inventoryBase > 0 ? null : input.bestBid - halfSpreadTicks * input.tickSize,
    askPrice: atCap && inventoryBase < 0 ? null : input.bestAsk + halfSpreadTicks * input.tickSize,
    pressure,
    priceSkewBps: pressure * input.maximumPriceSkewBps,
  });
}
