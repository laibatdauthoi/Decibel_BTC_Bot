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
}>;
export type account_status_group_v1 = Readonly<{
  id: 'amps' | 'streak' | 'trading';
  title: string;
  /** What the title counts, as a tooltip. */
  scope: string;
  /** Main figure, drawn large in the window and on the card. */
  headline: readonly [string, string | null];
  rows: readonly account_status_row_v1[];
  /** Null while its main figure is missing. Never holds a balance or an address. */
  card: share_card_v1 | null;
}>;

/** The three groups of the account window, each with the card its share button draws. */
export function getAccountStatusGroupsV1(
  stats: decibel_account_stats_v1,
  todayVolumeUsd: number | null,
): readonly account_status_group_v1[] {
  const { amps, tier, streak, overview, pnl, observedAt } = stats;
  const present = <value,>(
    item: value | null | undefined,
    show: (item: value) => string,
  ): string | null => (item === null || item === undefined ? null : show(item));
  const group = (
    input: Omit<account_status_group_v1, 'card'> & Readonly<{ note: string }>,
  ): account_status_group_v1 => {
    const { note, ...rest } = input;
    const [label, value] = input.headline;
    return {
      ...rest,
      card:
        value === null
          ? null
          : {
              data: {
                sessionId: `account_${input.id}`,
                observedAt,
                tag: input.title,
                headline: [label, value],
                note,
              },
              rows: input.rows.flatMap((row) =>
                row.value === null ? [] : [[row.label, row.value] as const],
              ),
            },
    };
  };
  const nextTier = tier?.tiers.find((entry) => entry.progress < 100);
  const total = present(amps?.total_amps, (value) => format(value));
  const days = present(streak?.currentStreak, (value) => `${format(value, 0)} DAYS`);
  const volume = present(overview?.volume, (value) => formatUsd(value));
  const todayCounts = streak?.qualifyingDates.includes(toUtcDate(observedAt)) === true;
  const pnlRow = (label: string, value: number | null | undefined): account_status_row_v1 => ({
    label,
    value: present(value, (known) => formatUsd(known, true)),
    tone: value ?? null,
  });
  return [
    group({
      id: 'amps',
      title: 'AMPS',
      scope: 'The whole wallet, all its subaccounts together.',
      headline: ['Total AMPs', total],
      note: 'AMPs of the whole wallet, reported by Decibel.',
      rows: [
        { label: 'Rank', value: present(amps?.rank, (value) => `#${format(value, 0)}`) },
        {
          label: 'Tier',
          value: present(tier, ({ current_tier }) =>
            current_tier ? formatTier(current_tier) : 'NONE',
          ),
        },
        ...(nextTier === undefined
          ? []
          : [
              {
                label: `To ${formatTier(nextTier.name)}`,
                value: `${format(nextTier.progress, 0)}%`,
              },
            ]),
      ],
    }),
    group({
      id: 'streak',
      title: 'STREAK',
      scope: 'The whole wallet. A day counts by its UTC date.',
      headline: ['Current streak', days],
      note: 'Trading streak of the whole wallet, reported by Decibel.',
      rows: [
        {
          label: 'Today (UTC)',
          value: todayCounts
            ? 'COUNTED'
            : present(
                todayVolumeUsd,
                (value) => `${formatUsd(value)} / ${formatUsd(stats.streakDailyVolumeUsd)}`,
              ),
          tone: todayCounts ? 1 : null,
        },
        {
          label: 'AMPs from streak',
          value: present(amps?.streak_amps, (value) => format(value)),
        },
        {
          label: 'Grace days left',
          value: present(streak?.graceDaysAvailable, (value) => format(value, 0)),
        },
      ],
    }),
    group({
      id: 'trading',
      title: 'TRADING',
      scope: 'The subaccount this bot trades. PnL counts closed trades only.',
      headline: ['Volume, last 30 days', volume],
      note: 'One subaccount. PnL of closed trades, reported by Decibel.',
      rows: [
        pnlRow('Realized PnL 24H', pnl['24h']),
        pnlRow('Realized PnL 7D', pnl['7d']),
        pnlRow('Realized PnL 30D', pnl['30d']),
        pnlRow('Realized PnL All Time', overview?.realized_pnl),
      ],
    }),
  ];
}

export const AccountStatusView = (
  props: Readonly<{
    stats: decibel_account_stats_v1;
    todayVolumeUsd: number | null;
    onShare: (card: share_card_v1) => void;
  }>,
) => {
  const gains = props.stats.ampsGains ?? null;
  return (
    <div className="account-groups">
      {getAccountStatusGroupsV1(props.stats, props.todayVolumeUsd).map((group) => (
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
          <p className="account-headline">
            <strong>{group.headline[1] ?? 'UNKNOWN'}</strong>
            <span>{group.headline[0]}</span>
          </p>
          {group.rows.map((row) => (
            <div key={row.label}>
              <span>{row.label}</span>
              <b className={row.tone ? getPnlSemanticClassV1(row.tone) : undefined}>
                {row.value ?? 'UNKNOWN'}
              </b>
            </div>
          ))}
          {group.id === 'amps' && (
            <div
              className="account-days"
              title="Counted by the bot from the wallet total, because Decibel does not give its key the list per day. Decibel adds AMPs once a day at 10:00 Vietnam time. Updates missed while the bot was off are counted together."
            >
              <span>Received per day (10:00 VN)</span>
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
        </section>
      ))}
    </div>
  );
};

/** Left side of the account window. Reads Decibel only when the window opens. */
export const AccountStatus = (props: Readonly<{ todayVolumeUsd: number | null }>) => {
  const [stats, setStats] = useState<decibel_account_stats_v1 | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { openShare, preview } = useSessionSharePreviewV1();
  useEffect(() => {
    const Abort = new AbortController();
    void fetch(botApiPathV1('/api/account-stats'), { signal: Abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('ACCOUNT_STATS_UNAVAILABLE');
        setStats((await response.json()) as decibel_account_stats_v1);
      })
      .catch(() => {
        if (!Abort.signal.aborted)
          setError('Decibel did not answer. Open this window again in a moment.');
      });
    return () => Abort.abort();
  }, []);
  return (
    <div className="account-status">
      <h2>ACCOUNT STATUS</h2>
      {stats !== null ? (
        <AccountStatusView
          stats={stats}
          todayVolumeUsd={props.todayVolumeUsd}
          onShare={openShare}
        />
      ) : (
        <p className="wallet-note" role={error === null ? 'status' : 'alert'}>
          {error ?? 'Reading Decibel...'}
        </p>
      )}
      {preview}
    </div>
  );
};
