// Live UI check on the demo site with the logged-in recording profile (see login-browser.sh).
//   TENET_SITE=https://<your-site>.atlassian.net node video/check-ui.mjs [outDir]
// Opens the Tenet page and a few work items, waits for the Forge UI Kit iframes, saves
// screenshots and prints console errors. Read-only: it clicks nothing that writes.
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SITE = (process.env.TENET_SITE || '').replace(/\/+$/, '');
if (!/^https:\/\/[^/\s]+$/.test(SITE)) {
  console.error('Set TENET_SITE to the Atlassian site that has Tenet installed, e.g.\n' +
    '  TENET_SITE=https://<your-site>.atlassian.net node video/check-ui.mjs');
  process.exit(1);
}
const APP_PAGE = process.env.TENET_APP_PAGE || '/jira/apps/b8557af8-cd8c-455c-85f2-1c3156915811/0cf3a926-cb19-41ee-99de-65ba0f5d9d0f';
const PROFILE = process.env.TENET_VIDEO_PROFILE || path.join(os.homedir(), '.config', 'tenet-video-profile');
const out = process.argv[2] || path.join(process.cwd(), 'video', 'shots');
fs.mkdirSync(out, { recursive: true });

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: true,
  viewport: { width: 1440, height: 900 },
  args: ['--no-sandbox'],
});
const page = ctx.pages()[0] || (await ctx.newPage());
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 300)));
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

async function shot(name, url, waitText) {
  await page.goto(`${SITE}${url}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000); // Atlassian redirects to login client-side
  if (/id\.atlassian\.com|\/login/.test(page.url())) throw new Error(`Not logged in (landed on ${page.url().split('?')[0]})`);
  // UI Kit renders inside iframes: wait until some frame shows the expected text.
  const deadline = Date.now() + 45000;
  let found = false;
  while (Date.now() < deadline && !found) {
    for (const f of page.frames()) {
      try {
        if (waitText && (await f.locator(`text=${waitText}`).count()) > 0) found = true;
      } catch {
        /* frame detached */
      }
    }
    if (!found) await page.waitForTimeout(1000);
  }
  await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: false });
  console.log(`${name}: ${found ? 'rendered' : `"${waitText}" not seen`} → ${path.join(out, `${name}.png`)}`);
}

try {
  await shot('tenet-page', APP_PAGE, 'Active decisions');
  await shot('kpay-1', '/browse/KPAY-1', 'Never log cardholder data');
  await shot('kpay-6', '/browse/KPAY-6', 'CAB approval');
  await shot('kpay-10', '/browse/KPAY-10', 'Aligned');
} finally {
  if (errors.length) console.log(`console errors (${errors.length}):\n${errors.slice(0, 15).join('\n')}`);
  await ctx.close();
}
