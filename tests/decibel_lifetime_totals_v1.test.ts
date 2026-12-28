import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  applyDecibelRetentionPlanV1,
  planDecibelDataRetentionV1,
  readDecibelRetentionInputsV1,
} from '../src/runtime/decibel_data_retention_v1.js';
import {
  combineDecibelLifetimeTotalsV1,
  readDecibelOverviewLifetimeTotalsV1,
} from '../src/session/decibel_lifetime_totals_v1.js';
import { decibel_production_session_store_v1 } from '../src/session/decibel_production_session_v1.js';
import {
  calculateDecibelOverviewUTCVolumeV1,
  readDecibelOverviewSessionCountV1,
} from '../src/dashboard/decibel_overview_metrics_v1.js';

const expectSameTotals = (
  actual: ReturnType<typeof readDecibelOverviewLifetimeTotalsV1>,
  expected: NonNullable<ReturnType<typeof readDecibelOverviewLifetimeTotalsV1>>,
) => {
  expect(actual!.sessionCount).toBe(expected.sessionCount);
  expect(actual!.liveSessionIds).toEqual(expected.liveSessionIds);
  expect(actual!.closed.sessionCount).toBe(expected.closed.sessionCount);
  expect(actual!.closed.incompletePnlCount).toBe(expected.closed.incompletePnlCount);
  for (const key of ['volumeUsd', 'netPnlUsd', 'feesUsd'] as const)
    expect(actual!.closed[key]).toBeCloseTo(expected.closed[key], 9);
};

const setup = () => {
  const directory = mkdtempSync(join(tmpdir(), 'lifetime-'));
  const sessionPath = join(directory, 'sessions.sqlite');
  const sessionDb = new Database(sessionPath);
  const journalDb = new Database(join(directory, 'journal.sqlite'));
  sessionDb.exec(`CREATE TABLE production_sessions_v1(session_id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL, started_at INTEGER, status TEXT NOT NULL,
    session_pnl_usd REAL, pnl_complete INTEGER NOT NULL DEFAULT 0, maker_volume_usd REAL,
    taker_volume_usd REAL, total_executed_volume_usd REAL, fees_usd REAL)`);
  const insert = sessionDb.prepare(
    'INSERT INTO production_sessions_v1 VALUES(?,?,?,?,?,?,?,?,?,?)',
  );
  // 33 closed sessions: $100 volume, -$0.01 net, $0.02 fees each.
  for (let index = 0; index < 33; index += 1)
    insert.run(`s-${index}`, 100 + index, 100 + index, 'ENDED', -0.01, 1, 100, 0, 100, 0.02);
  // A legacy V1 row without total volume and without final PnL.
  insert.run('legacy', 99, 99, 'INTERRUPTED', null, 0, 40, 10, null, null);
  insert.run('never-started', 1, null, 'BLOCKED', null, 0, null, null, null, null);
  // Live session: its persisted PnL is not final; real time comes from telemetry.
  insert.run('live', 500, 500, 'RUNNING', null, 0, 150, 0, 150, null);
  return { directory, sessionPath, sessionDb, journalDb };
};

describe('lifetime totals', () => {
  it('keeps lifetime volume, PnL and session count across retention', () => {
    const { directory, sessionPath, sessionDb, journalDb } = setup();
    try {
      const before = readDecibelOverviewLifetimeTotalsV1(sessionPath)!;
      expect(before.sessionCount).toBe(35);
      expect(before.closed.volumeUsd).toBeCloseTo(33 * 100 + 50, 9);
      expect(before.closed.netPnlUsd).toBeCloseTo(-0.33, 9);
      expect(before.closed.feesUsd).toBeCloseTo(0.66, 9);
      expect(before.closed.incompletePnlCount).toBe(1);
      expect(before.liveSessionIds).toEqual(['live']);

      const plan = planDecibelDataRetentionV1(readDecibelRetentionInputsV1(sessionDb, journalDb));
      expect(
        applyDecibelRetentionPlanV1(sessionDb, journalDb, plan).deletedSessions,
      ).toBeGreaterThan(3);
      expectSameTotals(readDecibelOverviewLifetimeTotalsV1(sessionPath), before);
      expect(readDecibelOverviewSessionCountV1(sessionPath)).toBe(35);
      // A second pass with nothing to delete does not double count.
      applyDecibelRetentionPlanV1(
        sessionDb,
        journalDb,
        planDecibelDataRetentionV1(readDecibelRetentionInputsV1(sessionDb, journalDb)),
      );
      expectSameTotals(readDecibelOverviewLifetimeTotalsV1(sessionPath), before);
    } finally {
      sessionDb.close();
      journalDb.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('adds the live session in real time only while the store lists it as live', () => {
    const { directory, sessionPath, sessionDb, journalDb } = setup();
    try {
      const totals = readDecibelOverviewLifetimeTotalsV1(sessionPath)!;
      const live = { sessionId: 'live', volumeUsd: 194.45, netPnlUsd: 0.0166 };
      const combined = combineDecibelLifetimeTotalsV1(totals, live);
      expect(combined.volumeUsd).toBeCloseTo(3350 + 194.45, 9);
      expect(combined.netPnlUsd).toBeCloseTo(-0.33 + 0.0166, 9);
      // An ended session is already in the closed totals: never counted twice.
      expect(combineDecibelLifetimeTotalsV1(totals, { ...live, sessionId: 's-1' }).volumeUsd).toBe(
        totals.closed.volumeUsd,
      );
      // Unknown live PnL is not a verified all-time total.
      expect(
        combineDecibelLifetimeTotalsV1(totals, { ...live, netPnlUsd: null }).netPnlUsd,
      ).toBeNull();
      expect(combineDecibelLifetimeTotalsV1(null, live).volumeUsd).toBeNull();
      expect(readDecibelOverviewLifetimeTotalsV1(join(directory, 'missing.sqlite'))).toBeNull();
    } finally {
      sessionDb.close();
      journalDb.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('counts each subaccount of one store on its own, across retention', () => {
    const { directory, sessionPath, sessionDb, journalDb } = setup();
    try {
      sessionDb.exec('ALTER TABLE production_sessions_v1 ADD COLUMN subaccount_address TEXT');
      sessionDb.exec("DELETE FROM production_sessions_v1 WHERE session_id IN ('live','legacy')");
      sessionDb.exec("UPDATE production_sessions_v1 SET subaccount_address='0xmain'");
      sessionDb.exec(
        "UPDATE production_sessions_v1 SET subaccount_address='0xsub' WHERE session_id IN ('s-0','s-32')",
      );
      const check = () => {
        const main = readDecibelOverviewLifetimeTotalsV1(sessionPath, '0xmain')!;
        expect(main.sessionCount).toBe(31);
        expect(main.closed.volumeUsd).toBeCloseTo(3_100, 9);
        expect(main.otherSubaccountSessionIds).toContain('s-32');
        expect(readDecibelOverviewSessionCountV1(sessionPath, '0xsub')).toBe(2);
        expect(readDecibelOverviewSessionCountV1(sessionPath, '0xnew')).toBe(0);
        expect(readDecibelOverviewSessionCountV1(sessionPath)).toBe(33);
      };
      check();
      const plan = planDecibelDataRetentionV1(readDecibelRetentionInputsV1(sessionDb, journalDb));
      expect(plan.deleteSessionIds).toContain('s-0');
      applyDecibelRetentionPlanV1(sessionDb, journalDb, plan);
      check();
      // A metrics reset at the two newest sessions: the older ones stay stored, not counted.
      sessionDb.exec('CREATE TABLE production_metrics_epoch_v1(id INTEGER PRIMARY KEY, reset_at)');
      sessionDb.exec('INSERT INTO production_metrics_epoch_v1 VALUES(1,131)');
      sessionDb.exec('DELETE FROM production_lifetime_archive_by_subaccount_v1');
      expect(readDecibelOverviewSessionCountV1(sessionPath, '0xmain')).toBe(1);
      expect(readDecibelOverviewSessionCountV1(sessionPath, '0xsub')).toBe(1);
      expect(sessionDb.prepare('SELECT COUNT(*) n FROM production_sessions_v1').get()).toEqual({
        n: 30,
      });
    } finally {
      sessionDb.close();
      journalDb.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('lists the sessions the totals count and keeps the others stored', () => {
    const directory = mkdtempSync(join(tmpdir(), 'shown-sessions-'));
    const path = join(directory, 'sessions.sqlite');
    const settings = {
      revision: 1,
      values: { capitalToUseUsd: 20, maxLossUsd: 5, targetMakerVolumeUsd: 100 },
    } as Parameters<decibel_production_session_store_v1['create']>[0];
    const Stores: decibel_production_session_store_v1[] = [];
    const open = (subaccount: string | null) => {
      const Store = new decibel_production_session_store_v1(path, subaccount);
      Stores.push(Store);
      return Store;
    };
    const run = (Store: decibel_production_session_store_v1, at: number) => {
      const { sessionId } = Store.create(settings, at);
      Store.transition(sessionId, ['STARTING'], 'RUNNING', at);
      Store.transition(sessionId, ['RUNNING'], 'ENDED', at + 1, 'OPERATOR_END');
      return sessionId;
    };
    try {
      const Main = open('0xmain');
      const Sub = open('0xsub');
      run(Main, 100);
      const kept = run(Main, 200);
      const sub = run(Sub, 300);
      const newest = run(Main, 400);
      const ids = (Store: decibel_production_session_store_v1) =>
        Store.listShown().map((session) => session.sessionId);
      expect(ids(Main)).toHaveLength(3);
      const Raw = new Database(path);
      Raw.exec('CREATE TABLE production_metrics_epoch_v1(id INTEGER PRIMARY KEY, reset_at)');
      Raw.exec('INSERT INTO production_metrics_epoch_v1 VALUES(1,200)');
      Raw.close();
      expect(ids(Main)).toEqual([newest, kept]);
      expect(ids(Sub)).toEqual([sub]);
      expect(ids(open('0xnew'))).toEqual([]);
      expect(readDecibelOverviewSessionCountV1(path, '0xmain')).toBe(2);
      expect(Main.list(null)).toHaveLength(4);
    } finally {
      for (const Store of Stores) Store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("starts today's volume at the reset time", () => {
    const fills = [
      { fillId: 'a', quantity: 1, price: 10, observedAt: 1_000 },
      { fillId: 'b', quantity: 1, price: 20, observedAt: 3_000 },
    ];
    expect(calculateDecibelOverviewUTCVolumeV1(fills, true, 5_000).volumeUsd).toBe(30);
    expect(calculateDecibelOverviewUTCVolumeV1(fills, true, 5_000, 2_000).volumeUsd).toBe(20);
    expect(calculateDecibelOverviewUTCVolumeV1(fills, true, 5_000, null).volumeUsd).toBe(30);
  });
});
