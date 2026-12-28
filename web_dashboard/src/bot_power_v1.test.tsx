import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AccountStatsView } from './account_stats_v1';
import { AutoOffNotice, AutoOffSwitch, isExpectedOffV1, type bot_power_v1 } from './bot_power_v1';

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

  it('does not claim that no points arrived when the daily answer is missing', () => {
    const stats = {
      observedAt: 0,
      owner: '0x1',
      subaccount: '0x2',
      amps: null,
      daily: null,
      tier: null,
      streak: null,
      overview: null,
      pnl: { '24h': null, '7d': null, '30d': null, '90d': null },
      streakDailyVolumeUsd: 5_000,
    };
    expect(
      renderToStaticMarkup(<AccountStatsView stats={stats} todayVolumeUsd={null} />),
    ).not.toContain('NONE IN 14 DAYS');
  });

  it('shows the countdown and tells an automatic turn-off from a lost bot', () => {
    const status = { autoOff: true, turnOffAt: 200_000, blocker: null };
    expect(renderToStaticMarkup(<AutoOffNotice power={power(status)} now={75_000} />)).toContain(
      'TURNS OFF IN 2:05',
    );
    expect(isExpectedOffV1(status, 199_000)).toBe(true);
    expect(isExpectedOffV1(status, 100_000)).toBe(false);
    expect(isExpectedOffV1({ ...status, turnOffAt: null }, 300_000)).toBe(false);
  });
});

it('shows missing Decibel answers as unknown and today against the daily streak volume', () => {
  const markup = renderToStaticMarkup(
    <AccountStatsView
      todayVolumeUsd={1234.5}
      stats={{
        observedAt: Date.UTC(2026, 11, 28, 5),
        owner: '0x1',
        subaccount: '0x2',
        amps: null,
        daily: null,
        tier: null,
        overview: null,
        streak: {
          currentStreak: 4,
          streakAmpsEstimate: 1,
          graceDaysAvailable: 2,
          graceDaysUsed: 0,
          qualifyingDates: ['2026-12-27'],
        },
        pnl: { '24h': -2, '7d': null, '30d': null, '90d': null },
        streakDailyVolumeUsd: 5000,
      }}
    />,
  );
  expect(markup).toContain('$1,234.50 / $5,000.00');
  expect(markup).toContain('4 DAYS');
  expect(markup).toContain('-$2.00');
  expect(markup).toContain('UNKNOWN');
});
