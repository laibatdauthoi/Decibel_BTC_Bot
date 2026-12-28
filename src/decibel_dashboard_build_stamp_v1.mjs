import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * The dashboard build records a hash of its inputs in dist, so the launcher rebuilds it (2-6 s)
 * only when an input changed. The build empties dist first: a failed build leaves no stamp.
 */
const STAMP_FILE = join('web_dashboard', 'dist', '.build_inputs');
const SKIPPED = new Set(['dist', 'node_modules']);

/**
 * @param {string} path
 * @returns {string[]}
 */
function listFiles(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory())
      return SKIPPED.has(entry.name) ? [] : listFiles(join(path, entry.name));
    return /\.test\.tsx?$/u.test(entry.name) ? [] : [join(path, entry.name)];
  });
}

/**
 * The dashboard imports modules from src, so all of src counts as input.
 * @param {string} projectRoot
 * @returns {string}
 */
export function calculateDashboardBuildInputsV1(projectRoot) {
  const Hash = createHash('sha256');
  const files = [
    ...listFiles(join(projectRoot, 'web_dashboard')),
    ...listFiles(join(projectRoot, 'src')),
    join(projectRoot, 'package-lock.json'),
  ].sort();
  for (const path of files)
    Hash.update(relative(projectRoot, path)).update('\0').update(readFileSync(path)).update('\0');
  return Hash.digest('hex');
}

/**
 * @param {string} projectRoot
 * @param {string} inputs
 */
export function writeDashboardBuildStampV1(projectRoot, inputs) {
  writeFileSync(join(projectRoot, STAMP_FILE), inputs);
}

/**
 * @param {string} projectRoot
 * @returns {boolean}
 */
export function isDashboardBuildCurrentV1(projectRoot) {
  const stamp = join(projectRoot, STAMP_FILE);
  return (
    existsSync(join(projectRoot, 'web_dashboard', 'dist', 'index.html')) &&
    existsSync(stamp) &&
    readFileSync(stamp, 'utf8') === calculateDashboardBuildInputsV1(projectRoot)
  );
}
