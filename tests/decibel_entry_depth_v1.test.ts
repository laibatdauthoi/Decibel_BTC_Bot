import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getDecibelAverageDepthImbalanceV1,
  getDecibelEntryDepthBlockersV1,
  mergeDecibelEntrySideBlockersV1,
} from '../src/strategy/decibel_entry_depth_v1.js';
import { decibel_raw_ws_bbo_store_v1 } from '../src/strategy/decibel_adverse_selection_evidence_v1.js';
import { DECIBEL_STRATEGY_POLICY_V1 } from '../src/strategy/decibel_strategy_policy_v1.js';
import {
  classifyDecibelRuntimeConditionV1,
  describeDecibelRuntimeConditionV1,
  isDecibelEntryOnlyReasonV1,
} from '../src/runtime/decibel_runtime_condition_v1.js';

const now = 1_800_000_000_000;
const sample = (ageMs: number, topBookImbalance: number | null) => ({
  at: now - ageMs,
  topBookImbalance,
});

describe('entry order book filter', () => {
  it('averages the top-5 imbalance over the last 30 seconds only', () => {
    expect(DECIBEL_STRATEGY_POLICY_V1.entry.depthFilter.lookbackMs).toBe(30_000);
    const samples = [
      sample(60_000, 1),
      sample(20_000, -0.9),
      sample(10_000, -0.6),
      sample(5_000, null),
      sample(0, -0.3),
    ];
    expect(getDecibelAverageDepthImbalanceV1(samples, now)).toBeCloseTo(-0.6);
  });

  it('does not block without enough valid samples', () => {
    expect(getDecibelAverageDepthImbalanceV1([sample(1_000, -1), sample(0, -1)], now)).toBeNull();
    expect(
      getDecibelAverageDepthImbalanceV1(
        [sample(2_000, Number.NaN), sample(1_000, 2), sample(0, -1)],
        now,
      ),
    ).toBeNull();
    expect(getDecibelEntryDepthBlockersV1(null)).toBeNull();
  });

  it('blocks only the side that would enter into the pressure', () => {
    const limit = DECIBEL_STRATEGY_POLICY_V1.entry.depthFilter.maxAgainstImbalance;
    expect(getDecibelEntryDepthBlockersV1(-(limit + 0.01))).toEqual({
      BUY: 'ENTRY_AGAINST_BOOK',
      SELL: null,
    });
    expect(getDecibelEntryDepthBlockersV1(limit + 0.01)).toEqual({
      BUY: null,
      SELL: 'ENTRY_AGAINST_BOOK',
    });
    expect(getDecibelEntryDepthBlockersV1(-limit)).toBeNull();
    expect(getDecibelEntryDepthBlockersV1(0)).toBeNull();
    expect(getDecibelEntryDepthBlockersV1(-0.99, 1)).toBeNull();
  });

  it('merges with the trend filter, keeping the trend reason first', () => {
    const trend = { BUY: 'ENTRY_AGAINST_TREND', SELL: null };
    const book = { BUY: 'ENTRY_AGAINST_BOOK', SELL: 'ENTRY_AGAINST_BOOK' };
    expect(mergeDecibelEntrySideBlockersV1(null, null)).toBeNull();
    expect(mergeDecibelEntrySideBlockersV1(trend, null)).toBe(trend);
    expect(mergeDecibelEntrySideBlockersV1(null, book)).toBe(book);
    expect(mergeDecibelEntrySideBlockersV1(trend, book)).toEqual({
      BUY: 'ENTRY_AGAINST_TREND',
      SELL: 'ENTRY_AGAINST_BOOK',
    });
  });

  it('is a normal entry wait for the dashboard, not a fault', () => {
    expect(classifyDecibelRuntimeConditionV1('ENTRY_AGAINST_BOOK')).toBe('WAITING');
    expect(isDecibelEntryOnlyReasonV1('ENTRY_AGAINST_BOOK')).toBe(true);
    expect(describeDecibelRuntimeConditionV1('ENTRY_AGAINST_BOOK')).toMatch(/last 30 seconds/);
  });

  it('records the imbalance with each BBO row and rejects an out-of-range value', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'depth-bbo-')), 'bbo.jsonl');
    const store = new decibel_raw_ws_bbo_store_v1(path);
    const row = {
      timestamp: now,
      bestBid: 100,
      bestAsk: 100.1,
      regime: 'NORMAL' as const,
      source: 'DECIBEL_WS_BBO' as const,
    };
    expect(store.append({ ...row, topBookImbalance: -0.42 })).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8').trim())).toMatchObject({
      topBookImbalance: -0.42,
    });
    expect(() => store.append({ ...row, timestamp: now + 1, topBookImbalance: 1.5 })).toThrow(
      'RAW_WS_BBO_OBSERVATION_INVALID',
    );
  });
});
