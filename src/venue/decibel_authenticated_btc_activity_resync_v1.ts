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
