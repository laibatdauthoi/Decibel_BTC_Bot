import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { decibel_account_stats_v1 } from '../../src/decibel_account_stats_v1';
import { AccountStatusView, getAccountStatusGroupsV1 } from './account_stats_v1';
import {
  AutoOffField,
  AutoOffToggle,
  getAutoOffAlertV1,
  isExpectedOffV1,
  type bot_power_v1,
} from './bot_power_v1';
import { isUrgentAlertV1 } from './presentation';

const power = (status: bot_power_v1['status']): bot_power_v1 => ({
  status,
  off: false,
  error: null,
  send: vi.fn(() => Promise.resolve(true)),
});

describe('Bot power', () => {
  it('marks the current choice, and none before the bot answered', () => {
    const show = (value: boolean | null) =>
      renderToStaticMarkup(<AutoOffField value={value} onChange={vi.fn()} />);
    expect(show(true)).toMatch(/aria-pressed="true"[^>]*>AFTER SESSION/);
    expect(show(false)).toMatch(/aria-pressed="true"[^>]*>OFF/);
    expect(show(null).match(/disabled=""/g)).toHaveLength(2);
    expect(show(null)).not.toContain('aria-pressed="true"');
  });

  it('switches from the bot state only while a session runs, and always shows the setting', () => {
    const status = { autoOff: true, turnOffAt: null, blocker: null };
    const show = (sessionRunning: boolean, value: bot_power_v1['status'] = status) =>
      renderToStaticMarkup(<AutoOffToggle power={power(value)} sessionRunning={sessionRunning} />);
    expect(show(true)).toContain('aria-checked="true"');
    expect(show(true)).not.toContain('disabled=""');
    expect(show(false)).toContain('aria-checked="true"');
    expect(show(false)).toContain('disabled=""');
    expect(show(false, { ...status, autoOff: false })).toContain('aria-checked="false"');
    expect(show(true, null)).toBe('');
    const Power = power(status);
    const Toggle = AutoOffToggle({ power: Power, sessionRunning: true }) as ReactElement<{
      onClick: () => void;
    }>;
    Toggle.props.onClick();
    expect(Power.send).toHaveBeenCalledWith('auto', { enabled: false });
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
    pnl: { '24h': -2, '7d': null, '30d': 3 },
    totalUsers: 12_000,
    btcBoost: 1,
    ampsLastDay: { from: '2026-12-27', to: '2026-12-27', amps: 12.5, streak: 8 },
  };
  const show = (value: decibel_account_stats_v1) =>
    renderToStaticMarkup(<AccountStatusView stats={value} onShare={() => undefined} />);

  it('shows the figures, the AMPs of the last day and what Decibel did not answer', () => {
    const markup = show(stats);
    for (const text of [
      'NOT YET',
      '#7 of 12,000',
      '2,957.18',
      '4 DAYS',
      '-$2.00',
      'UNKNOWN',
      '<small>27/12/2026</small>',
      '+12.5',
      '+8',
    ])
      expect(markup).toContain(text);
    const missed = { from: '2026-12-25', to: '2026-12-27', amps: 30, streak: null };
    expect(show({ ...stats, ampsLastDay: missed })).toContain('<small>25/12 - 27/12/2026</small>');
    const newYear = { ...missed, from: '2026-12-31', to: '2027-01-01' };
    expect(show({ ...stats, ampsLastDay: newYear })).toContain('31/12/2026 - 01/01/2027');
    expect(show({ ...stats, ampsLastDay: null })).toContain('NO DATA YET');
    const [group] = getAccountStatusGroupsV1({ ...stats, ampsLastDay: missed });
    expect(group.card!.rows).toContainEqual(['AMPs from 25/12 - 27/12/2026', '+30']);
    const [complete] = getAccountStatusGroupsV1(stats);
    expect(complete?.card?.rows).toContainEqual(['Streak AMPs from 27/12/2026', '+8']);
  });

  it('takes the streak of today from the days Decibel counted', () => {
    const streak = { ...stats.streak!, qualifyingDates: ['2026-12-28', '2026-12-27'] };
    const markup = show({ ...stats, streak });
    expect(markup).toContain('DONE');
    expect(markup).not.toContain('NOT YET');
  });

  it('shows a BTC boost only while there is one', () => {
    expect(show(stats)).not.toContain('boost');
    expect(show({ ...stats, btcBoost: 1.5 })).toContain('x1.5');
  });

  it('shares each group without a balance or an address, and not without its main figure', () => {
    const groups = getAccountStatusGroupsV1(stats);
    expect(groups.map(({ card }) => 'headline' in card!.data && card!.data.headline[1])).toEqual([
      '4,159.02',
      '$88,000.00',
    ]);
    expect(groups.every(({ card }) => card!.rows.length <= 6)).toBe(true);
    const shared = JSON.stringify(groups.map(({ card }) => card));
    for (const secret of ['77.77', '0xowner', '0xsubaccount', 'UNKNOWN'])
      expect(shared).not.toContain(secret);
    const [amps] = getAccountStatusGroupsV1({ ...stats, amps: null });
    expect(amps?.card).toBeNull();
  });
});
