/**
 * Which key signs venue transactions (added 2026-11-17).
 *
 * Only the bot key of the wallet signs: created by the bot (never the owner's key), stored
 * encrypted in the wallet workspace, and used only while the owner's Petra authorization of
 * it on the subaccount is active. There is no private-key fallback; without an active
 * authorization the session does not start.
 */
import {
  readDecibelAgentKeystoreV1,
  resolveDecibelAgentKeystorePathV1,
  resolveDecibelKeystoreSecretV1,
  unlockDecibelAgentKeystoreV1,
} from '../wallet/decibel_agent_keystore_v1.js';
import {
  assessDecibelAgentDelegationV1,
  type decibel_agent_delegation_status_v1,
  type decibel_delegation_v1,
} from '../wallet/decibel_agent_delegation_v1.js';
import { resolveDecibelWalletPathsV1 } from '../wallet/decibel_wallet_workspace_v1.js';

export type decibel_executor_signer_environment_v1 = Readonly<{
  DECIBEL_OWNER_ADDRESS?: string;
  DECIBEL_KEYSTORE_SECRET?: string;
  DECIBEL_AGENT_KEYSTORE_PATH?: string;
  DECIBEL_KEYSTORE_SECRET_PATH?: string;
}>;

export function resolveDecibelAgentKeystorePathFromEnvironmentV1(
  environment: decibel_executor_signer_environment_v1,
): string | null {
  if (environment.DECIBEL_AGENT_KEYSTORE_PATH) return environment.DECIBEL_AGENT_KEYSTORE_PATH;
  const owner = environment.DECIBEL_OWNER_ADDRESS?.trim();
  if (!owner) return null;
  return resolveDecibelAgentKeystorePathV1(resolveDecibelWalletPathsV1(owner).root);
}

export type decibel_executor_signer_v1 = Readonly<{
  privateKeyHex: string;
  agentAddress: string;
}>;

/**
 * Whether the wallet's bot key may trade the subaccount now, read without unlocking the key:
 * null when it may, else the refusal code. Checked before every live session start, because
 * the owner can revoke the access in Petra while the runtime is idle.
 */
export async function checkDecibelBotAuthorizationV1(
  environment: decibel_executor_signer_environment_v1,
  readDelegations: () => Promise<readonly decibel_delegation_v1[]>,
  now: () => number = Date.now,
  /** Refuse an access that ends sooner; 0 for a session that already runs. */
  minimumRemainingMs = 0,
): Promise<string | null> {
  const access = await readDecibelBotAccessV1(environment, readDelegations, now);
  if (access === null) return 'BOT_NOT_AUTHORIZED_CONNECT_WALLET';
  if (access.status === 'MISSING' || access.status === 'EXPIRED')
    return `AGENT_DELEGATION_${access.status}`;
  return access.expiresAtMs !== null && access.expiresAtMs - now() < minimumRemainingMs
    ? 'AGENT_DELEGATION_ENDS_TOO_SOON'
    : null;
}

/** Address of the wallet's bot key, read without unlocking it; null when there is none. */
export function readDecibelBotAddressV1(
  environment: decibel_executor_signer_environment_v1,
): string | null {
  const keystorePath = resolveDecibelAgentKeystorePathFromEnvironmentV1(environment);
  return keystorePath === null ? null : (readDecibelAgentKeystoreV1(keystorePath)?.address ?? null);
}

/** The bot key's access to the subaccount now; null when the wallet has no bot key. */
export async function readDecibelBotAccessV1(
  environment: decibel_executor_signer_environment_v1,
  readDelegations: () => Promise<readonly decibel_delegation_v1[]>,
  now: () => number = Date.now,
): Promise<decibel_agent_delegation_status_v1 | null> {
  const address = readDecibelBotAddressV1(environment);
  return address === null
    ? null
    : assessDecibelAgentDelegationV1(await readDelegations(), address, now());
}

export async function resolveDecibelExecutorSignerV1(
  environment: decibel_executor_signer_environment_v1,
  readDelegations: () => Promise<readonly decibel_delegation_v1[]>,
  now: () => number = Date.now,
): Promise<decibel_executor_signer_v1> {
  const refusal = await checkDecibelBotAuthorizationV1(environment, readDelegations, now);
  if (refusal !== null) throw new Error(refusal);
  const material = unlockDecibelAgentKeystoreV1(
    resolveDecibelAgentKeystorePathFromEnvironmentV1(environment) ?? '',
    resolveDecibelKeystoreSecretV1(environment, { create: false }),
  );
  return Object.freeze({ privateKeyHex: material.privateKeyHex, agentAddress: material.address });
}
