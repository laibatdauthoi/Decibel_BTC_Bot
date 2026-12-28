import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decibel_bot_power_v1 } from '../src/decibel_bot_power_v1.js';
import { decibel_dashboard_auth_v1 } from '../src/decibel_dashboard_auth_v1.js';
import {
  handleDecibelProductionWebRequestV1,
  type decibel_production_web_route_context_v1,
} from '../src/decibel_production_web_routes_v1.js';
import {
  DECIBEL_BOT_TOKEN_HEADER_V1,
  decibel_running_bots_v1,
  parseDecibelBotPathV1,
} from '../src/decibel_running_bots_v1.js';

const MAIN = `0x${'01'.repeat(32)}`;
const SUB = `0x${'02'.repeat(32)}`;
const OWNER = `0x${'ab'.repeat(32)}`;

const Servers: Server[] = [];
afterEach(async () => {
  for (const Running of Servers.splice(0)) {
    Running.closeAllConnections();
    await new Promise<void>((resolve) => Running.close(() => resolve()));
  }
});

type reply = Readonly<{ status: number; body: string }>;
function send(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<reply> {
  return new Promise((resolve, reject) => {
    const Request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: options.headers ?? {},
      },
      (response) => {
        let body = '';
        response.on('data', (chunk: Buffer) => (body += chunk.toString()));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
      },
    );
    Request.on('error', reject);
    Request.end(options.body);
  });
}

/** A dashboard server of one bot with the real routes and a recording session controller. */
async function startBot(
  directory: string,
  subaccount: string,
  options: { separate: boolean; sessionActive: boolean; signIn?: boolean },
) {
  const started: unknown[] = [];
  const clients = new Set();
  const Context: { value?: decibel_production_web_route_context_v1 } = {};
  const Running = createServer((request, response) =>
    handleDecibelProductionWebRequestV1(Context.value!, request, response),
  );
  Servers.push(Running);
  await new Promise<void>((resolve) => Running.listen(0, '127.0.0.1', resolve));
  const { port } = Running.address() as AddressInfo;
  const Bots = new decibel_running_bots_v1({
    directory,
    subaccount,
    port,
    separate: options.separate,
  });
  const turnedOff: string[] = [];
  const power = new decibel_bot_power_v1(
    join(mkdtempSync(join(tmpdir(), 'bots-power-')), 'power.json'),
  );
  const readState = () => ({
    sessionActive: options.sessionActive,
    unresolvedOrders: 0,
    account: { positionBase: 0, openOrders: 0 },
    latestSession: null,
  });
  Context.value = {
    botPower: {
      power,
      readState,
      turnOff: () =>
        power.turnOff({
          refreshAccount: () => Promise.resolve(),
          readState,
          stop: () => turnedOff.push(subaccount),
        }),
    },
    web: { DECIBEL_PRODUCTION_WEB_HOST: '127.0.0.1', DECIBEL_PRODUCTION_WEB_PORT: port },
    environment: {},
    loadedExecutionMode: { mode: { tradingMode: 'testnet', liveTradingEnabled: false } },
    runtimeForensics: { record: () => undefined },
    sessionController: {
      getState: () => ({
        activeSession: options.sessionActive ? { sessionId: subaccount } : null,
      }),
      getHistory: () => [],
      requestStart: (revision: number) => {
        started.push(revision);
        return Promise.resolve({});
      },
    },
    auth: options.signIn
      ? new decibel_dashboard_auth_v1({
          isServedOwner: (address) => address === OWNER,
          isWhitelisted: () => true,
          readAuthKey: () => Promise.resolve(''),
          sessionsPath: join(mkdtempSync(join(tmpdir(), 'bots-auth-')), 'sessions.json'),
        })
      : null,
    secureCookie: false,
    runningBots: Bots,
    clients,
    getTelemetry: () => ({ bot: subaccount }),
  } as unknown as decibel_production_web_route_context_v1;
  Bots.register();
  return { port, Bots, started, clients, turnedOff };
}

describe('One dashboard for every running bot', () => {
  const directory = () => join(mkdtempSync(join(tmpdir(), 'running-bots-')), 'running_bots');

  it('lists both bots and forwards reads to the chosen one', async () => {
    const records = directory();
    const Main = await startBot(records, MAIN, { separate: false, sessionActive: false });
    await startBot(records, SUB, { separate: true, sessionActive: true });
    expect(JSON.parse((await send(Main.port, '/api/bots')).body)).toEqual({
      bots: [
        { subaccount: MAIN, role: 'MAIN', current: true, sessionActive: false },
        { subaccount: SUB, role: 'SUB', current: false, sessionActive: true },
      ],
    });
    expect((await send(Main.port, '/api/telemetry')).body).toBe(JSON.stringify({ bot: MAIN }));
    expect((await send(Main.port, `/api/bots/${SUB}/telemetry`)).body).toBe(
      JSON.stringify({ bot: SUB }),
    );
  });

  it('sends a state change only to the chosen bot, with its body', async () => {
    const records = directory();
    const Main = await startBot(records, MAIN, { separate: false, sessionActive: false });
    const Sub = await startBot(records, SUB, { separate: true, sessionActive: false });
    const post = (headers: Record<string, string>) =>
      send(Main.port, `/api/bots/${SUB}/session/start`, {
        method: 'POST',
        headers,
        body: '{"expectedSettingsRevision":7}',
      });
    // The guard of the serving bot runs first.
    expect(
      await post({ 'Content-Type': 'application/json', Origin: 'https://evil.example' }),
    ).toMatchObject({ status: 403 });
    expect(await post({ 'Content-Type': 'text/plain' })).toMatchObject({ status: 415 });
    expect(Sub.started).toEqual([]);
    await post({ 'Content-Type': 'application/json' });
    expect(Sub.started).toEqual([7]);
    expect(Main.started).toEqual([]);
  });

  it('turns off only the chosen bot, and none with a session', async () => {
    const records = directory();
    const Main = await startBot(records, MAIN, { separate: false, sessionActive: true });
    const Sub = await startBot(records, SUB, { separate: true, sessionActive: false });
    const post = (path: string, body = '{}') =>
      send(Main.port, path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
    expect((await send(Main.port, '/api/power/off')).status).toBe(405);
    expect(await post('/api/power/off')).toEqual({
      status: 409,
      body: '{"error":"SESSION_ACTIVE"}',
    });
    expect(JSON.parse((await post('/api/power/auto', '{"enabled":true}')).body)).toEqual({
      autoOff: true,
      turnOffAt: null,
      blocker: 'SESSION_ACTIVE',
    });
    expect((await post('/api/power/auto', '{"enabled":"yes"}')).status).toBe(400);
    expect((await post(`/api/bots/${SUB}/power/off`)).status).toBe(200);
    // No session can start between the answer and the stop.
    expect((await post(`/api/bots/${SUB}/session/start`)).body).toContain('BOT_TURNING_OFF');
    await vi.waitFor(() => expect(Sub.turnedOff).toEqual([SUB]));
    expect(Sub.started).toEqual([]);
    expect(Main.turnedOff).toEqual([]);
  });

  it('streams events and releases the other bot when the page closes', async () => {
    const records = directory();
    const Main = await startBot(records, MAIN, { separate: false, sessionActive: false });
    const Sub = await startBot(records, SUB, { separate: true, sessionActive: false });
    await new Promise<void>((resolve, reject) => {
      const Request = httpRequest(
        { host: '127.0.0.1', port: Main.port, path: `/api/bots/${SUB}/events` },
        (response) => {
          expect(response.headers['content-type']).toContain('text/event-stream');
          response.once('data', (chunk: Buffer) => {
            expect(chunk.toString()).toContain(SUB);
            expect(Sub.clients.size).toBe(1);
            Request.destroy();
            resolve();
          });
          response.on('error', () => undefined);
        },
      );
      Request.on('error', reject);
      Request.end();
    });
    await expect.poll(() => Sub.clients.size).toBe(0);
  });

  it('needs the wallet sign-in of the serving bot, and no second one', async () => {
    const records = directory();
    const Main = await startBot(records, MAIN, { separate: false, sessionActive: false });
    const Sub = await startBot(records, SUB, {
      separate: true,
      sessionActive: false,
      signIn: true,
    });
    const unsigned = { status: 401, body: '{"error":"AUTH_REQUIRED"}' };
    expect(await send(Sub.port, '/api/bots')).toEqual(unsigned);
    expect(await send(Sub.port, `/api/bots/${MAIN}/telemetry`)).toEqual(unsigned);
    expect(await send(Sub.port, '/api/telemetry')).toEqual(unsigned);
    expect((await send(Main.port, `/api/bots/${SUB}/telemetry`)).status).toBe(200);
  });

  it('refuses a token of another process instead of acting for the wrong bot', async () => {
    const records = directory();
    const Main = await startBot(records, MAIN, { separate: false, sessionActive: false });
    await startBot(records, SUB, { separate: true, sessionActive: false });
    const path = join(records, `${SUB}.json`);
    const record = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...record, token: 'f'.repeat(64) }));
    expect(await send(Main.port, `/api/bots/${SUB}/telemetry`)).toEqual({
      status: 403,
      body: '{"error":"BOT_TOKEN_INVALID"}',
    });
    expect(
      await send(Main.port, '/api/telemetry', { headers: { [DECIBEL_BOT_TOKEN_HEADER_V1]: 'x' } }),
    ).toMatchObject({ status: 403 });
  });

  it('reports a bot that is stopped or does not answer', async () => {
    const records = directory();
    const Main = await startBot(records, MAIN, { separate: false, sessionActive: false });
    expect(await send(Main.port, `/api/bots/${SUB}/telemetry`)).toEqual({
      status: 404,
      body: '{"error":"BOT_NOT_RUNNING"}',
    });
    const Sub = await startBot(records, SUB, { separate: true, sessionActive: false });
    const Stopped = Servers.pop()!;
    Stopped.closeAllConnections();
    await new Promise<void>((resolve) => Stopped.close(() => resolve()));
    expect(await send(Main.port, `/api/bots/${SUB}/telemetry`)).toEqual({
      status: 502,
      body: '{"error":"BOT_NOT_ANSWERING"}',
    });
    expect(JSON.parse((await send(Main.port, '/api/bots')).body)).toMatchObject({
      bots: [{ subaccount: MAIN }, { subaccount: SUB, sessionActive: null }],
    });
    Sub.Bots.unregister();
    expect(readdirSync(records)).toEqual([`${MAIN}.json`]);
  });

  it('ignores records of dead processes and keeps the record of a newer one', () => {
    const records = directory();
    const make = (subaccount: string, alive: boolean) =>
      new decibel_running_bots_v1({
        directory: records,
        subaccount,
        port: 4173,
        separate: false,
        isProcessPresent: () => alive,
      });
    const Old = make(SUB, true);
    Old.register();
    expect(make(MAIN, true).readOthers()).toHaveLength(1);
    expect(make(MAIN, false).readOthers()).toEqual([]);
    make(SUB, true).register();
    Old.unregister();
    expect(readdirSync(records)).toEqual([`${SUB}.json`]);
    writeFileSync(join(records, 'broken.json'), '{');
    expect(make(MAIN, true).readOthers()).toHaveLength(1);
  });

  it('forwards only API paths of the other bot, never sign-in or a second hop', () => {
    expect(parseDecibelBotPathV1(`/api/bots/${SUB}/wallet/subaccounts?owner=0xab`)).toEqual({
      subaccount: SUB,
      path: '/api/wallet/subaccounts?owner=0xab',
    });
    for (const rest of ['auth/verify', 'auth', `bots/${MAIN}/session`, 'bots', '../x', '%2e%2e/x'])
      expect(parseDecibelBotPathV1(`/api/bots/${SUB}/${rest}`)).toBeNull();
    expect(parseDecibelBotPathV1('/api/bots/0x1/session')).toBeNull();
  });
});
