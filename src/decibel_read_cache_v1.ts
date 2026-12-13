/**
 * Read caches that cut the bot's network use (2026-12-13). Measured before: about 5 GB a day,
 * almost all of it two history pages (about 274 kB) and the 88-market list (34 kB) downloaded
 * again every 5-second cycle.
 *
 * History page cache: the snapshot reads order and trade history oldest-first (ASC) from a
 * fixed baseline with one 200-row page. Once that page is full and its newest row is settled
 * (older than the settle time, so the indexer cannot add a row before it), the venue returns
 * the same rows on every read. The cache serves that page and re-reads it from the venue
 * after `refreshMs`, so behavior is unchanged. A page that is not full is never served from
 * the cache, because new rows can still join it.
 *
 * TTL cache: serves the last value for `ttlMs`; errors are not cached.
 */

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
    fetchPage: () => Promise<readonly T[]>,
    endTimestamp: number,
  ): Promise<readonly T[]>;
}>;

type history_entry = Readonly<{ rows: readonly unknown[]; fetchedAt: number; newest: number }>;

export function createDecibelHistoryPageCacheV1(
  options: decibel_history_page_cache_options_v1,
): decibel_history_page_cache_v1 {
  const now = options.now ?? Date.now;
  const Entries = new Map<string, history_entry>();
  return Object.freeze({
    async read<T>(
      key: string,
      rowTime: (row: unknown) => number,
      fetchPage: () => Promise<readonly T[]>,
      endTimestamp: number,
    ): Promise<readonly T[]> {
      const cached = Entries.get(key);
      // A window that ends before the cached page's newest row would return fewer rows.
      if (
        cached !== undefined &&
        now() - cached.fetchedAt < options.refreshMs &&
        endTimestamp >= cached.newest
      )
        return cached.rows as readonly T[];
      const rows = await fetchPage();
      const fetchedAt = now();
      const newest = rows.length === 0 ? Number.NaN : rowTime(rows[rows.length - 1]);
      const cacheable =
        rows.length >= options.pageSize &&
        Number.isFinite(newest) &&
        newest <= fetchedAt - options.settleMs;
      if (cacheable) Entries.set(key, Object.freeze({ rows, fetchedAt, newest }));
      else Entries.delete(key);
      return rows;
    },
  });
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
