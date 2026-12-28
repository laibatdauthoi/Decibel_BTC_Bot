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

/** AMPs of the last update that added some. */
export type decibel_amps_last_day_v1 = Readonly<{
  /** First and last UTC day they were earned on; the same day unless updates were missed. */
  from: string;
  to: string;
  amps: number;
  /** Null when only the total was recorded before it. */
  streak: number | null;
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

  public record(total: number, streakTotal: number, now: number): void {
    if (!Number.isFinite(total) || !Number.isFinite(streakTotal)) return;
    const previous = this.log;
    const date = getUpdateDate(now);
    const checked =
      previous === null ? date : (previous.checked ?? getUpdateDate(previous.trackedSince));
    if (
      previous !== null &&
      previous.checked === date &&
      previous.total === total &&
      previous.streakTotal === streakTotal
    )
      return;
    const missedAfter = previous?.missedAfter ?? (checked < getDayBefore(date) ? checked : null);
    const gain = previous === null ? 0 : total - previous.total;
    const days = previous?.days ?? [];
    const known = days.find((day) => day.date === date);
    const streakGain =
      previous?.streakTotal == null || (known !== undefined && known.streak == null)
        ? null
        : Math.max(0, streakTotal - previous.streakTotal) + (known?.streak ?? 0);
    // A smaller total is a correction or a new season, not a gain.
    const gained = gain > 0;
    const next: amps_log_v1 = {
      version: 1,
      owner: this.owner,
      trackedSince: previous?.trackedSince ?? now,
      total,
      streakTotal,
      checked: date,
      missedAfter: gained ? null : missedAfter,
      days: gained
        ? [
            {
              date,
              amps: gain + (known?.amps ?? 0),
              streak: streakGain,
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
  public getLastDay(): decibel_amps_last_day_v1 | null {
    const day = this.log?.days[0];
    if (day === undefined) return null;
    const to = getDayBefore(day.date);
    return Object.freeze({
      from: day.from ?? to,
      to,
      amps: day.amps,
      streak: day.streak ?? null,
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
