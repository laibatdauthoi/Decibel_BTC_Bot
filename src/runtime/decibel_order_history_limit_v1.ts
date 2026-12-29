import type Database from 'better-sqlite3';
import { DECIBEL_TERMINAL_INTENT_STATUSES_SQL_V1 } from '../execution/decibel_lifecycle_statuses_v1.js';

/**
 * Size limit of the order and fill history: every journal table except the decision snapshots
 * (operator choice, 2026-12-29; 43 MB after the first 40 days). Over the limit, the tracking
 * details of the oldest finished orders are deleted.
 *
 * Orders, fills, submission outcomes and the last reconciliation result of each order always
 * stay. A fill the venue reports again must be recognised, or it would be added to the position
 * a second time.
 */
export const DECIBEL_ORDER_HISTORY_MAXIMUM_BYTES_V1 = 500 * 1024 * 1024;
/** Details of newer orders are never deleted. */
const PROTECTED_AGE_MS = 30 * 24 * 60 * 60_000;
/** Measuring reads the whole history (0.5 s at 43 MB). At about 8 KB per order, fewer orders
 * than this are far below the limit, so startup does not measure. */
const MEASURED_FROM_ORDERS = 30_000;
const BATCH_ORDERS = 500;

const DETAIL_TABLES = [
  'execution_stage_timings',
  'reconciliation_decisions',
  'lifecycle_transitions',
] as const;
const LAST_ROW_KEPT_TABLES = ['reconciliation_observations', 'reconciliation_provenance'] as const;

export type decibel_order_history_limit_v1 = Readonly<{
  maximumBytes: number;
  protectedAgeMs: number;
  measuredFromOrders: number;
  batchOrders: number;
}>;

const DEFAULT_LIMIT: decibel_order_history_limit_v1 = Object.freeze({
  maximumBytes: DECIBEL_ORDER_HISTORY_MAXIMUM_BYTES_V1,
  protectedAgeMs: PROTECTED_AGE_MS,
  measuredFromOrders: MEASURED_FROM_ORDERS,
  batchOrders: BATCH_ORDERS,
});

export function readDecibelOrderHistoryBytesV1(journalDb: Database.Database): number {
  const size = journalDb.prepare(
    'SELECT COALESCE(SUM(pgsize),0) bytes FROM dbstat WHERE aggregate=TRUE AND name=?',
  );
  const trees = journalDb
    .prepare(
      "SELECT name FROM sqlite_master WHERE rootpage>0 AND tbl_name<>'strategy_decision_snapshots'",
    )
    .all() as { name: string }[];
  return trees.reduce((sum, { name }) => sum + (size.get(name) as { bytes: number }).bytes, 0);
}

/** Returns the number of orders whose details were deleted. */
export function limitDecibelOrderHistoryV1(
  journalDb: Database.Database,
  now: number,
  overrides: Partial<decibel_order_history_limit_v1> = {},
): number {
  const limit = { ...DEFAULT_LIMIT, ...overrides };
  const tables = new Set(
    (
      journalDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
        name: string;
      }[]
    ).map(({ name }) => name),
  );
  if (
    !['execution_intents', ...DETAIL_TABLES, ...LAST_ROW_KEPT_TABLES].every((name) =>
      tables.has(name),
    )
  )
    return 0;
  const { orders } = journalDb.prepare('SELECT COUNT(*) orders FROM execution_intents').get() as {
    orders: number;
  };
  if (orders < limit.measuredFromOrders) return 0;

  const read = (name: string) => journalDb.pragma(name, { simple: true }) as number;
  const freeBytes = () => read('freelist_count') * read('page_size');
  let excess = readDecibelOrderHistoryBytesV1(journalDb) - limit.maximumBytes;
  // Every order has at least one transition, so an order without any is already trimmed.
  const nextOrders = journalDb.prepare(
    `SELECT intent_id intentId FROM execution_intents i
     WHERE status IN ${DECIBEL_TERMINAL_INTENT_STATUSES_SQL_V1}
       AND created_at < ? AND updated_at < ?
       AND EXISTS (SELECT 1 FROM lifecycle_transitions t WHERE t.intent_id=i.intent_id)
     ORDER BY created_at, intent_id LIMIT ?`,
  );
  const deletions = [
    ...DETAIL_TABLES.map((table) =>
      journalDb.prepare(`DELETE FROM ${table} WHERE intent_id IN (SELECT value FROM json_each(?))`),
    ),
    ...LAST_ROW_KEPT_TABLES.map((table) =>
      journalDb.prepare(
        `DELETE FROM ${table} WHERE intent_id IN (SELECT value FROM json_each(?))
           AND id < (SELECT MAX(id) FROM ${table} newer WHERE newer.intent_id=${table}.intent_id)`,
      ),
    ),
  ];
  const cutoff = now - limit.protectedAgeMs;
  let trimmed = 0;
  while (excess > 0) {
    const batch = nextOrders.all(cutoff, cutoff, limit.batchOrders) as { intentId: string }[];
    if (batch.length === 0) break;
    const ids = JSON.stringify(batch.map(({ intentId }) => intentId));
    const freeBefore = freeBytes();
    journalDb.transaction(() => {
      for (const deletion of deletions) deletion.run(ids);
    })();
    excess -= freeBytes() - freeBefore;
    trimmed += batch.length;
  }
  return trimmed;
}
