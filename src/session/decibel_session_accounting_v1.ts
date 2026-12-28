import type { decibel_production_session_controller_v1 } from './decibel_production_session_controller_v1.js';
import type { decibel_execution_lifecycle_journal_v1 } from '../execution/decibel_execution_lifecycle_journal_v1.js';
import type { decibel_actual_fill_ledger_v1 } from '../execution/decibel_actual_fill_truth_v1.js';
import { getDecibelQuantityUnitsV1 } from '../shared/decibel_chain_units_v1.js';
import { calculateDecibelSessionExecutionMetricsV1 } from './decibel_operator_settings_v1.js';

export function getDecibelExecutionFillKeyV1(
  venueOrderId: string,
  venueFillId: string,
  fragmentId?: string,
): string {
  return JSON.stringify(
    fragmentId === undefined
      ? [venueOrderId, venueFillId]
      : [venueOrderId, venueFillId, fragmentId],
  );
}

type session_inventory_fill_v1 = Readonly<{
  side: 'BUY' | 'SELL';
  quantity: number;
  timestamp: number;
}>;

/**
 * External closes of this session's position. Replayed in time order with the session's own
 * fills: a close belongs to the session only while it holds at least that much the other way.
 */
export function selectDecibelSessionExternalClosesV1<T extends session_inventory_fill_v1>(
  sessionFills: readonly session_inventory_fill_v1[],
  closes: readonly T[],
): readonly T[] {
  const accepted: T[] = [];
  const units = (fill: session_inventory_fill_v1) =>
    getDecibelQuantityUnitsV1(fill.quantity) * (fill.side === 'BUY' ? 1n : -1n);
  let inventory = 0n;
  const timeline = [
    ...sessionFills.map((fill) => ({ fill, close: null as T | null })),
    ...closes.map((close) => ({ fill: close, close })),
  ].sort((left, right) => left.fill.timestamp - right.fill.timestamp);
  for (const { fill, close } of timeline) {
    const signed = units(fill);
    if (close !== null) {
      const reduces =
        inventory > 0n ? signed < 0n && -signed <= inventory : signed <= -inventory && signed > 0n;
      if (inventory === 0n || !reduces) continue;
      accepted.push(close);
    }
    inventory += signed;
  }
  return Object.freeze(accepted);
}

export function synchronizeDecibelSessionAccountingV1(
  Journal: decibel_execution_lifecycle_journal_v1,
  ledger: decibel_actual_fill_ledger_v1,
  sessionId: string,
  markPrice: number,
) {
  const batch: Parameters<decibel_execution_lifecycle_journal_v1['applyFill']>[0][] = [];
  for (const fill of ledger.fills) {
    const readLineage = () =>
      Journal.getOrderLineageByVenueOrderId(fill.venueOrderId).map((row) =>
        Journal.getIntent(row.intentId),
      );
    const isPlacement = (body: ReturnType<typeof Journal.getIntent>) =>
      body?.action === 'PLACE' && body.clientOrderId === fill.localExecutionRequestId;
    let lineage = readLineage();
    // An order that filled before its venue id was known (live 2026-12-16 08:04: a time-exit TP
    // at the touch after a submission timeout) is found by its client id. Its fills were
    // skipped before, which blocked every new entry until the session ended.
    if (
      !lineage.some(isPlacement) &&
      Journal.bindPlaceVenueOrderId({
        sessionId,
        clientOrderId: fill.localExecutionRequestId,
        side: fill.side,
        venueOrderId: fill.venueOrderId,
      })
    )
      lineage = readLineage();
    const candidates = lineage.filter(isPlacement);
    if (candidates.length === 0 && lineage.some((body) => body?.sessionId === sessionId))
      throw new Error('SESSION_FILL_IDENTITY_CONFLICT');
    if (candidates.length > 1) throw new Error('SESSION_FILL_ATTRIBUTION_AMBIGUOUS');
    const intent = candidates.find((body) => body?.sessionId === sessionId);
    if (intent === undefined || intent === null || intent.action !== 'PLACE') continue;
    if (intent.side !== fill.side || intent.clientOrderId !== fill.localExecutionRequestId)
      throw new Error('SESSION_FILL_IDENTITY_CONFLICT');
    const orderQuantity = ledger.fills
      .filter((candidate) => candidate.venueOrderId === fill.venueOrderId)
      .reduce((sum, candidate) => sum + candidate.executedBaseQuantity, 0);
    if (orderQuantity > intent.quantity + 1e-12) throw new Error('SESSION_FILL_QUANTITY_CONFLICT');
    const fragments =
      fill.executionFragments !== undefined
        ? fill.executionFragments
        : [
            {
              fragmentId: undefined,
              quantity: fill.executedBaseQuantity,
              price: fill.executedPrice,
              feeUsd:
                fill.fee.availability === 'AVAILABLE' && fill.fee.currency === 'USD'
                  ? fill.fee.amount
                  : null,
            },
          ];
    const keys = new Set(
      fragments.map((fragment) =>
        getDecibelExecutionFillKeyV1(fill.venueOrderId, fill.venueFillId, fragment.fragmentId),
      ),
    );
    {
      const eventPrefix = JSON.stringify([fill.venueOrderId, fill.venueFillId]).slice(0, -1) + ',';
      const prior = Journal.getSessionFills(sessionId).filter((stored) =>
        stored.fillId.startsWith(eventPrefix),
      );
      if (prior.some((stored) => !keys.has(stored.fillId))) {
        const priorQuantity = prior.reduce((sum, stored) => sum + stored.quantity, 0);
        if (priorQuantity > fill.executedBaseQuantity + 1e-12) continue; // Lagging fragment subset.
        throw new Error('SESSION_EXECUTION_FRAGMENT_CONFLICT');
      }
    }
    for (const fragment of fragments) {
      batch.push({
        fillId: getDecibelExecutionFillKeyV1(
          fill.venueOrderId,
          fill.venueFillId,
          fragment.fragmentId,
        ),
        intentId: intent.intentId,
        side: fill.side,
        quantity: fragment.quantity,
        price: fragment.price,
        strategyLineage: true,
        makerProven:
          intent.postOnly && intent.timeInForce === 'PostOnly' && fill.makerOrTaker === 'MAKER',
        externalCounterparty: true,
        observedAt: (fill.venueTimestamp ?? fill.receivedAt).getTime(),
      });
    }
  }
  Journal.applyAuthenticatedFillBatch(batch);
  const fees = new Map<string, number | null>();
  for (const fill of ledger.fills) {
    if (fill.executionFragments !== undefined)
      for (const fragment of fill.executionFragments)
        fees.set(
          getDecibelExecutionFillKeyV1(fill.venueOrderId, fill.venueFillId, fragment.fragmentId),
          fragment.feeUsd,
        );
    else
      fees.set(
        getDecibelExecutionFillKeyV1(fill.venueOrderId, fill.venueFillId),
        fill.fee.availability === 'AVAILABLE' && fill.fee.currency === 'USD'
          ? fill.fee.amount
          : null,
      );
  }
  const fills = Journal.getSessionFills(sessionId);
  const externalCloses = selectDecibelSessionExternalClosesV1(
    fills,
    ledger.fills
      .filter((fill) => fill.external === true)
      .map((fill) => ({
        fillId: getDecibelExecutionFillKeyV1(fill.venueOrderId, fill.venueFillId),
        intentId: fill.localExecutionRequestId,
        side: fill.side,
        quantity: fill.executedBaseQuantity,
        price: fill.executedPrice,
        maker: false,
        timestamp: (fill.venueTimestamp ?? fill.receivedAt).getTime(),
        feeUsd: fill.fee.amount,
        external: true as const,
      })),
  );
  const metrics = calculateDecibelSessionExecutionMetricsV1(
    [
      ...fills.map((fill) => ({
        ...fill,
        maker: Boolean(fill.maker),
        feeUsd: fees.get(fill.fillId) ?? null,
      })),
      ...externalCloses,
    ],
    0,
    markPrice,
  );
  return Object.freeze({ ...metrics, fillCount: fills.length, externalCloses });
}

/** Only the venue notional floor proves impossibility independently of future quote prices.
 * Pending reservations, margin shortages and inventory constraints are not terminal evidence.
 */
export function getDecibelSessionTargetTerminalReasonV1(
  targetUsd: number,
  executedUsd: number,
): 'TARGET_VOLUME_REACHED' | null {
  if (!Number.isFinite(executedUsd) || executedUsd < 0)
    throw new Error('SESSION_EXECUTED_VOLUME_INVALID');
  if (!Number.isFinite(targetUsd) || targetUsd <= 0) return null;
  // A small remainder is finished by one more full-size entry (see dynamic quote size),
  // so a remainder below the venue minimum is no longer a terminal reason.
  return executedUsd >= targetUsd ? 'TARGET_VOLUME_REACHED' : null;
}

/** Target reasons end the session by draining through resting TP, never by taker IOC. */
export function isDecibelTargetUnwindReasonV1(reason: string | null | undefined): boolean {
  return reason === 'TARGET_VOLUME_REACHED' || reason === 'TARGET_UNREACHABLE_MINIMUM_ORDER';
}

/**
 * Session state for the final submission check. A target drain stops new exposure but keeps
 * the reduce-only TP working until flat; deciding that TP with the STOPPING state made the
 * decision layer refuse it (live 2026-11-14 16:22: the session reached its target with a
 * short open and sat in STOPPING with no TP). Opening orders are refused separately.
 */
export function selectDecibelSubmissionSessionStateV1(
  active: Readonly<{ status: string; unwindReason: string | null }> | null,
  reduceOnly: boolean,
): 'RUNNING' | 'STOPPING' | 'ENDED' | 'IDLE' {
  const status = (active?.status ?? 'RUNNING') as 'RUNNING' | 'STOPPING' | 'ENDED' | 'IDLE';
  return status === 'STOPPING' && reduceOnly && isDecibelTargetUnwindReasonV1(active?.unwindReason)
    ? 'RUNNING'
    : status;
}

/**
 * Max Loss latches the canonical reduce-only unwind in both places that need it: the durable
 * session (STOPPING / MAX_LOSS_REACHED) and the live loop. Before 2026-11-16 only the session
 * was marked, so a Max Loss reached mid-session left the loop in normal mode, where Max Loss
 * blocks every order, and the position stayed open with no orders until a restart.
 */
export function requestDecibelSessionMaxLossUnwindV1(
  Controller: Pick<
    decibel_production_session_controller_v1,
    'getState' | 'ownsActiveRuntime' | 'requestUnwind'
  >,
  Orchestrator: Readonly<{
    isSessionUnwindRequested: () => boolean;
    requestSessionUnwind: () => void;
  }>,
  sessionId: string,
  riskBlocker: string | null | undefined,
): boolean {
  if (riskBlocker !== 'SESSION_MAX_LOSS_REACHED') return false;
  if (!Controller.ownsActiveRuntime()) return false;
  if (Controller.getState().activeSession?.sessionId !== sessionId) return false;
  Controller.requestUnwind(sessionId, 'MAX_LOSS_REACHED');
  if (!Orchestrator.isSessionUnwindRequested()) Orchestrator.requestSessionUnwind();
  return true;
}

export function requestDecibelSessionTargetUnwindV1(
  Controller: decibel_production_session_controller_v1,
  sessionId: string,
  volume: Readonly<{ makerVolumeUsd: number; totalExecutedVolumeUsd: number }>,
): boolean {
  const active = Controller.getState().activeSession;
  const targetVolumeUsd = volume.totalExecutedVolumeUsd;
  const reason = getDecibelSessionTargetTerminalReasonV1(
    active?.configSnapshot.targetMakerVolumeUsd ?? 0,
    targetVolumeUsd,
  );
  if (active?.sessionId !== sessionId || !Controller.ownsActiveRuntime() || reason === null)
    return false;
  if (!active.unwindRequested) Controller.requestUnwind(sessionId, reason);
  return true;
}
