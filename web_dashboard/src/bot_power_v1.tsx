import { useEffect, useRef, useState } from 'react';
import { botApiPathV1 } from './bot_switcher_v1';
import { ConfirmDialog } from './confirm_dialog_v1';
import { isPageHiddenV1, usePageVisibilityV1 } from './page_visibility_v1';

export type bot_power_status_v1 = Readonly<{
  autoOff: boolean;
  turnOffAt: number | null;
  blocker: string | null;
}>;

export type bot_power_v1 = Readonly<{
  /** Null until the bot answered (a bot of an older version never does). */
  status: bot_power_status_v1 | null;
  /** The bot was turned off, by the operator or by itself. */
  off: boolean;
  error: string | null;
  send: (action: 'auto' | 'keep-on' | 'off', body?: Readonly<Record<string, unknown>>) => void;
}>;

const BLOCKERS_V1: Readonly<Record<string, string>> = {
  SESSION_ACTIVE: 'A session is running. End it first.',
  SESSION_STARTING: 'A session is starting. End it first.',
  ORDERS_UNRESOLVED: 'The bot is still confirming its last orders.',
  ACCOUNT_NOT_VERIFIED: 'The bot is still reading the account.',
  POSITION_OPEN: 'A position is open. The bot must stay on to close it.',
  ORDERS_OPEN: 'Orders are still open on the venue.',
};

export function describeTurnOffBlockerV1(blocker: string): string {
  return BLOCKERS_V1[blocker] ?? 'The bot could not be turned off. Try again.';
}

/** Whether a bot that no longer answers was turned off on purpose, not lost. */
export function isExpectedOffV1(
  status: bot_power_status_v1 | null,
  requested: boolean,
  now: number,
): boolean {
  return (
    requested ||
    (status?.autoOff === true && status.turnOffAt !== null && now >= status.turnOffAt - 10_000)
  );
}

export function useBotPowerV1(): bot_power_v1 {
  const [status, setStatus] = useState<bot_power_status_v1 | null>(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Status = useRef<bot_power_status_v1 | null>(null);
  const Requested = useRef(false);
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
      setOff((current) => {
        // Answering again after it was off: the bot was started again.
        if (current) Requested.current = false;
        return false;
      });
    } catch {
      if (isExpectedOffV1(Status.current, Requested.current, Date.now())) setOff(true);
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
        const result = (await response.json()) as { error?: string };
        if (!response.ok) throw new Error(result.error ?? 'POWER_REQUEST_FAILED');
        if (action === 'off') Requested.current = true;
        else publish(result as unknown as bot_power_status_v1);
      })
      .catch((reason: unknown) =>
        setError(describeTurnOffBlockerV1(reason instanceof Error ? reason.message : '')),
      );
  };
  return { status, off, error, send };
}

export const BotPowerPanel = (props: Readonly<{ power: bot_power_v1 }>) => {
  const [confirming, setConfirming] = useState(false);
  const { status, error, send } = props.power;
  if (status === null) return null;
  const blocker = status.blocker === null ? null : describeTurnOffBlockerV1(status.blocker);
  return (
    <div className="bot-power">
      <label title="Turns the bot off 5 minutes after a session ends, once no position and no order is left. On any doubt the bot stays on.">
        <input
          type="checkbox"
          checked={status.autoOff}
          onChange={(event) => send('auto', { enabled: event.target.checked })}
        />
        TURN OFF AFTER THE SESSION
      </label>
      <button
        type="button"
        disabled={blocker !== null}
        title={blocker ?? 'Stops the bot program on this computer.'}
        onClick={() => setConfirming(true)}
      >
        TURN OFF BOT
      </button>
      {error !== null && <p role="alert">{error}</p>}
      {confirming && (
        <ConfirmDialog
          title="TURN OFF BOT"
          message="Turn the bot off now? This page stops working until you start the bot again with npm run decibel:production."
          confirmLabel="TURN OFF"
          onConfirm={() => {
            setConfirming(false);
            send('off');
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
};

export const AutoOffNotice = (props: Readonly<{ power: bot_power_v1; now: number }>) => {
  const turnOffAt = props.power.status?.turnOffAt ?? null;
  if (turnOffAt === null) return null;
  const seconds = Math.max(0, Math.ceil((turnOffAt - props.now) / 1000));
  return (
    <div className="auto-off-notice" role="status">
      <span>
        SESSION FINISHED. THE BOT TURNS OFF IN {Math.floor(seconds / 60)}:
        {String(seconds % 60).padStart(2, '0')}
      </span>
      <button type="button" onClick={() => props.power.send('keep-on')}>
        KEEP IT ON
      </button>
    </div>
  );
};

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
