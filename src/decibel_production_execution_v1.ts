import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { type DecibelProductionExecutionExecutorV1 } from './decibel_production_executor_handoff_v1.js';
export type decibel_production_release_stage_v1 = 'DISABLED' | 'CANARY' | 'AUTONOMOUS';
export function parseDecibelProductionExecutionConfigV1(environment: NodeJS.ProcessEnv) {
  const stage = environment.DECIBEL_EXECUTION_RELEASE_STAGE ?? 'DISABLED';
  if (!['DISABLED', 'CANARY', 'AUTONOMOUS'].includes(stage))
    throw new Error('PRODUCTION_RELEASE_STAGE_INVALID');
  return Object.freeze({
    mode: environment.DECIBEL_EXECUTION_MODE,
    releaseStage: stage as decibel_production_release_stage_v1,
    executorEnabled: environment.DECIBEL_EXECUTOR_ENABLED === 'true',
    dryRun: environment.DECIBEL_EXECUTOR_DRY_RUN === 'true',
    modulePath: environment.DECIBEL_PRODUCTION_EXECUTOR_MODULE ?? null,
    canaryEvidenceHash: environment.DECIBEL_RECONCILED_CANARY_EVIDENCE_HASH,
    requiredCanaryEvidenceHash: environment.DECIBEL_REQUIRED_CANARY_EVIDENCE_HASH,
  });
}
export async function loadDecibelProductionExecutorV1(
  modulePath: string | null,
): Promise<DecibelProductionExecutionExecutorV1> {
  if (!modulePath) throw new Error('PRODUCTION_EXECUTOR_MODULE_NOT_CONFIGURED');
  const imported = (await import(pathToFileURL(resolve(modulePath)).href)) as {
    createDecibelProductionExecutorV1?: () => DecibelProductionExecutionExecutorV1;
  };
  if (typeof imported.createDecibelProductionExecutorV1 !== 'function')
    throw new Error('PRODUCTION_EXECUTOR_MODULE_CONTRACT_INVALID');
  const executor = imported.createDecibelProductionExecutorV1();
  if (
    typeof executor.placePostOnlyLimit !== 'function' ||
    typeof executor.cancelExactOrder !== 'function'
  )
    throw new Error('PRODUCTION_EXECUTOR_MODULE_CONTRACT_INVALID');
  return executor;
}
