/**
 * Read caches that cut the bot's network use (2026-12-13). Measured before: about 5 GB a day,
 * almost all of it two history pages (about 274 kB) and the 88-market list (34 kB) downloaded
 * again every 5-second cycle.
 *
 * History page cache: the snapshot reads order and trade history oldest-first (ASC) from a
 * fixed baseline with one 200-row page. Once that page is full and its newest row is settled
 * (older than the settle time, so the indexer cannot add a row before it), the venue returns
 * the same rows on every read. The cache serves that page and re-reads it from the venue
 * after `refreshMs`, so behavior is unchanged.
 *
 * A page that is not full (a young account, 2026-12-15: about 270 MB an hour) still gains rows.
 * Its settled rows are kept and only the tail is read, starting at the newest settled time.
 * That works because history rows are append-only: an order's status change is a new row with
 * its own time. The whole page is still re-read after `refreshMs`.
 *
 * TTL cache: serves the last value for `ttlMs`; errors are not cached.
 */

/** Order reconciliation reads many different windows; only the latest ones are kept. */
export const DECIBEL_HISTORY_CACHE_MAX_KEYS_V1 = 8;

export type decibel_history_page_cache_options_v1 = Readonly<{
  pageSize: number;
  refreshMs: number;
  settleMs: number;
  now?: () => number;
}>;

export type decibel_history_page_cache_v1 = Readonly<{
  read<T>(
    key: string,
    rowTime: (row: unknown) => number,
    /** Reads one page, from the window start or from `fromTimestamp` (inclusive). */
    fetchPage: (fromTimestamp?: number) => Promise<readonly T[]>,
    endTimestamp: number,
  ): Promise<readonly T[]>;
}>;

/** `full`: the whole page is settled. Otherwise `rows` are the rows older than `newest`. */
type history_entry = Readonly<{
  rows: readonly unknown[];
  fetchedAt: number;
  newest: number;
  full: boolean;
}>;

export function createDecibelHistoryPageCacheV1(
  options: decibel_history_page_cache_options_v1,
): decibel_history_page_cache_v1 {
  const now = options.now ?? Date.now;
  const Entries = new Map<string, history_entry>();
  return Object.freeze({
    async read<T>(
      key: string,
      rowTime: (row: unknown) => number,
      fetchPage: (fromTimestamp?: number) => Promise<readonly T[]>,
      endTimestamp: number,
    ): Promise<readonly T[]> {
      const cached = Entries.get(key);
      // A window that ends before the cached page's newest row would return fewer rows.
      const usable =
        cached !== undefined &&
        now() - cached.fetchedAt < options.refreshMs &&
        endTimestamp >= cached.newest
          ? cached
          : undefined;
      if (usable?.full === true) return usable.rows as readonly T[];
      const fetched = await (usable === undefined ? fetchPage() : fetchPage(usable.newest));
      const rows =
        usable === undefined
          ? fetched
          : [...(usable.rows as readonly T[]), ...fetched].slice(0, options.pageSize);
      const receivedAt = now();
      // A merged page keeps the time of its last whole read, so `refreshMs` stays a hard limit.
      const fetchedAt = usable?.fetchedAt ?? receivedAt;
      const entry = settle(rows, rowTime, fetchedAt, receivedAt - options.settleMs);
      Entries.delete(key);
      if (entry !== undefined) Entries.set(key, entry);
      for (const oldest of Entries.keys()) {
        if (Entries.size <= DECIBEL_HISTORY_CACHE_MAX_KEYS_V1) break;
        Entries.delete(oldest);
      }
      return rows;
    },
  });

  function settle(
    rows: readonly unknown[],
    rowTime: (row: unknown) => number,
    fetchedAt: number,
    settledUntil: number,
  ): history_entry | undefined {
    const times = rows.map(rowTime);
    const ordered = times.every(
      (time, index) => Number.isFinite(time) && (index === 0 || time >= times[index - 1]!),
    );
    if (!ordered) return undefined;
    const newest = times.filter((time) => time <= settledUntil).at(-1);
    if (newest === undefined) return undefined;
    const full = rows.length >= options.pageSize && newest === times.at(-1);
    // Rows at the boundary time itself come back with the tail, so none is lost or doubled.
    return Object.freeze({
      rows: full ? rows : rows.filter((_row, index) => times[index]! < newest),
      fetchedAt,
      newest,
      full,
    });
  }
}

/** Reads a numeric time field of a venue row; NaN (never cacheable) when it is missing. */
export function readDecibelRowTimeV1(field: string): (row: unknown) => number {
  return (row) => {
    const value =
      typeof row === 'object' && row !== null ? (row as Record<string, unknown>)[field] : undefined;
    return typeof value === 'number' ? value : Number.NaN;
  };
}

export type decibel_ttl_cache_v1<T> = Readonly<{ read(fetch: () => Promise<T>): Promise<T> }>;

export function createDecibelTtlCacheV1<T>(
  ttlMs: number,
  now: () => number = Date.now,
): decibel_ttl_cache_v1<T> {
  let cached: Readonly<{ value: T; fetchedAt: number }> | null = null;
  return Object.freeze({
    async read(fetch: () => Promise<T>): Promise<T> {
      if (cached !== null && now() - cached.fetchedAt < ttlMs) return cached.value;
      const value = await fetch();
      cached = Object.freeze({ value, fetchedAt: now() });
      return value;
    },
  });
}
