import { useEffect, useRef, useState } from 'react';
import { botApiPathV1 } from './bot_switcher_v1';
import type { operator_alert_v1 } from './presentation';
import { isPageHiddenV1, usePageVisibilityV1 } from './page_visibility_v1';

export type bot_power_status_v1 = Readonly<{
  autoOff: boolean;
  turnOffAt: number | null;
  blocker: string | null;
}>;

export type bot_power_v1 = Readonly<{
  /** Null until the bot answered (a bot of an older version never does). */
  status: bot_power_status_v1 | null;
  /** The bot turned itself off after a session. */
  off: boolean;
  error: string | null;
  send: (action: 'auto' | 'keep-on', body?: Readonly<Record<string, unknown>>) => void;
}>;

/** Whether a bot that no longer answers turned itself off, and was not lost. */
export function isExpectedOffV1(status: bot_power_status_v1 | null, now: number): boolean {
  return status?.autoOff === true && status.turnOffAt !== null && now >= status.turnOffAt - 10_000;
}

export function useBotPowerV1(): bot_power_v1 {
  const [status, setStatus] = useState<bot_power_status_v1 | null>(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Status = useRef<bot_power_status_v1 | null>(null);
  const publish = (next: bot_power_status_v1): void => {
    Status.current = next;
    setStatus(next);
  };
  const refresh = async (): Promise<void> => {
    try {
      const response = await fetch(botApiPathV1('/api/power'));
      if (response.status === 404) return;
      if (!response.ok) throw new Error('BOT_NOT_ANSWERING');
      publish((await response.json()) as bot_power_status_v1);
      setOff(false);
    } catch {
      if (isExpectedOffV1(Status.current, Date.now())) setOff(true);
    }
  };
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!isPageHiddenV1()) void refresh();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, []);
  usePageVisibilityV1({ onVisible: () => void refresh() });
  const send: bot_power_v1['send'] = (action, body = {}) => {
    setError(null);
    void fetch(botApiPathV1(`/api/power/${action}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('POWER_REQUEST_FAILED');
        publish((await response.json()) as bot_power_status_v1);
      })
      .catch(() => setError('NOT SAVED. TRY AGAIN.'));
  };
  return { status, off, error, send };
}

/** Settings row; it applies at once, also to the running session. */
export const AutoOffSwitch = (props: Readonly<{ power: bot_power_v1 }>) => {
  const { status, error, send } = props.power;
  return (
    <div className="volume-mode-field">
      <span title="Turns the bot off 5 minutes after a session ends, once no position and no order is left. On any doubt the bot stays on.">
        AUTO TURN OFF BOT
      </span>
      <div className="segmented-control">
        {[false, true].map((enabled) => (
          <button
            key={String(enabled)}
            type="button"
            className={status?.autoOff === enabled ? 'active' : ''}
            aria-pressed={status?.autoOff === enabled}
            disabled={status === null}
            onClick={() => {
              if (status?.autoOff !== enabled) send('auto', { enabled });
            }}
          >
            {enabled ? 'AFTER SESSION' : 'OFF'}
          </button>
        ))}
      </div>
      {error !== null && <small role="alert">{error}</small>}
    </div>
  );
};

export const AUTO_OFF_ALERT_ID_V1 = 'auto-turn-off';
/** Same as DECIBEL_AUTO_OFF_DELAY_MS_V1 of the bot; gives the time the countdown began. */
const COUNTDOWN_MS_V1 = 5 * 60_000;

/** The countdown after a session, listed in the bell while it runs. */
export function getAutoOffAlertV1(
  status: bot_power_status_v1 | null,
  now: number,
): operator_alert_v1 | null {
  const turnOffAt = status?.turnOffAt ?? null;
  if (turnOffAt === null) return null;
  const seconds = Math.max(0, Math.ceil((turnOffAt - now) / 1000));
  return {
    id: AUTO_OFF_ALERT_ID_V1,
    timestamp: turnOffAt - COUNTDOWN_MS_V1,
    severity: 'WARNING',
    source: 'SESSION',
    message: `Session finished. The bot turns off in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.`,
    code: 'AUTO_TURN_OFF',
    active: true,
  };
}

export const BotOffScreen = () => (
  <main className="loading bot-off">
    <div>
      <h1>THE BOT IS OFF</h1>
      <p>No session is running, and no position or order was left open.</p>
      <p>To start it again, run this in the project folder:</p>
      <code>npm run decibel:production</code>
      <p>This page comes back by itself.</p>
    </div>
  </main>
);
