import { describe, expect, it } from 'vitest';
import {
  DECIBEL_GAS_BALANCE_REFRESH_MS_V1,
  DECIBEL_GAS_ENTRY_RESERVE_APT_V1,
  createDecibelIdleGasStatusV1,
  getDecibelGasEntryBlockerV1,
} from '../src/risk/decibel_gas_reserve_v1.js';
import { DECIBEL_PRODUCTION_MAX_GAS_AMOUNT_V1 } from '../src/decibel_external_production_executor_v1.js';

describe('gas reserve for protection', () => {
  it('keeps room for five submissions at the minimum gas price', () => {
    expect(DECIBEL_GAS_ENTRY_RESERVE_APT_V1).toBeCloseTo(
      (5 * DECIBEL_PRODUCTION_MAX_GAS_AMOUNT_V1 * 100) / 1e8,
      12,
    );
  });

  it('blocks entries only for a known balance below the reserve', () => {
    expect(getDecibelGasEntryBlockerV1(0.05)).toBe('ENTRY_GAS_BALANCE_LOW');
    expect(getDecibelGasEntryBlockerV1(0.1995)).toBeNull();
    expect(getDecibelGasEntryBlockerV1(null)).toBeNull();
    expect(getDecibelGasEntryBlockerV1(Number.NaN)).toBeNull();
  });
});

describe('gas status without a session', () => {
  const setUp = () => {
    const state = { idle: true, now: 1_000, apt: 0.5 as number | null, fail: false, reads: 0 };
    const Status = createDecibelIdleGasStatusV1({
      isIdle: () => state.idle,
      now: () => state.now,
      readBalanceApt: () => {
        state.reads += 1;
        if (state.fail) return Promise.reject(new Error('OUTAGE'));
        return Promise.resolve(state.apt);
      },
    });
    const next = async (): Promise<string | null> => {
      state.now += DECIBEL_GAS_BALANCE_REFRESH_MS_V1;
      await Status.tick();
      return Status.getBlocker();
    };
    return { state, Status, next };
  };

  it('warns when the gas runs low and clears after a top up', async () => {
    const { state, next } = setUp();
    expect(await next()).toBeNull();
    state.apt = 0.05;
    expect(await next()).toBe('ENTRY_GAS_BALANCE_LOW');
    state.fail = true;
    expect(await next()).toBe('ENTRY_GAS_BALANCE_LOW');
    state.fail = false;
    state.apt = 0.5;
    expect(await next()).toBeNull();
  });

  it('reads once per interval, never during a session, and at once after it', async () => {
    const { state, Status, next } = setUp();
    state.apt = 0.05;
    await next();
    await Status.tick();
    expect(state.reads).toBe(1);
    state.idle = false;
    expect(await next()).toBeNull();
    expect(state.reads).toBe(1);
    state.idle = true;
    expect(Status.getBlocker()).toBeNull();
    await Status.tick();
    expect(state.reads).toBe(2);
    expect(Status.getBlocker()).toBe('ENTRY_GAS_BALANCE_LOW');
  });
});
