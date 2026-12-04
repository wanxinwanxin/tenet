// Records the browser scenes of the demo video with Playwright, one take per scene:
//   TENET_SITE=https://<your-site>.atlassian.net node video/record.mjs <scene id> [--headed]   e.g. s03-exception
//   node video/record.mjs harness-check                 plumbing test on a local page (no login or site needed)
// Uses the logged-in recording profile (video/login-browser.sh). Each take is paced to the scene's narration
// (video/build/timeline.json from assemble.py: when each line is spoken and how long the scene runs), shows a
// cursor, and is written to video/raw/<scene>.mp4, which assemble.py then uses instead of the placeholder.
// Captions are not recorded here: assemble.py burns them in.
//
// The Jira and Tenet steps below follow the app's own labels (src/frontend/*.jsx) but have not run against the
// live site yet (they need the login). Check each take by eye; adjust selectors in place.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VIDEO = path.dirname(fileURLToPath(import.meta.url));
const SITE = (process.env.TENET_SITE || '').replace(/\/+$/, '');
const APP_PAGE = process.env.TENET_APP_PAGE || '/jira/apps/b8557af8-cd8c-455c-85f2-1c3156915811/0cf3a926-cb19-41ee-99de-65ba0f5d9d0f';
const PROFILE = process.env.TENET_VIDEO_PROFILE || path.join(os.homedir(), '.config', 'tenet-video-profile');
const sceneId = process.argv[2];
const headed = process.argv.includes('--headed');

const timeline = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(VIDEO, 'build', 'timeline.json'), 'utf8'));
  } catch {
    return [];
  }
})();
const tl = timeline.find((s) => s.id === sceneId) || { seconds: 12, lines: [] };

// ---------------------------------------------------------------- helpers
let page;
let t0 = 0;
const now = () => (Date.now() - t0) / 1000;
/** Wait until narration line n (1-based) of this scene starts, plus an offset. */
async function atLine(n, plus = 0) {
  const at = (tl.lines[n - 1]?.at ?? 0) + plus;
  const wait = at - now();
  if (wait > 0) await page.waitForTimeout(wait * 1000);
}
/** Find text in the page or in any UI Kit iframe (Forge renders the app in iframes). */
async function inFrames(make, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const f of page.frames()) {
      try {
        const loc = make(f);
        if ((await loc.count()) > 0 && (await loc.first().isVisible())) return loc.first();
      } catch {
        /* frame detached while looking */
      }
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`not found within ${timeout / 1000}s`);
}
const text = (t) => inFrames((f) => f.getByText(t, { exact: false }));
const button = (name) => inFrames((f) => f.getByRole('button', { name }));
/** Move the visible cursor to an element, then click it. */
async function click(loc, { pause = 350 } = {}) {
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  const box = await loc.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
  await page.waitForTimeout(pause);
  await loc.click();
}
async function typeInto(loc, value) {
  await click(loc);
  await loc.pressSequentially(value, { delay: 35 });
}
async function goto(url, waitText) {
  await page.goto(url.startsWith('http') || url.startsWith('file:') ? url : `${SITE}${url}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (/id\.atlassian\.com|\/login/.test(page.url())) throw new Error('Not logged in: run video/login-browser.sh first');
  if (waitText) await text(waitText);
}
/** Drag a board card onto a column header (Jira board). */
async function drag(from, to) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2, { steps: 12 });
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + 40, { steps: 30 });
  await page.waitForTimeout(250);
  await page.mouse.up();
}

const CURSOR = `(() => {
  const c = document.createElement('div');
  c.style.cssText = 'position:fixed;z-index:2147483647;left:0;top:0;width:22px;height:22px;margin:-3px 0 0 -3px;pointer-events:none;' +
    'background:url("data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22><path d=%22M3 2l7 19 2.5-7.5L20 11z%22 fill=%22black%22 stroke=%22white%22 stroke-width=%221.5%22/></svg>") no-repeat;transition:transform .05s';
  const add = () => document.body && !c.isConnected && document.body.appendChild(c);
  addEventListener('mousemove', (e) => { c.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)'; add(); }, true);
  addEventListener('DOMContentLoaded', add);
})();`;

// ---------------------------------------------------------------- scenes (storyboard: video-script.md)
const scenes = {
  // Plumbing check without a login: a local page, the cursor, pacing, conversion.
  async 'harness-check'() {
    await goto(pathToFileURL(path.join(VIDEO, 'scenes', 'card.html')).href + '?card=title');
    await page.mouse.move(640, 360, { steps: 20 });
    await page.waitForTimeout(1500);
  },

  // 1. Cold open: drag KPAY-1 to Done; the validator's error appears.
  async 's01-gate'() {
    await goto('/jira/software/projects/KPAY/boards', 'KPAY-1');
    await atLine(1, 1.0);
    const card = await text('Log full card payload on gateway timeouts');
    const done = await inFrames((f) => f.getByRole('heading', { name: /done/i }));
    await drag(card, done);
    await text('conflicts with');
  },

  // 3. KPAY-1 panel → Acknowledge… → exception with a reason → move to Done.
  async 's03-exception'() {
    await goto('/browse/KPAY-1', 'Never log cardholder data');
    await atLine(2, -0.5);
    await click(await button(/^Acknowledge…/));
    await click(await text('Proceed with an exception'));
    await typeInto(await inFrames((f) => f.locator('textarea#reason')), 'Security approved a 24-hour debug window; logs are redacted at ingest.');
    await click(await button(/^Acknowledge$/));
    await atLine(3, -0.6);
    await click(await inFrames((f) => f.getByRole('button', { name: /^To Do|^In Progress|^In Review/ }), 20000));
    await click(await inFrames((f) => f.getByRole('option', { name: /Done/ }), 20000));
  },

  // 4. Tenet page → Evidence → Generate → open the Confluence page.
  async 's04-evidence'() {
    await goto(APP_PAGE, 'Active decisions');
    await click(await inFrames((f) => f.getByRole('tab', { name: 'Evidence' })));
    await atLine(1, 0.5);
    await click(await button(/Generate change-control evidence/));
    const link = await inFrames((f) => f.getByRole('link', { name: /evidence/i }), 60000);
    await click(link);
    await page.waitForTimeout(1500);
  },

  // 5. Confluence meeting notes with the ◇ decision → Tenet register row.
  async 's05-sources'() {
    await goto('/wiki/spaces/KPAY/overview');
    await click(await text('meeting notes'));
    await text('Never log cardholder data');
    await atLine(1, 3.5);
    await goto(APP_PAGE, 'Active decisions');
    await click(await inFrames((f) => f.getByRole('tab', { name: 'Decisions' })));
  },

  // 6. A reworded work item the rules miss → This should conflict → Re-check → the gate blocks it.
  //    TENET_LOOP_KEY: the work item created for the take (see the recording plan, step 4).
  async 's06-loop'() {
    const key = process.env.TENET_LOOP_KEY;
    if (!key) throw new Error('set TENET_LOOP_KEY to the reworded work item');
    await goto(`/browse/${key}`, 'Closest decisions, not flagged');
    await atLine(3, -0.8);
    await click(await button(/This should conflict/));
    await click(await button(/^Save|^Add|^Teach/));
    await atLine(4, -0.8);
    await click(await button(/Re-check/));
    await text('Conflict');
    await click(await inFrames((f) => f.getByRole('button', { name: /^To Do|^In Progress|^In Review/ }), 20000));
    await click(await inFrames((f) => f.getByRole('option', { name: /Done/ }), 20000));
    await text('conflicts with');
  },

  // 7b (optional, after the live UI check): assign KPAY-2 to Tenet.
  async 's07b-assign'() {
    await goto('/browse/KPAY-2', 'Tenet');
    await click(await inFrames((f) => f.getByTestId(/assignee/).first(), 20000));
    await page.keyboard.type('Tenet', { delay: 60 });
    await click(await inFrames((f) => f.getByRole('option', { name: /Tenet/ }), 20000));
    await atLine(2, 0);
    await text('Tenet checked KPAY-2', 30000);
  },

  // 8. Register → a decision with No rule yet → Ask Rovo to read it.
  async 's08-rovo'() {
    await goto(APP_PAGE, 'Active decisions');
    await click(await inFrames((f) => f.getByRole('tab', { name: 'Decisions' })));
    await click(await text('No rule yet'));
    await atLine(1, 2.0);
    await click(await button(/Ask Rovo to read it/));
    await page.waitForTimeout(6000);
  },
};

// ---------------------------------------------------------------- run one take
if (!scenes[sceneId]) {
  console.log(`usage: node video/record.mjs <${Object.keys(scenes).join(' | ')}> [--headed]`);
  process.exit(1);
}
const raw = path.join(VIDEO, 'raw');
const tmp = path.join(VIDEO, 'build', 'rec', sceneId);
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
fs.mkdirSync(raw, { recursive: true });

const local = sceneId === 'harness-check';
if (!local && !/^https:\/\/[^/\s]+$/.test(SITE)) {
  console.error('Set TENET_SITE to the Atlassian site that has Tenet installed, e.g.\n' +
    `  TENET_SITE=https://<your-site>.atlassian.net node video/record.mjs ${sceneId}`);
  process.exit(1);
}
const opts = { headless: !headed, viewport: { width: 1280, height: 720 }, recordVideo: { dir: tmp, size: { width: 1280, height: 720 } }, args: ['--no-sandbox'] };
const browser = local ? await chromium.launch(opts) : null;
const ctx = local ? await browser.newContext(opts) : await chromium.launchPersistentContext(PROFILE, opts);
await ctx.addInitScript(CURSOR);
page = ctx.pages()[0] || (await ctx.newPage());
t0 = Date.now();
let failed = null;
try {
  await scenes[sceneId]();
  const rest = tl.seconds - now();
  if (rest > 0) await page.waitForTimeout(rest * 1000);
} catch (e) {
  failed = e;
}
const took = now();
const video = page.video();
await ctx.close();
if (browser) await browser.close();
const webm = await video.path();
const out = local ? path.join(VIDEO, 'build', 'harness-check.mp4') : path.join(raw, `${sceneId}.mp4`);
const ff = process.env.FFMPEG || execFileSync(path.join(VIDEO, '..', '.venv', 'bin', 'python'), ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())']).toString().trim();
if (failed) {
  const keep = path.join(VIDEO, 'build', `${sceneId}.failed.webm`);
  fs.copyFileSync(webm, keep);
  console.error(`${sceneId} failed after ${took.toFixed(1)} s: ${failed.message}\npartial take kept at ${path.relative(process.cwd(), keep)}`);
  process.exit(1);
}
execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-i', webm, '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-r', '30', '-pix_fmt', 'yuv420p', '-an', out]);
console.log(`${path.relative(process.cwd(), out)} (${took.toFixed(1)} s; narration needs ${tl.seconds} s)`);
