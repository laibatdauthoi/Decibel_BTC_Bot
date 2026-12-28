import { useState } from 'react';
import type { decibel_account_stats_v1 } from '../../src/decibel_account_stats_v1';
import { botApiPathV1 } from './bot_switcher_v1';
import { getPnlSemanticClassV1 } from './presentation';
import { SessionModal } from './session_modal_v1';

const format = (value: number | null | undefined, digits = 2): string =>
  value === null || value === undefined
    ? 'UNKNOWN'
    : value.toLocaleString('en-US', { maximumFractionDigits: digits });
const formatUsd = (value: number | null | undefined): string =>
  value === null || value === undefined
    ? 'UNKNOWN'
    : `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
const formatTier = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase();
const toUtcDate = (at: number): string => new Date(at).toISOString().slice(0, 10);

const Row = (props: Readonly<{ label: string; value: string; tone?: number | null }>) => (
  <div>
    <span>{props.label}</span>
    <b className={getPnlSemanticClassV1(props.tone ?? null)}>{props.value}</b>
  </div>
);

export const AccountStatsView = (
  props: Readonly<{ stats: decibel_account_stats_v1; todayVolumeUsd: number | null }>,
) => {
  const { amps, daily, tier, streak, overview, pnl, streakDailyVolumeUsd } = props.stats;
  const days = [...(daily?.days ?? [])].sort(
    (left, right) => right.day_start_unix_ms - left.day_start_unix_ms,
  );
  const latest = days.find((day) => day.total_amps > 0);
  const nextTier = tier?.tiers.find((entry) => entry.progress < 100);
  const today = toUtcDate(props.stats.observedAt);
  const todayCounts = streak?.qualifyingDates.includes(today) === true;
  return (
    <div className="activity-modal-scroll account-stats">
      <section>
        <h3>AMPS (WHOLE WALLET)</h3>
        <Row label="TOTAL" value={format(amps?.total_amps)} />
        <Row label="RANK" value={amps?.rank == null ? 'UNKNOWN' : `#${format(amps.rank, 0)}`} />
        <Row
          label="LAST RECEIVED"
          value={
            daily === null
              ? 'UNKNOWN'
              : latest === undefined
                ? 'NONE IN 14 DAYS'
                : `+${format(latest.total_amps)} (${toUtcDate(latest.day_start_unix_ms)})`
          }
        />
        <Row label="TRADING" value={format(amps?.trading_amps)} />
        <Row label="STREAK" value={format(amps?.streak_amps)} />
        <Row label="REFERRAL" value={format(amps?.referral_amps)} />
        <Row label="VAULT" value={format(amps?.vault_amps)} />
        <Row label="BONUS" value={format(amps?.bonus_amps)} />
        <Row
          label="TIER"
          value={
            tier === null ? 'UNKNOWN' : tier.current_tier ? formatTier(tier.current_tier) : 'NONE'
          }
        />
        {nextTier !== undefined && (
          <Row
            label={`TO ${formatTier(nextTier.name)}`}
            value={`${format(nextTier.progress, 1)}%`}
          />
        )}
      </section>
      <section>
        <h3>STREAK (WHOLE WALLET)</h3>
        <Row
          label="CURRENT"
          value={streak === null ? 'UNKNOWN' : `${format(streak.currentStreak, 0)} DAYS`}
        />
        <Row label="STREAK AMPS (ESTIMATE)" value={format(streak?.streakAmpsEstimate)} />
        <Row
          label="GRACE DAYS"
          value={
            streak === null
              ? 'UNKNOWN'
              : `${streak.graceDaysAvailable} LEFT, ${streak.graceDaysUsed} USED`
          }
        />
        <Row
          label="TODAY (UTC)"
          value={
            todayCounts
              ? 'COUNTED'
              : `${formatUsd(props.todayVolumeUsd)} / ${formatUsd(streakDailyVolumeUsd)}`
          }
        />
        <h3>PNL (THIS SUBACCOUNT)</h3>
        <Row label="EQUITY" value={formatUsd(overview?.perp_equity_balance)} />
        <Row
          label="UNREALIZED"
          value={formatUsd(overview?.unrealized_pnl)}
          tone={overview?.unrealized_pnl ?? null}
        />
        {(['24h', '7d', '30d', '90d'] as const).map((range) => (
          <Row
            key={range}
            label={`REALIZED ${range.toUpperCase()}`}
            value={formatUsd(pnl[range])}
            tone={pnl[range]}
          />
        ))}
        <Row
          label="REALIZED ALL TIME"
          value={formatUsd(overview?.realized_pnl)}
          tone={overview?.realized_pnl ?? null}
        />
        <Row label="VOLUME 30D" value={formatUsd(overview?.volume)} />
      </section>
      <section>
        <h3>AMPS PER DAY (UTC)</h3>
        <table>
          <thead>
            <tr>
              <th>DAY</th>
              <th>AMPS</th>
              <th>STREAK DAY</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => {
              const date = toUtcDate(day.day_start_unix_ms);
              return (
                <tr key={date}>
                  <td>{date}</td>
                  <td>{format(day.total_amps)}</td>
                  <td>
                    {streak === null ? '?' : streak.qualifyingDates.includes(date) ? 'YES' : '-'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {days.length === 0 && <p>UNKNOWN</p>}
      </section>
      <p className="account-stats-note">
        From Decibel at {new Date(props.stats.observedAt).toLocaleTimeString()}, kept for 5 minutes.
        Decibel gives AMPs per day only, not the time they arrive. Today counts the volume of this
        bot only.
      </p>
    </div>
  );
};

/** Reads Decibel only when it is opened, so it costs no data otherwise. */
export const AccountStatsButton = (props: Readonly<{ todayVolumeUsd: number | null }>) => {
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<decibel_account_stats_v1 | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = (): void => {
    setOpen(true);
    setError(null);
    void fetch(botApiPathV1('/api/account-stats'))
      .then(async (response) => {
        if (response.status === 404) throw new Error('Restart the bot once to use this window.');
        if (!response.ok) throw new Error('Decibel did not answer. Try again in a moment.');
        setStats((await response.json()) as decibel_account_stats_v1);
      })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : 'Decibel did not answer.'),
      );
  };
  return (
    <>
      <button type="button" className="wallet-control" title="AMPs, streak and PnL" onClick={load}>
        AMPS
      </button>
      {open && (
        <SessionModal title="DECIBEL ACCOUNT" close={() => setOpen(false)}>
          {error !== null ? (
            <p className="account-stats-note" role="alert">
              {error}
            </p>
          ) : stats === null ? (
            <p className="account-stats-note">READING DECIBEL...</p>
          ) : (
            <AccountStatsView stats={stats} todayVolumeUsd={props.todayVolumeUsd} />
          )}
        </SessionModal>
      )}
    </>
  );
};
