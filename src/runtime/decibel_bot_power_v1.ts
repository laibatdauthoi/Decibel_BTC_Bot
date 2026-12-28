import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Time between the end of a session and the automatic turn-off. */
export const DECIBEL_AUTO_OFF_DELAY_MS_V1 = 5 * 60_000;

export type decibel_bot_power_state_v1 = Readonly<{
  sessionActive: boolean;
  /** Orders whose final state is not known yet. */
  unresolvedOrders: number;
  /** Signed BTC position and open orders of the venue; null while there is no fresh read. */
  account: Readonly<{ positionBase: number; openOrders: number }> | null;
  latestSession: Readonly<{ sessionId: string; status: string; pnlComplete: boolean }> | null;
}>;

/**
 * Why the bot must stay on; null when turning it off leaves nothing behind. Missing evidence
 * counts as a reason: a position or an order must never be left without its bot.
 */
export function getDecibelTurnOffBlockerV1(state: decibel_bot_power_state_v1): string | null {
  if (state.sessionActive) return 'SESSION_ACTIVE';
  if (state.unresolvedOrders > 0) return 'ORDERS_UNRESOLVED';
  if (state.account === null) return 'ACCOUNT_NOT_VERIFIED';
  if (state.account.positionBase !== 0) return 'POSITION_OPEN';
  if (state.account.openOrders > 0) return 'ORDERS_OPEN';
  return null;
}

/**
 * Turns the bot off after a session of this process ended cleanly. A bot that was only
 * opened, or whose session was interrupted or blocked, stays on.
 */
export class decibel_bot_power_v1 {
  private enabled: boolean;
  private armedSessionId: string | null = null;
  private turnOffAt: number | null = null;
  private turningOff = false;
  private startsInFlight = 0;

  public constructor(private readonly path: string) {
    this.enabled = readEnabled(path);
  }

  public getState(): Readonly<{ autoOff: boolean; turnOffAt: number | null }> {
    return Object.freeze({ autoOff: this.enabled, turnOffAt: this.turnOffAt });
  }

  public setAutoOff(enabled: boolean): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ version: 1, autoOff: enabled })}\n`);
    renameSync(temporary, this.path);
    this.enabled = enabled;
    if (!enabled) this.turnOffAt = null;
  }

  /** Cancels the countdown until another session ends. */
  public keepOn(): void {
    this.armedSessionId = null;
    this.turnOffAt = null;
  }

  /** False while the bot is turning off: a session must not start then. */
  public beginSessionStart(): boolean {
    if (this.turningOff) return false;
    this.startsInFlight += 1;
    return true;
  }

  public endSessionStart(): void {
    this.startsInFlight -= 1;
  }

  /**
   * Turns off only after a new account read, and checks once more right before stopping.
   * Returns the reason when the bot stays on.
   */
  public async turnOff(
    actions: Readonly<{
      refreshAccount: () => Promise<unknown>;
      readState: () => decibel_bot_power_state_v1;
      stop: () => void;
    }>,
  ): Promise<string | null> {
    if (this.turningOff) return null;
    if (this.startsInFlight > 0) return 'SESSION_STARTING';
    const early = getDecibelTurnOffBlockerV1(actions.readState());
    if (early !== null && early !== 'ACCOUNT_NOT_VERIFIED') return early;
    this.turningOff = true;
    let blocker: string | null;
    try {
      await actions.refreshAccount();
      blocker = getDecibelTurnOffBlockerV1(actions.readState());
    } catch {
      blocker = 'ACCOUNT_NOT_VERIFIED';
    }
    if (blocker !== null) {
      this.turningOff = false;
      return blocker;
    }
    // Leaves time for the answer to reach the page.
    setTimeout(() => {
      if (getDecibelTurnOffBlockerV1(actions.readState()) === null) actions.stop();
      else this.turningOff = false;
    }, 300);
    return null;
  }

  /** Called every few seconds; true when the bot should turn off now. */
  public tick(state: decibel_bot_power_state_v1, activeSessionId: string | null, now: number) {
    if (activeSessionId !== null) this.armedSessionId = activeSessionId;
    const latest = state.latestSession;
    const finished =
      this.armedSessionId !== null &&
      latest?.sessionId === this.armedSessionId &&
      latest.status === 'ENDED' &&
      latest.pnlComplete;
    // Any doubt restarts the full countdown once it is cleared.
    if (!this.enabled || !finished || getDecibelTurnOffBlockerV1(state) !== null) {
      this.turnOffAt = null;
      return false;
    }
    this.turnOffAt ??= now + DECIBEL_AUTO_OFF_DELAY_MS_V1;
    return now >= this.turnOffAt;
  }
}

function readEnabled(path: string): boolean {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return (
      typeof value === 'object' && value !== null && 'autoOff' in value && value.autoOff === true
    );
  } catch {
    return false;
  }
}
