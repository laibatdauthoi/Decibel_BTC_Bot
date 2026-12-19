import { useEffect, useState } from 'react';
import { isPageHiddenV1, usePageVisibilityV1 } from './page_visibility_v1';
import { shortAddressV1 } from './petra_wallet_v1';

/** Mirrors GET /api/bots (src/decibel_running_bots_v1.ts). */
export type dashboard_bot_v1 = Readonly<{
  subaccount: string;
  role: 'MAIN' | 'SUB';
  /** The bot that serves this page. */
  current: boolean;
  sessionActive: boolean | null;
}>;

/** Subaccount of the shown bot from `?bot=`; null is the bot that serves the page. */
export function getSelectedBotV1(search: string): string | null {
  const bot = new URLSearchParams(search).get('bot');
  return bot !== null && /^0x[0-9a-f]{64}$/.test(bot) ? bot : null;
}

/** API path of the shown bot. Sign-in (`/api/auth/…`) always stays with the serving bot. */
export function buildBotApiPathV1(path: string, search: string): string {
  const bot = getSelectedBotV1(search);
  return bot === null ? path : path.replace(/^\/api\//, `/api/bots/${bot}/`);
}

export function botApiPathV1(path: string): string {
  return buildBotApiPathV1(path, typeof window === 'undefined' ? '' : window.location.search);
}

/** Page address that shows `bot`, on the same tab. */
export function getBotUrlV1(href: string, bot: dashboard_bot_v1): string {
  const url = new URL(href);
  if (bot.current) url.searchParams.delete('bot');
  else url.searchParams.set('bot', bot.subaccount);
  return url.pathname + url.search + url.hash;
}

/**
 * Chooses which running bot the page shows. Picking one loads the page again, so nothing read
 * from one bot can be shown for, or sent to, the other.
 */
export const BotSwitcherView = (props: {
  bots: readonly dashboard_bot_v1[];
  selected: string | null;
  href: string;
}) => {
  const missing =
    props.selected !== null && !props.bots.some((bot) => bot.subaccount === props.selected);
  if (props.bots.length < 2 && !missing) return null;
  return (
    <div className="bot-switcher" role="group" aria-label="Bot">
      {props.bots.map((bot) => {
        const shown = props.selected === null ? bot.current : bot.subaccount === props.selected;
        const state =
          bot.sessionActive === null
            ? 'not answering'
            : bot.sessionActive
              ? 'session running'
              : 'no session';
        return (
          <a
            key={bot.subaccount}
            href={getBotUrlV1(props.href, bot)}
            aria-current={shown ? 'true' : undefined}
            className={shown ? 'active' : ''}
            title={`${bot.subaccount} (${state})`}
          >
            <i className={bot.sessionActive === true ? 'running' : ''} />
            {bot.role} {bot.subaccount.slice(-4)}
          </a>
        );
      })}
      {missing && <span role="status">{shortAddressV1(props.selected)} IS NOT RUNNING</span>}
    </div>
  );
};

export const BotSwitcher = () => {
  const [bots, setBots] = useState<readonly dashboard_bot_v1[] | null>(null);
  const refresh = () =>
    fetch('/api/bots')
      .then(async (response) => {
        if (response.ok) setBots(((await response.json()) as { bots: dashboard_bot_v1[] }).bots);
      })
      .catch(() => undefined);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!isPageHiddenV1()) void refresh();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, []);
  usePageVisibilityV1({ onVisible: () => void refresh() });
  if (bots === null) return null;
  return (
    <BotSwitcherView
      bots={bots}
      selected={getSelectedBotV1(window.location.search)}
      href={window.location.href}
    />
  );
};
