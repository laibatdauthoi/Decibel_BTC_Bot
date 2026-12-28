import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { decibel_account_stats_v1 } from '../../src/decibel_account_stats_v1';
import { AccountStatusView, getAccountStatusGroupsV1 } from './account_stats_v1';
import {
  AutoOffSwitch,
  getAutoOffAlertV1,
  isExpectedOffV1,
  type bot_power_v1,
} from './bot_power_v1';
import { isUrgentAlertV1 } from './presentation';

const power = (status: bot_power_v1['status']): bot_power_v1 => ({
  status,
  off: false,
  error: null,
  send: vi.fn(),
});

describe('Bot power', () => {
  it('marks the current choice, and none before the bot answered', () => {
    const show = (status: bot_power_v1['status']) =>
      renderToStaticMarkup(<AutoOffSwitch power={power(status)} />);
    expect(show({ autoOff: true, turnOffAt: null, blocker: null })).toMatch(
      /aria-pressed="true"[^>]*>AFTER SESSION/,
    );
    expect(show({ autoOff: false, turnOffAt: null, blocker: null })).toMatch(
      /aria-pressed="true"[^>]*>OFF/,
    );
    expect(show(null).match(/disabled=""/g)).toHaveLength(2);
    expect(show(null)).not.toContain('aria-pressed="true"');
  });

  it('shows the countdown and tells an automatic turn-off from a lost bot', () => {
    const status = { autoOff: true, turnOffAt: 200_000, blocker: null };
    const alert = getAutoOffAlertV1(status, 75_000)!;
    expect(alert.message).toContain('turns off in 2:05');
    // Yellow in the bell, without blinking.
    expect([alert.severity, isUrgentAlertV1(alert)]).toEqual(['WARNING', false]);
    expect(getAutoOffAlertV1({ ...status, turnOffAt: null }, 75_000)).toBeNull();
    expect(isExpectedOffV1(status, 199_000)).toBe(true);
    expect(isExpectedOffV1(status, 100_000)).toBe(false);
    expect(isExpectedOffV1({ ...status, turnOffAt: null }, 300_000)).toBe(false);
  });
});

describe('Account status', () => {
  const stats: decibel_account_stats_v1 = {
    observedAt: Date.UTC(2026, 11, 28, 5),
    owner: '0xowner',
    subaccount: '0xsubaccount',
    amps: {
      rank: 7,
      total_amps: 4159.02,
      trading_amps: 1,
      streak_amps: 2957.18,
      bonus_amps: 0,
      referral_amps: 0,
      vault_amps: 0,
      realized_pnl: 0,
    },
    tier: null,
    overview: { perp_equity_balance: 77.77, unrealized_pnl: 0, realized_pnl: -4, volume: 88_000 },
    streak: {
      currentStreak: 4,
      streakAmpsEstimate: 1,
      graceDaysAvailable: 2,
      graceDaysUsed: 0,
      qualifyingDates: ['2026-12-27'],
    },
    pnl: { '24h': -2, '7d': null, '30d': 3, '90d': null },
    streakDailyVolumeUsd: 5000,
    ampsGains: { trackedSince: 0, days: [{ date: '2026-12-28', amps: 12.5 }] },
  };
  const show = (value: decibel_account_stats_v1) =>
    renderToStaticMarkup(
      <AccountStatusView stats={value} todayVolumeUsd={1234.5} onShare={() => undefined} />,
    );

  it('shows the figures, the AMPs per day and what Decibel did not answer', () => {
    const markup = show(stats);
    for (const text of [
      '$1,234.50 / $5,000.00',
      '4 DAYS',
      '-$2.00',
      'UNKNOWN',
      '2026-12-28',
      '+12.5',
    ])
      expect(markup).toContain(text);
    expect(show({ ...stats, ampsGains: null })).toContain('Starts after the next bot start');
  });

  it('shares each group without a balance or an address, and not without its main figure', () => {
    const groups = getAccountStatusGroupsV1(stats, 1234.5);
    expect(groups.map(({ card }) => 'headline' in card!.data && card!.data.headline[1])).toEqual([
      '4,159.02',
      '4 DAYS',
      '$88,000.00',
    ]);
    const shared = JSON.stringify(groups.map(({ card }) => card));
    for (const secret of ['77.77', '0xowner', '0xsubaccount', 'UNKNOWN'])
      expect(shared).not.toContain(secret);
    const [amps] = getAccountStatusGroupsV1({ ...stats, amps: null }, null);
    expect(amps?.card).toBeNull();
  });
});
