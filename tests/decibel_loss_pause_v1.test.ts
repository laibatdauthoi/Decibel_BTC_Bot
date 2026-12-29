import { describe, expect, it } from 'vitest';
import {
  applyDecibelActualFillTruthV1,
  createDecibelActualFillLedgerV1,
} from '../src/execution/decibel_actual_fill_truth_v1.js';
import {
  getDecibelLastClosedTripV1,
  getDecibelLossPauseBlockersV1,
  isDecibelLossPauseActiveV1,
} from '../src/risk/decibel_loss_pause_v1.js';
import {
  classifyDecibelRuntimeConditionV1,
  describeDecibelRuntimeConditionV1,
  isDecibelEntryOnlyReasonV1,
} from '../src/runtime/decibel_runtime_condition_v1.js';
import { DECIBEL_STRATEGY_POLICY_V1 } from '../src/strategy/decibel_strategy_policy_v1.js';

const minute = 60_000;
type fill_v1 = readonly [side: 'BUY' | 'SELL', quantity: number, price: number, at: number | null];

/** Every fill pays a 0.03 USD fee. */
const ledgerOf = (fills: readonly fill_v1[]) =>
  fills.reduce(
    (ledger, [side, quantity, price, at], index) =>
      applyDecibelActualFillTruthV1(ledger, {
        venueFillId: `fill-${index}`,
        venueOrderId: `order-${index}`,
        localExecutionRequestId: `local-${index}`,
        marketAddress: 'market',
        side,
        executedPrice: price,
        executedBaseQuantity: quantity,
        executedUsdNotional: price * quantity,
        makerOrTaker: 'MAKER',
        receivedAt: new Date(999 * minute),
        venueTimestamp: at === null ? null : new Date(at),
        fee: { availability: 'AVAILABLE', amount: 0.03, currency: 'USD' },
        rebate: { availability: 'UNAVAILABLE', amount: null, currency: null },
        executionProvenance: 'AUTHENTICATED_OWN_FILL_STREAM',
      }),
    createDecibelActualFillLedgerV1(
      fills.map(([side, quantity], index) => ({
        venueOrderId: `order-${index}`,
        localIntentId: `intent-${index}`,
        localExecutionRequestId: `local-${index}`,
        marketAddress: 'market',
        side,
        requestedQuantity: quantity,
      })),
    ),
  );

describe('decibel loss pause v1', () => {
  it('reads the net result and the venue time of the last round trip only', () => {
    const trip = getDecibelLastClosedTripV1(
      ledgerOf([
        ['BUY', 0.004, 50_000, 1 * minute],
        ['SELL', 0.004, 49_000, 2 * minute],
        // A short opened and closed in two parts: +0.1 gross, 4 fees.
        ['SELL', 0.002, 50_000, 3 * minute],
        ['SELL', 0.002, 50_100, 4 * minute],
        ['BUY', 0.001, 50_025, 5 * minute],
        ['BUY', 0.003, 50_025, 6 * minute],
      ]),
    );
    expect(trip?.closedAt).toBe(6 * minute);
    expect(trip?.netPnlUsd).toBeCloseTo(0.1 - 0.12, 9);
  });

  it('does not report a trip that is open, missing, flipped or without a venue time', () => {
    expect(getDecibelLastClosedTripV1(ledgerOf([]))).toBeNull();
    expect(getDecibelLastClosedTripV1(ledgerOf([['BUY', 0.004, 50_000, 1]]))).toBeNull();
    expect(
      getDecibelLastClosedTripV1(
        ledgerOf([
          ['BUY', 0.004, 50_000, 1],
          ['SELL', 0.004, 49_000, null],
        ]),
      ),
    ).toBeNull();
    const closed = ledgerOf([
      ['BUY', 0.004, 50_000, 1],
      ['SELL', 0.004, 49_000, 2],
    ]);
    // The opening fill is no longer in the ledger.
    expect(
      getDecibelLastClosedTripV1({ ...closed, applications: closed.applications.slice(1) }),
    ).toBeNull();
  });

  it('waits 15 minutes after a 0.4 USD loss, then for a calm range, at most 30 minutes', () => {
    expect(DECIBEL_STRATEGY_POLICY_V1.entry.lossPause).toEqual({
      minLossUsd: 0.4,
      minMs: 15 * minute,
      calmRangeBps: 12,
      maxMs: 30 * minute,
    });
    const lost = { netPnlUsd: -0.4, closedAt: 0 };
    expect(isDecibelLossPauseActiveV1(lost, 1, 15 * minute - 1)).toBe(true);
    expect(isDecibelLossPauseActiveV1(lost, 11.9, 15 * minute)).toBe(false);
    expect(isDecibelLossPauseActiveV1(lost, 12, 15 * minute)).toBe(true);
    expect(isDecibelLossPauseActiveV1(lost, null, 15 * minute)).toBe(true);
    expect(isDecibelLossPauseActiveV1(lost, 50, 30 * minute - 1)).toBe(true);
    expect(isDecibelLossPauseActiveV1(lost, null, 30 * minute)).toBe(false);
    expect(isDecibelLossPauseActiveV1({ ...lost, netPnlUsd: -0.39 }, 50, 0)).toBe(false);
    expect(isDecibelLossPauseActiveV1(null, 50, 0)).toBe(false);
  });

  it('blocks both sides as an entry-only wait', () => {
    const ledger = ledgerOf([
      ['BUY', 0.004, 50_000, 0],
      ['SELL', 0.004, 49_900, minute],
    ]);
    expect(getDecibelLossPauseBlockersV1(ledger, 5, 2 * minute)).toEqual({
      BUY: 'ENTRY_LOSS_PAUSE',
      SELL: 'ENTRY_LOSS_PAUSE',
    });
    expect(getDecibelLossPauseBlockersV1(ledger, 5, 16 * minute)).toBeNull();
    expect(classifyDecibelRuntimeConditionV1('ENTRY_LOSS_PAUSE')).toBe('WAITING');
    expect(isDecibelEntryOnlyReasonV1('ENTRY_LOSS_PAUSE')).toBe(true);
    expect(describeDecibelRuntimeConditionV1('ENTRY_LOSS_PAUSE')).toMatch(
      /0\.4 USD.*15 minutes.*12 bps.*30 minutes/,
    );
  });
});
