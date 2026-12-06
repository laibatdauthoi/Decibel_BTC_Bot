import { createHash } from 'node:crypto';

import { canonicalizeDecibelAuthenticatedLiveCanarySuccessV1 } from './decibel_authenticated_live_canary_success_freeze_v1.js';

export const DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V1 =
  'DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V1' as const;
export const DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V2 =
  'DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V2' as const;
export type decibel_btc_resync_cycle_disposition_v1 =
  | 'CYCLE_INTERRUPTED_BY_OUT_OF_BAND_ACTIVITY'
  | 'CYCLE_NOT_INTERRUPTED'
  | 'RECONCILED_AND_CHECKPOINTED';

export type decibel_authenticated_btc_resync_checkpoint_v1 = Readonly<{
  schemaVersion: typeof DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V1;
  priorFrozenManifestBodyHash: string;
  allAccountFillIds: readonly string[];
  strategyFillIds: readonly string[];
  outOfBandFillIds: readonly string[];
  currentPositionBase: 0;
  cycleDisposition: decibel_btc_resync_cycle_disposition_v1;
  completedRecycleCycles: 0;
  strategyMakerVolumeUsd: number;
  resyncTimestamp: number;
  sourceHashes: Readonly<Record<string, string>>;
  liveExecutionEnabled: false;
  venueMutationEnabled: false;
  checkpointBodyHashSha256: string;
}>;

export type decibel_authenticated_btc_resync_checkpoint_v2 = Readonly<{
  schemaVersion: typeof DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V2;
  checkpointSequence: number;
  previousCheckpointBodyHashSha256: string;
  newlyAttributedFillIds: readonly string[];
  priorFrozenManifestBodyHash: string;
  allAccountFillIds: readonly string[];
  strategyFillIds: readonly string[];
  outOfBandFillIds: readonly string[];
  currentPositionBase: 0;
  cycleDisposition: decibel_btc_resync_cycle_disposition_v1;
  completedRecycleCycles: 0;
  strategyMakerVolumeUsd: number;
  resyncTimestamp: number;
  sourceHashes: Readonly<Record<string, string>>;
  liveExecutionEnabled: false;
  venueMutationEnabled: false;
  checkpointBodyHashSha256: string;
}>;

export type decibel_authenticated_btc_resync_checkpoint =
  decibel_authenticated_btc_resync_checkpoint_v1 | decibel_authenticated_btc_resync_checkpoint_v2;

export type decibel_btc_activity_class_v1 =
  | 'FROZEN_CANARY_STRATEGY_FILL'
  | 'CAPTURED_RECYCLING_STRATEGY_FILL'
  | 'AUTHENTICATED_OUT_OF_BAND_ACCOUNT_FILL'
  | 'UNPROVEN';

export function validateDecibelAuthenticatedBtcResyncCheckpointV1(
  value: unknown,
): decibel_authenticated_btc_resync_checkpoint_v1 {
  if (value === null || typeof value !== 'object') throw new Error('BTC_RESYNC_CHECKPOINT_INVALID');
  const checkpoint = value as Record<string, unknown>;
  if (
    checkpoint.schemaVersion !== DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V1 ||
    typeof checkpoint.checkpointBodyHashSha256 !== 'string' ||
    !Array.isArray(checkpoint.allAccountFillIds) ||
    !Array.isArray(checkpoint.outOfBandFillIds) ||
    checkpoint.currentPositionBase !== 0 ||
    ![
      'CYCLE_INTERRUPTED_BY_OUT_OF_BAND_ACTIVITY',
      'CYCLE_NOT_INTERRUPTED',
      'RECONCILED_AND_CHECKPOINTED',
    ].includes(checkpoint.cycleDisposition as string) ||
    checkpoint.liveExecutionEnabled !== false ||
    checkpoint.venueMutationEnabled !== false
  )
    throw new Error('BTC_RESYNC_CHECKPOINT_INVALID');
  const { checkpointBodyHashSha256, ...body } = checkpoint;
  const expected = createHash('sha256')
    .update(canonicalizeDecibelAuthenticatedLiveCanarySuccessV1(body))
    .digest('hex');
  if (expected !== checkpointBodyHashSha256) throw new Error('BTC_RESYNC_CHECKPOINT_HASH_MISMATCH');
  return checkpoint as unknown as decibel_authenticated_btc_resync_checkpoint_v1;
}

function validateCheckpointCommon(checkpoint: Record<string, unknown>): void {
  if (
    typeof checkpoint.checkpointBodyHashSha256 !== 'string' ||
    typeof checkpoint.priorFrozenManifestBodyHash !== 'string' ||
    !Array.isArray(checkpoint.allAccountFillIds) ||
    checkpoint.allAccountFillIds.some((fillId) => typeof fillId !== 'string') ||
    !Array.isArray(checkpoint.strategyFillIds) ||
    !Array.isArray(checkpoint.outOfBandFillIds) ||
    checkpoint.currentPositionBase !== 0 ||
    ![
      'CYCLE_INTERRUPTED_BY_OUT_OF_BAND_ACTIVITY',
      'CYCLE_NOT_INTERRUPTED',
      'RECONCILED_AND_CHECKPOINTED',
    ].includes(checkpoint.cycleDisposition as string) ||
    checkpoint.completedRecycleCycles !== 0 ||
    checkpoint.liveExecutionEnabled !== false ||
    checkpoint.venueMutationEnabled !== false
  )
    throw new Error('BTC_RESYNC_CHECKPOINT_INVALID');
  const { checkpointBodyHashSha256, ...body } = checkpoint;
  const expected = createHash('sha256')
    .update(canonicalizeDecibelAuthenticatedLiveCanarySuccessV1(body))
    .digest('hex');
  if (expected !== checkpointBodyHashSha256) throw new Error('BTC_RESYNC_CHECKPOINT_HASH_MISMATCH');
}

export function validateDecibelAuthenticatedBtcResyncCheckpointV2(
  value: unknown,
  previous: decibel_authenticated_btc_resync_checkpoint,
): decibel_authenticated_btc_resync_checkpoint_v2 {
  if (value === null || typeof value !== 'object') throw new Error('BTC_RESYNC_CHECKPOINT_INVALID');
  const checkpoint = value as Record<string, unknown>;
  validateCheckpointCommon(checkpoint);
  const previousSequence =
    previous.schemaVersion === DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V1
      ? 1
      : previous.checkpointSequence;
  if (
    checkpoint.schemaVersion !== DECIBEL_AUTHENTICATED_BTC_RESYNC_CHECKPOINT_V2 ||
    !Number.isSafeInteger(checkpoint.checkpointSequence) ||
    checkpoint.checkpointSequence !== previousSequence + 1 ||
    checkpoint.previousCheckpointBodyHashSha256 !== previous.checkpointBodyHashSha256 ||
    checkpoint.priorFrozenManifestBodyHash !== previous.priorFrozenManifestBodyHash ||
    !Array.isArray(checkpoint.newlyAttributedFillIds) ||
    checkpoint.newlyAttributedFillIds.some((fillId) => typeof fillId !== 'string')
  )
    throw new Error('BTC_RESYNC_CHECKPOINT_CHAIN_INVALID');
  const previousIds = new Set(previous.allAccountFillIds);
  const currentIds = checkpoint.allAccountFillIds as string[];
  if (previous.allAccountFillIds.some((fillId) => !currentIds.includes(fillId)))
    throw new Error('BTC_RESYNC_CHECKPOINT_CHAIN_REMOVED_FILL');
  const added = currentIds.filter((fillId) => !previousIds.has(fillId));
  if (
    JSON.stringify(added) !== JSON.stringify(checkpoint.newlyAttributedFillIds) ||
    (added.length === 0 && checkpoint.cycleDisposition !== 'RECONCILED_AND_CHECKPOINTED')
  )
    throw new Error('BTC_RESYNC_CHECKPOINT_CHAIN_NEW_FILL_MISMATCH');
  return checkpoint as unknown as decibel_authenticated_btc_resync_checkpoint_v2;
}
/** Pure recovery planning. Authenticated facts must be normalized by the existing reader.
 * No journal/session mutation, no inferred ownership or terminal ACK from FLAT.
 */
export function planDecibelHistoricalFillRecoveryV1(
  input: Readonly<{
    baseline: unknown;
    fragments: readonly Readonly<{
      executionId: string;
      canonicalFillId?: string;
      fillId: string;
      orderId: string;
      clientOrderId: string | null;
      action: 'OpenLong' | 'CloseShort' | 'OpenShort' | 'CloseLong';
      quantity: number;
      price: number;
      feeUsd: number;
      timestamp: number;
      transactionVersion: string;
      terminal: Readonly<{
        status: string;
        remaining: number;
        orderId: string;
        clientOrderId: string | null;
        timestamp: number;
      }> | null;
      candidates: readonly Readonly<{
        intentId: string;
        sessionId: string | null;
        side: 'BUY' | 'SELL';
        quantity: number;
      }>[];
    }>[];
  }>,
) {
  const baseline = validateDecibelAuthenticatedBtcResyncCheckpointV1(input.baseline);
  const seen = new Map<string, string>();
  const records = [];
  let inventory: number = baseline.currentPositionBase;
  for (const fragment of [...input.fragments].sort(
    (a, b) => a.timestamp - b.timestamp || a.executionId.localeCompare(b.executionId),
  )) {
    const encoded = JSON.stringify(fragment);
    const previous = seen.get(fragment.executionId);
    if (previous !== undefined) {
      if (previous !== encoded) throw new Error('HISTORY_EXECUTION_IDENTITY_CONFLICT');
      continue;
    }
    seen.set(fragment.executionId, encoded);
    if (
      !['OpenLong', 'CloseShort', 'OpenShort', 'CloseLong'].includes(fragment.action) ||
      !fragment.executionId ||
      !fragment.fillId ||
      !fragment.orderId ||
      !/^\d+$/.test(fragment.transactionVersion) ||
      BigInt(fragment.transactionVersion) <= 0n ||
      !Number.isSafeInteger(fragment.timestamp) ||
      fragment.timestamp <= baseline.resyncTimestamp ||
      ![fragment.quantity, fragment.price].every((v) => Number.isFinite(v) && v > 0) ||
      !Number.isFinite(fragment.feeUsd)
    )
      throw new Error('HISTORY_FILL_PROVENANCE_INVALID');
    if (fragment.canonicalFillId !== undefined) {
      try {
        const key: unknown = JSON.parse(fragment.canonicalFillId);
        if (
          !Array.isArray(key) ||
          key.length !== 3 ||
          key[0] !== fragment.orderId ||
          key[1] !== fragment.fillId ||
          typeof key[2] !== 'string'
        )
          throw new Error('key');
        const raw: unknown = JSON.parse(key[2]);
        if (
          !Array.isArray(raw) ||
          raw.length !== 13 ||
          raw[3] !== fragment.fillId ||
          raw[4] !== fragment.orderId ||
          raw[5] !== fragment.clientOrderId ||
          String(raw[6]) !== fragment.transactionVersion ||
          raw[7] !== fragment.timestamp ||
          raw[8] !== fragment.action ||
          raw[9] !== fragment.quantity ||
          raw[10] !== fragment.price ||
          typeof raw[11] !== 'number' ||
          typeof raw[12] !== 'boolean' ||
          (raw[12] ? -raw[11] : raw[11]) !== fragment.feeUsd
        )
          throw new Error('fragment');
      } catch {
        throw new Error('HISTORY_CANONICAL_FILL_PROVENANCE_CONFLICT');
      }
    }
    const side =
      fragment.action === 'OpenLong' || fragment.action === 'CloseShort' ? 'BUY' : 'SELL';
    inventory = Number(
      (inventory + (side === 'BUY' ? fragment.quantity : -fragment.quantity)).toFixed(12),
    );
    const owner = fragment.candidates.length === 1 ? fragment.candidates[0] : undefined;
    const terminal = fragment.terminal;
    const blockers: string[] = [];
    if (!owner)
      blockers.push(
        fragment.candidates.length ? 'AMBIGUOUS_INTENT_ATTRIBUTION' : 'MISSING_INTENT_ATTRIBUTION',
      );
    else if (!owner.sessionId || owner.side !== side || fragment.quantity > owner.quantity + 1e-12)
      blockers.push('SESSION_FILL_IDENTITY_CONFLICT');
    if (
      !terminal ||
      !['Filled', 'Cancelled'].includes(terminal.status) ||
      terminal.remaining !== 0 ||
      terminal.orderId !== fragment.orderId ||
      terminal.clientOrderId !== fragment.clientOrderId ||
      terminal.timestamp < fragment.timestamp
    )
      blockers.push('TERMINAL_ORDER_PROVENANCE_REQUIRED');
    records.push(
      Object.freeze({
        ...fragment,
        side,
        intentId: owner?.intentId ?? null,
        sessionId: owner?.sessionId ?? null,
        executedVolumeUsd: fragment.quantity * fragment.price,
        blockers: Object.freeze(blockers),
      }),
    );
  }
  for (const record of records) {
    const owner = record.candidates.length === 1 ? record.candidates[0] : undefined;
    if (
      owner &&
      records.filter((r) => r.orderId === record.orderId).reduce((sum, r) => sum + r.quantity, 0) >
        owner.quantity + 1e-12
    )
      throw new Error('HISTORY_ORDER_FILL_QUANTITY_CONFLICT');
  }
  return Object.freeze({
    baselineHash: baseline.checkpointBodyHashSha256,
    inventory,
    records: Object.freeze(records),
    ready: records.every((r) => r.blockers.length === 0),
  });
}
