import { describe, expect, it } from 'vitest';
import {
  DECIBEL_BACKTEST_DEFAULT_CONFIG_V1,
  overrideDecibelBacktestPolicyV1,
  runDecibelStrategyBacktestV1,
  scaleDecibelBacktestBpsV1,
  type decibel_backtest_bbo_v1,
} from '../src/strategy/decibel_strategy_backtest_v1.js';
import { DECIBEL_STRATEGY_POLICY_V1 } from '../src/strategy/decibel_strategy_policy_v1.js';

const start = 1_800_000_000_000;
// Plain rules: no DCA or adverse steps unless a test turns them on.
const config = {
  ...DECIBEL_BACKTEST_DEFAULT_CONFIG_V1,
  dcaEnabled: false,
  adverseRuleEnabled: false,
};
const flatBook = (from: number, seconds: number, bid: number): decibel_backtest_bbo_v1[] =>
  Array.from({ length: seconds }, (_, i) => ({ at: from + i * 1000, bid, ask: bid + 0.1 }));

describe('decibel strategy backtest v1', () => {
  it('fills a resting entry on a trade-through and exits at the TP for a net profit', () => {
    const rows = [
      ...flatBook(start, 5, 100_000),
      { at: start + 5_000, bid: 99_999.9, ask: 100_000 }, // the BUY at 100,000 fills
      ...flatBook(start + 6_000, 3, 100_000),
      { at: start + 9_000, bid: 100_050, ask: 100_050.1 }, // trades through the TP
    ];
    const result = runDecibelStrategyBacktestV1(rows, config);
    expect(result.trips).toHaveLength(1);
    const [trip] = result.trips;
    expect(trip).toMatchObject({ side: 'LONG', exit: 'TP', additions: 0 });
    expect(trip!.netPnlUsd).toBeGreaterThan(0);
    // Net target 1.5 bps without a range, after two 1.5 bps maker fees.
    expect(trip!.netBps).toBeCloseTo(1.5, 0);
    expect(result.takerVolumeUsd).toBe(0);
  });

  it('unwinds at the touch with the taker fee when the session Max Loss is reached', () => {
    const rows = [
      ...flatBook(start, 3, 100_000),
      { at: start + 3_000, bid: 99_999.9, ask: 100_000 },
      { at: start + 4_000, bid: 98_000, ask: 98_000.1 },
    ];
    // Max Loss 0.5 leaves 0.5 x 0.95 / 1.53% = $31 of risk capacity for the $30 entry.
    const result = runDecibelStrategyBacktestV1(rows, { ...config, maxLossUsd: 0.5 });
    expect(result.trips.map((trip) => trip.exit)).toEqual(['MAX_LOSS']);
    expect(result.sessionsMaxLoss).toBe(1);
    expect(result.takerVolumeUsd).toBeGreaterThan(0);
    expect(result.netPnlUsd).toBeLessThan(-0.5);
    // Below the entry size, the risk capacity blocks entries altogether.
    expect(runDecibelStrategyBacktestV1(rows, { ...config, maxLossUsd: 0.1 }).trips).toHaveLength(
      0,
    );
  });

  it('treats a long data gap as a restart and unwinds the open position', () => {
    const rows = [
      ...flatBook(start, 3, 100_000),
      { at: start + 3_000, bid: 99_999.9, ask: 100_000 },
      { at: start + 3_000 + 10 * 60_000, bid: 100_010, ask: 100_010.1 },
    ];
    const result = runDecibelStrategyBacktestV1(rows, config);
    expect(result.trips.map((trip) => trip.exit)).toEqual(['DATA_GAP']);
    expect(result.sessionsDataGap).toBe(1);
  });

  it('adds once at the DCA trigger after the move settles and averages the entry', () => {
    // Long at 100,000, then 50 bps lower for 15 minutes with flat 5-minute candles.
    const rows = [
      ...flatBook(start, 3, 100_000),
      { at: start + 3_000, bid: 99_999.9, ask: 100_000 },
      ...flatBook(start + 4_000, 15 * 60, 99_500),
      { at: start + 4_000 + 15 * 60_000, bid: 99_499.9, ask: 99_500 },
    ];
    const result = runDecibelStrategyBacktestV1(rows, {
      ...config,
      dcaEnabled: true,
      maxLossUsd: 5,
      // DCA is off in production; enable two additions to exercise the backtest logic.
      policy: overrideDecibelBacktestPolicyV1(
        DECIBEL_STRATEGY_POLICY_V1,
        'dca.maximumAdditions',
        2,
      ),
    });
    expect(result.dcaAdditions).toBe(1);
  });

  it('closes a position held for 5 minutes with a maker TP at the touch', () => {
    const rows = [
      ...flatBook(start, 3, 100_000),
      { at: start + 3_000, bid: 99_999.9, ask: 100_000 }, // the BUY at 100,000 fills
      ...flatBook(start + 4_000, 6 * 60, 99_990),
      { at: start + 4_000 + 6 * 60_000, bid: 99_995, ask: 99_995.1 },
    ];
    const run = (afterMs: number) =>
      runDecibelStrategyBacktestV1(rows, {
        ...config,
        adverseRuleEnabled: true,
        policy: overrideDecibelBacktestPolicyV1(
          overrideDecibelBacktestPolicyV1(
            DECIBEL_STRATEGY_POLICY_V1,
            'adverse.timeExit.breakEvenHoldMs',
            0,
          ),
          'adverse.timeExit.afterMs',
          afterMs,
        ),
      });
    const result = run(DECIBEL_STRATEGY_POLICY_V1.adverse.timeExit.afterMs);
    expect(result.trips.map((trip) => trip.exit)).toEqual(['TIME_EXIT_TP']);
    expect(result.takerVolumeUsd).toBe(0);
    expect(result.trips[0]!.netBps).toBeCloseTo(-4, 0);
    expect(run(0).trips).toHaveLength(0);
  });

  it('waits at break-even near the entry before the time exit follows the market', () => {
    const run = (level: number) =>
      runDecibelStrategyBacktestV1(
        [
          ...flatBook(start, 3, 100_000),
          { at: start + 3_000, bid: 99_999.9, ask: 100_000 }, // the BUY at 100,000 fills
          ...flatBook(start + 4_000, 6 * 60, level),
          { at: start + 4_000 + 6 * 60_000, bid: level + 25, ask: level + 25.1 },
        ],
        { ...config, adverseRuleEnabled: true },
      ).trips;
    // 1 bps against: the TP waits at break-even (+2 bps gross, -1 bps net) and fills there.
    expect(run(99_990)).toHaveLength(0);
    expect(run(99_999).map((trip) => Math.round(trip.netBps))).toEqual([-1]);
    // 20 bps against it still waits; 40 bps against it closes at the market.
    expect(run(99_800)).toHaveLength(0);
    expect(run(99_600).map((trip) => Math.round(trip.netBps))).toEqual([-43]);
  });

  it('scales bps by the range and overrides policy fields by path', () => {
    expect(scaleDecibelBacktestBpsV1(null, { factor: 1.2, minBps: 10, maxBps: 25 })).toBe(10);
    expect(scaleDecibelBacktestBpsV1(15, { factor: 1.2, minBps: 10, maxBps: 25 })).toBe(18);
    expect(scaleDecibelBacktestBpsV1(100, { factor: 1.2, minBps: 10, maxBps: 25 })).toBe(25);
    const policy = overrideDecibelBacktestPolicyV1(
      DECIBEL_STRATEGY_POLICY_V1,
      'adverse.candleCloses',
      4,
    );
    expect(policy.adverse.candleCloses).toBe(4);
    expect(DECIBEL_STRATEGY_POLICY_V1.adverse.candleCloses).toBe(3);
    expect(() =>
      overrideDecibelBacktestPolicyV1(DECIBEL_STRATEGY_POLICY_V1, 'adverse.unknown', 1),
    ).toThrow('BACKTEST_POLICY_PATH_INVALID');
    expect(() =>
      overrideDecibelBacktestPolicyV1(DECIBEL_STRATEGY_POLICY_V1, 'adverse.safeBand', 1),
    ).toThrow('BACKTEST_POLICY_PATH_NOT_NUMBER');
  });
  it('sizes the entry from the risk capacity left, like production', () => {
    const rows = [
      ...flatBook(start, 3, 100_000),
      { at: start + 3_000, bid: 99_999.9, ask: 100_000 },
      { at: start + 4_000, bid: 98_000, ask: 98_000.1 },
    ];
    const sized = { ...config, entrySizeUsd: 750, entrySizeFromRiskCapacity: true };
    // Max Loss 0.5 leaves about $31 of risk capacity: the $750 preference is cut to it.
    const [trip] = runDecibelStrategyBacktestV1(rows, { ...sized, maxLossUsd: 0.5 }).trips;
    expect(trip?.entryNotionalUsd).toBeGreaterThan(30);
    expect(trip?.entryNotionalUsd).toBeLessThan(31.1);
    // Below the minimum entry it still blocks.
    expect(runDecibelStrategyBacktestV1(rows, { ...sized, maxLossUsd: 0.1 }).trips).toHaveLength(0);
  });

  it('does not open a new entry while the loss pause holds', () => {
    // The BUY fills, the price falls 6% and the Max Loss closes it. For the
    // next 10 minutes either the volatility pause or the loss pause blocks both sides.
    const rows = [
      ...flatBook(start, 5, 100_000),
      { at: start + 5_000, bid: 99_999.9, ask: 100_000 },
      ...flatBook(start + 6_000, 1_200, 94_000),
    ];
    const run = (lossPause: typeof config.lossPause) =>
      runDecibelStrategyBacktestV1(rows, { ...config, lossPause });
    const rule = { minLossUsd: 0.1, minMs: 10 * 60_000, calmRangeBps: 12, maxMs: 60 * 60_000 };
    expect(run(rule).trips[0]!.netPnlUsd).toBeLessThan(-0.1);
    expect(run(rule).trips).toHaveLength(1);
    const { ENTRY_LOSS_PAUSE = 0, ENTRY_VOLATILITY_PAUSE = 0 } = run(rule).entryBlocks;
    expect(ENTRY_LOSS_PAUSE).toBeGreaterThan(0);
    expect(Math.abs(ENTRY_LOSS_PAUSE + ENTRY_VOLATILITY_PAUSE - 2 * 600)).toBeLessThanOrEqual(4);
    expect(run({ ...rule, minLossUsd: 5 }).entryBlocks.ENTRY_LOSS_PAUSE).toBe(undefined);
    expect(run(null).entryBlocks.ENTRY_LOSS_PAUSE).toBe(undefined);
  });

  it('blocks only the side along a large move when the chase filter is on', () => {
    // 60 bps down over 30 minutes: SELL would follow it, BUY would not.
    const rows = Array.from({ length: 1_900 }, (_, i) => {
      const bid = 100_000 * (1 - (0.006 * Math.min(i, 1_800)) / 1_800);
      return { at: start + i * 1000, bid, ask: bid + 0.1 };
    });
    const run = (chaseFilter: { lookbackMs: number; maxMoveBps: number } | null) =>
      runDecibelStrategyBacktestV1(rows, { ...config, maxLossUsd: 0.1, chaseFilter });
    const filtered = run({ lookbackMs: 30 * 60_000, maxMoveBps: 40 });
    expect(filtered.entryBlocks.ENTRY_CHASES_MOVE).toBeGreaterThan(0);
    expect(filtered.entryBlocks.RISK_BLOCKED).toBeGreaterThan(filtered.cycles);
    expect(run(null).entryBlocks.ENTRY_CHASES_MOVE).toBe(undefined);
  });

  it('blocks both sides while a rebound runs against the trend filter', () => {
    // 60 bps down over 25 minutes, then 30 bps back up over the next 20.
    const rows = Array.from({ length: 2_700 }, (_, i) => {
      const move = i < 1_500 ? (-0.006 * i) / 1_500 : -0.006 + (0.003 * (i - 1_500)) / 1_200;
      const bid = 100_000 * (1 + move);
      return { at: start + i * 1000, bid, ask: bid + 0.1 };
    });
    const run = (reboundFilter: { lookbackMs: number; minMoveBps: number } | null) =>
      runDecibelStrategyBacktestV1(rows, {
        ...config,
        maxLossUsd: 0.1,
        trendFilter: { lookbackMs: 50 * 60_000, maxMoveBps: 20 },
        shortTrendFilter: null,
        reboundFilter,
      }).entryBlocks.ENTRY_AGAINST_TREND ?? 0;
    const without = run(null);
    expect(without).toBeGreaterThan(0);
    expect(run({ lookbackMs: 15 * 60_000, minMoveBps: 10 })).toBeGreaterThan(without);
    expect(run({ lookbackMs: 15 * 60_000, minMoveBps: 100 })).toBe(without);
  });

  it('blocks only the entry side against a large recent move when the trend filter is on', () => {
    // 60 bps down over 30 minutes, one row per second (5-minute range stays under the pause).
    const rows = Array.from({ length: 1_900 }, (_, i) => {
      const bid = 100_000 * (1 - (0.006 * Math.min(i, 1_800)) / 1_800);
      return { at: start + i * 1000, bid, ask: bid + 0.1 };
    });
    // A tiny Max Loss keeps every side risk-blocked, so no fill interrupts the flat book.
    const blocked = { ...config, maxLossUsd: 0.1 };
    const filtered = runDecibelStrategyBacktestV1(rows, {
      ...blocked,
      trendFilter: { lookbackMs: 30 * 60_000, maxMoveBps: 50 },
    });
    // Only the BUY side (against the drop) is blocked by the trend; SELL stays risk-blocked.
    expect(filtered.entryBlocks.ENTRY_AGAINST_TREND).toBeGreaterThan(0);
    expect(filtered.entryBlocks.ENTRY_AGAINST_TREND).toBeLessThan(filtered.cycles);
    expect(runDecibelStrategyBacktestV1(rows, blocked).entryBlocks.ENTRY_AGAINST_TREND).toBe(
      undefined,
    );
  });
});
