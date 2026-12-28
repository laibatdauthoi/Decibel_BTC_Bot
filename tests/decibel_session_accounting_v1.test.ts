import { makeDecibelActivityBaselineFixtureV1 } from './fixtures/decibel_activity_baseline_fixture_v1.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildDecibelExecutionIntentV1,
  execution_preflight_rejection_v1,
} from '../src/execution/decibel_execution_intent_v1.js';
import { decibel_execution_lifecycle_journal_v1 } from '../src/execution/decibel_execution_lifecycle_journal_v1.js';
import { decibel_execution_lifecycle_v1 } from '../src/execution/decibel_execution_lifecycle_v1.js';
import { decibel_operator_settings_store_v1 } from '../src/session/decibel_operator_settings_v1.js';
import { decibel_production_session_store_v1 } from '../src/session/decibel_production_session_v1.js';
import { decibel_production_session_controller_v1 } from '../src/session/decibel_production_session_controller_v1.js';
import {
  createDecibelActualFillLedgerV1,
  applyDecibelActualFillTruthV1,
  applyDecibelExternalCloseV1,
} from '../src/execution/decibel_actual_fill_truth_v1.js';
import { deriveDecibelEntryCycleV1 } from '../src/strategy/decibel_entry_cycle_v1.js';
import {
  selectDecibelSessionExternalClosesV1,
  selectDecibelSubmissionSessionStateV1,
  synchronizeDecibelSessionAccountingV1,
  requestDecibelSessionMaxLossUnwindV1,
  requestDecibelSessionTargetUnwindV1,
  getDecibelSessionTargetTerminalReasonV1,
  isDecibelTargetUnwindReasonV1,
} from '../src/session/decibel_session_accounting_v1.js';
import { deriveDecibelEntryCycleV1 } from '../src/strategy/decibel_entry_cycle_v1.js';
import {
  buildStrategyFillLedger,
  aggregateDecibelTradeHistoryFragmentsV1,
  decibel_production_live_state_source_v1,
  type DecibelProductionLiveAuthenticatedReaderV1,
} from '../src/execution/decibel_production_live_state_source_v1.js';
import { DECIBEL_BTC_USD_MARKET_ADDRESS_V1 as market } from '../src/shared/decibel_btc_market_v1.js';

async function createFixture(target = 50) {
  const root = mkdtempSync(join(tmpdir(), 'session-target-'));
  const Settings = new decibel_operator_settings_store_v1(join(root, 'settings.json'), {
    capitalToUseUsd: 8,
    maxLossUsd: 2,
    targetMakerVolumeUsd: target,
    orderNotionalUsd: 10,
    maxPositionUsd: 50,
  });
  const path = join(root, 'journal.sqlite');
  const Journal = new decibel_execution_lifecycle_journal_v1(path);
  const Sessions = new decibel_production_session_store_v1(join(root, 'sessions.sqlite'));
  const stop = vi.fn(() =>
    Promise.resolve({ safeToEnd: false, blocker: 'AWAITING_AUTHENTICATED_RECONCILIATION' }),
  );
  const Owner = { pid: process.pid, instanceId: 'test-owner' };
  const start = vi.fn(() => Promise.resolve({ stop }));
  const Controller = new decibel_production_session_controller_v1(
    Sessions,
    Settings,
    start,
    () => 1_000,
    undefined,
    undefined,
    Owner,
  );
  const session = await Controller.start(0);
  const intent = buildDecibelExecutionIntentV1({
    sessionId: session.sessionId,
    cycleSequence: 1,
    action: 'PLACE',
    market: 'BTC/USD',
    side: 'BUY',
    price: 100_000,
    quantity: 0.001,
    tickSize: 0.1,
    lotSize: 0.00001,
    clientOrderId: `d1b${'a'.repeat(29)}`,
    knownVenueOrderId: null,
    sourceStateHash: 'source',
    strategyDecisionHash: 'decision',
    createdAt: 1_000,
  });
  Journal.prepare(intent);
  Journal.transition(intent.intentId, 'ACKNOWLEDGED', 1_001, 'venue');
  const empty = createDecibelActualFillLedgerV1([
    {
      venueOrderId: 'venue',
      localIntentId: intent.intentId,
      localExecutionRequestId: intent.clientOrderId,
      marketAddress: market,
      side: 'BUY',
      requestedQuantity: 0.001,
    },
  ]);
  const fill = (id: string, usd: number, maker = true) => ({
    venueFillId: id,
    venueOrderId: 'venue',
    localExecutionRequestId: intent.clientOrderId,
    marketAddress: market,
    side: 'BUY' as const,
    executedPrice: 100_000,
    executedBaseQuantity: usd / 100_000,
    executedUsdNotional: 100_000 * (usd / 100_000),
    makerOrTaker: maker ? ('MAKER' as const) : ('TAKER' as const),
    receivedAt: new Date(2_000),
    venueTimestamp: new Date(1_500),
    fee: { availability: 'AVAILABLE' as const, amount: 0, currency: 'USD' },
    rebate: { availability: 'UNAVAILABLE' as const, amount: null, currency: null },
    executionProvenance: 'AUTHENTICATED_OWN_FILL_STREAM' as const,
  });
  return {
    Journal,
    Sessions,
    Controller,
    Settings,
    Owner,
    start,
    session,
    intent,
    empty,
    fill,
    path,
    stop,
  };
}

describe('Fills of an order whose venue id was never recorded', () => {
  const instantFill = async () => {
    const f = await createFixture();
    // Submission timed out, then the order was found filled: APPLIED without a venue id.
    const clientOrderId = `d1s${'b'.repeat(29)}`;
    const close = buildDecibelExecutionIntentV1({
      sessionId: f.session.sessionId,
      cycleSequence: 2,
      action: 'PLACE',
      market: 'BTC/USD',
      side: 'SELL',
      price: 100_000,
      quantity: 0.0005,
      tickSize: 0.1,
      lotSize: 0.00001,
      clientOrderId,
      knownVenueOrderId: null,
      sourceStateHash: 'source-close',
      strategyDecisionHash: 'decision-close',
      createdAt: 1_100,
      reduceOnly: true,
      executionRole: 'INVENTORY_REDUCING_MAKER',
    });
    f.Journal.prepare(close);
    f.Journal.transition(close.intentId, 'SUBMIT_UNKNOWN', 1_101);
    f.Journal.transition(close.intentId, 'APPLIED', 1_102);
    const orders = createDecibelActualFillLedgerV1([
      ...f.empty.orders,
      {
        venueOrderId: 'venue-close',
        localIntentId: close.intentId,
        localExecutionRequestId: clientOrderId,
        marketAddress: market,
        side: 'SELL',
        requestedQuantity: 0.0005,
      },
    ]);
    const opened = applyDecibelActualFillTruthV1(orders, f.fill('open', 50));
    const ledger = applyDecibelActualFillTruthV1(opened, {
      ...f.fill('close', 50),
      venueOrderId: 'venue-close',
      localExecutionRequestId: clientOrderId,
      side: 'SELL',
    });
    return { ...f, close, ledger };
  };

  it('records them by the client order id and frees new entries', async () => {
    const f = await instantFill();
    for (let replay = 0; replay < 2; replay++) {
      const metrics = synchronizeDecibelSessionAccountingV1(
        f.Journal,
        f.ledger,
        f.session.sessionId,
        100_000,
      );
      expect(metrics.fillCount).toBe(2);
      expect(metrics.totalExecutedVolumeUsd).toBe(100);
    }
    expect(f.Journal.get(f.close.intentId)?.venueOrderId).toBe('venue-close');
    expect(
      deriveDecibelEntryCycleV1(f.Journal.getSessionEntryCycleFills(f.session.sessionId), 0)
        .blocker,
    ).toBeNull();
  });

  it('never binds another side, another session or an order that already has an id', async () => {
    const f = await instantFill();
    const bind = (overrides: object) =>
      f.Journal.bindPlaceVenueOrderId({
        sessionId: f.session.sessionId,
        clientOrderId: f.close.clientOrderId,
        side: 'SELL',
        venueOrderId: 'venue-close',
        ...overrides,
      });
    expect(bind({ side: 'BUY' })).toBe(false);
    expect(bind({ sessionId: 'other-session' })).toBe(false);
    expect(bind({ clientOrderId: f.intent.clientOrderId, side: 'BUY' })).toBe(false);
    expect(bind({})).toBe(true);
    expect(bind({ venueOrderId: 'another' })).toBe(false);
  });
});

describe('Session Max Loss unwind', () => {
  const makeLoop = () => {
    let requested = false;
    const requestSessionUnwind = vi.fn(() => {
      requested = true;
    });
    return { isSessionUnwindRequested: () => requested, requestSessionUnwind };
  };

  it('latches the live loop into the canonical unwind, not only the durable session', async () => {
    const f = await createFixture();
    const Loop = makeLoop();
    expect(
      requestDecibelSessionMaxLossUnwindV1(f.Controller, Loop, f.session.sessionId, null),
    ).toBe(false);
    expect(Loop.requestSessionUnwind).not.toHaveBeenCalled();
    expect(f.Sessions.getActive()?.status).toBe('RUNNING');
    for (let i = 0; i < 3; i++)
      expect(
        requestDecibelSessionMaxLossUnwindV1(
          f.Controller,
          Loop,
          f.session.sessionId,
          'SESSION_MAX_LOSS_REACHED',
        ),
      ).toBe(true);
    expect(f.Sessions.getActive()).toMatchObject({
      status: 'STOPPING',
      unwindReason: 'MAX_LOSS_REACHED',
    });
    // Requested once: repeating it every cycle must not reset unwind completion.
    expect(Loop.requestSessionUnwind).toHaveBeenCalledTimes(1);
    expect(f.stop).not.toHaveBeenCalled();
  });

  it('overrides a target drain that was already requested', async () => {
    const f = await createFixture(50);
    const reached = applyDecibelActualFillTruthV1(f.empty, f.fill('target', 50));
    const metrics = synchronizeDecibelSessionAccountingV1(
      f.Journal,
      reached,
      f.session.sessionId,
      100_000,
    );
    expect(requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, metrics)).toBe(
      true,
    );
    const Loop = makeLoop();
    expect(
      requestDecibelSessionMaxLossUnwindV1(
        f.Controller,
        Loop,
        f.session.sessionId,
        'SESSION_MAX_LOSS_REACHED',
      ),
    ).toBe(true);
    expect(f.Sessions.getActive()?.unwindReason).toBe('MAX_LOSS_REACHED');
    expect(Loop.requestSessionUnwind).toHaveBeenCalledTimes(1);
  });

  it('does nothing for another session', async () => {
    const f = await createFixture();
    const Loop = makeLoop();
    expect(
      requestDecibelSessionMaxLossUnwindV1(
        f.Controller,
        Loop,
        'session-other',
        'SESSION_MAX_LOSS_REACHED',
      ),
    ).toBe(false);
    expect(Loop.requestSessionUnwind).not.toHaveBeenCalled();
    expect(f.Sessions.getActive()?.status).toBe('RUNNING');
  });
});

describe('Position closed by hand', () => {
  const close = (quantity: number, price = 99_000, side: 'BUY' | 'SELL' = 'SELL', at = 3_000) => ({
    venueFillId: `hand-${at}`,
    venueOrderId: `hand-order-${at}`,
    marketAddress: market,
    side,
    executedPrice: price,
    executedBaseQuantity: quantity,
    executedUsdNotional: price * quantity,
    makerOrTaker: 'TAKER' as const,
    receivedAt: new Date(at),
    venueTimestamp: new Date(at),
    fee: { availability: 'AVAILABLE' as const, amount: 0.02, currency: 'USD' },
    rebate: { availability: 'UNAVAILABLE' as const, amount: null, currency: null },
    executionProvenance: 'AUTHENTICATED_OWN_FILL_STREAM' as const,
  });
  const cycle = (
    f: Awaited<ReturnType<typeof createFixture>>,
    metrics: ReturnType<typeof synchronizeDecibelSessionAccountingV1>,
    position: number,
  ) =>
    deriveDecibelEntryCycleV1(
      [...f.Journal.getSessionEntryCycleFills(f.session.sessionId), ...metrics.externalCloses].sort(
        (left, right) => left.timestamp - right.timestamp,
      ),
      position,
    ).blocker;

  it('books the loss and its fee, keeps the target volume, and lets the bot trade on', async () => {
    const f = await createFixture();
    const opened = applyDecibelActualFillTruthV1(f.empty, f.fill('open', 50));
    const sync = (ledger: typeof opened) =>
      synchronizeDecibelSessionAccountingV1(f.Journal, ledger, f.session.sessionId, 99_500);
    const before = sync(opened);
    expect(before.totalExecutedVolumeUsd).toBe(50);
    // The defect: the position is gone and the bot's own fills still say it is long.
    expect(cycle(f, before, 0)).toBe('ENTRY_CYCLE_FILL_HISTORY_RECONCILIATION_REQUIRED');

    const closed = applyDecibelExternalCloseV1(opened, close(0.0005));
    expect(closed.inventoryBase).toBe(0);
    expect(closed.actualExternalMakerVolumeUsd).toBe(opened.actualExternalMakerVolumeUsd);
    const after = sync(closed);
    expect(after.pnlUsd).toBeCloseTo(0.0005 * -1_000 - 0.02);
    expect(after.totalExecutedVolumeUsd).toBe(50);
    expect(after.fillCount).toBe(before.fillCount);
    expect(cycle(f, after, 0)).toBeNull();
    // Reading the same history again changes nothing.
    expect(sync(closed)).toEqual(after);
  });

  it('follows a partial close and keeps the rest of the position known', async () => {
    const f = await createFixture();
    const opened = applyDecibelActualFillTruthV1(f.empty, f.fill('open', 50));
    const partial = applyDecibelExternalCloseV1(opened, close(0.0002));
    expect(partial.inventoryBase).toBe(0.0003);
    const metrics = synchronizeDecibelSessionAccountingV1(
      f.Journal,
      partial,
      f.session.sessionId,
      100_000,
    );
    expect(metrics.exitAccounting?.inventoryBase).toBeCloseTo(0.0003);
    expect(cycle(f, metrics, 0.0003)).toBeNull();
  });

  it('does not adopt an open, an oversized close or a close of another position', async () => {
    const f = await createFixture();
    const opened = applyDecibelActualFillTruthV1(f.empty, f.fill('open', 50));
    expect(applyDecibelExternalCloseV1(opened, close(0.0005, 99_000, 'BUY'))).toBe(opened);
    expect(applyDecibelExternalCloseV1(opened, close(0.0006))).toBe(opened);
    expect(applyDecibelExternalCloseV1(f.empty, close(0.0005))).toBe(f.empty);
  });

  it('assigns a close only to the session that held the position', () => {
    const fills = [{ side: 'BUY' as const, quantity: 0.0005, timestamp: 2_000 }];
    const at = (timestamp: number) => ({ side: 'SELL' as const, quantity: 0.0005, timestamp });
    expect(selectDecibelSessionExternalClosesV1(fills, [at(1_000), at(3_000), at(4_000)])).toEqual([
      at(3_000),
    ]);
  });

  it('finds the close in the venue history, by its action and foreign client id', () => {
    const baseline = {
      ...makeDecibelActivityBaselineFixtureV1(),
      fillIds: [],
      reconciledAccountFillIds: ['settled'],
      venueOrderId: 'none',
    } as unknown as Parameters<typeof buildStrategyFillLedger>[4];
    const trade = (
      id: string,
      action: 'OpenLong' | 'CloseLong',
      at: number,
      clientOrderId?: string,
    ) => ({
      action,
      account: 'sub',
      market,
      source: 'OrderFill' as const,
      trade_id: id,
      size: 0.0005,
      price: 100_000,
      fee_amount: 0.01,
      is_rebate: false,
      order_id: `order-${id}`,
      transaction_unix_ms: at,
      ...(clientOrderId === undefined ? {} : { client_order_id: clientOrderId }),
    });
    const bot = `d1b${'a'.repeat(29)}`;
    const orders = [
      { order_id: 'order-open', client_order_id: bot, market, is_buy: true, orig_size: 0.0005 },
    ] as unknown as Parameters<typeof buildStrategyFillLedger>[0];
    const build = (closes: readonly ReturnType<typeof trade>[]) =>
      buildStrategyFillLedger(
        orders,
        [trade('open', 'OpenLong', 1_000, bot), ...closes],
        market,
        9_000,
        baseline,
      );
    expect(build([]).inventoryBase).toBe(0.0005);
    const byHand = build([trade('hand', 'CloseLong', 2_000, '1192')]);
    expect(byHand.inventoryBase).toBe(0);
    expect(byHand.fills.at(-1)).toMatchObject({ external: true, side: 'SELL' });
    // Activity the baseline already settled, and opens by hand, stay out.
    expect(build([trade('settled', 'CloseLong', 2_000)]).inventoryBase).toBe(0.0005);
    expect(build([trade('hand', 'OpenLong', 2_000)]).inventoryBase).toBe(0.0005);
  });
});

describe('Fixed session maker target', () => {
  it.each([50, 51])(
    'automatically requests canonical unwind at $%s and counts partial fills exactly once',
    async (total) => {
      const f = await createFixture();
      const partial = applyDecibelActualFillTruthV1(f.empty, f.fill('partial-1', 24));
      const before = synchronizeDecibelSessionAccountingV1(
        f.Journal,
        partial,
        f.session.sessionId,
        100_000,
      );
      expect(before.makerVolumeUsd).toBe(24);
      expect(requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, before)).toBe(
        false,
      );
      const reached = applyDecibelActualFillTruthV1(partial, f.fill('partial-2', total - 24));
      for (let i = 0; i < 2; i++) {
        const metrics = synchronizeDecibelSessionAccountingV1(
          f.Journal,
          reached,
          f.session.sessionId,
          100_000,
        );
        expect(metrics.makerVolumeUsd).toBeCloseTo(total, 10);
        expect(metrics.fillCount).toBe(2);
        expect(
          requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, metrics),
        ).toBe(true);
      }
      expect(f.Sessions.getActive()).toMatchObject({
        status: 'STOPPING',
        unwindReason: 'TARGET_VOLUME_REACHED',
      });
      expect(f.stop).not.toHaveBeenCalled();
      // A fill arriving while CANCEL is outstanding is still part of this session.
      const late = applyDecibelActualFillTruthV1(reached, f.fill('cancel-race-fill', 3));
      const final = synchronizeDecibelSessionAccountingV1(
        f.Journal,
        late,
        f.session.sessionId,
        100_000,
      );
      expect(final.makerVolumeUsd).toBeCloseTo(total + 3, 10);
      f.Sessions.updateActiveAccounting(f.session.sessionId, final.makerVolumeUsd, final.fillCount);
      expect(f.Sessions.getActive()?.makerVolumeUsd).toBeCloseTo(total + 3, 10);
      f.Journal.close();
      const Restarted = new decibel_execution_lifecycle_journal_v1(f.path);
      const recovered = synchronizeDecibelSessionAccountingV1(
        Restarted,
        f.empty,
        f.session.sessionId,
        100_000,
      );
      expect(recovered.makerVolumeUsd).toBeCloseTo(total + 3, 10);
      const Controller = new decibel_production_session_controller_v1(
        f.Sessions,
        f.Settings,
        f.start,
        () => 3_000,
        undefined,
        undefined,
        f.Owner,
      );
      await Controller.recoverStartup();
      expect(requestDecibelSessionTargetUnwindV1(Controller, f.session.sessionId, recovered)).toBe(
        true,
      );
      expect(f.Sessions.getActive()?.status).toBe('STOPPING');
      // The runtime calls completion only after cancel/reconciliation is authenticated.
      const accounting = {
        makerVolumeUsd: recovered.makerVolumeUsd,
        fillCount: recovered.fillCount,
        finalPositionBase: 0,
        unresolvedExecutionCount: 0,
      };
      expect(
        Controller.completeUnwind(f.session.sessionId, accounting, 'TARGET_VOLUME_REACHED').status,
      ).toBe('ENDED');
      expect(
        Controller.completeUnwind(f.session.sessionId, accounting, 'TARGET_VOLUME_REACHED').status,
      ).toBe('ENDED');
      expect(f.stop).not.toHaveBeenCalled();
      Restarted.close();
      f.Sessions.close();
    },
  );

  it.each([
    [25, 25],
    [50, 0],
    [0, 50],
  ])('ends V2 at maker $%s + taker $%s and keeps unwind IOC admissible', async (maker, taker) => {
    const f = await createFixture();
    const ioc = buildDecibelExecutionIntentV1({
      ...f.intent,
      cycleSequence: 2,
      side: 'SELL',
      clientOrderId: `d1s${'b'.repeat(29)}`,
      knownVenueOrderId: null,
      executionRole: 'SESSION_UNWIND_IOC',
      reduceOnly: true,
      timeInForce: 'ImmediateOrCancel',
    });
    f.Journal.prepare(ioc);
    f.Journal.transition(ioc.intentId, 'ACKNOWLEDGED', 1_001, 'ioc');
    let ledger = createDecibelActualFillLedgerV1([
      ...f.empty.orders,
      {
        venueOrderId: 'ioc',
        localIntentId: ioc.intentId,
        localExecutionRequestId: ioc.clientOrderId,
        marketAddress: market,
        side: 'SELL',
        requestedQuantity: 0.001,
      },
    ]);
    if (maker > 0)
      ledger = applyDecibelActualFillTruthV1(ledger, f.fill('shared-execution', maker));
    if (taker > 0)
      ledger = applyDecibelActualFillTruthV1(ledger, {
        ...f.fill('shared-execution', taker),
        venueOrderId: 'ioc',
        localExecutionRequestId: ioc.clientOrderId,
        side: 'SELL',
      });
    for (let replay = 0; replay < 2; replay++) {
      const metrics = synchronizeDecibelSessionAccountingV1(
        f.Journal,
        ledger,
        f.session.sessionId,
        100_000,
      );
      expect(metrics.makerVolumeUsd).toBe(maker);
      expect(metrics.takerVolumeUsd).toBe(taker);
      expect(metrics.totalExecutedVolumeUsd).toBe(50);
      expect(requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, metrics)).toBe(
        true,
      );
    }
    expect(f.Sessions.getActive()?.status).toBe('STOPPING');
    ledger = applyDecibelActualFillTruthV1(ledger, {
      ...f.fill('late-unwind-fill', 5),
      venueOrderId: 'ioc',
      localExecutionRequestId: ioc.clientOrderId,
      side: 'SELL',
    });
    const final = synchronizeDecibelSessionAccountingV1(
      f.Journal,
      ledger,
      f.session.sessionId,
      100_000,
    );
    expect(final.totalExecutedVolumeUsd).toBe(55);
    f.Sessions.updateActiveAccounting(
      f.session.sessionId,
      final.makerVolumeUsd,
      final.fillCount,
      final.takerVolumeUsd,
      final.totalExecutedVolumeUsd,
    );
    f.Journal.close();
    const Restarted = new decibel_execution_lifecycle_journal_v1(f.path);
    const recovered = synchronizeDecibelSessionAccountingV1(
      Restarted,
      f.empty,
      f.session.sessionId,
      100_000,
    );
    expect(recovered.totalExecutedVolumeUsd).toBe(55);
    expect(recovered.totalExecutedVolumeUsd).toBe(
      recovered.makerVolumeUsd + recovered.takerVolumeUsd,
    );
    expect(f.Sessions.getActive()?.totalExecutedVolumeUsd).toBe(55);
    const executor = {
      placePostOnlyLimit: vi.fn(),
      placeReduceOnlyImmediateOrCancel: vi.fn(),
      cancelExactOrder: vi.fn(),
    };
    const Lifecycle = new decibel_execution_lifecycle_v1(
      Restarted,
      executor,
      {
        maxPlaceAttemptsPerMinute: 10,
        maxCancelAttemptsPerMinute: 10,
        maxTotalMutationAttemptsPerMinute: 20,
        maxConsecutiveUnknownOutcomes: 1,
      },
      () => 3_000,
      (intent) => {
        if (
          intent.action === 'PLACE' &&
          !(intent.reduceOnly && intent.executionRole === 'SESSION_UNWIND_IOC')
        )
          throw new execution_preflight_rejection_v1('SESSION_TARGET_OR_UNWIND_PLACE_BLOCKED');
      },
    );
    await expect(Lifecycle.submit(f.intent, { now: 3_000 })).rejects.toMatchObject({
      rejectionCode: 'SESSION_TARGET_OR_UNWIND_PLACE_BLOCKED',
    });
    expect(executor.placePostOnlyLimit).not.toHaveBeenCalled();
    expect(Restarted.mutationAttemptsSince(0)).toBe(0);
    const accounting = { ...final, finalPositionBase: 0, unresolvedExecutionCount: 0 };
    expect(
      f.Controller.completeUnwind(f.session.sessionId, accounting, 'TARGET_VOLUME_REACHED').status,
    ).toBe('ENDED');
    expect(
      f.Controller.completeUnwind(f.session.sessionId, accounting, 'TARGET_VOLUME_REACHED')
        .totalExecutedVolumeUsd,
    ).toBe(55);
    Restarted.close();
    f.Sessions.close();
  });

  it('blocks ambiguous historical lineage before inserting any session fills', async () => {
    const f = await createFixture();
    try {
      const duplicate = buildDecibelExecutionIntentV1({
        ...f.intent,
        cycleSequence: 2,
        sourceStateHash: 'second',
        createdAt: 1001,
        knownVenueOrderId: null,
      });
      f.Journal.prepare(duplicate);
      f.Journal.transition(duplicate.intentId, 'ACKNOWLEDGED', 1002, 'venue');
      const ledger = applyDecibelActualFillTruthV1(f.empty, f.fill('ambiguous', 25));
      expect(() =>
        synchronizeDecibelSessionAccountingV1(f.Journal, ledger, f.session.sessionId, 100000),
      ).toThrow('ATTRIBUTION_AMBIGUOUS');
      expect(f.Journal.getSessionFills(f.session.sessionId)).toHaveLength(0);
      expect(f.Journal.ledger().inventory).toBe(0);
    } finally {
      f.Journal.close();
      f.Sessions.close();
    }
  });
  it('ignores delivery timestamps when replaying the same immutable execution', async () => {
    const f = await createFixture();
    const execution = f.fill('replayed', 25);
    const ledger = applyDecibelActualFillTruthV1(f.empty, execution);
    expect(
      applyDecibelActualFillTruthV1(ledger, { ...execution, receivedAt: new Date(9_000) }),
    ).toBe(ledger);
    expect(() =>
      applyDecibelActualFillTruthV1(ledger, {
        ...execution,
        executedPrice: 200_000,
        executedUsdNotional: 50,
      }),
    ).toThrow('DECIBEL_ACTUAL_FILL_ID_CONFLICT');
    f.Journal.close();
    f.Sessions.close();
  });

  it('excludes fills belonging to another session even if observed during the active session', async () => {
    const f = await createFixture();
    const other = buildDecibelExecutionIntentV1({
      ...f.intent,
      sessionId: 'other-session',
      cycleSequence: 3,
      clientOrderId: `d1b${'c'.repeat(29)}`,
      knownVenueOrderId: null,
    });
    f.Journal.prepare(other);
    f.Journal.transition(other.intentId, 'ACKNOWLEDGED', 1_001, 'other-venue');
    const empty = createDecibelActualFillLedgerV1([
      ...f.empty.orders,
      {
        ...f.empty.orders[0]!,
        venueOrderId: 'other-venue',
        localIntentId: other.intentId,
        localExecutionRequestId: other.clientOrderId,
      },
    ]);
    const ledger = applyDecibelActualFillTruthV1(
      applyDecibelActualFillTruthV1(empty, f.fill('owned', 25)),
      {
        ...f.fill('foreign', 75),
        venueOrderId: 'other-venue',
        localExecutionRequestId: other.clientOrderId,
      },
    );
    const metrics = synchronizeDecibelSessionAccountingV1(
      f.Journal,
      ledger,
      f.session.sessionId,
      100_000,
    );
    expect(metrics.totalExecutedVolumeUsd).toBe(25);
    expect(metrics.fillCount).toBe(1);
    expect(requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, metrics)).toBe(
      false,
    );
    f.Journal.close();
    f.Sessions.close();
  });

  it('counts taker fills toward the V2 target without counting global volume', async () => {
    const f = await createFixture();
    const ledger = applyDecibelActualFillTruthV1(
      applyDecibelActualFillTruthV1(f.empty, f.fill('maker', 49)),
      f.fill('taker', 20, false),
    );
    const metrics = synchronizeDecibelSessionAccountingV1(
      f.Journal,
      { ...ledger, actualExternalMakerVolumeUsd: 999 },
      f.session.sessionId,
      1_000,
      100_000,
    );
    expect(metrics.makerVolumeUsd).toBe(49);
    expect(requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, metrics)).toBe(
      true,
    );
    expect(f.Sessions.getActive()?.status).toBe('STOPPING');
    f.Journal.close();
    f.Sessions.close();
  });

  it('never counts an IOC as maker even when the legacy source labels it MAKER', async () => {
    const f = await createFixture();
    const ioc = buildDecibelExecutionIntentV1({
      ...f.intent,
      cycleSequence: 2,
      clientOrderId: `d1b${'b'.repeat(29)}`,
      knownVenueOrderId: null,
      executionRole: 'SESSION_UNWIND_IOC',
      reduceOnly: true,
      timeInForce: 'ImmediateOrCancel',
    });
    f.Journal.prepare(ioc);
    f.Journal.transition(ioc.intentId, 'ACKNOWLEDGED', 1_001, 'ioc-venue');
    const empty = createDecibelActualFillLedgerV1([
      {
        ...f.empty.orders[0]!,
        venueOrderId: 'ioc-venue',
        localIntentId: ioc.intentId,
        localExecutionRequestId: ioc.clientOrderId,
      },
    ]);
    const ledger = applyDecibelActualFillTruthV1(empty, {
      ...f.fill('ioc-fill', 60),
      venueOrderId: 'ioc-venue',
      localExecutionRequestId: ioc.clientOrderId,
    });
    const metrics = synchronizeDecibelSessionAccountingV1(
      f.Journal,
      ledger,
      f.session.sessionId,
      100_000,
    );
    expect(metrics.makerVolumeUsd).toBe(0);
    expect(metrics.fillCount).toBe(1);
    expect(requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, metrics)).toBe(
      true,
    );
    f.Journal.close();
    f.Sessions.close();
  });

  it('refreshes history independently of account/book and aggregates shared trade_id fragments before deduplication', async () => {
    const f = await createFixture();
    const trade = {
      account: 'subaccount',
      market,
      source: 'OrderFill' as const,
      trade_id: 'shared',
      order_id: 'venue',
      client_order_id: f.intent.clientOrderId,
      price: 100_000,
      size: 0.0002,
      fee_amount: 0,
      is_rebate: false,
      transaction_unix_ms: 1_500,
    };
    let trades = [trade];
    const readTradeHistoryExhaustive = vi.fn(() => Promise.resolve(trades));
    const Reader = {
      readOrderHistory: () => Promise.resolve([]),
      readTradeHistory: () => Promise.resolve([]),
      readOrderHistoryExhaustive: vi.fn(() =>
        Promise.resolve([
          {
            market,
            client_order_id: f.intent.clientOrderId,
            order_id: 'venue',
            orig_size: 0.001,
            price: 100_000,
            is_buy: true,
          },
        ]),
      ),
      readTradeHistoryExhaustive,
    } as unknown as DecibelProductionLiveAuthenticatedReaderV1;
    const Source = new decibel_production_live_state_source_v1(
      Reader,
      { DECIBEL_NETWORK: 'mainnet', DECIBEL_SUBACCOUNT_ADDRESS: 'subaccount' },
      () => 2_000,
      makeDecibelActivityBaselineFixtureV1,
    );
    const first = await Source.readAuthenticatedFillLedger(1_000);
    expect(first.ledger.actualExternalMakerVolumeUsd).toBe(20);
    // An ended session reads only its own window (activity history), never past now.
    await Source.readAuthenticatedFillLedger(1_000, undefined, 1_600);
    expect(readTradeHistoryExhaustive).toHaveBeenLastCalledWith(
      'subaccount',
      1_000,
      1_600,
      expect.anything(),
    );
    await Source.readAuthenticatedFillLedger(1_000, undefined, 9_999);
    expect(readTradeHistoryExhaustive).toHaveBeenLastCalledWith(
      'subaccount',
      1_000,
      2_000,
      expect.anything(),
    );
    const partial = synchronizeDecibelSessionAccountingV1(
      f.Journal,
      first.ledger,
      f.session.sessionId,
      100_000,
    );
    expect(partial.totalExecutedVolumeUsd).toBe(20);
    trades = [trade, trade, { ...trade, size: 0.0003 }];
    const fragments = aggregateDecibelTradeHistoryFragmentsV1(trades);
    expect(fragments).toHaveLength(1);
    expect(fragments[0]?.size).toBe(0.0005);
    const fresh = await Source.readAuthenticatedFillLedger(1_000);
    expect(fresh.ledger.actualExternalMakerVolumeUsd).toBe(50);
    for (let i = 0; i < 2; i++) {
      const metrics = synchronizeDecibelSessionAccountingV1(
        f.Journal,
        fresh.ledger,
        f.session.sessionId,
        100_000,
      );
      expect(metrics.makerVolumeUsd).toBe(50);
      expect(metrics.fillCount).toBe(2);
    }
    const lagging = synchronizeDecibelSessionAccountingV1(
      f.Journal,
      first.ledger,
      f.session.sessionId,
      100_000,
    );
    expect(lagging.totalExecutedVolumeUsd).toBe(50);
    f.Journal.close();
    f.Sessions.close();
  });

  it('rejects a new PLACE at the execution boundary when a fill crosses target during admission', async () => {
    const f = await createFixture();
    const place = vi.fn();
    const Lifecycle = new decibel_execution_lifecycle_v1(
      f.Journal,
      { placePostOnlyLimit: place, cancelExactOrder: vi.fn() },
      {
        maxPlaceAttemptsPerMinute: 10,
        maxCancelAttemptsPerMinute: 10,
        maxTotalMutationAttemptsPerMinute: 20,
        maxConsecutiveUnknownOutcomes: 1,
      },
      () => 2_000,
      async () => {
        await Promise.resolve();
        const reached = applyDecibelActualFillTruthV1(f.empty, f.fill('crossing', 50));
        const metrics = synchronizeDecibelSessionAccountingV1(
          f.Journal,
          reached,
          f.session.sessionId,
          100_000,
        );
        if (requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, metrics))
          throw new execution_preflight_rejection_v1('SESSION_TARGET_OR_UNWIND_PLACE_BLOCKED');
      },
    );
    await expect(Lifecycle.submit(f.intent, { now: 2_000 })).rejects.toMatchObject({
      rejectionCode: 'SESSION_TARGET_OR_UNWIND_PLACE_BLOCKED',
    });
    expect(place).not.toHaveBeenCalled();
    expect(f.Journal.mutationAttemptsSince(0)).toBe(0);
    f.Journal.close();
    f.Sessions.close();
  });
  it('keeps a small remainder open, then persists the target unwind across restart and completion', async () => {
    const f = await createFixture();
    // A remainder below the venue minimum is finished by one more full-size entry.
    expect(
      requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, {
        makerVolumeUsd: 49.78,
        totalExecutedVolumeUsd: 49.78,
      }),
    ).toBe(false);
    const volume = { makerVolumeUsd: 50, totalExecutedVolumeUsd: 50 };
    expect(requestDecibelSessionTargetUnwindV1(f.Controller, f.session.sessionId, volume)).toBe(
      true,
    );
    expect(f.Sessions.getActive()).toMatchObject({
      status: 'STOPPING',
      unwindReason: 'TARGET_VOLUME_REACHED',
    });
    expect(f.stop).not.toHaveBeenCalled();
    const Controller = new decibel_production_session_controller_v1(
      f.Sessions,
      f.Settings,
      f.start,
      () => 3_000,
      undefined,
      undefined,
      f.Owner,
    );
    await Controller.recoverStartup();
    expect(
      requestDecibelSessionTargetUnwindV1(Controller, f.session.sessionId, {
        makerVolumeUsd: 50.1,
        totalExecutedVolumeUsd: 50.1,
      }),
    ).toBe(true);
    expect(f.Sessions.getActive()?.unwindReason).toBe('TARGET_VOLUME_REACHED');
    const accounting = {
      makerVolumeUsd: 50.1,
      takerVolumeUsd: 0,
      totalExecutedVolumeUsd: 50.1,
      fillCount: 3,
      finalPositionBase: 0,
      unresolvedExecutionCount: 0,
    };
    for (let replay = 0; replay < 2; replay++) {
      expect(
        Controller.completeUnwind(f.session.sessionId, accounting, 'TARGET_VOLUME_REACHED'),
      ).toMatchObject({ status: 'ENDED', stopReason: 'TARGET_VOLUME_REACHED' });
    }
    f.Journal.close();
    f.Sessions.close();
  });

  it('reaches the target only when executed volume covers it, never on a small remainder', () => {
    expect(getDecibelSessionTargetTerminalReasonV1(50, 30)).toBe(null);
    expect(getDecibelSessionTargetTerminalReasonV1(50, 49.78)).toBe(null);
    expect(getDecibelSessionTargetTerminalReasonV1(50, 50)).toBe('TARGET_VOLUME_REACHED');
    expect(getDecibelSessionTargetTerminalReasonV1(50, 50.4)).toBe('TARGET_VOLUME_REACHED');
    expect(getDecibelSessionTargetTerminalReasonV1(0, 0)).toBe(null);
  });
});

describe('target unwind reasons', () => {
  it('treats only target reasons as drain-through-TP endings', () => {
    expect(isDecibelTargetUnwindReasonV1('TARGET_VOLUME_REACHED')).toBe(true);
    expect(isDecibelTargetUnwindReasonV1('TARGET_UNREACHABLE_MINIMUM_ORDER')).toBe(true);
    for (const reason of ['SESSION_END', 'MAX_LOSS_REACHED', 'OPERATOR_END', null, undefined])
      expect(isDecibelTargetUnwindReasonV1(reason)).toBe(false);
  });
});

describe('submission session state during a target drain', () => {
  it('decides a reduce-only TP as RUNNING while a target drains, nothing else', () => {
    const draining = { status: 'STOPPING', unwindReason: 'TARGET_VOLUME_REACHED' };
    expect(selectDecibelSubmissionSessionStateV1(draining, true)).toBe('RUNNING');
    expect(
      selectDecibelSubmissionSessionStateV1(
        { status: 'STOPPING', unwindReason: 'TARGET_UNREACHABLE_MINIMUM_ORDER' },
        true,
      ),
    ).toBe('RUNNING');
    // Opening orders, operator END and Max Loss unwinds keep STOPPING.
    expect(selectDecibelSubmissionSessionStateV1(draining, false)).toBe('STOPPING');
    for (const unwindReason of ['SESSION_END', 'MAX_LOSS_REACHED', null])
      expect(
        selectDecibelSubmissionSessionStateV1({ status: 'STOPPING', unwindReason }, true),
      ).toBe('STOPPING');
    expect(
      selectDecibelSubmissionSessionStateV1({ status: 'RUNNING', unwindReason: null }, false),
    ).toBe('RUNNING');
    expect(selectDecibelSubmissionSessionStateV1(null, true)).toBe('RUNNING');
  });
});
