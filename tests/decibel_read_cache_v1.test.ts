import { describe, expect, it } from 'vitest';

import {
  createDecibelHistoryPageCacheV1,
  createDecibelTtlCacheV1,
  readDecibelRowTimeV1,
} from '../src/shared/decibel_read_cache_v1.js';

const MINUTE = 60_000;

function setup(pageSize = 3) {
  let now = 100 * MINUTE;
  const Cache = createDecibelHistoryPageCacheV1({
    pageSize,
    refreshMs: 5 * MINUTE,
    settleMs: 10 * MINUTE,
    now: () => now,
  });
  let fetches = 0;
  const fetchPage = (rows: readonly { t: number }[]) => () => {
    fetches += 1;
    return Promise.resolve(rows);
  };
  return {
    Cache,
    advance: (ms: number) => (now += ms),
    now: () => now,
    fetches: () => fetches,
    fetchPage,
  };
}

const rowTime = readDecibelRowTimeV1('t');

describe('decibel history page cache v1', () => {
  it('serves a full, settled page until the refresh time, then reads the venue again', async () => {
    const T = setup();
    const page = [{ t: 1 * MINUTE }, { t: 2 * MINUTE }, { t: 3 * MINUTE }];
    expect(await T.Cache.read('K', rowTime, T.fetchPage(page), T.now())).toBe(page);
    T.advance(4 * MINUTE);
    expect(await T.Cache.read('K', rowTime, T.fetchPage([]), T.now())).toBe(page);
    expect(T.fetches()).toBe(1);
    T.advance(1 * MINUTE);
    const fresh = [{ t: 1 * MINUTE }, { t: 2 * MINUTE }, { t: 4 * MINUTE }];
    expect(await T.Cache.read('K', rowTime, T.fetchPage(fresh), T.now())).toBe(fresh);
    expect(T.fetches()).toBe(2);
  });

  /** A venue with append-only rows that records the start of every read. */
  function venue(pageSize: number, rows: { t: number; id: number }[]) {
    const T = setup(pageSize);
    const starts: (number | undefined)[] = [];
    const whole = () => rows.slice(0, pageSize);
    const read = () =>
      T.Cache.read(
        'K',
        rowTime,
        (from) => {
          starts.push(from);
          return Promise.resolve(rows.filter((row) => row.t >= (from ?? 0)).slice(0, pageSize));
        },
        T.now(),
      );
    return { ...T, rows, starts, whole, read };
  }

  it('reads only the tail of a page that is not full and returns the same rows', async () => {
    const V = venue(6, [
      { t: 1 * MINUTE, id: 1 },
      { t: 2 * MINUTE, id: 2 },
      { t: 2 * MINUTE, id: 3 },
      { t: 95 * MINUTE, id: 4 },
    ]);
    expect(await V.read()).toEqual(V.whole());
    expect(await V.read()).toEqual(V.whole());
    V.rows.push({ t: V.now(), id: 5 });
    expect(await V.read()).toEqual(V.whole());
    expect(V.starts).toEqual([undefined, 2 * MINUTE, 2 * MINUTE]);
    // The page fills up beyond its limit: still the same first rows as a whole read.
    V.rows.push({ t: V.now(), id: 6 }, { t: V.now(), id: 7 });
    expect(await V.read()).toEqual(V.whole());
  });

  it('re-reads the whole page after the refresh time, however often the tail was read', async () => {
    const V = venue(6, [{ t: 1 * MINUTE, id: 1 }]);
    await V.read();
    V.advance(4 * MINUTE);
    await V.read();
    V.advance(1 * MINUTE);
    await V.read();
    expect(V.starts).toEqual([undefined, 1 * MINUTE, undefined]);
  });

  it('reads only the tail of an unlimited history, across pages', async () => {
    const V = venue(
      Number.POSITIVE_INFINITY,
      Array.from({ length: 500 }, (_, i) => ({ t: (i + 1) * 1000, id: i })),
    );
    expect(await V.read()).toEqual(V.rows);
    V.rows.push({ t: V.now(), id: 500 });
    expect(await V.read()).toEqual(V.rows);
    expect(V.starts).toEqual([undefined, 500_000]);
  });

  it('keeps only the latest windows', async () => {
    const T = setup();
    const page = [{ t: 1 * MINUTE }, { t: 2 * MINUTE }, { t: 3 * MINUTE }];
    for (let i = 0; i <= 8; i++) await T.Cache.read(`K${i}`, rowTime, T.fetchPage(page), T.now());
    await T.Cache.read('K8', rowTime, T.fetchPage(page), T.now());
    expect(T.fetches()).toBe(9);
    await T.Cache.read('K0', rowTime, T.fetchPage(page), T.now());
    expect(T.fetches()).toBe(10);
  });

  it('keeps no row that is not settled yet', async () => {
    const V = venue(3, [{ t: 91 * MINUTE, id: 1 }]);
    await V.read();
    await V.read();
    expect(V.starts).toEqual([undefined, undefined]);
  });

  it('never caches rows that are out of order', async () => {
    const T = setup();
    const page = [{ t: 2 * MINUTE }, { t: 1 * MINUTE }, { t: 3 * MINUTE }];
    await T.Cache.read('K', rowTime, T.fetchPage(page), T.now());
    await T.Cache.read('K', rowTime, T.fetchPage(page), T.now());
    expect(T.fetches()).toBe(2);
  });

  it('never caches rows without a numeric time', async () => {
    const T = setup();
    const page = [{ t: 1 }, { t: 2 }, { x: 3 }] as unknown as { t: number }[];
    await T.Cache.read('K', rowTime, T.fetchPage(page), T.now());
    await T.Cache.read('K', rowTime, T.fetchPage(page), T.now());
    expect(T.fetches()).toBe(2);
  });

  it('reads the venue for a window that ends before the cached newest row', async () => {
    const T = setup();
    const page = [{ t: 1 * MINUTE }, { t: 2 * MINUTE }, { t: 3 * MINUTE }];
    await T.Cache.read('K', rowTime, T.fetchPage(page), T.now());
    await T.Cache.read('K', rowTime, T.fetchPage(page), 2 * MINUTE);
    expect(T.fetches()).toBe(2);
  });

  it('keeps keys apart and does not cache a failed read', async () => {
    const T = setup();
    const page = [{ t: 1 * MINUTE }, { t: 2 * MINUTE }, { t: 3 * MINUTE }];
    await T.Cache.read('A', rowTime, T.fetchPage(page), T.now());
    await T.Cache.read('B', rowTime, T.fetchPage(page), T.now());
    expect(T.fetches()).toBe(2);
    const Failing = setup();
    await expect(
      Failing.Cache.read('K', rowTime, () => Promise.reject(new Error('READ_FAILED')), T.now()),
    ).rejects.toThrow('READ_FAILED');
    await Failing.Cache.read('K', rowTime, Failing.fetchPage(page), Failing.now());
    expect(Failing.fetches()).toBe(1);
  });
});

describe('decibel TTL cache v1', () => {
  it('serves the last value until the TTL, and does not cache errors', async () => {
    let now = 0;
    let fetches = 0;
    const Cache = createDecibelTtlCacheV1<number>(MINUTE, () => now);
    const fetch = () => Promise.resolve(++fetches);
    expect(await Cache.read(fetch)).toBe(1);
    now += MINUTE - 1;
    expect(await Cache.read(fetch)).toBe(1);
    now += 1;
    expect(await Cache.read(fetch)).toBe(2);
    now += MINUTE;
    await expect(Cache.read(() => Promise.reject(new Error('DOWN')))).rejects.toThrow('DOWN');
    expect(await Cache.read(fetch)).toBe(3);
  });
});
