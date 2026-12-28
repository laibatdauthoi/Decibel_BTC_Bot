import { DECIBEL_STRATEGY_POLICY_V1 } from '../strategy/decibel_strategy_policy_v1.js';
/**
 * Gas reserve for protection (2026-11-14). Live: a 0.1995 APT gas wallet fell below the
 * 0.2 APT that Aptos required for the old 200,000 gas cap; the bot had just opened a
 * position and could then submit neither the cancel, the TP nor the catastrophe stop.
 *
 * New opening orders (entries and DCA additions) are refused while the gas wallet holds
 * less than the reserve, so an open position always keeps enough gas for its cancel, TP,
 * repricing and unwind. Exits are never blocked by this gate.
 */
/** Max gas units per transaction (DECIBEL_PRODUCTION_MAX_GAS_AMOUNT_V1) x 100 octas (the
 * Aptos minimum gas unit price) = 0.02 APT per submission; keep room for five. */
export const DECIBEL_GAS_ENTRY_RESERVE_APT_V1 = DECIBEL_STRATEGY_POLICY_V1.gas.entryReserveApt;
/** How often the orchestrator re-reads the gas wallet balance. */
export const DECIBEL_GAS_BALANCE_REFRESH_MS_V1 = DECIBEL_STRATEGY_POLICY_V1.gas.balanceRefreshMs;

export function getDecibelGasEntryBlockerV1(balanceApt: number | null | undefined): string | null {
  return typeof balanceApt === 'number' &&
    Number.isFinite(balanceApt) &&
    balanceApt < DECIBEL_GAS_ENTRY_RESERVE_APT_V1
    ? 'ENTRY_GAS_BALANCE_LOW'
    : null;
}

/**
 * The gas status while no session runs, when no orchestrator reads the wallet (2026-12-28).
 * A session makes it forget the balance, so the first tick after the session reads it again.
 * For the operator only: the entry gate keeps its own read.
 */
export function createDecibelIdleGasStatusV1(
  input: Readonly<{
    isIdle: () => boolean;
    /** null when the balance does not matter (no bot key, or sponsored gas). */
    readBalanceApt: () => Promise<number | null>;
    now?: () => number;
    onReadFailure?: (error: unknown) => void;
  }>,
): Readonly<{ tick: () => Promise<void>; getBlocker: () => string | null }> {
  const now = input.now ?? Date.now;
  let balanceApt: number | null = null;
  let checkedAt = Number.NEGATIVE_INFINITY;
  return Object.freeze({
    tick: async () => {
      if (!input.isIdle()) {
        balanceApt = null;
        checkedAt = Number.NEGATIVE_INFINITY;
        return;
      }
      if (now() - checkedAt < DECIBEL_GAS_BALANCE_REFRESH_MS_V1) return;
      checkedAt = now();
      try {
        balanceApt = await input.readBalanceApt();
      } catch (error) {
        // Keep the last known balance: an outage neither warns nor clears a warning.
        input.onReadFailure?.(error);
      }
    },
    getBlocker: () => (input.isIdle() ? getDecibelGasEntryBlockerV1(balanceApt) : null),
  });
}
