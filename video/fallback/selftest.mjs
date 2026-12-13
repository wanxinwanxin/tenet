// Calls the dev-only diagnostics web trigger (src/selftest.js) on the development install, for the
// no-login fallback cut. The web-trigger URL is read from the Forge CLI into memory only: never
// printed, never written to a file. Needs TENET_DEV_SITE=<site>.atlassian.net and the logged-in CLI.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FORGE = process.env.FORGE || path.join(process.env.HOME, '.npm-global', 'bin', 'forge');
let url = null;

/** The selftest trigger's URL (the CLI reads the trigger from manifest.yml, so it is patched in and restored). */
export function selftestUrl() {
  if (url) return url;
  const site = process.env.TENET_DEV_SITE;
  if (!site) throw new Error('Set TENET_DEV_SITE=<site>.atlassian.net');
  const manifest = path.join(ROOT, 'manifest.yml');
  const original = fs.readFileSync(manifest, 'utf8');
  const rovo = '  # ---------------------------------------------------------------- Rovo\n';
  const fn = '    - key: review-gate\n      handler: index.reviewGate\n';
  if (!original.includes(rovo) || !original.includes(fn)) throw new Error('manifest.yml markers not found');
  let out;
  try {
    fs.writeFileSync(manifest, original
      .replace(rovo, '  webtrigger:\n    - key: tenet-selftest\n      function: selftest\n\n' + rovo)
      .replace(fn, fn + '    - key: selftest\n      handler: index.selftest\n'));
    out = execFileSync('nice', ['-n', '19', FORGE, 'webtrigger', 'list', '-f', 'tenet-selftest', '-s', site, '-p', 'jira', '-e', 'development', '--json', '--non-interactive'],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } finally {
    fs.writeFileSync(manifest, original);
  }
  const t = JSON.parse(out.slice(out.indexOf('['))).find((x) => x.triggerKey === 'tenet-selftest');
  if (!t?.url) throw new Error(`No selftest web trigger on ${site}: needs a development deploy from scripts/deploy-dev.sh.`);
  url = t.url;
  return url;
}

/** One selftest step, e.g. call({ step: 'evaluate', key: 'KPAY-1' }); returns the parsed JSON reply. */
export async function call(params) {
  const res = await fetch(`${selftestUrl()}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(90000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`selftest ${params.step}: HTTP ${res.status}`);
  return JSON.parse(text);
}

/** Drops every URL (they carry the demo site's hostname), so nothing on screen or in a capture names the site. */
export function noUrls(value) {
  return JSON.parse(JSON.stringify(value, (k, v) => (typeof v === 'string' ? v.replace(/https?:\/\/\S+/g, '[link]') : v)));
}
