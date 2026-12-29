/**
 * The single source of every strategy parameter (2026-11-14 consolidation).
 *
 * Each value carries the reason it has this value. Modules keep their exported constant
 * names (DECIBEL_*_V1) as aliases of these fields, so behaviour and call sites are unchanged.
 * Volatility-scaled values are clamp(factor x 5-minute range, min, max) in bps.
 * The full strategy is described in docs/decibel_strategy_v1.md.
 */
export const DECIBEL_STRATEGY_POLICY_V1 = Object.freeze({
  market: Object.freeze({
    /** 5-minute midpoint range window and minimum history coverage. */
    rangeWindowMs: 300_000,
    rangeMinimumCoverage: 0.8,
    /** Clock-aligned candle used by every candle rule. */
    candleMs: 300_000,
    /** Venue 1-minute candles: request history, refresh interval and staleness limit. */
    venueCandleMs: 60_000,
    venueCandleLookbackMs: 30 * 60_000,
    venueCandleRefreshMs: 30_000,
    venueCandleMaxAgeMs: 150_000,
  }),
  entry: Object.freeze({
    /** Preferred entry = target x 3/20 (raised from 1/20 on 2026-11-13). */
    sizeTargetNumerator: 3,
    sizeTargetDenominator: 20,
    /**
     * The preferred entry is at most this multiple of the session Max Loss, so one position
     * survives about a 4% move before the session ends. Added 2026-12-13: the risk capacity
     * (Max Loss / 1.53%) let Max Loss 5 USD size 300 USD positions, and a single 1.5-3.6% move
     * ended 3 of 25 live sessions at 2-3k USD volume, before their target. Backtest (85 days,
     * Max Loss 5, target 5k): 300 USD entries hit Max Loss in 3.6% of sessions, 100 USD in
     * none, at the same loss per volume (about -2.9 bps).
     */
    maximumMaxLossMultiple: 21,
    /** After a TP fill the next entry rests at least this far from the exit (anti-chase). */
    reentryDistance: Object.freeze({ factor: 0.5, minBps: 5, maxBps: 25 }),
    /** The re-entry distance only applies this long after the exit fill. 2026-11-14: an
     * unexpiring anchor kept a BUY 15 bps under the market for two hours; in the 05-14/11
     * backtest 5 minutes beat no expiry (and 10-60 minutes) in both halves. */
    reentryExpiryMs: 5 * 60_000,
    /** A resting entry is repriced only when the market moved more than this. */
    replacementBand: Object.freeze({ factor: 0.3, minBps: 3, maxBps: 15 }),
    /** No new entry or DCA while the 5-minute range is wider than this (bps). */
    volatilityPauseBps: 40,
    /** Below the pause, a flat entry shrinks by referenceRangeBps / 5-minute range once the
     * range is above the reference, down to minimumFraction of its size. A large candle cannot
     * be predicted, but it usually follows an already-moving market, so entries there are
     * smaller. 2026-11-22 backtest (05-21/11, production-like sizing): net loss per volume
     * 3.80 -> 2.91 bps, consistent in both halves (05-14: 3.27 -> 2.87, 14-21: 4.24 -> 2.94),
     * Max Loss sessions 11 -> 2. A trend filter was inconsistent between halves; a fixed size
     * cap mainly shrank the large losses. */
    volatilitySizing: Object.freeze({ referenceRangeBps: 15, minimumFraction: 0.5 }),
    /** No flat entry against a move above maxMoveBps over lookbackMs (no BUY after a drop,
     * no SELL after a rise), read from venue 5-minute candles (decibel_entry_trend_v1).
     * 2026-11-24 backtest (05-24/11, with volatility sizing): net loss per volume
     * 3.18 -> 2.07 bps, better in both halves (05-14: 2.87 -> 2.51, 14-24: 3.42 -> 1.73) at
     * about the same number of trips; 3-4 h with 120-180 bps all beat no filter, 5-6 h and
     * 30 min were inconsistent. */
    trendFilter: Object.freeze({ lookbackMs: 4 * 60 * 60_000, maxMoveBps: 150 }),
    /** The same rule over one hour (2026-12-16). With the time exit the bot cut a losing long
     * and bought the same decline again (live 2026-12-16 13:00-14:01: 90-136 bps down in an
     * hour, below the 4-hour limit). Backtest 16/09-16/12 with the time exit on: about 5% less
     * loss per volume and 5% less volume, worst trip -8.91 -> -5.28 USD; 30-60 minutes with
     * 20-80 bps all beat no filter. */
    shortTrendFilter: Object.freeze({ lookbackMs: 60 * 60_000, maxMoveBps: 50 }),
    /** No flat entry along a move above maxMoveBps over lookbackMs either (no BUY after a large
     * rise, no SELL after a large drop; 2026-12-24, operator approved). shortTrendFilter already
     * blocks the other side, so the bot waits until the hour calms down. Live 16-24/12: 14 such
     * entries at -7.6 bps against -3.3 overall. Backtest 16/09-24/12: -2.68 -> -2.66 bps with
     * about 4% less volume, within noise; kept as an operator choice. */
    chaseFilter: Object.freeze({ lookbackMs: 60 * 60_000, maxMoveBps: 80 }),
    /** While trendFilter leaves only one side, that side also waits when the price moved more
     * than minMoveBps against it over lookbackMs: the two horizons disagree (2026-12-23, operator
     * approved). Live 2026-12-23 every entry was a SELL into a rebound after an overnight drop.
     * Backtest 16/09-23/12: -2.66 -> -2.65 bps with about 1% less volume, so no measurable
     * gain; kept as an operator choice. */
    reboundFilter: Object.freeze({ lookbackMs: 15 * 60_000, minMoveBps: 10 }),
    /** After a round trip that lost minLossUsd or more, no flat entry on either side for minMs,
     * then until the 5-minute range is below calmRangeBps, at most maxMs (decibel_loss_pause_v1;
     * 2026-12-26, operator approved: 0.4 USD is a large loss at entries of about 210 USD). Live
     * 16-26/12 the trade after such a loss cost 4.4 bps against 3.3 after the others.
     * maxMs 60 -> 30 minutes on 2026-12-29 (operator choice: the pause felt too long). Backtest
     * 16/09-29/12, mean of 150, 210 and 300 USD entries: -2.45 -> -2.48 bps, 3-5% more volume. */
    lossPause: Object.freeze({
      minLossUsd: 0.4,
      minMs: 15 * 60_000,
      calmRangeBps: 12,
      maxMs: 30 * 60_000,
    }),
    /** No flat entry into order book pressure (decibel_entry_depth_v1): no BUY while the top-5
     * depth imbalance averaged over lookbackMs is below -maxAgainstImbalance, no SELL while it
     * is above +maxAgainstImbalance. Live trial from 2026-12-14, not backtested (the recorded
     * BBO has no depth). In a 20-minute mainnet sample the 30-second average stayed between
     * -0.22 and +0.35 (5th-95th percentile), so 0.25 blocks each side roughly 10% of the time;
     * 0.5 would never block. maxAgainstImbalance 1 turns the filter off. */
    depthFilter: Object.freeze({
      lookbackMs: 30_000,
      minimumSamples: 3,
      maxAgainstImbalance: 0.25,
    }),
    /** A flat entry rests at least clamp(factor x 5-minute range, min, max) bps behind the
     * touch: a volatility-scaled half-spread (Avellaneda-Stoikov style) instead of quoting
     * at the best bid/ask. 2026-11-15 backtest (05-10, 10-14, 14-15/11): 0.3 lowered the
     * total net loss and the max drawdown in all three periods at about the same volume;
     * 0.15 and 0.5 were worse in at least one. factor 0 quotes at the touch. */
    quoteOffset: Object.freeze({ factor: 0.3, minBps: 0, maxBps: 20 }),
  }),
  tp: Object.freeze({
    /** A new TP aims for this net profit after fees. */
    targetNet: Object.freeze({ factor: 0.25, minBps: 1.5, maxBps: 10 }),
    /** Any TP smaller than the position is replaced at the same price (2026-11-14). */
    coverageReplaceFraction: 1,
  }),
  adverse: Object.freeze({
    /** safeBand, candleCloses, breakEvenStaleCloses and rescueOffset belong to the old candle
     * rule: only the backtest reads them, and only with rSteps.enabled = 0.
     * How far the price may run against the entry before adverse steps are considered;
     * max 40 -> 25 on 2026-11-14 (a break-even TP sat for an hour inside a 40 bps band). */
    safeBand: Object.freeze({ factor: 1.2, minBps: 10, maxBps: 25 }),
    /** Closed 5-minute candles outside the band (no return inside) before a step.
     * 2 -> 3 on 2026-11-14: better in both halves of the 05-14/11 backtest. */
    candleCloses: 3,
    /** A TP already at break-even may take the rescue step after this many closes. */
    breakEvenStaleCloses: 3,
    /** "Break-even" accepts this net loss (bps of notional): a recovery missed by ~1 bps. */
    breakEvenToleranceBps: 1,
    /** Adverse TP steps in units of R, the initial entry-to-TP distance (production since
     * 2026-11-15, replacing the candle rule): after breakEvenMultiple x R against the entry
     * the TP goes to break-even, then it moves stepMultiple x R closer for every further
     * stepMultiple x R against. enabled = 0 restores the candle rule in the backtest only. */
    rSteps: Object.freeze({ enabled: 1, breakEvenMultiple: 4, stepMultiple: 2 }),
    /** A position held this long is closed by its maker TP: the TP moves to the maker price
     * and follows the market, at most once per repriceIntervalMs and only for a move of at
     * least minimumStepBps. Never a taker order. 2026-12-15 backtest (16/09-15/12, 210 USD
     * entries, Max Loss 10): loss per volume unchanged (-2.88 vs -2.91 bps), volume per day
     * 9.8k -> 24.5k, trips held over 30 minutes 460 -> 130, 5th percentile of a 5k volume
     * block -5.31 -> -3.74 USD; 3-15 minutes behave alike. afterMs 0 turns it off. */
    timeExit: Object.freeze({
      afterMs: 5 * 60_000,
      /** Near the entry the TP first waits at break-even for this long (2026-12-16), unless the
       * maker price is more than breakEvenHoldMaxLossBps against the entry. Backtest: about -2.8 vs
       * -2.88 bps and about 8% less volume; within noise, kept as an operator choice. 0 = off.
       * Limit 10 -> 30 on 2026-12-24 (operator choice: the wait often ended within a minute).
       * Backtest 16/09-24/12: -2.70 -> -2.68 bps, about 10% less volume; within noise. */
      breakEvenHoldMs: 5 * 60_000,
      breakEvenHoldMaxLossBps: 30,
      repriceIntervalMs: 15_000,
      minimumStepBps: 1,
    }),
    /** The rescue TP rests this far from the maker price. */
    rescueOffset: Object.freeze({ factor: 0.5, minBps: 5, maxBps: 20 }),
  }),
  dca: Object.freeze({
    /** Each addition needs the price this far against the current average entry (bps).
     * 25 -> 40 on 2026-11-14: better in both halves of the 05-14/11 backtest. */
    triggerBps: 40,
    /** 0 disables DCA (2026-11-15, operator decision after backtests: in trends the
     * additions doubled the losses). */
    maximumAdditions: 0,
    /** The smallest addition, as a fraction of the position (keeps TP replacement exact). */
    minimumAdditionFraction: 1 / 3,
  }),
  catastropheStop: Object.freeze({
    /** Trigger at 1.2 x the Max Loss left in the session, clamped to 2-10% from the entry. */
    minimumDistance: 0.02,
    maximumDistance: 0.1,
    maxLossFactor: 1.2,
    /** Stop Limit's limit beyond the trigger, so a gap can still fill. */
    limitSlippage: 0.03,
    /** The trigger stays at least this far from the market. */
    marketBuffer: 0.01,
    /** A full-size SL closer than this to the entry is not the bot's. */
    ownedMinimumDistance: 0.01,
    retryIntervalMs: 30_000,
  }),
  gas: Object.freeze({
    /** New entries pause below this gas wallet balance (room for about five submissions). */
    entryReserveApt: 0.1,
    balanceRefreshMs: 60_000,
  }),
});
