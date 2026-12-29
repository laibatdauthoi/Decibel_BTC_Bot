import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  applyDecibelRetentionPlanV1,
  deleteDecibelRepeatedOpenRowsV1,
  deleteDecibelSnapshotsBeforeV1,
  planDecibelDataRetentionV1,
  readDecibelRetentionInputsV1,
  createDecibelIdleRetentionV1,
  runDecibelRetentionV1,
  type decibel_retention_session_v1,
} from '../src/runtime/decibel_data_retention_v1.js';
import { trimDecibelRawWsBboFileV1 } from '../src/strategy/decibel_adverse_selection_evidence_v1.js';
import { decibel_execution_lifecycle_journal_v1 } from '../src/execution/decibel_execution_lifecycle_journal_v1.js';

const ended = (index: number): decibel_retention_session_v1 => ({
  sessionId: `ended-${index}`,
  status: 'ENDED',
  startedAt: 1_000 + index,
  createdAt: 1_000 + index,
});

describe('data retention plan', () => {
  it('keeps the newest N terminal sessions and cuts snapshots at the tenth newest', () => {
    const sessions = Array.from({ length: 35 }, (_, index) => ended(index));
    const plan = planDecibelDataRetentionV1({
      sessions,
      sessionsWithIntents: new Set(),
      sessionsWithOpenIntents: new Set(),
      keep: 30,
    });
    expect(plan.keepSessionIds).toHaveLength(30);
    expect(plan.deleteSessionIds).toEqual(['ended-4', 'ended-3', 'ended-2', 'ended-1', 'ended-0']);
    expect(plan.snapshotCutoffMs).toBe(1_025);
  });

  it('never deletes active sessions or sessions with open intents', () => {
    const plan = planDecibelDataRetentionV1({
      sessions: [
        ended(1),
        ended(2),
        { sessionId: 'running', status: 'RUNNING', startedAt: 5, createdAt: 5 },
        ended(0),
      ],
      sessionsWithIntents: new Set(['ended-0']),
      sessionsWithOpenIntents: new Set(['ended-0']),
      keep: 1,
    });
    expect(plan.keepSessionIds).toEqual(expect.arrayContaining(['running', 'ended-0', 'ended-2']));
    expect(plan.deleteSessionIds).toEqual(['ended-1']);
    expect(plan.snapshotCutoffMs).toBe(5);
  });

  it('deletes BLOCKED sessions only when they never started and never placed intents', () => {
    const blocked = (id: string, startedAt: number | null) => ({
      sessionId: id,
      status: 'BLOCKED',
      startedAt,
      createdAt: 10,
    });
    const plan = planDecibelDataRetentionV1({
      sessions: [blocked('never', null), blocked('traded', null), blocked('started', 11)],
      sessionsWithIntents: new Set(['traded']),
      sessionsWithOpenIntents: new Set(),
    });
    expect(plan.deleteSessionIds).toEqual(['never']);
    expect(plan.keepSessionIds).toEqual(expect.arrayContaining(['traded', 'started']));
  });

  it('deletes nothing from snapshots when no session is kept', () => {
    expect(
      planDecibelDataRetentionV1({
        sessions: [],
        sessionsWithIntents: new Set(),
        sessionsWithOpenIntents: new Set(),
      }).snapshotCutoffMs,
    ).toBeNull();
  });
});

describe('data retention against SQLite', () => {
  const setup = () => {
    const directory = mkdtempSync(join(tmpdir(), 'retention-'));
    const sessionDb = new Database(join(directory, 'sessions.sqlite'));
    const journalDb = new Database(join(directory, 'journal.sqlite'));
    sessionDb.exec(
      'CREATE TABLE production_sessions_v1(session_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, started_at INTEGER, status TEXT NOT NULL)',
    );
    journalDb.exec(
      'CREATE TABLE execution_intents(intent_id TEXT PRIMARY KEY, body_json TEXT NOT NULL, status TEXT NOT NULL); CREATE TABLE strategy_decision_snapshots(cycle_sequence INTEGER PRIMARY KEY, snapshot_json TEXT NOT NULL, observed_at INTEGER NOT NULL)',
    );
    const insert = sessionDb.prepare('INSERT INTO production_sessions_v1 VALUES(?,?,?,?)');
    for (let index = 0; index < 33; index += 1)
      insert.run(`s-${index}`, 100 + index, 100 + index, 'ENDED');
    insert.run('blocked', 1, null, 'BLOCKED');
    journalDb
      .prepare('INSERT INTO execution_intents VALUES(?,?,?)')
      .run('i-1', JSON.stringify({ sessionId: 's-0' }), 'APPLIED');
    const snapshot = journalDb.prepare('INSERT INTO strategy_decision_snapshots VALUES(?,?,?)');
    for (let index = 0; index < 10; index += 1) snapshot.run(index, '{}', 98 + index);
    return { directory, sessionDb, journalDb };
  };

  it('applies the plan: keeps 30 sessions, removes old snapshots, keeps intents', () => {
    const { sessionDb, journalDb } = setup();
    const plan = planDecibelDataRetentionV1(readDecibelRetentionInputsV1(sessionDb, journalDb));
    const result = applyDecibelRetentionPlanV1(sessionDb, journalDb, plan);
    expect(result.deletedSessions).toBe(4); // s-0, s-1, s-2 and the never-started BLOCKED session
    expect(plan.snapshotCutoffMs).toBe(123);
    expect(result.deletedSnapshots).toBe(10); // all observed before 123
    expect(
      (sessionDb.prepare('SELECT COUNT(*) n FROM production_sessions_v1').get() as { n: number }).n,
    ).toBe(30);
    expect(
      (journalDb.prepare('SELECT COUNT(*) n FROM execution_intents').get() as { n: number }).n,
    ).toBe(1);
    sessionDb.close();
    journalDb.close();
  });

  it('drops the repeated open rows of finished orders only, never the first or the last', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'retention-repeats-')), 'journal.sqlite');
    const journal = new decibel_execution_lifecycle_journal_v1(path);
    const db = new Database(path);
    const intent = db.prepare("INSERT INTO execution_intents VALUES(?,?,'{}',?,NULL,1,1)");
    const observe = db.prepare(
      'INSERT INTO reconciliation_observations(intent_id,state,observed_at) VALUES(?,?,?)',
    );
    const prove = db.prepare(
      "INSERT INTO reconciliation_provenance(intent_id,source,matched_identifier,venue_status,observed_at) VALUES(?,'s','m',?,?)",
    );
    const move = db.prepare(
      'INSERT INTO lifecycle_transitions(intent_id,from_state,to_state,observed_at) VALUES(?,?,?,?)',
    );
    for (const [id, status] of [
      ['done', 'APPLIED'],
      ['open', 'ACKNOWLEDGED'],
    ] as const) {
      intent.run(id, id, status);
      for (let at = 1; at <= 5; at += 1) {
        observe.run(id, 'ORDER_OPEN', at);
        prove.run(id, 'OPEN', at);
        move.run(id, 'ACKNOWLEDGED', 'RECONCILING', at);
        move.run(id, 'RECONCILING', 'ACKNOWLEDGED', at);
      }
    }
    observe.run('done', 'FULL_FILL', 6);
    prove.run('done', 'FILLED', 6);
    move.run('done', 'RECONCILING', 'APPLIED', 6);
    const times = (table: string, id: string) =>
      db.prepare(`SELECT observed_at FROM ${table} WHERE intent_id=? ORDER BY id`).pluck().all(id);
    expect(deleteDecibelRepeatedOpenRowsV1(db)).toBe(12);
    expect(times('reconciliation_observations', 'done')).toEqual([1, 5, 6]);
    expect(times('reconciliation_provenance', 'done')).toEqual([1, 5, 6]);
    expect(times('lifecycle_transitions', 'done')).toEqual([1, 1, 5, 5, 6]);
    expect(times('reconciliation_observations', 'open')).toHaveLength(5);
    expect(times('lifecycle_transitions', 'open')).toHaveLength(10);
    expect(journal.getLatestReconciliationProvenance('done')?.venueStatus).toBe('FILLED');
    expect(deleteDecibelRepeatedOpenRowsV1(db)).toBe(0);
    db.close();
    journal.close();
  });

  it('trims the price file to its newest whole rows only above the limit', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'retention-bbo-')), 'bbo.jsonl');
    writeFileSync(path, 'row-1\nrow-2\nrow-3\nrow-4\n');
    expect(trimDecibelRawWsBboFileV1(path, 24, 13)).toBe(false);
    expect(trimDecibelRawWsBboFileV1(path, 20, 13)).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('row-3\nrow-4\n');
  });

  it('cuts snapshots exactly at the cutoff, with gaps in the cycle numbers', () => {
    // Cycle numbers with gaps; observed at 10 x the number.
    const sequences = [3, 4, 9, 10, 11, 40, 41, 500];
    for (const cutoff of [0, 30, 31, 90, 95, 110, 111, 400, 5_000, 5_001, 9_999]) {
      const db = new Database(':memory:');
      db.exec(
        'CREATE TABLE strategy_decision_snapshots(cycle_sequence INTEGER PRIMARY KEY, snapshot_json TEXT NOT NULL, observed_at INTEGER NOT NULL)',
      );
      const insert = db.prepare("INSERT INTO strategy_decision_snapshots VALUES(?,'{}',?)");
      expect(deleteDecibelSnapshotsBeforeV1(db, cutoff)).toBe(0);
      for (const sequence of sequences) insert.run(sequence, sequence * 10);
      const kept = sequences.filter((sequence) => sequence * 10 >= cutoff);
      expect(deleteDecibelSnapshotsBeforeV1(db, cutoff)).toBe(sequences.length - kept.length);
      expect(
        db
          .prepare('SELECT cycle_sequence FROM strategy_decision_snapshots ORDER BY 1')
          .pluck()
          .all(),
      ).toEqual(kept);
      db.close();
    }
  });

  it('startup retention logs and never throws on missing tables', () => {
    const directory = mkdtempSync(join(tmpdir(), 'retention-empty-'));
    const lines: string[] = [];
    runDecibelRetentionV1(
      () => ({
        sessionDb: new Database(join(directory, 'sessions.sqlite')),
        journalDb: new Database(join(directory, 'journal.sqlite')),
      }),
      (line) => lines.push(line),
    );
    expect(lines).toEqual([
      'DECIBEL_DATA_RETENTION=APPLIED KEPT_SESSIONS=0 DELETED_SESSIONS=0 DELETED_SNAPSHOTS=0 DELETED_REPEATS=0 TRIMMED_ORDERS=0',
    ]);
    runDecibelRetentionV1(
      () => {
        throw new Error('OPEN_FAILED');
      },
      (line) => lines.push(line),
    );
    expect(lines.at(-1)).toBe('DECIBEL_DATA_RETENTION=SKIPPED DETAIL=OPEN_FAILED');
  });

  it('applies once after each ended session and never while one runs', () => {
    let idle = true;
    let newest = 'a';
    let runs = 0;
    const tick = createDecibelIdleRetentionV1({
      isIdle: () => idle,
      readNewestSessionId: () => newest,
      applyRetention: () => (runs += 1),
    });
    tick();
    expect(runs).toBe(0);
    idle = false;
    newest = 'b';
    tick();
    expect(runs).toBe(0);
    idle = true;
    tick();
    tick();
    expect(runs).toBe(1);
  });
});
