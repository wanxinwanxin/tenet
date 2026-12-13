// Runs every command the fallback cut's terminal scenes type (video/fallback/narration.json), exactly as
// typed, from the repository root, and saves each command's output to video/build/fallback/captures/.
// What a scene prints is what its command printed. Live commands need TENET_DEV_SITE in the environment.
//   node video/fallback/capture.mjs [<capture name> …]      (default: all)
// The Claude Code session is captured separately (see video/fallback/README.md).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const OUT = path.join(HERE, '..', 'build', 'fallback', 'captures');
fs.mkdirSync(OUT, { recursive: true });
const only = new Set(process.argv.slice(2));
const { scenes } = JSON.parse(fs.readFileSync(path.join(HERE, 'narration.json'), 'utf8'));
for (const sc of scenes) {
  for (const e of sc.terminal?.events || []) {
    if (!e.cmd || (only.size && !only.has(e.capture))) continue;
    const t0 = Date.now();
    const text = execFileSync('bash', ['-c', e.cmd], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PATH: `${process.env.HOME}/.npm-global/bin:${process.env.PATH}` } });
    // The test copies' links use example.atlassian.net; anything else would name a real site.
    if (/\.atlassian\.net|\b\d{6}:[0-9a-f-]{36}\b/.test(text.replace(/https:\/\/example\.atlassian\.net\S*/g, ''))) {
      throw new Error(`${e.capture}: output names a site or an account id`);
    }
    fs.writeFileSync(path.join(OUT, `${e.capture}.txt`), text);
    console.log(`${e.capture}: ${text.trimEnd().split('\n').length} lines in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
}
