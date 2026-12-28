import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readDecibelAccountStatsV1,
  readDecibelTradingAmpsV1,
} from '../src/decibel_account_stats_v1.js';
import { decibel_amps_log_v1 } from '../src/decibel_amps_log_v1.js';
import {
  DECIBEL_AUTO_OFF_DELAY_MS_V1,
  decibel_bot_power_v1,
  getDecibelTurnOffBlockerV1,
  type decibel_bot_power_state_v1,
} from '../src/decibel_bot_power_v1.js';
import { buildDecibelCandidateAdverseSelectionEvidenceV1 } from '../src/decibel_candidate_adverse_evidence_v1.js';
import { decibel_execution_lifecycle_journal_v1 } from '../src/decibel_execution_lifecycle_journal_v1.js';

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'decibel-bot-power-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

const finished: decibel_bot_power_state_v1 = {
  sessionActive: false,
  unresolvedOrders: 0,
  account: { positionBase: 0, openOrders: 0 },
  latestSession: { sessionId: 's1', status: 'ENDED', pnlComplete: true },
};

describe('Turning the bot off', () => {
  it.each([
    [{ sessionActive: true }, 'SESSION_ACTIVE'],
    [{ unresolvedOrders: 1 }, 'ORDERS_UNRESOLVED'],
    [{ account: null }, 'ACCOUNT_NOT_VERIFIED'],
    [{ account: { positionBase: -0.001, openOrders: 0 } }, 'POSITION_OPEN'],
    [{ account: { positionBase: 0, openOrders: 1 } }, 'ORDERS_OPEN'],
    [{}, null],
  ])('stays on while %j', (change, blocker) => {
    expect(getDecibelTurnOffBlockerV1({ ...finished, ...change })).toBe(blocker);
  });

  it('reads the account again and stops only when nothing is left', async () => {
    vi.useFakeTimers();
    const power = new decibel_bot_power_v1(join(root, 'power.json'));
    const stop = vi.fn();
    let state = finished;
    const actions = {
      // The new read finds a position the last one did not have.
      refreshAccount: vi.fn(() => {
        state = { ...finished, account: { positionBase: 0.01, openOrders: 0 } };
        return Promise.resolve();
      }),
      readState: () => state,
      stop,
    };
    expect(await power.turnOff(actions)).toBe('POSITION_OPEN');
    expect(power.beginSessionStart()).toBe(true);
    expect(await power.turnOff({ ...actions, readState: () => finished })).toBe('SESSION_STARTING');
    power.endSessionStart();
    const failing = () => Promise.reject(new Error('NETWORK'));
    expect(
      await power.turnOff({ ...actions, readState: () => finished, refreshAccount: failing }),
    ).toBe('ACCOUNT_NOT_VERIFIED');
    vi.advanceTimersByTime(1_000);
    expect(stop).not.toHaveBeenCalled();

    expect(await power.turnOff({ ...actions, readState: () => finished })).toBeNull();
    expect(power.beginSessionStart()).toBe(false);
    vi.advanceTimersByTime(300);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('counts down only after a session of this process ended cleanly', () => {
    const power = new decibel_bot_power_v1(join(root, 'power.json'));
    const at = 1_000_000;
    expect(power.tick(finished, null, at)).toBe(false);
    power.setAutoOff(true);
    // Only opened: no session ran in this process.
    expect(power.tick(finished, null, at)).toBe(false);
    expect(power.getState().turnOffAt).toBeNull();

    power.tick({ ...finished, sessionActive: true }, 's1', at);
    for (const change of [
      { latestSession: { sessionId: 's1', status: 'BLOCKED', pnlComplete: true } },
      { latestSession: { sessionId: 's1', status: 'INTERRUPTED', pnlComplete: true } },
      { latestSession: { sessionId: 's1', status: 'ENDED', pnlComplete: false } },
      { account: null },
    ])
      expect(power.tick({ ...finished, ...change }, null, at)).toBe(false);
    expect(power.getState().turnOffAt).toBeNull();

    expect(power.tick(finished, null, at)).toBe(false);
    expect(power.getState().turnOffAt).toBe(at + DECIBEL_AUTO_OFF_DELAY_MS_V1);
    // A doubt restarts the full countdown.
    power.tick({ ...finished, account: null }, null, at + 1_000);
    expect(power.tick(finished, null, at + 2_000)).toBe(false);
    expect(power.tick(finished, null, at + DECIBEL_AUTO_OFF_DELAY_MS_V1)).toBe(false);
    expect(power.tick(finished, null, at + 2_000 + DECIBEL_AUTO_OFF_DELAY_MS_V1)).toBe(true);

    power.keepOn();
    expect(power.tick(finished, null, at + 10 * DECIBEL_AUTO_OFF_DELAY_MS_V1)).toBe(false);
  });

  it('remembers the choice and is off by default or with a damaged file', () => {
    const path = join(root, 'power.json');
    new decibel_bot_power_v1(path).setAutoOff(true);
    expect(new decibel_bot_power_v1(path).getState().autoOff).toBe(true);
    writeFileSync(path, '{');
    expect(new decibel_bot_power_v1(path).getState().autoOff).toBe(false);
  });
});

describe('Decibel account statistics', () => {
  const answers: Readonly<Record<string, unknown>> = {
    'points/amps': {
      total_amps: 10,
      trading_amps: 8,
      streak_amps: 2,
      bonus_amps: 0,
      referral_amps: 0,
      vault_amps: 0,
      realized_pnl: -1,
      rank: null,
    },
    'points/tier': { current_tier: null, tiers: [] },
    'streaks/account': {
      currentStreak: 3,
      streakAmpsEstimate: 1,
      graceDaysAvailable: 1,
      graceDaysUsed: 0,
      qualifyingDates: ['2026-12-27'],
    },
    account_overviews: { perp_equity_balance: 20, unrealized_pnl: 0 },
    'points/global': { total_users: 900 },
    'points/market_boosts': [
      { market: 'BTC/USD', multiplier: 1.5, start_ms: 0, end_ms: 9e15 },
      { market: 'BTC/USD', multiplier: 3, start_ms: 0, end_ms: 1 },
    ],
    portfolio_chart: [
      { timestamp: 2, data_points: -5 },
      { timestamp: 1, data_points: -3 },
    ],
  };
  const read = (broken?: string) =>
    readDecibelAccountStatsV1({
      tradingHttpUrl: 'https://example.test/',
      owner: '0x1',
      subaccount: '0x2',
      onMissing: (endpoint, reason) => missing.push(`${endpoint} ${reason}`),
      fetchImpl: ((url: string) => {
        const path = new URL(url).pathname.replace('/api/v1/', '');
        return Promise.resolve(
          path === broken
            ? new Response('{}', { status: 500 })
            : new Response(JSON.stringify(answers[path])),
        );
      }) as typeof fetch,
    });

  const missing: string[] = [];

  it('gives the PnL of a range as the change of the cumulative series', async () => {
    const stats = await read();
    expect(stats.pnl['24h']).toBe(-2);
    expect(stats.streak?.currentStreak).toBe(3);
    expect([stats.totalUsers, stats.btcBoost]).toEqual([900, 1.5]);
  });

  it('reads the trading AMPs of a number of days, and null when refused', async () => {
    const urls: string[] = [];
    const reasons: string[] = [];
    const readTrading = (status: number) =>
      readDecibelTradingAmpsV1(
        {
          tradingHttpUrl: 'https://example.test',
          owner: '0x1',
          onMissing: (endpoint, reason) => reasons.push(`${endpoint} ${reason}`),
          fetchImpl: ((url: string) => {
            urls.push(url);
            return Promise.resolve(
              new Response(JSON.stringify({ total_amps: 4, breakdown: null }), { status }),
            );
          }) as typeof fetch,
        },
        7,
      );
    expect((await readTrading(200))?.total_amps).toBe(4);
    expect(urls[0]).toBe('https://example.test/api/v1/points/trading/amps?owner=0x1&days=7');
    expect(await readTrading(403)).toBeNull();
    expect(reasons).toEqual(['points/trading/amps HTTP_403']);
  });

  it('shows the other parts when one answer fails', async () => {
    missing.length = 0;
    const stats = await read('points/tier');
    expect(missing).toEqual(['points/tier HTTP_500']);
    expect(stats.tier).toBeNull();
    expect(stats.amps?.total_amps).toBe(10);
  });
});

it('measures the AMPs of the last day from the wallet totals, per owner', () => {
  const path = join(root, 'amps.json');
  const at = (day: number, hour = 12) => Date.UTC(2026, 11, day, hour);
  const log = new decibel_amps_log_v1(path, '0x1');
  expect(log.getLastDay()).toBeNull();
  log.record(100, 60, at(26));
  expect(log.getLastDay()).toBeNull();
  log.record(110, 66, at(27, 3));
  const first = { from: '2026-12-26', to: '2026-12-26', amps: 10, streak: 6 };
  expect(log.getLastDay()).toEqual(first);
  // Off for the updates of the 28th and 29th; no gain in the first read after that.
  log.record(110, 66, at(30, 3));
  expect(log.getLastDay()).toEqual(first);
  log.record(140, 80, at(30, 4));
  const missed = { from: '2026-12-27', to: '2026-12-29', amps: 30, streak: 14 };
  expect(log.getLastDay()).toEqual(missed);
  // A correction downwards is no gain, and the next gain counts from it.
  log.record(90, 50, at(30));
  log.record(95, 52, at(31));
  const last = { from: '2026-12-30', to: '2026-12-30', amps: 5, streak: 2 };
  expect(new decibel_amps_log_v1(path, '0x1').getLastDay()).toEqual(last);
  expect(new decibel_amps_log_v1(path, '0x2').getLastDay()).toBeNull();
});

it('goes on with an AMPs file written before the streak was recorded', () => {
  const path = join(root, 'amps_old.json');
  const old = {
    version: 1,
    owner: '0x1',
    trackedSince: Date.UTC(2026, 11, 28, 5),
    total: 100,
    days: [],
  };
  writeFileSync(path, JSON.stringify(old));
  const log = new decibel_amps_log_v1(path, '0x1');
  log.record(120, 70, Date.UTC(2026, 11, 29, 4));
  const gain = { from: '2026-12-28', to: '2026-12-28', amps: 20, streak: null };
  expect(log.getLastDay()).toEqual(gain);
});

it('stores decision snapshots compressed and still reads the plain rows of older versions', () => {
  const path = join(root, 'journal.sqlite');
  const journal = new decibel_execution_lifecycle_journal_v1(path);
  journal.recordDecisionSnapshot(2, { reason: 'x'.repeat(1_000) }, 20);
  const database = new Database(path);
  database
    .prepare('INSERT INTO strategy_decision_snapshots VALUES(?,?,?)')
    .run(1, '{"reason":"old"}', 10);
  const stored = database
    .prepare('SELECT snapshot_json body FROM strategy_decision_snapshots WHERE cycle_sequence=2')
    .get() as { body: Uint8Array };
  database.close();
  expect(stored.body.length).toBe(
    deflateRawSync(JSON.stringify({ reason: 'x'.repeat(1_000) })).length,
  );
  expect(journal.getDecisionSnapshots().map(({ snapshot }) => snapshot)).toEqual([
    { reason: 'old' },
    { reason: 'x'.repeat(1_000) },
  ]);
  journal.close();
});

it('measures the adverse move 30 s after the first fill inside one minute', () => {
  const at = (seconds: number, bid: number) => ({
    timestamp: 1_000_000 + seconds * 1_000,
    bestBid: bid,
    bestAsk: bid + 1,
    regime: 'NORMAL' as const,
    source: 'DECIBEL_WS_BBO' as const,
  });
  // The drop fills every BUY quote; the price 30 s later is lower still.
  const buckets = buildDecibelCandidateAdverseSelectionEvidenceV1(
    [at(0, 50_000), at(20, 49_000), at(40, 48_900), at(55, 48_000)],
    7,
  );
  const buys = buckets.filter(({ side }) => side === 'BUY');
  expect(buys.every(({ sampleCount }) => sampleCount === 1)).toBe(true);
  expect(buys[0]!.p95AdverseSelectionBps).toBeGreaterThan(390);
  // A fill that comes more than a minute later does not count.
  const late = buildDecibelCandidateAdverseSelectionEvidenceV1(
    [at(0, 50_000), at(61, 49_000), at(95, 48_000)],
    7,
  );
  expect(late.every(({ sampleCount }) => sampleCount === 0)).toBe(true);
});
