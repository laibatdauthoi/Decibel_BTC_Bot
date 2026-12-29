import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { decibel_execution_lifecycle_journal_v1 } from '../src/execution/decibel_execution_lifecycle_journal_v1.js';
import {
  limitDecibelOrderHistoryV1,
  readDecibelOrderHistoryBytesV1,
} from '../src/runtime/decibel_order_history_limit_v1.js';

const DAY = 86_400_000;
const NOW = 1_000 * DAY;
const DETAILS = ['execution_stage_timings', 'reconciliation_decisions', 'lifecycle_transitions'];
const LAST_KEPT = ['reconciliation_observations', 'reconciliation_provenance'];

/** 200 finished orders, one per hour from 90 days ago, one still open and one recent. */
function createJournal() {
  const path = join(mkdtempSync(join(tmpdir(), 'order-history-')), 'journal.sqlite');
  const Journal = new decibel_execution_lifecycle_journal_v1(path);
  const db = new Database(path);
  const insert = (table: string, values: Record<string, unknown>) => {
    // Fill the remaining NOT NULL columns, so the test does not repeat the schema.
    const row: Record<string, unknown> = { ...values };
    const columns = db.pragma(`table_info(${table})`) as {
      name: string;
      type: string;
      notnull: number;
    }[];
    for (const { name, type, notnull } of columns)
      if (!(name in row) && notnull === 1) row[name] = type === 'TEXT' ? 'x'.repeat(60) : 1;
    const names = Object.keys(row);
    db.prepare(
      `INSERT INTO ${table}(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`,
    ).run(...Object.values(row));
  };
  const addOrder = (id: string, status: string, at: number) => {
    insert('execution_intents', {
      intent_id: id,
      mutation_key: `key-${id}`,
      body_json: '{}',
      status,
      created_at: at,
      updated_at: at,
    });
    insert('authenticated_fills', { fill_id: `fill-${id}`, intent_id: id, observed_at: at });
    for (let step = 0; step < 6; step += 1)
      for (const table of [...DETAILS, ...LAST_KEPT])
        insert(table, { intent_id: id, observed_at: at + step });
  };
  db.transaction(() => {
    for (let index = 0; index < 200; index += 1)
      addOrder(`old-${index}`, 'APPLIED', NOW - 90 * DAY + index * 3_600_000);
    addOrder('open', 'ACKNOWLEDGED', NOW - 95 * DAY);
    addOrder('recent', 'APPLIED', NOW - DAY);
  })();
  const count = (table: string, id?: string) =>
    (
      db
        .prepare(`SELECT COUNT(*) n FROM ${table}${id === undefined ? '' : ' WHERE intent_id=?'}`)
        .get(...(id === undefined ? [] : [id])) as { n: number }
    ).n;
  return { Journal, db, count };
}

describe('order history size limit', () => {
  it('trims the oldest finished orders only until the history fits', () => {
    const { db, count } = createJournal();
    const before = readDecibelOrderHistoryBytesV1(db);
    const maximumBytes = Math.round(before * 0.7);
    const trimmed = limitDecibelOrderHistoryV1(db, NOW, {
      maximumBytes,
      measuredFromOrders: 1,
      batchOrders: 10,
    });
    expect(trimmed).toBeGreaterThan(0);
    expect(trimmed).toBeLessThan(200);
    expect(readDecibelOrderHistoryBytesV1(db)).toBeLessThanOrEqual(maximumBytes);
    for (const table of DETAILS) {
      expect(count(table, 'old-0')).toBe(0);
      expect(count(table, 'old-199')).toBe(6);
    }
    expect(limitDecibelOrderHistoryV1(db, NOW, { maximumBytes, measuredFromOrders: 1 })).toBe(0);
    db.close();
  });

  it('keeps every order, fill and last result, and never touches open or recent orders', () => {
    const { Journal, db, count } = createJournal();
    const last = Journal.getLatestReconciliationProvenance('old-0');
    // An unreachable limit ends once nothing more may be deleted.
    expect(limitDecibelOrderHistoryV1(db, NOW, { maximumBytes: 1, measuredFromOrders: 1 })).toBe(
      200,
    );
    expect(count('execution_intents')).toBe(202);
    expect(count('authenticated_fills')).toBe(202);
    for (const table of LAST_KEPT) expect(count(table, 'old-0')).toBe(1);
    expect(Journal.getLatestReconciliationProvenance('old-0')).toEqual(last);
    for (const id of ['open', 'recent'])
      for (const table of [...DETAILS, ...LAST_KEPT]) expect(count(table, id)).toBe(6);
    db.close();
  });

  it('does nothing below the limit or while there are few orders', () => {
    const { db } = createJournal();
    expect(limitDecibelOrderHistoryV1(db, NOW, { measuredFromOrders: 1 })).toBe(0);
    expect(limitDecibelOrderHistoryV1(db, NOW, { maximumBytes: 1 })).toBe(0);
    db.close();
    const empty = new Database(':memory:');
    expect(limitDecibelOrderHistoryV1(empty, NOW, { measuredFromOrders: 0 })).toBe(0);
    empty.close();
  });
});
