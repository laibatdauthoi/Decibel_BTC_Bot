import { describe, expect, it } from 'vitest';
import {
  getDecibelEntryTrendBlockersV1,
  getDecibelEntryTrendSideBlockersV1,
  getDecibelReboundMoveBpsV1,
  getDecibelTrendMoveBpsV1,
} from '../src/strategy/decibel_entry_trend_v1.js';
import { DECIBEL_STRATEGY_POLICY_V1 } from '../src/strategy/decibel_strategy_policy_v1.js';
import {
  classifyDecibelRuntimeConditionV1,
  describeDecibelRuntimeConditionV1,
  isDecibelEntryOnlyReasonV1,
} from '../src/runtime/decibel_runtime_condition_v1.js';

const FIVE_MINUTES = 5 * 60_000;
const now = 1_800_000_000_000;
// 4 h of 5-minute candles, the oldest opening at 100,000.
const candles = Array.from({ length: 48 }, (_, i) => ({
  start: now - (48 - i) * FIVE_MINUTES,
  open: 100_000 - i * 10,
  high: 100_000 - i * 10 + 5,
  low: 100_000 - i * 10 - 5,
  close: 100_000 - (i + 1) * 10,
}));

describe('Entry trend filter', () => {
  it('uses a 4 hour lookback and a 150 bps move', () => {
    expect(DECIBEL_STRATEGY_POLICY_V1.entry.trendFilter).toEqual({
      lookbackMs: 4 * 60 * 60_000,
      maxMoveBps: 150,
    });
  });

  it('measures the move from the oldest candle inside the lookback to the midpoint', () => {
    expect(getDecibelTrendMoveBpsV1(candles, 98_000, now)).toBeCloseTo(-200, 6);
    expect(getDecibelTrendMoveBpsV1(candles, 101_000, now)).toBeCloseTo(100, 6);
    // Without history reaching back 80 % of the lookback, there is no trend reading.
    expect(getDecibelTrendMoveBpsV1(candles.slice(-30), 98_000, now)).toBeNull();
    expect(getDecibelTrendMoveBpsV1([], 98_000, now)).toBeNull();
  });

  it('blocks only the side against a move above the threshold', () => {
    expect(getDecibelEntryTrendBlockersV1(-200)).toEqual({
      BUY: 'ENTRY_AGAINST_TREND',
      SELL: null,
    });
    expect(getDecibelEntryTrendBlockersV1(200)).toEqual({ BUY: null, SELL: 'ENTRY_AGAINST_TREND' });
    expect(getDecibelEntryTrendBlockersV1(-150)).toBeNull();
    expect(getDecibelEntryTrendBlockersV1(null)).toBeNull();
  });

  it('also blocks the side against a 50 bps move over the last hour', () => {
    expect(DECIBEL_STRATEGY_POLICY_V1.entry.shortTrendFilter).toEqual({
      lookbackMs: 60 * 60_000,
      maxMoveBps: 50,
    });
    // Flat for three hours, then the last hour's candles open at 100,000.
    const flat = candles.map((candle) => ({ ...candle, open: 100_000 }));
    expect(getDecibelEntryTrendSideBlockersV1(flat, 99_400, now)).toEqual({
      BUY: 'ENTRY_AGAINST_TREND',
      SELL: null,
    });
    expect(getDecibelEntryTrendSideBlockersV1(flat, 100_600, now)).toEqual({
      BUY: null,
      SELL: 'ENTRY_AGAINST_TREND',
    });
    expect(getDecibelEntryTrendSideBlockersV1(flat, 99_600, now)).toBeNull();
    // One hour of candles is enough for the short filter.
    expect(getDecibelEntryTrendSideBlockersV1(flat.slice(-12), 99_400, now)?.BUY).toBe(
      'ENTRY_AGAINST_TREND',
    );
    expect(getDecibelEntryTrendSideBlockersV1([], 99_400, now)).toBeNull();
    // Down 200 bps in 4 hours but up 60 bps in the last hour: neither side may enter.
    const bounce = candles.map((candle, i) => ({ ...candle, open: i < 36 ? 102_000 : 99_300 }));
    expect(getDecibelEntryTrendSideBlockersV1(bounce, 99_900, now)).toEqual({
      BUY: 'ENTRY_AGAINST_TREND',
      SELL: 'ENTRY_AGAINST_TREND',
    });
  });

  it('does not follow a move above 80 bps over the last hour', () => {
    expect(DECIBEL_STRATEGY_POLICY_V1.entry.chaseFilter).toEqual({
      lookbackMs: 60 * 60_000,
      maxMoveBps: 80,
    });
    const flat = candles.map((candle) => ({ ...candle, open: 100_000 }));
    // 79 bps: only the side against the move waits; 81 bps: the side along it waits too.
    expect(getDecibelEntryTrendSideBlockersV1(flat, 99_210, now)?.SELL).toBeNull();
    expect(getDecibelEntryTrendSideBlockersV1(flat, 99_190, now)).toEqual({
      BUY: 'ENTRY_AGAINST_TREND',
      SELL: 'ENTRY_CHASES_MOVE',
    });
    expect(getDecibelEntryTrendSideBlockersV1(flat, 100_790, now)?.BUY).toBeNull();
    expect(getDecibelEntryTrendSideBlockersV1(flat, 100_810, now)).toEqual({
      BUY: 'ENTRY_CHASES_MOVE',
      SELL: 'ENTRY_AGAINST_TREND',
    });
    // A wait like the other entry filters: exits continue.
    expect(classifyDecibelRuntimeConditionV1('ENTRY_CHASES_MOVE')).toBe('WAITING');
    expect(isDecibelEntryOnlyReasonV1('ENTRY_CHASES_MOVE')).toBe(true);
    expect(describeDecibelRuntimeConditionV1('ENTRY_CHASES_MOVE')).toMatch(
      /80 bps in the last 60 minutes/,
    );
  });

  it('waits on both sides when the last 15 minutes run against the 4 hour move', () => {
    expect(DECIBEL_STRATEGY_POLICY_V1.entry.reboundFilter).toEqual({
      lookbackMs: 15 * 60_000,
      minMoveBps: 10,
    });
    const both = { BUY: 'ENTRY_AGAINST_TREND', SELL: 'ENTRY_AGAINST_TREND' };
    const path = (start: number, end: number) =>
      candles.map((candle, i) => ({ ...candle, open: i < 24 ? start : end }));
    // Down 200 bps in 4 hours: only SELL is left, until the price is up 10 bps in 15 minutes.
    const drop = path(100_000, 98_000);
    expect(getDecibelEntryTrendSideBlockersV1(drop, 98_050, now)?.SELL).toBeNull();
    expect(getDecibelEntryTrendSideBlockersV1(drop, 98_150, now)).toEqual(both);
    // The mirror case after a rise, and no rule when both horizons agree or the trend is small.
    const rise = path(100_000, 102_000);
    expect(getDecibelEntryTrendSideBlockersV1(rise, 101_850, now)).toEqual(both);
    expect(getDecibelEntryTrendSideBlockersV1(rise, 102_150, now)?.BUY).toBeNull();
    expect(getDecibelEntryTrendSideBlockersV1(path(100_000, 99_000), 99_150, now)).toBeNull();
  });

  it('reads the 15 minute move at every point of a 5-minute candle', () => {
    for (let offset = 0; offset < FIVE_MINUTES; offset += 30_000) {
      // The newest candle is still open, as in the live feed.
      const live = [...candles, { ...candles[47]!, start: now, open: 99_520 }];
      expect(getDecibelReboundMoveBpsV1(live, 99_550, now + offset)).toBeCloseTo(0, 6);
    }
    expect(getDecibelReboundMoveBpsV1(candles.slice(-2), 99_550, now)).toBeNull();
    expect(getDecibelReboundMoveBpsV1([], 99_550, now)).toBeNull();
  });

  it('is a normal entry wait for the dashboard, not a fault', () => {
    expect(classifyDecibelRuntimeConditionV1('ENTRY_AGAINST_TREND')).toBe('WAITING');
    expect(isDecibelEntryOnlyReasonV1('ENTRY_AGAINST_TREND')).toBe(true);
    expect(describeDecibelRuntimeConditionV1('ENTRY_AGAINST_TREND')).toMatch(/150 bps in 4 hours/);
  });
});
