import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDecibelExecutionIntentV1 } from '../src/execution/decibel_execution_intent_v1.js';
import { decibel_execution_lifecycle_journal_v1 } from '../src/execution/decibel_execution_lifecycle_journal_v1.js';
import { decibel_execution_lifecycle_v1 } from '../src/execution/decibel_execution_lifecycle_v1.js';
import {
  loadDecibelProductionExecutorV1,
  parseDecibelProductionExecutionConfigV1,
} from '../src/execution/decibel_production_execution_v1.js';
import {
  decibel_production_executor_gate_v1,
  type DecibelProductionExecutionExecutorV1,
} from '../src/execution/decibel_production_executor_handoff_v1.js';
import { resolveDecibelExternalOrderNeutralizationV1 } from '../src/execution/decibel_production_live_state_source_v1.js';
const intent = () =>
  buildDecibelExecutionIntentV1({
    sessionId: 's',
    cycleSequence: 1,
    action: 'PLACE',
    market: 'BTC/USD',
    side: 'BUY',
    price: 100,
    quantity: 0.1,
    tickSize: 0.1,
    lotSize: 0.01,
    clientOrderId: 'c',
    knownVenueOrderId: null,
    sourceStateHash: 'state',
    strategyDecisionHash: 'decision',
    createdAt: 1,
  });
describe('Decibel production execution V1', () => {
  it('releases the canary latch only after authenticated reconciliation', async () => {
    const external: DecibelProductionExecutionExecutorV1 = {
      placePostOnlyLimit: () =>
        Promise.resolve({ outcome: 'PLACE_ACKNOWLEDGED', venueOrderId: 'venue-one' }),
      cancelExactOrder: () => Promise.resolve({ outcome: 'CANCEL_CONFIRMED' }),
    };
    const gate = new decibel_production_executor_gate_v1(external, {
      executorEnabled: true,
      releaseStage: 'CANARY',
    });
    const place = intent();
    if (place.action !== 'PLACE') throw new Error('TEST_PLACE_INTENT_BUILD_FAILED');
    await expect(gate.placePostOnlyLimit(place)).resolves.toMatchObject({
      outcome: 'PLACE_ACCEPTED',
    });
    await expect(gate.placePostOnlyLimit(place)).rejects.toThrow('CANARY_HALT_FOR_RECONCILIATION');
    gate.acknowledgeAuthenticatedReconciliation();
    await expect(gate.placePostOnlyLimit(place)).resolves.toMatchObject({
      outcome: 'PLACE_ACCEPTED',
    });
  });
  it('fails closed without an external module', async () => {
    await expect(loadDecibelProductionExecutorV1(null)).rejects.toThrow(
      'PRODUCTION_EXECUTOR_MODULE_NOT_CONFIGURED',
    );
  });
  it('loads a conforming external fake module', async () => {
    const modulePath = join(mkdtempSync(join(tmpdir(), 'production-executor-')), 'executor.mjs');
    writeFileSync(
      modulePath,
      "export function createDecibelProductionExecutorV1() { return { placePostOnlyLimit: async () => ({ outcome: 'PLACE_ACKNOWLEDGED' }), cancelExactOrder: async () => ({ outcome: 'CANCEL_CONFIRMED' }) }; }\n",
    );
    const executor = await loadDecibelProductionExecutorV1(modulePath);
    expect(typeof executor.placePostOnlyLimit).toBe('function');
  });
  it('defaults the release stage to DISABLED', () => {
    expect(
      parseDecibelProductionExecutionConfigV1({ DECIBEL_EXECUTION_MODE: 'production' }),
    ).toMatchObject({ releaseStage: 'DISABLED', executorEnabled: false, dryRun: false });
  });

  it('treats an authenticated external cancellation as terminal during startup recovery', () => {
    expect(
      resolveDecibelExternalOrderNeutralizationV1({
        terminalState: 'CANCELLED',
        remainingQuantity: 0,
        authenticatedFilledQuantity: 0,
      }),
    ).toBe('CANCELLED_EXTERNALLY');
    expect(
      resolveDecibelExternalOrderNeutralizationV1({
        terminalState: 'CANCELLED',
        remainingQuantity: 0,
        authenticatedFilledQuantity: 0.00001,
      }),
    ).toBe('EXTERNALLY_NEUTRALIZED');
    const path = join(mkdtempSync(join(tmpdir(), 'external-cancel-')), 'journal.sqlite');
    const journal = new decibel_execution_lifecycle_journal_v1(path);
    const value = intent();
    journal.prepare(value);
    journal.transition(value.intentId, 'ACKNOWLEDGED', 2, 'venue-order');
    const lifecycle = new decibel_execution_lifecycle_v1(
      journal,
      {
        placePostOnlyLimit: () => Promise.reject(new Error('UNREACHED')),
        cancelExactOrder: () => Promise.reject(new Error('UNREACHED')),
      },
      {
        maxPlaceAttemptsPerMinute: 1,
        maxCancelAttemptsPerMinute: 1,
        maxTotalMutationAttemptsPerMinute: 1,
        maxConsecutiveUnknownOutcomes: 1,
      },
    );
    expect(lifecycle.recover()).toEqual([{ intentId: value.intentId, action: 'RECONCILE_ONLY' }]);
    expect(lifecycle.reconcile(value.intentId, 'CANCELLED_EXTERNALLY', 3)).toEqual({
      nextAction: 'PLACE_ALLOWED',
    });
    expect(journal.get(value.intentId)?.status).toBe('CANCELLED_EXTERNALLY');
    expect(lifecycle.recover()).toEqual([]);
    journal.close();
  });
});
