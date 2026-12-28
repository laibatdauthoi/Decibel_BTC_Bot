/**
 * Entry trend filter (2026-11-24, operator approved after a backtest).
 *
 * Mean-reverting entries lose most on days when BTC runs one way for hours: each long bought
 * into a long decline is a large loss. No new entry is opened against a move larger than
 * `entry.trendFilter.maxMoveBps` over the last `entry.trendFilter.lookbackMs` (no BUY after a
 * drop, no SELL after a rise), nor against `entry.shortTrendFilter` (one hour); the other side
 * continues unless the last minutes run against it (`entry.reboundFilter`)
 * or the last hour already ran far along it (`entry.chaseFilter`). Every exit continues. Without enough candle history the filter does not block (it is a
 * loss filter, not a safety control).
 */
import { DECIBEL_STRATEGY_POLICY_V1 } from './decibel_strategy_policy_v1.js';
import type { decibel_exchange_candle_v1 } from '../venue/decibel_exchange_candles_v1.js';

export type decibel_entry_side_blockers_v1 = Readonly<{ BUY: string | null; SELL: string | null }>;

/**
 * Move in bps from the open of the oldest candle inside the lookback to `midpoint`, or null
 * when the candles do not reach far enough back (80 % of the lookback, as in the backtest).
 */
export function getDecibelTrendMoveBpsV1(
  candles: readonly decibel_exchange_candle_v1[],
  midpoint: number,
  now: number,
  lookbackMs: number = DECIBEL_STRATEGY_POLICY_V1.entry.trendFilter.lookbackMs,
): number | null {
  if (!(midpoint > 0) || !(lookbackMs > 0)) return null;
  const reference = candles.find((candle) => candle.start >= now - lookbackMs);
  if (reference === undefined || reference.start > now - lookbackMs * 0.8) return null;
  if (!(reference.open > 0)) return null;
  return ((midpoint - reference.open) / reference.open) * 10_000;
}

const CANDLE_MS = 5 * 60_000;

/**
 * Move in bps from the open of the 5-minute candle that contained `now - lookbackMs` (so up to
 * one candle further back) to `midpoint`, or null when that candle is missing. A short lookback
 * needs this: the oldest candle inside 15 minutes can be only 10 minutes old.
 */
export function getDecibelReboundMoveBpsV1(
  candles: readonly decibel_exchange_candle_v1[],
  midpoint: number,
  now: number,
  lookbackMs: number = DECIBEL_STRATEGY_POLICY_V1.entry.reboundFilter.lookbackMs,
): number | null {
  if (!(midpoint > 0)) return null;
  const at = now - lookbackMs;
  const reference = candles.find((candle) => candle.start <= at && candle.start > at - CANDLE_MS);
  if (reference === undefined || !(reference.open > 0)) return null;
  return ((midpoint - reference.open) / reference.open) * 10_000;
}

/** True when the side the long filter leaves open runs against the most recent move. */
export function isDecibelReboundConflictV1(
  longMoveBps: number | null,
  reboundMoveBps: number | null,
  minMoveBps: number = DECIBEL_STRATEGY_POLICY_V1.entry.reboundFilter.minMoveBps,
  maxLongMoveBps: number = DECIBEL_STRATEGY_POLICY_V1.entry.trendFilter.maxMoveBps,
): boolean {
  if (longMoveBps === null || reboundMoveBps === null) return false;
  return (
    Math.abs(longMoveBps) > maxLongMoveBps &&
    Math.abs(reboundMoveBps) > minMoveBps &&
    Math.sign(longMoveBps) !== Math.sign(reboundMoveBps)
  );
}

/** Blocks the side that would follow a move above the limit; null when neither side does. */
export function getDecibelEntryChaseBlockersV1(
  moveBps: number | null,
  maxMoveBps: number = DECIBEL_STRATEGY_POLICY_V1.entry.chaseFilter.maxMoveBps,
): decibel_entry_side_blockers_v1 | null {
  if (moveBps === null || !(Math.abs(moveBps) > maxMoveBps)) return null;
  return Object.freeze({
    BUY: moveBps > 0 ? 'ENTRY_CHASES_MOVE' : null,
    SELL: moveBps < 0 ? 'ENTRY_CHASES_MOVE' : null,
  });
}

/** Both trend filters, the rebound rule and the chase filter applied to the same candles. */
export function getDecibelEntryTrendSideBlockersV1(
  candles: readonly decibel_exchange_candle_v1[],
  midpoint: number,
  now: number,
): decibel_entry_side_blockers_v1 | null {
  const chase = getDecibelEntryChaseBlockersV1(
    getDecibelTrendMoveBpsV1(
      candles,
      midpoint,
      now,
      DECIBEL_STRATEGY_POLICY_V1.entry.chaseFilter.lookbackMs,
    ),
  );
  return mergeBlockers(getTrendBlockers(candles, midpoint, now), chase);
}

/** Combines two per-side blocker sets; the first reason wins on a side both block. */
function mergeBlockers(
  first: decibel_entry_side_blockers_v1 | null,
  second: decibel_entry_side_blockers_v1 | null,
): decibel_entry_side_blockers_v1 | null {
  if (!first || !second) return first ?? second;
  return Object.freeze({ BUY: first.BUY ?? second.BUY, SELL: first.SELL ?? second.SELL });
}

function getTrendBlockers(
  candles: readonly decibel_exchange_candle_v1[],
  midpoint: number,
  now: number,
): decibel_entry_side_blockers_v1 | null {
  const { trendFilter, shortTrendFilter } = DECIBEL_STRATEGY_POLICY_V1.entry;
  const longMove = getDecibelTrendMoveBpsV1(candles, midpoint, now, trendFilter.lookbackMs);
  if (isDecibelReboundConflictV1(longMove, getDecibelReboundMoveBpsV1(candles, midpoint, now)))
    return Object.freeze({ BUY: 'ENTRY_AGAINST_TREND', SELL: 'ENTRY_AGAINST_TREND' });
  const long = getDecibelEntryTrendBlockersV1(longMove, trendFilter.maxMoveBps);
  const short = getDecibelEntryTrendBlockersV1(
    getDecibelTrendMoveBpsV1(candles, midpoint, now, shortTrendFilter.lookbackMs),
    shortTrendFilter.maxMoveBps,
  );
  return mergeBlockers(long, short);
}

/** Per-side blocker for a flat entry against the recent trend; null when neither side is. */
export function getDecibelEntryTrendBlockersV1(
  moveBps: number | null,
  maxMoveBps: number = DECIBEL_STRATEGY_POLICY_V1.entry.trendFilter.maxMoveBps,
): decibel_entry_side_blockers_v1 | null {
  if (moveBps === null || !(Math.abs(moveBps) > maxMoveBps)) return null;
  return Object.freeze({
    BUY: moveBps < 0 ? 'ENTRY_AGAINST_TREND' : null,
    SELL: moveBps > 0 ? 'ENTRY_AGAINST_TREND' : null,
  });
}
