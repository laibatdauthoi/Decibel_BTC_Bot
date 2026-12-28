import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AccountStatsView } from './account_stats_v1';
import { AutoOffNotice, BotPowerPanel, isExpectedOffV1, type bot_power_v1 } from './bot_power_v1';

const power = (status: bot_power_v1['status']): bot_power_v1 => ({
  status,
  off: false,
  error: null,
  send: vi.fn(),
});

describe('Bot power', () => {
  it('disables the button with the reason and hides the panel for an older bot', () => {
    const blocked = renderToStaticMarkup(
      <BotPowerPanel power={power({ autoOff: true, turnOffAt: null, blocker: 'POSITION_OPEN' })} />,
    );
    expect(blocked).toMatch(/<button[^>]*disabled=""[^>]*A position is open/);
    expect(blocked).toContain('checked=""');
    expect(renderToStaticMarkup(<BotPowerPanel power={power(null)} />)).toBe('');
  });

  it('shows the countdown and tells a planned turn-off from a lost bot', () => {
    const status = { autoOff: true, turnOffAt: 200_000, blocker: null };
    expect(renderToStaticMarkup(<AutoOffNotice power={power(status)} now={75_000} />)).toContain(
      'TURNS OFF IN 2:05',
    );
    expect(isExpectedOffV1(status, false, 199_000)).toBe(true);
    expect(isExpectedOffV1(status, false, 100_000)).toBe(false);
    expect(isExpectedOffV1({ ...status, turnOffAt: null }, false, 300_000)).toBe(false);
    expect(isExpectedOffV1(null, true, 0)).toBe(true);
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
