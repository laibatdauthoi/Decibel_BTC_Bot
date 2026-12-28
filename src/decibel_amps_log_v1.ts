import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';

const LogSchema = z.object({
  version: z.literal(1),
  owner: z.string(),
  trackedSince: z.number(),
  total: z.number(),
  /** Missing in files written before 2026-12-28, 13:00. */
  streakTotal: z.number().nullish(),
  /** Missing in files written before the evening of 2026-12-28. */
  tradingTotal: z.number().nullish(),
  /** Day of the last update the bot has looked at. */
  checked: z.string().nullish(),
  /** Set while updates were missed: the last one seen before them. */
  missedAfter: z.string().nullish(),
  days: z.array(
    z.object({
      /** Day of the update that added the AMPs. */
      date: z.string(),
      amps: z.number(),
      streak: z.number().nullish(),
      trading: z.number().nullish(),
      /** First day the AMPs were earned on, when updates before this one were missed. */
      from: z.string().nullish(),
    }),
  ),
});
type amps_log_v1 = z.infer<typeof LogSchema>;
const KEPT_DAYS = 60;
const DAY_MS = 24 * 60 * 60_000;
/** Decibel adds the AMPs once a day at 03:00 UTC, 10:00 in Vietnam (operator, 2026-12-28). */
const DAILY_UPDATE_MS = 3 * 60 * 60_000;

const toDate = (at: number): string => new Date(at).toISOString().slice(0, 10);
const getUpdateDate = (at: number): string => toDate(at - DAILY_UPDATE_MS);
const getDayBefore = (date: string): string => toDate(Date.parse(date) - DAY_MS);

type amps_totals_v1 = Readonly<{ total: number; streak: number; trading: number }>;

/** AMPs of the last update that added some. */
export type decibel_amps_last_day_v1 = Readonly<{
  /** First and last UTC day they were earned on; the same day unless updates were missed. */
  from: string;
  to: string;
  /** The two parts are null when the file did not hold their total before the update. */
  trading: number | null;
  streak: number | null;
  /** One day, added by the latest daily update: the figure of the last 24 hours. */
  isLast24h: boolean;
}>;

/**
 * AMPs received per daily update, measured from the totals of the wallet: Decibel refuses its
 * own per-day endpoint to the key of the bot (HTTP 403 on 2026-12-28). An update adds what was
 * earned the UTC day before. Updates missed while the bot was off are counted together.
 */
export class decibel_amps_log_v1 {
  private log: amps_log_v1 | null;

  public constructor(
    private readonly path: string,
    private readonly owner: string,
  ) {
    this.log = readLog(path, owner);
  }

  public record(
    { total, streak: streakTotal, trading: tradingTotal }: amps_totals_v1,
    now: number,
  ): void {
    if (![total, streakTotal, tradingTotal].every(Number.isFinite)) return;
    const previous = this.log;
    const date = getUpdateDate(now);
    const checked =
      previous === null ? date : (previous.checked ?? getUpdateDate(previous.trackedSince));
    if (
      previous !== null &&
      previous.checked === date &&
      previous.total === total &&
      previous.streakTotal === streakTotal &&
      previous.tradingTotal === tradingTotal
    )
      return;
    const missedAfter = previous?.missedAfter ?? (checked < getDayBefore(date) ? checked : null);
    const gain = previous === null ? 0 : total - previous.total;
    const days = previous?.days ?? [];
    const known = days.find((day) => day.date === date);
    const getPartGain = (
      value: number,
      before: number | null | undefined,
      part: 'streak' | 'trading',
    ): number | null =>
      before == null || (known !== undefined && known[part] == null)
        ? null
        : Math.max(0, value - before) + (known?.[part] ?? 0);
    // A smaller total is a correction or a new season, not a gain.
    const gained = gain > 0;
    const next: amps_log_v1 = {
      version: 1,
      owner: this.owner,
      trackedSince: previous?.trackedSince ?? now,
      total,
      streakTotal,
      tradingTotal,
      checked: date,
      missedAfter: gained ? null : missedAfter,
      days: gained
        ? [
            {
              date,
              amps: gain + (known?.amps ?? 0),
              streak: getPartGain(streakTotal, previous?.streakTotal, 'streak'),
              trading: getPartGain(tradingTotal, previous?.tradingTotal, 'trading'),
              from: known?.from ?? missedAfter,
            },
            ...days.filter((day) => day.date !== date),
          ].slice(0, KEPT_DAYS)
        : days,
    };
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next)}\n`);
    renameSync(temporary, this.path);
    this.log = next;
  }

  /** The latest measured day, always before today; null until the bot has seen one update. */
  public getLastDay(now: number): decibel_amps_last_day_v1 | null {
    const day = this.log?.days[0];
    if (day === undefined) return null;
    const to = getDayBefore(day.date);
    const from = day.from ?? to;
    return Object.freeze({
      from,
      to,
      trading: day.trading ?? null,
      streak: day.streak ?? null,
      isLast24h: from === to && day.date === getUpdateDate(now),
    });
  }
}

function readLog(path: string, owner: string): amps_log_v1 | null {
  try {
    const parsed = LogSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
    return parsed.success && parsed.data.owner === owner ? parsed.data : null;
  } catch {
    return null;
  }
}
