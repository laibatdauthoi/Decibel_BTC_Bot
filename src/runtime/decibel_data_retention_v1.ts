import type Database from 'better-sqlite3';
import { archiveDecibelSessionRowsV1 } from '../session/decibel_lifetime_totals_v1.js';
import { limitDecibelOrderHistoryV1 } from './decibel_order_history_limit_v1.js';
import {
  DECIBEL_TERMINAL_INTENT_STATUSES_SQL_V1,
  isDecibelActiveSessionStatusV1,
} from '../execution/decibel_lifecycle_statuses_v1.js';

/**
 * Keep-N retention for the session store and the execution journal's decision snapshots.
 *
 * strategy_decision_snapshots held 88% of the 2.35 GB journal (2026-11-12) and is only read
 * for recent windows. Order intents, fills and the results of reconciliation are never deleted
 * here: they back duplicate-submission protection and reconciliation. Only tracking rows of
 * finished orders are: the repeated "still open" rows (deleteDecibelRepeatedOpenRowsV1) and,
 * above 500 MB, the details of the oldest orders (decibel_order_history_limit_v1).
 */
export const DECIBEL_SESSION_RETENTION_COUNT_V1 = 30;
/** Decision snapshots are large, so they are kept for fewer sessions. */
export const DECIBEL_SNAPSHOT_SESSION_COUNT_V1 = 10;
const TERMINAL_STATUSES = new Set(['ENDED', 'INTERRUPTED']);

export type decibel_retention_session_v1 = Readonly<{
  sessionId: string;
  status: string;
  startedAt: number | null;
  createdAt: number;
}>;

export type decibel_retention_plan_v1 = Readonly<{
  keepSessionIds: readonly string[];
  deleteSessionIds: readonly string[];
  /** Decision snapshots observed before this time are deleted; null deletes none. */
  snapshotCutoffMs: number | null;
}>;

/** Pure: which sessions to keep and where decision snapshots may be cut. */
export function planDecibelDataRetentionV1(
  input: Readonly<{
    sessions: readonly decibel_retention_session_v1[];
    sessionsWithIntents: ReadonlySet<string>;
    sessionsWithOpenIntents: ReadonlySet<string>;
    keep?: number;
  }>,
): decibel_retention_plan_v1 {
  const keep = input.keep ?? DECIBEL_SESSION_RETENTION_COUNT_V1;
  if (!Number.isSafeInteger(keep) || keep < 1) throw new Error('RETENTION_KEEP_COUNT_INVALID');
  const at = (session: decibel_retention_session_v1) => session.startedAt ?? session.createdAt;
  const kept = new Set<string>();
  const deleted = new Set<string>();
  const terminal = input.sessions
    .filter((session) => TERMINAL_STATUSES.has(session.status))
    .sort((a, b) => at(b) - at(a));
  for (const session of input.sessions) {
    if (
      isDecibelActiveSessionStatusV1(session.status) ||
      input.sessionsWithOpenIntents.has(session.sessionId)
    )
      kept.add(session.sessionId);
  }
  for (const [index, session] of terminal.entries()) {
    if (kept.has(session.sessionId)) continue;
    (index < keep ? kept : deleted).add(session.sessionId);
  }
  for (const session of input.sessions) {
    if (kept.has(session.sessionId) || deleted.has(session.sessionId)) continue;
    // BLOCKED or unknown statuses are removed only when they provably never traded.
    if (session.startedAt === null && !input.sessionsWithIntents.has(session.sessionId))
      deleted.add(session.sessionId);
    else kept.add(session.sessionId);
  }
  const newest = new Set(terminal.slice(0, DECIBEL_SNAPSHOT_SESSION_COUNT_V1));
  const keptTimes = input.sessions
    .filter(
      (session) =>
        kept.has(session.sessionId) &&
        (newest.has(session) ||
          isDecibelActiveSessionStatusV1(session.status) ||
          input.sessionsWithOpenIntents.has(session.sessionId)),
    )
    .map(at);
  return Object.freeze({
    keepSessionIds: Object.freeze([...kept]),
    deleteSessionIds: Object.freeze([...deleted]),
    snapshotCutoffMs: keptTimes.length === 0 ? null : Math.min(...keptTimes),
  });
}

const tableExists = (db: Database.Database, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;

export function readDecibelRetentionInputsV1(
  sessionDb: Database.Database,
  journalDb: Database.Database,
): Readonly<{
  sessions: readonly decibel_retention_session_v1[];
  sessionsWithIntents: ReadonlySet<string>;
  sessionsWithOpenIntents: ReadonlySet<string>;
}> {
  const sessions = tableExists(sessionDb, 'production_sessions_v1')
    ? (sessionDb
        .prepare(
          'SELECT session_id sessionId, status, started_at startedAt, created_at createdAt FROM production_sessions_v1',
        )
        .all() as decibel_retention_session_v1[])
    : [];
  const ids = (sql: string) =>
    new Set(
      (journalDb.prepare(sql).all() as { sessionId: string | null }[])
        .map((row) => row.sessionId)
        .filter((id): id is string => typeof id === 'string'),
    );
  const hasIntents = tableExists(journalDb, 'execution_intents');
  return Object.freeze({
    sessions,
    sessionsWithIntents: hasIntents
      ? ids(
          "SELECT DISTINCT json_extract(body_json,'$.sessionId') sessionId FROM execution_intents",
        )
      : new Set<string>(),
    sessionsWithOpenIntents: hasIntents
      ? ids(
          `SELECT DISTINCT json_extract(body_json,'$.sessionId') sessionId FROM execution_intents WHERE status NOT IN ${DECIBEL_TERMINAL_INTENT_STATUSES_SQL_V1}`,
        )
      : new Set<string>(),
  });
}

/**
 * Deletes the decision snapshots observed before `cutoffMs`. observed_at has no index, so a
 * plain time filter reads the whole table (4 GB on 2026-12-24: over a minute at startup).
 * Snapshots are written in cycle order: a binary search on the primary key finds the first kept
 * row and only the rows before it are read. The time condition stays, so a newer row is never
 * deleted even if the order were broken.
 */
export function deleteDecibelSnapshotsBeforeV1(
  journalDb: Database.Database,
  cutoffMs: number,
): number {
  const { low: first, high: last } = journalDb
    .prepare(
      'SELECT (SELECT MIN(cycle_sequence) FROM strategy_decision_snapshots) low, (SELECT MAX(cycle_sequence) FROM strategy_decision_snapshots) high',
    )
    .get() as { low: number | null; high: number | null };
  if (first === null || last === null) return 0;
  const next = journalDb.prepare(
    'SELECT cycle_sequence sequence, observed_at observedAt FROM strategy_decision_snapshots WHERE cycle_sequence >= ? ORDER BY cycle_sequence LIMIT 1',
  );
  let low = first;
  let high = last + 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const row = next.get(middle) as { sequence: number; observedAt: number } | undefined;
    if (row === undefined || row.observedAt >= cutoffMs) high = middle;
    else low = row.sequence + 1;
  }
  return journalDb
    .prepare('DELETE FROM strategy_decision_snapshots WHERE cycle_sequence < ? AND observed_at < ?')
    .run(low, cutoffMs).changes;
}

/** The rows every cycle writes again while an order rests, about 100 of each per order. */
const REPEATED_OPEN_ROWS = [
  ['reconciliation_observations', "state='ORDER_OPEN'"],
  ['reconciliation_provenance', "venue_status='OPEN'"],
  ['lifecycle_transitions', "from_state='ACKNOWLEDGED' AND to_state='RECONCILING'"],
  ['lifecycle_transitions', "from_state='RECONCILING' AND to_state='ACKNOWLEDGED'"],
] as const;

/**
 * Deletes the repeated "still open" rows of orders in a terminal status. The first and the last
 * of each kind stay, so every reader (latest row, "was it ever open", "open after the last
 * blocker") gets the same answer as before.
 */
export function deleteDecibelRepeatedOpenRowsV1(journalDb: Database.Database): number {
  if (!tableExists(journalDb, 'execution_intents')) return 0;
  let deleted = 0;
  journalDb.transaction(() => {
    for (const [table, repeated] of REPEATED_OPEN_ROWS) {
      if (!tableExists(journalDb, table)) continue;
      deleted += journalDb
        .prepare(
          `DELETE FROM ${table} WHERE ${repeated}
             AND intent_id IN (SELECT intent_id FROM execution_intents WHERE status IN ${DECIBEL_TERMINAL_INTENT_STATUSES_SQL_V1})
             AND id NOT IN (SELECT MIN(id) FROM ${table} WHERE ${repeated} GROUP BY intent_id
                            UNION SELECT MAX(id) FROM ${table} WHERE ${repeated} GROUP BY intent_id)`,
        )
        .run().changes;
    }
  })();
  return deleted;
}

export function applyDecibelRetentionPlanV1(
  sessionDb: Database.Database,
  journalDb: Database.Database,
  plan: decibel_retention_plan_v1,
): Readonly<{
  deletedSessions: number;
  deletedSnapshots: number;
  deletedRepeats: number;
  trimmedOrders: number;
}> {
  let deletedSessions = 0;
  if (plan.deleteSessionIds.length > 0 && tableExists(sessionDb, 'production_sessions_v1')) {
    const remove = sessionDb.prepare('DELETE FROM production_sessions_v1 WHERE session_id=?');
    sessionDb.transaction(() => {
      // Keep lifetime totals: archive the rows' volume / PnL / fees before deleting them.
      archiveDecibelSessionRowsV1(sessionDb, plan.deleteSessionIds, Date.now());
      for (const id of plan.deleteSessionIds) deletedSessions += remove.run(id).changes;
    })();
  }
  let deletedSnapshots = 0;
  if (plan.snapshotCutoffMs !== null && tableExists(journalDb, 'strategy_decision_snapshots'))
    deletedSnapshots = deleteDecibelSnapshotsBeforeV1(journalDb, plan.snapshotCutoffMs);
  return Object.freeze({
    deletedSessions,
    deletedSnapshots,
    deletedRepeats: deleteDecibelRepeatedOpenRowsV1(journalDb),
    trimmedOrders: limitDecibelOrderHistoryV1(journalDb, Date.now()),
  });
}

/** Housekeeping: plan + apply without VACUUM. Never throws. */
export function runDecibelRetentionV1(
  open: () => Readonly<{ sessionDb: Database.Database; journalDb: Database.Database }>,
  log: (line: string) => void,
): void {
  let handles: Readonly<{ sessionDb: Database.Database; journalDb: Database.Database }> | null =
    null;
  try {
    handles = open();
    const plan = planDecibelDataRetentionV1(
      readDecibelRetentionInputsV1(handles.sessionDb, handles.journalDb),
    );
    const result = applyDecibelRetentionPlanV1(handles.sessionDb, handles.journalDb, plan);
    log(
      `DECIBEL_DATA_RETENTION=APPLIED KEPT_SESSIONS=${plan.keepSessionIds.length} DELETED_SESSIONS=${result.deletedSessions} DELETED_SNAPSHOTS=${result.deletedSnapshots} DELETED_REPEATS=${result.deletedRepeats} TRIMMED_ORDERS=${result.trimmedOrders}`,
    );
  } catch (error) {
    log(
      `DECIBEL_DATA_RETENTION=SKIPPED DETAIL=${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    handles?.sessionDb.close();
    handles?.journalDb.close();
  }
}

/**
 * Applies retention once after each ended session, so a bot that runs for days also keeps only
 * the newest sessions. It runs while nothing trades: the deletion blocks the process briefly.
 */
export function createDecibelIdleRetentionV1(
  dependencies: Readonly<{
    isIdle: () => boolean;
    readNewestSessionId: () => string | null;
    applyRetention: () => void;
  }>,
): () => void {
  let applied = dependencies.readNewestSessionId();
  return () => {
    if (!dependencies.isIdle()) return;
    const newest = dependencies.readNewestSessionId();
    if (newest === applied) return;
    applied = newest;
    dependencies.applyRetention();
  };
}
