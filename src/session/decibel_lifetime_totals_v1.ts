import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { DECIBEL_ACTIVE_SESSION_STATUSES_V1 } from '../execution/decibel_lifecycle_statuses_v1.js';

/**
 * Lifetime (all-time) session totals that survive session retention.
 *
 * Retention keeps only the newest sessions. Before it deletes a session row, the row's
 * volume, net PnL and fees are added to a one-row archive in the same transaction, so the
 * lifetime numbers never shrink. Lifetime = archive + closed session rows + the live
 * session's real-time figures (the live row's persisted PnL is not final yet).
 *
 * Metrics reset: an operator reset stores a reset time (epoch) and clears the archive in one
 * transaction. Nothing is deleted; every lifetime figure then counts only sessions started at
 * or after the reset. A reset is refused while a session is live, so no session straddles it.
 *
 * Subaccounts: the bot keeps one session store when it switches subaccount. Since 2026-12-19 a
 * session records its subaccount and the lifetime figures count only the one in use; a session
 * without that record (older) counts for every subaccount.
 */
export const DECIBEL_LIFETIME_ARCHIVE_TABLE_V1 = 'production_lifetime_archive_v1';
/** Archive of sessions that recorded their subaccount, one row per subaccount. */
export const DECIBEL_SUBACCOUNT_ARCHIVE_TABLE_V1 = 'production_lifetime_archive_by_subaccount_v1';
export const DECIBEL_METRICS_EPOCH_TABLE_V1 = 'production_metrics_epoch_v1';
const LIVE_STATUSES: ReadonlySet<string> = new Set(DECIBEL_ACTIVE_SESSION_STATUSES_V1);

type session_row_v1 = Readonly<Record<string, unknown>>;

export type decibel_lifetime_session_totals_v1 = Readonly<{
  sessionCount: number;
  volumeUsd: number;
  netPnlUsd: number;
  feesUsd: number;
  incompletePnlCount: number;
}>;

export type decibel_overview_lifetime_totals_v1 = Readonly<{
  /** Archived + persisted started sessions, live session included. */
  sessionCount: number;
  /** Archived + closed sessions only; the live session is added from real-time telemetry. */
  closed: decibel_lifetime_session_totals_v1;
  liveSessionIds: readonly string[];
  /** Sessions of other subaccounts in the same store; none of their fills count. */
  otherSubaccountSessionIds: readonly string[];
  /** Metrics reset time, or null when never reset. */
  resetAt: number | null;
}>;

const ARCHIVE_COLUMNS_V1 = `session_count INTEGER NOT NULL, volume_usd REAL NOT NULL,
    net_pnl_usd REAL NOT NULL, fees_usd REAL NOT NULL, incomplete_pnl_count INTEGER NOT NULL,
    updated_at INTEGER NOT NULL`;

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function summarizeSessionRowsV1(
  rows: readonly session_row_v1[],
): decibel_lifetime_session_totals_v1 {
  let volumeUsd = 0;
  let netPnlUsd = 0;
  let feesUsd = 0;
  let incompletePnlCount = 0;
  let sessionCount = 0;
  for (const row of rows) {
    if (finite(row.started_at) === null) continue;
    sessionCount += 1;
    volumeUsd +=
      finite(row.total_executed_volume_usd) ??
      (finite(row.maker_volume_usd) ?? 0) + (finite(row.taker_volume_usd) ?? 0);
    const pnl = finite(row.session_pnl_usd);
    if (row.pnl_complete === 1 && pnl !== null) {
      netPnlUsd += pnl;
      feesUsd += finite(row.fees_usd) ?? 0;
    } else incompletePnlCount += 1;
  }
  return Object.freeze({ sessionCount, volumeUsd, netPnlUsd, feesUsd, incompletePnlCount });
}

const tableExists = (db: Database.Database, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;

export function readMetricsResetAtV1(db: Database.Database): number | null {
  if (!tableExists(db, DECIBEL_METRICS_EPOCH_TABLE_V1)) return null;
  const row = db
    .prepare(`SELECT reset_at resetAt FROM ${DECIBEL_METRICS_EPOCH_TABLE_V1} WHERE id=1`)
    .get() as { resetAt: unknown } | undefined;
  return finite(row?.resetAt);
}

/** Sessions that count toward lifetime figures: started (or starting) at/after the reset. */
const afterReset = (row: session_row_v1, resetAt: number | null) => {
  const startedAt = finite(row.started_at);
  return resetAt === null || startedAt === null || startedAt >= resetAt;
};

const readSubaccount = (row: session_row_v1) =>
  typeof row.subaccount_address === 'string' ? row.subaccount_address : null;

function readArchiveV1(
  db: Database.Database,
  subaccount: string | null,
): decibel_lifetime_session_totals_v1 {
  const read = (table: string, where: string, values: readonly string[]) =>
    tableExists(db, table)
      ? (db
          .prepare(
            `SELECT session_count sessionCount, volume_usd volumeUsd, net_pnl_usd netPnlUsd,
              fees_usd feesUsd, incomplete_pnl_count incompletePnlCount FROM ${table} ${where}`,
          )
          .all(...values) as decibel_lifetime_session_totals_v1[])
      : [];
  return [
    ...read(DECIBEL_LIFETIME_ARCHIVE_TABLE_V1, '', []),
    ...(subaccount === null
      ? read(DECIBEL_SUBACCOUNT_ARCHIVE_TABLE_V1, '', [])
      : read(DECIBEL_SUBACCOUNT_ARCHIVE_TABLE_V1, 'WHERE subaccount=?', [subaccount])),
  ].reduce(addTotals, {
    sessionCount: 0,
    volumeUsd: 0,
    netPnlUsd: 0,
    feesUsd: 0,
    incompletePnlCount: 0,
  });
}

const addTotals = (
  left: decibel_lifetime_session_totals_v1,
  right: decibel_lifetime_session_totals_v1,
): decibel_lifetime_session_totals_v1 =>
  Object.freeze({
    sessionCount: left.sessionCount + right.sessionCount,
    volumeUsd: left.volumeUsd + right.volumeUsd,
    netPnlUsd: left.netPnlUsd + right.netPnlUsd,
    feesUsd: left.feesUsd + right.feesUsd,
    incompletePnlCount: left.incompletePnlCount + right.incompletePnlCount,
  });

/**
 * Adds the given session rows to the archive of their subaccount. Call inside the transaction
 * that deletes them. Rows that never started add nothing.
 */
export function archiveDecibelSessionRowsV1(
  db: Database.Database,
  sessionIds: readonly string[],
  now: number,
): void {
  const select = db.prepare('SELECT * FROM production_sessions_v1 WHERE session_id=?');
  const resetAt = readMetricsResetAtV1(db);
  // Sessions from before a metrics reset are already outside the lifetime figures.
  const rows = sessionIds
    .map((id) => select.get(id) as session_row_v1 | undefined)
    .filter((row): row is session_row_v1 => row !== undefined && afterReset(row, resetAt));
  for (const subaccount of new Set(rows.map(readSubaccount))) {
    const added = summarizeSessionRowsV1(rows.filter((row) => readSubaccount(row) === subaccount));
    const [table, key, keyType, keyValue] =
      subaccount === null
        ? [DECIBEL_LIFETIME_ARCHIVE_TABLE_V1, 'id', 'INTEGER PRIMARY KEY CHECK(id=1)', 1]
        : [DECIBEL_SUBACCOUNT_ARCHIVE_TABLE_V1, 'subaccount', 'TEXT PRIMARY KEY', subaccount];
    db.exec(`CREATE TABLE IF NOT EXISTS ${table}(${key} ${keyType}, ${ARCHIVE_COLUMNS_V1})`);
    db.prepare(
      `INSERT INTO ${table}
         (${key},session_count,volume_usd,net_pnl_usd,fees_usd,incomplete_pnl_count,updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(${key}) DO UPDATE SET session_count=session_count+excluded.session_count,
         volume_usd=volume_usd+excluded.volume_usd, net_pnl_usd=net_pnl_usd+excluded.net_pnl_usd,
         fees_usd=fees_usd+excluded.fees_usd,
         incomplete_pnl_count=incomplete_pnl_count+excluded.incomplete_pnl_count,
         updated_at=excluded.updated_at`,
    ).run(
      keyValue,
      added.sessionCount,
      added.volumeUsd,
      added.netPnlUsd,
      added.feesUsd,
      added.incompletePnlCount,
      now,
    );
  }
}

/** UI-only read model; opens the session store read-only and never creates it. */
export function readDecibelOverviewLifetimeTotalsV1(
  path: string,
  /** Subaccount the bot runs on; null counts every session of the store. */
  subaccount: string | null = null,
): decibel_overview_lifetime_totals_v1 | null {
  if (!existsSync(path)) return null;
  try {
    const Reader = new Database(path, { readonly: true, fileMustExist: true });
    try {
      if (!tableExists(Reader, 'production_sessions_v1')) return null;
      const resetAt = readMetricsResetAtV1(Reader);
      const stored = Reader.prepare(
        'SELECT * FROM production_sessions_v1',
      ).all() as session_row_v1[];
      const isOther = (row: session_row_v1) =>
        subaccount !== null && ![null, subaccount].includes(readSubaccount(row));
      const rows = stored.filter((row) => !isOther(row) && afterReset(row, resetAt));
      const live = rows.filter(
        (row) => typeof row.status === 'string' && LIVE_STATUSES.has(row.status),
      );
      const closedRows = rows.filter((row) => !live.includes(row));
      const closed = addTotals(
        readArchiveV1(Reader, subaccount),
        summarizeSessionRowsV1(closedRows),
      );
      const liveStarted = live.filter((row) => finite(row.started_at) !== null).length;
      const sessionIds = (list: readonly session_row_v1[]) =>
        Object.freeze(
          list.map((row) => row.session_id).filter((id): id is string => typeof id === 'string'),
        );
      return Object.freeze({
        sessionCount: closed.sessionCount + liveStarted,
        closed,
        liveSessionIds: sessionIds(live),
        otherSubaccountSessionIds: sessionIds(stored.filter(isOther)),
        resetAt,
      });
    } finally {
      Reader.close();
    }
  } catch {
    return null;
  }
}

/**
 * Lifetime figures in real time: closed totals plus the live session, counted only when the
 * session store still lists it as live (an ended session is already in the closed totals).
 */
export function combineDecibelLifetimeTotalsV1(
  totals: decibel_overview_lifetime_totals_v1 | null,
  live: Readonly<{
    sessionId: string | null;
    volumeUsd: number | null;
    netPnlUsd: number | null;
  }>,
): Readonly<{
  volumeUsd: number | null;
  netPnlUsd: number | null;
  incompletePnlCount: number | null;
}> {
  if (totals === null) return { volumeUsd: null, netPnlUsd: null, incompletePnlCount: null };
  const counted = live.sessionId !== null && totals.liveSessionIds.includes(live.sessionId);
  const closed = totals.closed;
  if (!counted)
    return {
      volumeUsd: closed.volumeUsd,
      netPnlUsd: closed.netPnlUsd,
      incompletePnlCount: closed.incompletePnlCount,
    };
  const pnlKnown = finite(live.netPnlUsd) !== null;
  return {
    volumeUsd: finite(live.volumeUsd) === null ? null : closed.volumeUsd + live.volumeUsd!,
    netPnlUsd: pnlKnown ? closed.netPnlUsd + live.netPnlUsd! : null,
    incompletePnlCount: closed.incompletePnlCount,
  };
}
