import { describe, expect, it } from 'vitest';

import {
  createDecibelHistoryPageCacheV1,
  createDecibelTtlCacheV1,
  readDecibelRowTimeV1,
} from '../src/decibel_read_cache_v1.js';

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

  it('never caches a page that is not full, since new rows can still join it', async () => {
    const T = setup();
    const page = [{ t: 1 * MINUTE }, { t: 2 * MINUTE }];
    await T.Cache.read('K', rowTime, T.fetchPage(page), T.now());
    await T.Cache.read('K', rowTime, T.fetchPage(page), T.now());
    expect(T.fetches()).toBe(2);
  });

  it('never caches a page whose newest row is not settled yet', async () => {
    const T = setup();
    const page = [{ t: 1 * MINUTE }, { t: 2 * MINUTE }, { t: T.now() - 9 * MINUTE }];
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
