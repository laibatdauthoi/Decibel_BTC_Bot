import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  BotSwitcherView,
  buildBotApiPathV1,
  getBotUrlV1,
  getSelectedBotV1,
  type dashboard_bot_v1,
} from './bot_switcher_v1';

const MAIN = `0x${'01'.repeat(32)}`;
const SUB = `0x${'02'.repeat(32)}`;
const bots: readonly dashboard_bot_v1[] = [
  { subaccount: MAIN, role: 'MAIN', current: true, sessionActive: true },
  { subaccount: SUB, role: 'SUB', current: false, sessionActive: null },
];
const href = 'http://127.0.0.1:4173/?tab=settings';
const render = (list: readonly dashboard_bot_v1[], selected: string | null) =>
  renderToStaticMarkup(<BotSwitcherView bots={list} selected={selected} href={href} />);

describe('Bot switcher', () => {
  it('sends every request to the chosen bot', () => {
    expect(buildBotApiPathV1('/api/session/start', '?tab=settings')).toBe('/api/session/start');
    expect(buildBotApiPathV1('/api/session/start', `?tab=settings&bot=${SUB}`)).toBe(
      `/api/bots/${SUB}/session/start`,
    );
    expect(getSelectedBotV1('?bot=javascript:alert(1)')).toBeNull();
  });

  it('keeps the tab when it changes the bot', () => {
    expect(getBotUrlV1(href, bots[1])).toBe(`/?tab=settings&bot=${SUB}`);
    expect(getBotUrlV1(`${href}&bot=${SUB}`, bots[0])).toBe('/?tab=settings');
  });

  it('shows nothing for a single bot and marks the shown one of two', () => {
    expect(render(bots.slice(0, 1), null)).toBe('');
    expect(render(bots, null).match(/aria-current="true"[^>]*>/)?.[0]).toContain(MAIN);
    expect(render(bots, SUB).match(/aria-current="true"[^>]*>/)?.[0]).toContain(SUB);
    expect(render(bots, SUB)).toContain('not answering');
    expect(render(bots, SUB)).toContain('SUB 0202');
  });

  it('offers the way back when the chosen bot is not running', () => {
    const markup = render(bots.slice(0, 1), SUB);
    expect(markup).toContain('IS NOT RUNNING');
    expect(markup).toContain('href="/?tab=settings"');
  });
});
