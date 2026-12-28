import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  calculateDashboardBuildInputsV1,
  isDashboardBuildCurrentV1,
  writeDashboardBuildStampV1,
} from '../src/dashboard/decibel_dashboard_build_stamp_v1.mjs';
import { DECIBEL_MAINNET_ENDPOINTS_V1 } from '../src/shared/decibel_mainnet_endpoints_v1.js';
import { loadDecibelSdkRuntimeV1 } from '../src/venue/decibel_sdk_runtime_v1.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Startup shortcuts', () => {
  it('uses the same mainnet endpoints as the SDK', async () => {
    const { MAINNET_CONFIG } = await loadDecibelSdkRuntimeV1();
    expect(DECIBEL_MAINNET_ENDPOINTS_V1).toEqual({
      fullnodeUrl: MAINNET_CONFIG.fullnodeUrl,
      tradingHttpUrl: MAINNET_CONFIG.tradingHttpUrl,
    });
  });

  it('rebuilds the dashboard when an input changed, a build is missing or it never finished', () => {
    const root = mkdtempSync(join(tmpdir(), 'decibel-dashboard-stamp-'));
    roots.push(root);
    const write = (path: string, text: string) => writeFileSync(join(root, path), text);
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'web_dashboard', 'src'), { recursive: true });
    mkdirSync(join(root, 'web_dashboard', 'dist'));
    write('package-lock.json', '{}');
    write('src/shared.ts', '1');
    write('web_dashboard/src/main.tsx', '1');
    expect(isDashboardBuildCurrentV1(root)).toBe(false);
    write('web_dashboard/dist/index.html', 'built');
    expect(isDashboardBuildCurrentV1(root)).toBe(false);
    writeDashboardBuildStampV1(root, calculateDashboardBuildInputsV1(root));
    expect(isDashboardBuildCurrentV1(root)).toBe(true);
    write('web_dashboard/src/main.test.tsx', 'tests are not part of the build');
    expect(isDashboardBuildCurrentV1(root)).toBe(true);
    for (const path of ['web_dashboard/src/main.tsx', 'src/shared.ts', 'package-lock.json']) {
      write(path, `changed ${path}`);
      expect(isDashboardBuildCurrentV1(root)).toBe(false);
      writeDashboardBuildStampV1(root, calculateDashboardBuildInputsV1(root));
      expect(isDashboardBuildCurrentV1(root)).toBe(true);
    }
    rmSync(join(root, 'web_dashboard', 'dist', 'index.html'));
    expect(isDashboardBuildCurrentV1(root)).toBe(false);
  });
});
