import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';

const LogSchema = z.object({
  version: z.literal(1),
  owner: z.string(),
  trackedSince: z.number(),
  total: z.number(),
  days: z.array(z.object({ date: z.string(), amps: z.number() })),
});
const KEPT_DAYS = 60;
/** Decibel adds the AMPs once a day at 03:00 UTC, 10:00 in Vietnam (operator, 2026-12-28). */
const DAILY_UPDATE_MS = 3 * 60 * 60_000;

export type decibel_amps_gains_v1 = Readonly<{
  trackedSince: number;
  /** AMPs per daily update, newest first, by the date of that update; days without any are left out. */
  days: readonly Readonly<{ date: string; amps: number }>[];
}>;

/**
 * AMPs received per day, measured from the total of the wallet: Decibel refuses its own
 * per-day endpoint to the key of the bot (HTTP 403 on 2026-12-28). A gain counts for the
 * latest update before the bot saw it, so several updates missed while the bot was off are one.
 */
export class decibel_amps_log_v1 {
  private log: z.infer<typeof LogSchema> | null;

  public constructor(
    private readonly path: string,
    private readonly owner: string,
  ) {
    this.log = readLog(path, owner);
  }

  public record(total: number, now: number): void {
    if (!Number.isFinite(total) || total === this.log?.total) return;
    const previous = this.log;
    const date = new Date(now - DAILY_UPDATE_MS).toISOString().slice(0, 10);
    const gain = previous === null ? 0 : total - previous.total;
    const days = previous?.days ?? [];
    const next = {
      version: 1 as const,
      owner: this.owner,
      trackedSince: previous?.trackedSince ?? now,
      total,
      days:
        // A smaller total is a correction or a new season, not a gain.
        gain <= 0
          ? days
          : [
              { date, amps: gain + (days.find((day) => day.date === date)?.amps ?? 0) },
              ...days.filter((day) => day.date !== date),
            ].slice(0, KEPT_DAYS),
    };
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next)}\n`);
    renameSync(temporary, this.path);
    this.log = next;
  }

  public getGains(): decibel_amps_gains_v1 | null {
    return this.log === null
      ? null
      : Object.freeze({ trackedSince: this.log.trackedSince, days: this.log.days });
  }
}

function readLog(path: string, owner: string): z.infer<typeof LogSchema> | null {
  try {
    const parsed = LogSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
    return parsed.success && parsed.data.owner === owner ? parsed.data : null;
  } catch {
    return null;
  }
}
