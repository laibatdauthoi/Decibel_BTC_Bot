/**
 * Entry pause after a large loss (`entry.lossPause`, 2026-12-26, operator approved).
 *
 * After a round trip that lost at least `minLossUsd` (fees included) no flat entry opens on
 * either side for `minMs`, then until the 5-minute range is below `calmRangeBps`, at most
 * `maxMs` after the exit. Exits never wait. The trip is read from the authenticated fill
 * ledger, so the pause survives a restart. Without a proven trip it does not block (it is a
 * loss filter, not a safety control).
 */
import type { decibel_actual_fill_ledger_v1 } from '../execution/decibel_actual_fill_truth_v1.js';
import type { decibel_entry_side_blockers_v1 } from '../strategy/decibel_entry_trend_v1.js';
import { DECIBEL_STRATEGY_POLICY_V1 } from '../strategy/decibel_strategy_policy_v1.js';

export type decibel_loss_pause_rule_v1 = Readonly<{
  minLossUsd: number;
  minMs: number;
  calmRangeBps: number;
  maxMs: number;
}>;

export type decibel_closed_trip_v1 = Readonly<{ netPnlUsd: number; closedAt: number }>;

/** The last flat-to-flat round trip of the ledger, or null when it is not fully known. */
export function getDecibelLastClosedTripV1(
  ledger: Pick<decibel_actual_fill_ledger_v1, 'fills' | 'applications'>,
): decibel_closed_trip_v1 | null {
  let netPnlUsd = 0;
  let closedAt: number | null = null;
  for (let index = ledger.applications.length - 1; index >= 0; index -= 1) {
    const application = ledger.applications[index]!;
    if (closedAt === null ? application.inventoryAfter !== 0 : application.inventoryAfter === 0)
      return null;
    const fill = ledger.fills.find(
      (value) =>
        value.venueFillId === application.venueFillId &&
        value.venueOrderId === application.venueOrderId,
    );
    // `receivedAt` is re-stamped on every authenticated read; only the venue time is usable.
    const at = fill?.venueTimestamp?.getTime();
    if (fill === undefined || at === undefined || !Number.isFinite(at)) return null;
    closedAt ??= at;
    netPnlUsd +=
      (fill.side === 'SELL' ? 1 : -1) * fill.executedUsdNotional - (fill.fee.amount ?? 0);
    if (application.inventoryBefore === 0) return Object.freeze({ netPnlUsd, closedAt });
  }
  return null;
}

/** True while the pause after `trip` holds. An unknown range counts as not calm. */
export function isDecibelLossPauseActiveV1(
  trip: decibel_closed_trip_v1 | null,
  rangeBps: number | null | undefined,
  now: number,
  rule: decibel_loss_pause_rule_v1 = DECIBEL_STRATEGY_POLICY_V1.entry.lossPause,
): boolean {
  if (trip === null || !(trip.netPnlUsd <= -rule.minLossUsd)) return false;
  const elapsedMs = now - trip.closedAt;
  if (elapsedMs >= rule.maxMs) return false;
  return elapsedMs < rule.minMs || !(typeof rangeBps === 'number' && rangeBps < rule.calmRangeBps);
}

/** Blocks both flat entries while the pause after the last closed trip holds. */
export function getDecibelLossPauseBlockersV1(
  ledger: Pick<decibel_actual_fill_ledger_v1, 'fills' | 'applications'>,
  rangeBps: number | null | undefined,
  now: number,
): decibel_entry_side_blockers_v1 | null {
  return isDecibelLossPauseActiveV1(getDecibelLastClosedTripV1(ledger), rangeBps, now)
    ? Object.freeze({ BUY: 'ENTRY_LOSS_PAUSE', SELL: 'ENTRY_LOSS_PAUSE' })
    : null;
}
