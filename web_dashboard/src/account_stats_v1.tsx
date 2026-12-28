import { useEffect, useState } from 'react';
import type { decibel_account_stats_v1 } from '../../src/decibel_account_stats_v1';
import { botApiPathV1 } from './bot_switcher_v1';
import { getPnlSemanticClassV1 } from './presentation';
import { ShareIcon, useSessionSharePreviewV1, type share_card_v1 } from './share_preview_v1';

const SHOWN_DAYS_V1 = 5;

const format = (value: number, digits = 2): string =>
  value.toLocaleString('en-US', { maximumFractionDigits: digits });
const formatUsd = (value: number, signed = false): string =>
  `${value < 0 ? '-' : signed && value > 0 ? '+' : ''}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
const formatTier = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase();
const toUtcDate = (at: number): string => new Date(at).toISOString().slice(0, 10);

export type account_status_row_v1 = Readonly<{
  label: string;
  /** Null while Decibel did not answer. */
  value: string | null;
  tone?: number | null;
  /** Plain explanation, as a tooltip. */
  hint?: string;
}>;
export type account_status_group_v1 = Readonly<{
  id: 'amps' | 'trading';
  title: string;
  /** What the title counts, as a tooltip. */
  scope: string;
  /** Main figures, drawn large; the first one is also the large figure of the card. */
  headlines: readonly (readonly [string, string | null])[];
  rows: readonly account_status_row_v1[];
  /** Null while its main figure is missing. Never holds a balance or an address. */
  card: share_card_v1 | null;
}>;

/** The two groups of the account window, each with the card its share button draws. */
export function getAccountStatusGroupsV1(
  stats: decibel_account_stats_v1,
): readonly account_status_group_v1[] {
  const { amps, tier, streak, overview, pnl, observedAt } = stats;
  const present = <value,>(
    item: value | null | undefined,
    show: (item: value) => string,
  ): string | null => (item === null || item === undefined ? null : show(item));
  const card = (
    id: string,
    tag: string,
    note: string,
    [label, value]: readonly [string, string | null],
    rows: readonly account_status_row_v1[],
  ): share_card_v1 | null =>
    value === null
      ? null
      : {
          data: {
            sessionId: `account_${id}`,
            observedAt,
            tag,
            headline: [label, value],
            note,
            dark: true,
          },
          rows: rows.flatMap((row) =>
            row.value === null ? [] : [[row.label, row.value] as const],
          ),
        };
  const total = ['Total AMPs', present(amps?.total_amps, (value) => format(value))] as const;
  const days = present(streak?.currentStreak, (value) => `${format(value, 0)} DAYS`);
  const volume = [
    'Volume, last 30 days',
    present(overview?.volume, (value) => formatUsd(value)),
  ] as const;
  const nextTier = tier?.tiers.find((entry) => entry.progress < 100);
  // Decibel's own list of counted days decides, not the volume seen by the bot.
  const todayDone = streak?.qualifyingDates.includes(toUtcDate(observedAt)) === true;
  const lastGain = stats.ampsGains?.days[0];
  const pnlRow = (label: string, value: number | null | undefined): account_status_row_v1 => ({
    label,
    value: present(value, (known) => formatUsd(known, true)),
    tone: value ?? null,
  });
  const rank: account_status_row_v1 = {
    label: 'Rank',
    value: present(
      amps?.rank,
      (value) =>
        `#${format(value, 0)}${stats.totalUsers === null ? '' : ` of ${format(stats.totalUsers, 0)}`}`,
    ),
  };
  const tierRow: account_status_row_v1 = {
    label: 'Tier',
    value: present(tier, ({ current_tier }) => (current_tier ? formatTier(current_tier) : 'NONE')),
    hint: 'Decibel ranks wallets by total AMPs in three tiers: Gold, Double Platinum, Diamond.',
  };
  const streakAmps: account_status_row_v1 = {
    label: 'AMPs from streak',
    value: present(amps?.streak_amps, (value) => format(value)),
  };
  const trading = [
    pnlRow('Realized PnL 24H', pnl['24h']),
    pnlRow('Realized PnL 7D', pnl['7d']),
    pnlRow('Realized PnL 30D', pnl['30d']),
    pnlRow('Realized PnL All Time', overview?.realized_pnl),
  ];
  return [
    {
      id: 'amps',
      title: 'AMPS & STREAK',
      scope: 'The whole wallet, all its subaccounts together.',
      headlines: [total, ['Current streak', days]],
      rows: [
        {
          label: "Today's streak",
          value: present(streak, () => (todayDone ? 'DONE' : 'NOT YET')),
          tone: todayDone ? 1 : null,
          hint: `Read from the days Decibel has counted (UTC, a new day starts at 07:00 in Vietnam). Last one: ${
            [...(streak?.qualifyingDates ?? [])].sort().at(-1) ?? 'none'
          }.`,
        },
        {
          label: 'Days you can miss',
          value: present(streak?.graceDaysAvailable, (value) => format(value, 0)),
          hint: 'Decibel calls them grace days: each one keeps the streak on a day that does not count. They are earned from the taker volume of 14 days.',
        },
        rank,
        tierRow,
        ...(nextTier === undefined
          ? []
          : [
              {
                label: `To ${formatTier(nextTier.name)}`,
                value: present(
                  amps?.total_amps,
                  (value) =>
                    `${format(Math.max(0, nextTier.hz_threshold - value), 0)} AMPs left (${format(nextTier.progress, 0)}%)`,
                ),
                hint: 'The limit moves with the other wallets, because tiers are based on percentiles.',
              },
            ]),
        streakAmps,
        {
          label: 'AMPs from trading, 7D',
          value: present(stats.tradingAmps7d, (value) => format(value)),
        },
        ...(stats.btcBoost !== null && stats.btcBoost > 1
          ? [{ label: 'BTC AMPs boost now', value: `x${format(stats.btcBoost)}`, tone: 1 }]
          : []),
      ],
      card: card('amps', 'AMPS & STREAK', 'Whole wallet, reported by Decibel.', total, [
        { label: 'Current streak', value: days },
        rank,
        tierRow,
        streakAmps,
        ...(lastGain === undefined
          ? []
          : [{ label: `Received ${lastGain.date}`, value: `+${format(lastGain.amps)}` }]),
      ]),
    },
    {
      id: 'trading',
      title: 'TRADING',
      scope: 'The subaccount this bot trades. PnL counts closed trades only.',
      headlines: [volume],
      rows: trading,
      card: card(
        'trading',
        'TRADING',
        'One subaccount. PnL of closed trades, reported by Decibel.',
        volume,
        trading,
      ),
    },
  ];
}

export const AccountStatusView = (
  props: Readonly<{
    stats: decibel_account_stats_v1;
    onShare: (card: share_card_v1) => void;
  }>,
) => {
  const gains = props.stats.ampsGains ?? null;
  return (
    <div className="account-groups">
      {getAccountStatusGroupsV1(props.stats).map((group) => (
        <section key={group.id} className="account-group">
          <header>
            <h3 title={group.scope}>{group.title}</h3>
            <button
              type="button"
              className="account-share"
              title={group.card === null ? 'Decibel did not answer' : 'Share Card'}
              aria-label={`Share ${group.title}`}
              disabled={group.card === null}
              onClick={() => group.card !== null && props.onShare(group.card)}
            >
              <ShareIcon />
            </button>
          </header>
          <div className="account-headlines">
            {group.headlines.map(([label, value]) => (
              <p key={label} className="account-headline">
                <strong>{value ?? 'UNKNOWN'}</strong>
                <span>{label}</span>
              </p>
            ))}
          </div>
          {group.id === 'amps' && (
            <div
              className="account-days"
              title="Every source together: trading, streak, referrals, vault and bonus. Counted by the bot from the wallet total, because Decibel does not give its key the list per day. Decibel adds AMPs once a day at 10:00 Vietnam time. Updates missed while the bot was off are counted together."
            >
              <span>All AMPs received per day (10:00 VN)</span>
              {gains === null ? (
                <small>Starts after the next bot start.</small>
              ) : gains.days.length === 0 ? (
                <small>Counting since {toUtcDate(gains.trackedSince)}, nothing new yet.</small>
              ) : (
                <ul>
                  {gains.days.slice(0, SHOWN_DAYS_V1).map((day) => (
                    <li key={day.date}>
                      <span>{day.date}</span>
                      <b>+{format(day.amps)}</b>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {group.rows.map((row) => (
            <div key={row.label} className="account-row" title={row.hint}>
              <span>{row.label}</span>
              <b className={row.tone ? getPnlSemanticClassV1(row.tone) : undefined}>
                {row.value ?? 'UNKNOWN'}
              </b>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
};

/** An answer younger than this is not asked for again. */
const FRESH_MS_V1 = 10_000;
/** While the window stays open. */
const REFRESH_MS_V1 = 30_000;
const LastStats = new Map<string, decibel_account_stats_v1>();
const PendingStats = new Map<string, Promise<decibel_account_stats_v1>>();

/** Reads the statistics; the page load and the pointer on the button already start it. */
export function loadAccountStatsV1(): Promise<decibel_account_stats_v1> {
  const path = botApiPathV1('/api/account-stats');
  const last = LastStats.get(path);
  if (last !== undefined && Math.abs(Date.now() - last.observedAt) < FRESH_MS_V1)
    return Promise.resolve(last);
  const pending = PendingStats.get(path);
  if (pending !== undefined) return pending;
  const read = fetch(path)
    .then(async (response) => {
      if (!response.ok) throw new Error('ACCOUNT_STATS_UNAVAILABLE');
      const stats = (await response.json()) as decibel_account_stats_v1;
      LastStats.set(path, stats);
      return stats;
    })
    .finally(() => PendingStats.delete(path));
  PendingStats.set(path, read);
  return read;
}

/** Left side of the account window: the last answer at once, a new one as soon as it is in. */
export const AccountStatus = () => {
  const [stats, setStats] = useState<decibel_account_stats_v1 | null>(
    () => LastStats.get(botApiPathV1('/api/account-stats')) ?? null,
  );
  const [state, setState] = useState<'UPDATING' | 'UPDATED' | 'FAILED'>('UPDATING');
  const { openShare, preview } = useSessionSharePreviewV1();
  useEffect(() => {
    let closed = false;
    const refresh = () => {
      setState('UPDATING');
      loadAccountStatsV1()
        .then((next) => {
          if (closed) return;
          setStats(next);
          setState('UPDATED');
        })
        .catch(() => {
          if (!closed) setState('FAILED');
        });
    };
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS_V1);
    return () => {
      closed = true;
      window.clearInterval(timer);
    };
  }, []);
  const time =
    stats === null ? '' : new Date(stats.observedAt).toLocaleTimeString('en-GB', { hour12: false });
  return (
    <div className="account-status">
      <div className="account-title">
        <h2>ACCOUNT STATUS</h2>
        {stats !== null && (
          <span role="status" className={state === 'FAILED' ? 'warning' : undefined}>
            {state === 'UPDATING'
              ? 'UPDATING...'
              : state === 'FAILED'
                ? `NO ANSWER, DATA FROM ${time}`
                : `UPDATED ${time}`}
          </span>
        )}
      </div>
      {stats !== null ? (
        <AccountStatusView stats={stats} onShare={openShare} />
      ) : (
        <p className="wallet-note" role={state === 'FAILED' ? 'alert' : 'status'}>
          {state === 'FAILED'
            ? 'Decibel did not answer. The next try is in 30 seconds.'
            : 'Reading Decibel...'}
        </p>
      )}
      {preview}
    </div>
  );
};
