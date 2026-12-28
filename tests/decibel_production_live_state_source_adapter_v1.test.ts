import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  bindDecibelExchangeCandleReadersV1,
  wrapDecibelProductionLiveStateSourceV1,
} from '../src/execution/decibel_production_live_state_source_adapter_v1.js';
import type { DecibelProductionLiveStateSourceV1 } from '../src/execution/decibel_production_live_types_v1.js';

const base = (): DecibelProductionLiveStateSourceV1 => ({
  readAuthenticatedSnapshot: vi.fn(),
  reconcileIntent: vi.fn(),
});

describe('production live state source adapter v1', () => {
  it.each(['readExchangeCandles1m', 'readExchangeCandles5m'] as const)(
    'forwards %s, which the candle rules and the trend filter depend on',
    async (reader) => {
      const candles = [{ start: 60_000, open: 1, high: 2, low: 0.5, close: 1.5 }];
      const read = vi.fn().mockResolvedValue(candles);
      const wrapped = wrapDecibelProductionLiveStateSourceV1(
        { ...base(), ...bindDecibelExchangeCandleReadersV1({ [reader]: read }) },
        () => undefined,
      );
      await expect(wrapped[reader]!(0, 120_000)).resolves.toBe(candles);
      expect(read).toHaveBeenCalledWith(0, 120_000);
    },
  );

  it('keeps the production runner on the shared candle binding', () => {
    // The runner rebuilds the source field by field; a hand-written list dropped the 5-minute
    // reader and silently switched the trend filter off.
    const runner = readFileSync('src/run_decibel_production_web_v1.ts', 'utf8');
    expect(runner).toContain('...bindDecibelExchangeCandleReadersV1(Source)');
    expect(runner).not.toMatch(/readExchangeCandles[15]m:/);
  });

  it('leaves the reader absent when the source has none', () => {
    const wrapped = wrapDecibelProductionLiveStateSourceV1(base(), () => undefined);
    expect(Reflect.get(wrapped, 'readExchangeCandles1m')).toBeUndefined();
  });
});
