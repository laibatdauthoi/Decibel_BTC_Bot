import { z } from 'zod';
import type { decibel_amps_last_day_v1 } from './decibel_amps_log_v1.js';

/** One slow endpoint must not hold back the whole account window for longer than this. */
const READ_TIMEOUT_MS = 6_000;
const SLOW_READ_MS = 2_000;

const AmpsSchema = z.object({
  rank: z.number().nullish(),
  total_amps: z.number(),
  trading_amps: z.number(),
  streak_amps: z.number(),
  bonus_amps: z.number(),
  referral_amps: z.number(),
  vault_amps: z.number(),
  realized_pnl: z.number(),
});
const TierSchema = z.object({
  current_tier: z.string().nullish(),
  tiers: z.array(z.object({ name: z.string(), hz_threshold: z.number(), progress: z.number() })),
});
const StreakSchema = z.object({
  currentStreak: z.number(),
  streakAmpsEstimate: z.number(),
  graceDaysAvailable: z.number(),
  graceDaysUsed: z.number(),
  qualifyingDates: z.array(z.string()),
});
const OverviewSchema = z.object({
  perp_equity_balance: z.number(),
  unrealized_pnl: z.number(),
  realized_pnl: z.number().nullish(),
  volume: z.number().nullish(),
});

const PlayersSchema = z.object({ total_users: z.number() });
const BoostsSchema = z.array(
  z.object({
    market: z.string(),
    multiplier: z.number(),
    start_ms: z.number(),
    end_ms: z.number(),
  }),
);
const TradingAmpsSchema = z.object({
  total_amps: z.number(),
  breakdown: z.array(z.object({ account: z.string(), total_amps: z.number() })).nullish(),
});
const ChartSchema = z.array(z.object({ timestamp: z.number(), data_points: z.number() }));
export const DECIBEL_ACCOUNT_PNL_RANGES_V1 = ['24h', '7d', '30d'] as const;

export type decibel_account_stats_v1 = Readonly<{
  observedAt: number;
  owner: string;
  subaccount: string;
  /** Each part is null when Decibel did not answer it. */
  amps: Readonly<z.infer<typeof AmpsSchema>> | null;
  tier: Readonly<z.infer<typeof TierSchema>> | null;
  streak: Readonly<z.infer<typeof StreakSchema>> | null;
  overview: Readonly<z.infer<typeof OverviewSchema>> | null;
  /** Realized PnL of the subaccount per range: the change of Decibel's cumulative series. */
  pnl: Readonly<Record<(typeof DECIBEL_ACCOUNT_PNL_RANGES_V1)[number], number | null>>;
  /** Wallets on the AMPs leaderboard. */
  totalUsers: number | null;
  /** AMPs multiplier of BTC/USD now; 1 without a boost. */
  btcBoost: number | null;
  /** Measured by the bot, see decibel_amps_log_v1. */
  ampsLastDay?: decibel_amps_last_day_v1 | null;
}>;

type stats_request_v1 = Readonly<{
  tradingHttpUrl: string;
  owner: string;
  apiKey?: string | undefined;
  fetchImpl?: typeof fetch;
  /** Told which endpoint gave no usable answer and why; carries no address and no key. */
  onMissing?: (endpoint: string, reason: string) => void;
  onSlow?: (endpoint: string, durationMs: number) => void;
}>;

async function readPart<value>(
  input: stats_request_v1,
  path: string,
  schema: z.ZodType<value>,
): Promise<value | null> {
  const miss = (reason: string): null => {
    input.onMissing?.(path.split('?')[0]!, reason);
    return null;
  };
  const startedAt = Date.now();
  try {
    const response = await (input.fetchImpl ?? fetch)(
      `${input.tradingHttpUrl.replace(/\/+$/, '')}/api/v1/${path}`,
      {
        headers: input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {},
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      },
    );
    if (!response.ok) return miss(`HTTP_${response.status}`);
    const parsed = schema.safeParse(await response.json());
    return parsed.success
      ? parsed.data
      : miss(`UNEXPECTED_FIELD_${parsed.error.issues[0]?.path.join('.') ?? ''}`);
  } catch (error) {
    return miss(error instanceof Error ? error.name : 'READ_FAILED');
  } finally {
    const durationMs = Date.now() - startedAt;
    if (durationMs >= SLOW_READ_MS) input.onSlow?.(path.split('?')[0]!, durationMs);
  }
}

/** The AMPs totals alone, for the log of the bot. */
export function readDecibelAmpsV1(
  input: stats_request_v1,
): Promise<decibel_account_stats_v1['amps']> {
  return readPart(input, `points/amps?owner=${encodeURIComponent(input.owner)}`, AmpsSchema);
}

/**
 * Trial read: AMPs from trading in the last `days` days, in total and per subaccount. The website
 * of Decibel uses this endpoint; whether the key of the bot may read it is not known yet.
 */
export function readDecibelTradingAmpsV1(
  input: stats_request_v1,
  days: number,
): Promise<Readonly<z.infer<typeof TradingAmpsSchema>> | null> {
  return readPart(
    input,
    `points/trading/amps?owner=${encodeURIComponent(input.owner)}&days=${days}`,
    TradingAmpsSchema,
  );
}

/** Reads the public Decibel statistics of the wallet and of the subaccount in use. */
export async function readDecibelAccountStatsV1(
  input: stats_request_v1 & Readonly<{ subaccount: string; now?: () => number }>,
): Promise<decibel_account_stats_v1> {
  const read = <value>(path: string, schema: z.ZodType<value>) => readPart(input, path, schema);
  const owner = encodeURIComponent(input.owner);
  const account = encodeURIComponent(input.subaccount);
  const readPnl = async (range: string): Promise<number | null> => {
    const points = await read(
      `portfolio_chart?account=${account}&range=${range}&data_type=pnl`,
      ChartSchema,
    );
    if (points === null || points.length === 0) return null;
    const sorted = [...points].sort((left, right) => left.timestamp - right.timestamp);
    return sorted.at(-1)!.data_points - sorted[0]!.data_points;
  };
  const [amps, tier, streak, overview, players, boosts, pnl] = await Promise.all([
    read(`points/amps?owner=${owner}`, AmpsSchema),
    read(`points/tier?owner=${owner}`, TierSchema),
    read(`streaks/account?owner=${owner}`, StreakSchema),
    read(
      `account_overviews?account=${account}&volume_window=30d&include_performance=true`,
      OverviewSchema,
    ),
    read('points/global', PlayersSchema),
    read('points/market_boosts', BoostsSchema),
    Promise.all(DECIBEL_ACCOUNT_PNL_RANGES_V1.map(readPnl)),
  ]);
  const observedAt = (input.now ?? Date.now)();
  return Object.freeze({
    observedAt,
    owner: input.owner,
    subaccount: input.subaccount,
    amps,
    tier,
    streak,
    overview,
    pnl: Object.freeze({
      '24h': pnl[0] ?? null,
      '7d': pnl[1] ?? null,
      '30d': pnl[2] ?? null,
    }),
    totalUsers: players?.total_users ?? null,
    btcBoost:
      boosts === null
        ? null
        : (boosts.find(
            (boost) =>
              boost.market === 'BTC/USD' &&
              boost.start_ms <= observedAt &&
              observedAt < boost.end_ms,
          )?.multiplier ?? 1),
  });
}
