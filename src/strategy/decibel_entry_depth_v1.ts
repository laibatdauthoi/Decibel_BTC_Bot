/**
 * Entry order book filter (2026-12-14, operator approved as a live trial).
 *
 * A flat entry is not opened into visible order book pressure: no BUY while the top-5 depth
 * imbalance, averaged over `entry.depthFilter.lookbackMs`, leans to the ask side by more than
 * `entry.depthFilter.maxAgainstImbalance`, and no SELL while it leans to the bid side by as much.
 * The other side and every exit continue. The recorded BBO history has no depth, so this rule
 * is not backtested; it is judged on live sessions. Without enough samples it does not block
 * (it is a loss filter, not a safety control).
 */
import { DECIBEL_STRATEGY_POLICY_V1 } from './decibel_strategy_policy_v1.js';
import type { decibel_entry_side_blockers_v1 } from './decibel_entry_trend_v1.js';

export type decibel_depth_imbalance_sample_v1 = Readonly<{
  at: number;
  topBookImbalance: number | null;
}>;

/** Mean top-5 imbalance (-1 ask-heavy .. +1 bid-heavy) over the lookback, or null. */
export function getDecibelAverageDepthImbalanceV1(
  samples: readonly decibel_depth_imbalance_sample_v1[],
  now: number,
  lookbackMs: number = DECIBEL_STRATEGY_POLICY_V1.entry.depthFilter.lookbackMs,
  minimumSamples: number = DECIBEL_STRATEGY_POLICY_V1.entry.depthFilter.minimumSamples,
): number | null {
  let sum = 0;
  let count = 0;
  for (const sample of samples) {
    const value = sample.topBookImbalance;
    if (sample.at < now - lookbackMs || sample.at > now) continue;
    if (value === null || !Number.isFinite(value) || value < -1 || value > 1) continue;
    sum += value;
    count += 1;
  }
  return count >= Math.max(1, minimumSamples) ? sum / count : null;
}

/** Per-side blocker for a flat entry against order book pressure; null when neither side is. */
export function getDecibelEntryDepthBlockersV1(
  averageImbalance: number | null,
  maxAgainstImbalance: number = DECIBEL_STRATEGY_POLICY_V1.entry.depthFilter.maxAgainstImbalance,
): decibel_entry_side_blockers_v1 | null {
  if (averageImbalance === null || !(Math.abs(averageImbalance) > maxAgainstImbalance)) return null;
  return Object.freeze({
    BUY: averageImbalance < 0 ? 'ENTRY_AGAINST_BOOK' : null,
    SELL: averageImbalance > 0 ? 'ENTRY_AGAINST_BOOK' : null,
  });
}

/** Combines two per-side blocker sets; the first reason wins on a side both block. */
export function mergeDecibelEntrySideBlockersV1(
  first: decibel_entry_side_blockers_v1 | null,
  second: decibel_entry_side_blockers_v1 | null,
): decibel_entry_side_blockers_v1 | null {
  if (first === null) return second;
  if (second === null) return first;
  return Object.freeze({
    BUY: first.BUY ?? second.BUY,
    SELL: first.SELL ?? second.SELL,
  });
}
