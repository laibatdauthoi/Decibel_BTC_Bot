import { useEffect, useState, type CSSProperties } from 'react';
import type { decibel_account_stats_v1 } from '../../src/decibel_account_stats_v1';
import { botApiPathV1 } from './bot_switcher_v1';
import { getPnlSemanticClassV1 } from './presentation';
import { ShareIcon, useSessionSharePreviewV1, type share_card_v1 } from './share_preview_v1';

const format = (value: number, digits = 2): string =>
  value.toLocaleString('en-US', { maximumFractionDigits: digits });
const formatUsd = (value: number, signed = false): string =>
  `${value < 0 ? '-' : signed && value > 0 ? '+' : ''}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
const formatTier = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase();
/** 2026-12-27 as 27/12/2026. */
const formatDay = (date: string): string => date.split('-').reverse().join('/');
/** 25/12 - 27/12/2026; the first year only when it is another one. */
const formatDays = (from: string, to: string): string => {
  if (from === to) return formatDay(to);
  const first = formatDay(from);
  return `${from.slice(0, 4) === to.slice(0, 4) ? first.slice(0, 5) : first} - ${formatDay(to)}`;
};
const toUtcDate = (at: number): string => new Date(at).toISOString().slice(0, 10);

export type account_status_row_v1 = Readonly<{
  label: string;
  /** Null while Decibel did not answer. */
  value: string | null;
  tone?: number | null;
  /** Goes on after the label, on a new line when there is no room. */
  detail?: string;
  /** Drawn in the colour of the main figures. */
  highlight?: boolean;
  /** Plain explanation, as a tooltip. */
  hint?: string;
}>;
export type account_status_group_v1 = Readonly<{
  id: 'amps' | 'trading';
  title: string;
  /** What the title counts, as a tooltip. */
  scope: string;
  /** Main figure, drawn large in the window and on the card. */
  headline: readonly [string, string | null];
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
  // Decibel's own list of counted days decides, not the volume seen by the bot. The limit of a
  // day in the hints is from the operator (2026-12-28); the API docs of Decibel say $500.
  const todayDone = streak?.qualifyingDates.includes(toUtcDate(observedAt)) === true;
  const lastDay = stats.ampsLastDay;
  const range = lastDay ? formatDays(lastDay.from, lastDay.to) : '';
  // An older figure keeps its date: it is not what the last 24 hours brought.
  const period = !lastDay || lastDay.isLast24h ? 'last 24h' : `from ${range}`;
  const lastDayHint = !lastDay
    ? 'No day measured yet. Decibel adds AMPs once a day, at 10:00 in Vietnam; the first figure comes with the next update the bot sees.'
    : `AMPs earned on ${range}, added by Decibel at 10:00 in Vietnam the day after.${
        lastDay.from === lastDay.to
          ? ''
          : ' The bot was off for some updates, so these days are counted together.'
      }`;
  const lastDayRow = (label: string, value: number | null | undefined): account_status_row_v1 => ({
    label,
    value: present(value, (known) => `+${format(known)}`) ?? 'NO DATA YET',
    detail: period,
    highlight: value != null,
    hint: lastDayHint,
  });
  const lastDayRows = [
    lastDayRow('Trading AMPs', lastDay?.trading),
    lastDayRow('Streak AMPs', lastDay?.streak),
  ];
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
  const streakTotal: account_status_row_v1 = {
    label: 'Total streak AMPs',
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
      headline: total,
      rows: [
        { label: 'Current streak', value: days, highlight: true },
        streakTotal,
        ...lastDayRows,
        {
          label: "Today's streak",
          value: present(streak, () => (todayDone ? 'DONE' : 'NOT YET')),
          tone: todayDone ? 1 : -1,
          hint: `A day needs $5,000 of volume and starts at 07:00 in Vietnam. Last day Decibel counted: ${
            present([...(streak?.qualifyingDates ?? [])].sort().at(-1), formatDay) ?? 'none'
          }.`,
        },
        {
          label: 'Days you can miss',
          value: present(streak?.graceDaysAvailable, (value) => format(value, 0)),
          hint: 'Days you can stay under $5,000 of volume without losing the streak. Decibel: "Grace days available (earned from 14d taker volume)".',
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
        ...(stats.btcBoost !== null && stats.btcBoost > 1
          ? [{ label: 'BTC AMPs boost now', value: `x${format(stats.btcBoost)}`, tone: 1 }]
          : []),
      ],
      card: card('amps', 'AMPS & STREAK', total, [
        { label: 'Current streak', value: days },
        streakTotal,
        rank,
        tierRow,
        ...lastDayRows
          .filter((row) => row.highlight)
          .map((row) => ({ ...row, label: `${row.label} ${period}` })),
      ]),
    },
    {
      id: 'trading',
      title: 'TRADING',
      scope: 'The subaccount this bot trades. PnL counts closed trades only.',
      headline: volume,
      rows: trading,
      card: card('trading', 'TRADING', volume, trading),
    },
  ];
}

export const AccountStatusView = (
  props: Readonly<{
    stats: decibel_account_stats_v1;
    onShare: (card: share_card_v1) => void;
  }>,
) => {
  return (
    <div className="account-groups">
      {getAccountStatusGroupsV1(props.stats).map((group) => (
        <section key={group.id} className="account-group">
          <header>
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
            <h3 title={group.scope}>{group.title}</h3>
          </header>
          <p className="account-headline">
            <strong
              style={{ '--characters': (group.headline[1] ?? 'UNKNOWN').length } as CSSProperties}
            >
              {group.headline[1] ?? 'UNKNOWN'}
            </strong>
            <span>{group.headline[0]}</span>
          </p>
          {group.rows.map((row) => (
            <div key={row.label} className="account-row" title={row.hint}>
              <span>
                {row.label}
                {row.detail && (
                  <>
                    {' '}
                    <small>{row.detail}</small>
                  </>
                )}
              </span>
              <b
                className={
                  row.highlight
                    ? 'highlight'
                    : row.tone
                      ? getPnlSemanticClassV1(row.tone)
                      : undefined
                }
              >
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
