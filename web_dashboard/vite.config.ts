import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import {
  calculateDashboardBuildInputsV1,
  writeDashboardBuildStampV1,
} from '../src/dashboard/decibel_dashboard_build_stamp_v1.mjs';

const ProjectRoot = resolve(import.meta.dirname, '..');
let inputs = '';

export default defineConfig({
  root: import.meta.dirname,
  build: { outDir: 'dist', emptyOutDir: true },
  server: { host: '127.0.0.1' },
  plugins: [
    {
      name: 'dashboard-build-stamp',
      apply: 'build',
      // Hashed before the build: a file edited meanwhile makes the next start rebuild.
      buildStart() {
        inputs = calculateDashboardBuildInputsV1(ProjectRoot);
      },
      writeBundle(options) {
        if (options.dir === resolve(import.meta.dirname, 'dist'))
          writeDashboardBuildStampV1(ProjectRoot, inputs);
      },
    },
  ],
});
