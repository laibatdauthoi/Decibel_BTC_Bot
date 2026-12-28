/**
 * One dashboard for every bot of a wallet (2026-12-19).
 *
 * A second bot (decibel_wallet_workspace_v1, separate subaccount instance) has its own web
 * port. Each running bot writes a small record to `data/wallets/<owner>/running_bots/`, so any
 * of their dashboards can show the others: `/api/bots` lists them and `/api/bots/<subaccount>/…`
 * is forwarded to that bot's own `/api/…`. The bots stay separate processes; only HTTP requests
 * cross over, and every order still comes from the bot that owns the subaccount.
 *
 * The record holds a random token made at process start. The receiving bot accepts a forwarded
 * request only with its own token, so a stale record whose port now belongs to another process
 * is refused instead of reaching the wrong bot. The forwarding bot has already checked the
 * request's origin and wallet sign-in.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import { isDecibelProcessPresentV1 } from './decibel_process_forensics_v1.js';
import {
  isDecibelSeparateSubaccountInstanceV1,
  normalizeDecibelAddressV1,
  resolveDecibelWalletPathsV1,
} from '../wallet/decibel_wallet_workspace_v1.js';

export const DECIBEL_BOT_TOKEN_HEADER_V1 = 'x-decibel-bot-token';
const PROBE_TIMEOUT_MS_V1 = 1_500;

const RecordSchema = z.object({
  subaccount: z.string().regex(/^0x[0-9a-f]{64}$/),
  port: z.number().int().min(1).max(65_535),
  pid: z.number().int().positive(),
  separate: z.boolean(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
});
export type decibel_running_bot_v1 = Readonly<z.infer<typeof RecordSchema>>;

export type decibel_bot_list_entry_v1 = Readonly<{
  subaccount: string;
  role: 'MAIN' | 'SUB';
  /** The bot that serves this dashboard. */
  current: boolean;
  /** null: the process exists but its dashboard did not answer. */
  sessionActive: boolean | null;
}>;

export class decibel_running_bots_v1 {
  private readonly Self: decibel_running_bot_v1;
  private readonly path: string;

  public constructor(
    private readonly options: Readonly<{
      directory: string;
      subaccount: string;
      port: number;
      separate: boolean;
      pid?: number;
      isProcessPresent?: (pid: number) => boolean;
    }>,
  ) {
    this.Self = Object.freeze({
      subaccount: normalizeDecibelAddressV1(options.subaccount),
      port: options.port,
      pid: options.pid ?? process.pid,
      separate: options.separate,
      token: randomBytes(32).toString('hex'),
    });
    this.path = join(options.directory, `${this.Self.subaccount}.json`);
  }

  public register(): void {
    mkdirSync(this.options.directory, { recursive: true });
    writeFileSync(this.path, `${JSON.stringify(this.Self)}\n`, { mode: 0o600 });
  }

  /** Removes the own record; a record that a newer process wrote stays. */
  public unregister(): void {
    if (this.readRecord(this.path)?.token === this.Self.token) rmSync(this.path, { force: true });
  }

  /** Whether a request that carries a bot token was meant for this process. */
  public acceptsToken(token: string): boolean {
    const [given, own] = [Buffer.from(token), Buffer.from(this.Self.token)];
    return given.length === own.length && timingSafeEqual(given, own);
  }

  /** Other bots of this wallet whose process is alive. */
  public readOthers(): readonly decibel_running_bot_v1[] {
    let names: string[];
    try {
      names = readdirSync(this.options.directory);
    } catch {
      return [];
    }
    const isPresent = this.options.isProcessPresent ?? isDecibelProcessPresentV1;
    return names
      .filter((name) => name.endsWith('.json'))
      .map((name) => this.readRecord(join(this.options.directory, name)))
      .filter(
        (record): record is decibel_running_bot_v1 =>
          record !== null && record.subaccount !== this.Self.subaccount && isPresent(record.pid),
      );
  }

  public async list(ownSessionActive: boolean): Promise<readonly decibel_bot_list_entry_v1[]> {
    const own: decibel_bot_list_entry_v1 = {
      subaccount: this.Self.subaccount,
      role: this.Self.separate ? 'SUB' : 'MAIN',
      current: true,
      sessionActive: ownSessionActive,
    };
    const others = await Promise.all(
      this.readOthers().map(async (record): Promise<decibel_bot_list_entry_v1> => ({
        subaccount: record.subaccount,
        role: record.separate ? 'SUB' : 'MAIN',
        current: false,
        sessionActive: await readSessionActive(record),
      })),
    );
    return [own, ...others].sort(
      (left, right) =>
        left.role.localeCompare(right.role) || left.subaccount.localeCompare(right.subaccount),
    );
  }

  /**
   * Forwards one request to another bot, once: it is never sent again after a failure, because
   * the first copy may already have started or ended a session.
   */
  public forward(
    subaccount: string,
    path: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): void {
    const refuse = (status: number, error: string): void => {
      request.resume();
      if (response.headersSent) return void response.destroy();
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(JSON.stringify({ error }));
    };
    const Target = this.readOthers().find((record) => record.subaccount === subaccount);
    if (Target === undefined) return refuse(404, 'BOT_NOT_RUNNING');
    const Upstream = httpRequest(
      {
        ...targetOptions(Target, path),
        method: request.method,
        headers: {
          ...targetOptions(Target, path).headers,
          ...pickHeaders(request.headers, ['accept', 'content-type', 'content-length']),
        },
      },
      (answer) => {
        response.writeHead(
          answer.statusCode ?? 502,
          pickHeaders(answer.headers, [
            'content-type',
            'cache-control',
            'x-content-type-options',
            'x-accel-buffering',
          ]),
        );
        // Server-sent events: the page must see the stream open before the first event.
        response.flushHeaders();
        answer.on('error', () => response.destroy());
        answer.pipe(response);
      },
    );
    Upstream.on('error', () => refuse(502, 'BOT_NOT_ANSWERING'));
    response.once('close', () => Upstream.destroy());
    request.pipe(Upstream);
  }

  private readRecord(path: string): decibel_running_bot_v1 | null {
    try {
      return RecordSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      return null;
    }
  }
}

/** The subaccount and the bot's own API path of `/api/bots/<subaccount>/<rest>`. */
export function parseDecibelBotPathV1(
  url: string,
): Readonly<{ subaccount: string; path: string }> | null {
  const match = /^\/api\/bots\/(0x[0-9a-f]{64})\/([^?]+)(\?.*)?$/.exec(url);
  if (match === null) return null;
  const [, subaccount, rest, query = ''] = match;
  // Sign-in belongs to the bot that serves the page, and a request is forwarded only once.
  if (!/^[a-z-]+(\/[a-z-]+)*$/.test(rest!) || /^(auth|bots)(\/|$)/.test(rest!)) return null;
  return { subaccount: subaccount!, path: `/api/${rest}${query}` };
}

/** Runtime wiring: null when the wallet or the subaccount of this bot is not known. */
export function createDecibelRunningBotsFromEnvironmentV1(
  environment: NodeJS.ProcessEnv,
  port: number,
): decibel_running_bots_v1 | null {
  const owner = environment.DECIBEL_OWNER_ADDRESS?.trim();
  const subaccount = environment.DECIBEL_SUBACCOUNT_ADDRESS?.trim();
  if (!owner || !subaccount) return null;
  return new decibel_running_bots_v1({
    directory: join(resolveDecibelWalletPathsV1(owner).root, 'running_bots'),
    subaccount,
    port,
    separate: isDecibelSeparateSubaccountInstanceV1(environment),
  });
}

function targetOptions(Target: decibel_running_bot_v1, path: string) {
  return {
    host: '127.0.0.1',
    port: Target.port,
    path,
    agent: false as const,
    headers: {
      Host: `127.0.0.1:${Target.port}`,
      [DECIBEL_BOT_TOKEN_HEADER_V1]: Target.token,
    },
  };
}

function pickHeaders(
  headers: IncomingHttpHeaders,
  names: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = headers[name];
      return typeof value === 'string' ? [[name, value]] : [];
    }),
  );
}

const SessionStateSchema = z.object({ activeSession: z.unknown() });

function readSessionActive(Target: decibel_running_bot_v1): Promise<boolean | null> {
  return new Promise((resolve) => {
    const Probe = httpRequest(
      {
        ...targetOptions(Target, '/api/session'),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS_V1),
      },
      (answer) => {
        const chunks: Buffer[] = [];
        answer.on('data', (chunk: Buffer) => chunks.push(chunk));
        answer.on('error', () => resolve(null));
        answer.on('end', () => {
          try {
            if (answer.statusCode !== 200) return resolve(null);
            const state = SessionStateSchema.parse(
              JSON.parse(Buffer.concat(chunks).toString('utf8')),
            );
            resolve(state.activeSession != null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    Probe.on('error', () => resolve(null));
    Probe.end();
  });
}
