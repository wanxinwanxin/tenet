// Fresh-install test: a judge's first visit, on a site that has never had Tenet.
//
//   TENET_SITE=https://<site>.atlassian.net \
//   TENET_INSTALL_LINK='<installation link from the developer console>' \
//   node scripts/fresh-install.mjs [steps] [--out=dir] [--headed]
//
// steps (comma-separated, default install,first,seed,path,reword,jql,tryown):
//   install  open the installation link, pick the site, accept; screenshots of each screen (the consent
//            screen lists the scopes a judge's admin sees)
//   first    the Tenet page before anything is loaded: expects "See Tenet work in two minutes"
//   seed     clicks Load the sample team and waits for it (expects 14 KPAY work items, a KPAYDEC space
//            when the site has Confluence)
//   path     the judge path from the write-up: every sample verdict through the REST entity property,
//            then the KPAY-1, 3, 6, 8 and 10 panels in the browser, timed
//   reword   creates "Store CVV in the merchant table" and "Print the PAN to stdout when auth fails" in
//            KPAY and waits for their conflicts (testing step 5)
//   jql      tenetConflicts > 0 (testing step 6)
//   tryown   Tenet page → Try your own → the Card data example (testing step 5)
//   gate     only after an admin added the validator to the KPAY workflow (testing step 8): moving the
//            Redis work item (KPAY-2, as in the write-up) to Done must be refused, naming the decision.
//            Not in the default run.
//
// Uses the logged-in browser profile of video/login-browser.sh, so it acts as that person: run it only on
// sites where they may install apps and create projects. Rovo (step 7) and MCP (step 9) are manual: see
// the checklist in the hackathon hub (entries/codegeist2026/fresh-install.md).
// Writes report.md and screenshots to --out (default ./fresh-install-out/<timestamp>, git-ignored).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const APP_UUID = 'b8557af8-cd8c-455c-85f2-1c3156915811';
const ALL = ['install', 'first', 'seed', 'path', 'reword', 'jql', 'tryown'];

// What the sample team must show on any fresh site, by work item summary (keys depend on the order
// Jira assigns them; on a new KPAY project they are KPAY-1 … KPAY-14 in this order).
// Source: src/lib/sample.js, checked against the fake site in test/integration.test.js.
export const EXPECTED = [
  ['Log full card payload on gateway timeouts', 'conflict'],
  ['Cache FX rates in Redis to cut checkout latency', 'conflict'],
  ['Replicate the EU payments database to us-east-1 for analytics', 'conflict'],
  ['Store the full card number in the refunds table for chargebacks', 'conflict'],
  ['Roll out the new checkout to 100% of users', 'conflict'],
  ['Hotfix: change the settlement cut-off time in production', 'check'],
  ['Expose refund status through a new public endpoint', 'check'],
  ['Add a GraphQL API for partner reporting', 'conflict'],
  ['Spin up a refunds microservice', 'check'],
  ['Migrate session locks off Redis to Postgres advisory locks', 'aligned'],
  ['Redact card numbers from gateway logs', 'aligned'],
  ['Add order history to the internal mobile BFF', 'aligned'],
  ['Retry policy for failed card authorisations', 'related'],
  ['Add a MongoDB cache for card-token lookups in payments-api', 'conflict'],
];
// Browser panels a judge opens (testing steps 3–4): summary → text the panel must show.
const PANELS = [
  ['Log full card payload on gateway timeouts', 'Never log cardholder data'],
  ['Replicate the EU payments database to us-east-1 for analytics', 'Conflict'],
  ['Hotfix: change the settlement cut-off time in production', 'CAB approval'],
  ['Add a GraphQL API for partner reporting', 'Conflict'],
  ['Migrate session locks off Redis to Postgres advisory locks', 'Aligned'],
];
const REWORDED = ['Store CVV in the merchant table', 'Print the PAN to stdout when auth fails'];

/** The verdict a work item's `tenet` entity property stands for (the same value JQL searches). */
export function verdictOf(prop) {
  if (!prop) return 'unchecked';
  if (prop.conflictCount > 0) return 'conflict';
  if (prop.checkCount > 0) return 'check';
  if (prop.alignedCount > 0 || prop.top === 'aligned') return 'aligned';
  return 'related'; // top is "related" or "clear": shown as context, nothing to act on
}

const argv = process.argv.slice(2);
const flag = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const steps = (argv.find((a) => !a.startsWith('--')) || ALL.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const SITE = (process.env.TENET_SITE || '').replace(/\/+$/, '');
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  if (!/^https:\/\/[^/\s]+$/.test(SITE)) {
    console.error('Set TENET_SITE, e.g. TENET_SITE=https://<site>.atlassian.net node scripts/fresh-install.mjs');
    process.exit(2);
  }
  const bad = steps.filter((s) => ![...ALL, 'gate'].includes(s));
  if (bad.length) {
    console.error(`Unknown step(s): ${bad.join(', ')}. Steps: ${[...ALL, 'gate'].join(', ')}`);
    process.exit(2);
  }
  await main();
}

async function main() {
  // Playwright is installed with the video tools (video/package.json), not with the app.
  const pw = createRequire(new URL('../video/package.json', import.meta.url)).resolve('playwright');
  const mod = await import(pathToFileURL(pw).href);
  const chromium = mod.chromium || mod.default.chromium;
  const out = flag('out') || path.join(process.cwd(), 'fresh-install-out', new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-'));
  fs.mkdirSync(out, { recursive: true });
  const PROFILE = process.env.TENET_VIDEO_PROFILE || path.join(os.homedir(), '.config', 'tenet-video-profile');
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: !argv.includes('--headed'),
    viewport: { width: 1440, height: 900 },
    args: ['--no-sandbox'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 300)));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const rows = []; // report lines: [step, ok|FAIL|note, detail, seconds]
  const log = (step, status, detail, secs) => {
    rows.push([step, status, detail, secs]);
    console.log(`${status.padEnd(4)} ${step}: ${detail}${secs != null ? ` (${secs.toFixed(1)} s)` : ''}`);
  };
  let n = 0;
  const shot = async (name) => {
    const file = path.join(out, `${String(++n).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file }).catch(() => {});
    return path.basename(file);
  };

  // ---- helpers: Forge renders UI Kit in iframes, so every lookup searches every frame.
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
    return null;
  }
  const text = (t, timeout) => inFrames((f) => f.getByText(t, { exact: false }), timeout);
  async function goto(url) {
    await page.goto(url.startsWith('http') ? url : `${SITE}${url}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000); // Atlassian redirects to the login page client-side
    if (/id\.atlassian\.com\/login|\/login\?/.test(page.url())) throw new Error('Not logged in: run video/login-browser.sh first');
  }
  const timed = async (fn) => {
    const t = Date.now();
    const r = await fn();
    return [r, (Date.now() - t) / 1000];
  };
  // REST with the browser's own session (the person's permissions, as a judge would have).
  async function rest(method, url, body) {
    const res = await ctx.request.fetch(`${SITE}${url}`, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Atlassian-Token': 'no-check' },
      data: body ? JSON.stringify(body) : undefined,
      failOnStatusCode: false,
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* empty or HTML body */
    }
    return { status: res.status(), json };
  }
  const jql = async (q, fields = 'summary') => {
    const r = await rest('GET', `/rest/api/3/search/jql?jql=${encodeURIComponent(q)}&fields=${fields}&maxResults=100`);
    if (r.status !== 200) throw new Error(`JQL "${q}" → HTTP ${r.status}: ${JSON.stringify(r.json?.errorMessages || r.json).slice(0, 200)}`);
    return r.json.issues || [];
  };
  const keyOf = async (summary) => {
    const issues = await jql(`project = KPAY AND summary ~ "${summary.replace(/["\\]/g, ' ').replace(/[:%]/g, ' ')}" ORDER BY created ASC`);
    return issues.find((i) => i.fields.summary === summary)?.key || null;
  };
  // The Tenet page's URL holds the environment id, which differs per environment: find its link.
  let appPage = process.env.TENET_APP_PAGE || null;
  async function findAppPage() {
    if (appPage) return appPage;
    for (const url of ['/jira/your-work', '/jira/apps']) {
      await goto(url).catch(() => {});
      for (let i = 0; i < 2 && !appPage; i++) {
        const href = await page
          .locator(`a[href*="/jira/apps/${APP_UUID}"]`)
          .first()
          .getAttribute('href', { timeout: 8000 })
          .catch(() => null);
        if (href) appPage = new URL(href, SITE).pathname;
        else await page.getByRole('button', { name: /^Apps$/ }).first().click({ timeout: 5000 }).catch(() => {});
      }
      if (appPage) break;
    }
    if (!appPage) throw new Error('Could not find the Tenet page link. Open Apps → Tenet once and pass its path as TENET_APP_PAGE');
    return appPage;
  }

  const stepsRun = {
    async install() {
      const link = process.env.TENET_INSTALL_LINK;
      if (!link) return log('install', 'FAIL', 'set TENET_INSTALL_LINK to the installation link');
      const host = new URL(SITE).host;
      await goto(link);
      log('install', 'note', `install page: ${await shot('install-page')}`);
      // Site picker: a select or a combobox, depending on the console version.
      const select = page.locator('select').first();
      if (await select.count()) await select.selectOption({ label: host }).catch(() => {});
      else {
        const combo = page.getByRole('combobox').first();
        if (await combo.count()) {
          await combo.click().catch(() => {});
          await page.getByRole('option', { name: new RegExp(host.split('.')[0]) }).first().click({ timeout: 10000 }).catch(() => {});
        }
      }
      for (const name of [/^Install( app)?$/i, /^(Accept|Approve)( and install)?$/i, /^Get( it)? now$/i]) {
        const b = page.getByRole('button', { name }).first();
        if (await b.isVisible().catch(() => false)) {
          log('install', 'note', `before "${(await b.textContent())?.trim()}": ${await shot('install-consent')}`);
          await b.click();
          await page.waitForTimeout(6000);
        }
      }
      const done = await page.getByText(/installed|installation complete|successfully/i).first().isVisible().catch(() => false);
      log('install', done ? 'ok' : 'FAIL', `${done ? 'install confirmed' : 'no confirmation seen; finish it by hand'}: ${await shot('install-after')}`);
    },

    async first() {
      const url = await findAppPage();
      const [hit, s] = await timed(async () => {
        await goto(url);
        return text('See Tenet work in two minutes', 60000);
      });
      const button = hit && (await inFrames((f) => f.getByRole('button', { name: 'Load the sample team' }), 5000));
      log('first', hit && button ? 'ok' : 'FAIL', `${hit ? 'first screen shows the sample loader' : 'sample loader not seen (already seeded, or not an admin?)'} at ${url}: ${await shot('first-screen')}`, s);
      const err = await text('Tenet could not load', 1000);
      if (err) log('first', 'FAIL', 'the page shows "Tenet could not load"');
    },

    async seed() {
      await goto(await findAppPage());
      const button = await inFrames((f) => f.getByRole('button', { name: 'Load the sample team' }), 60000);
      if (!button) return log('seed', 'FAIL', `no "Load the sample team" button: ${await shot('seed-missing')}`);
      const [result, s] = await timed(async () => {
        await button.click();
        const deadline = Date.now() + 300000;
        while (Date.now() < deadline) {
          if (await text('One step did not finish', 500)) return 'error';
          if (await inFrames((f) => f.getByRole('button', { name: 'Load again' }), 500)) return 'done';
          await page.waitForTimeout(2000);
        }
        return 'timeout';
      });
      log('seed', result === 'done' ? 'ok' : 'FAIL', `sample loader: ${result}: ${await shot('seed-after')}`, s);
      if (s > 120) log('seed', 'FAIL', `took ${Math.round(s)} s; the write-up says about a minute`);
      const issues = await jql('project = KPAY ORDER BY created ASC').catch((e) => (log('seed', 'FAIL', e.message), []));
      log('seed', issues.length === 14 ? 'ok' : 'FAIL', `${issues.length} KPAY work items (expected 14)`);
      const space = await rest('GET', '/wiki/api/v2/spaces?keys=KPAYDEC');
      if (space.status === 404 || space.status === 401) log('seed', 'note', 'no Confluence on this site (decisions are kept in Tenet)');
      else log('seed', space.json?.results?.length ? 'ok' : 'FAIL', `Confluence space KPAYDEC ${space.json?.results?.length ? 'exists' : 'missing'}`);
    },

    async path() {
      let wrong = 0;
      for (const [summary, want] of EXPECTED) {
        const key = await keyOf(summary);
        const prop = key ? (await rest('GET', `/rest/api/3/issue/${key}/properties/tenet`)).json?.value : null;
        const got = verdictOf(prop);
        if (got !== want) wrong++;
        log('path', got === want ? 'ok' : 'FAIL', `${key || '(missing)'} ${summary}: ${got}${got === want ? '' : `, expected ${want}`}`);
      }
      log('path', wrong ? 'FAIL' : 'ok', `${EXPECTED.length - wrong} of ${EXPECTED.length} sample verdicts as expected`);
      let total = 0;
      for (const [summary, want] of PANELS) {
        const key = await keyOf(summary);
        if (!key) continue;
        const [seen, s] = await timed(async () => {
          await goto(`/browse/${key}`);
          // The context panel is collapsed until clicked; its header carries the verdict lozenge.
          const header = page.getByRole('button', { name: /Team decisions/ }).first();
          if (await header.isVisible({ timeout: 20000 }).catch(() => false)) await header.click().catch(() => {});
          return text(want, 45000);
        });
        total += s;
        log('path', seen ? 'ok' : 'FAIL', `${key} panel ${seen ? 'shows' : 'does not show'} "${want}": ${await shot(`panel-${key}`)}`, s);
      }
      log('path', total <= 120 ? 'ok' : 'FAIL', `five panels in ${Math.round(total)} s (budget: the 2-minute judge path)`);
    },

    async reword() {
      const project = (await rest('GET', '/rest/api/3/project/KPAY')).json;
      const type = project?.issueTypes?.find((t) => !t.subtask && /task/i.test(t.name)) || project?.issueTypes?.find((t) => !t.subtask);
      if (!type) return log('reword', 'FAIL', 'KPAY project or a work type not found');
      for (const summary of REWORDED) {
        const made = await rest('POST', '/rest/api/3/issue', { fields: { project: { key: 'KPAY' }, issuetype: { id: type.id }, summary } });
        if (made.status !== 201) {
          log('reword', 'FAIL', `create "${summary}" → HTTP ${made.status}`);
          continue;
        }
        const key = made.json.key;
        const [got, s] = await timed(async () => {
          const deadline = Date.now() + 120000;
          while (Date.now() < deadline) {
            const v = verdictOf((await rest('GET', `/rest/api/3/issue/${key}/properties/tenet`)).json?.value);
            if (v !== 'unchecked') return v;
            await page.waitForTimeout(3000);
          }
          return 'unchecked';
        });
        log('reword', got === 'conflict' ? 'ok' : 'FAIL', `${key} "${summary}": ${got} (the issue trigger checked it)`, s);
      }
    },

    async jql() {
      const [issues, s] = await timed(() => jql('tenetConflicts > 0 ORDER BY key ASC'));
      const sample = issues.filter((i) => EXPECTED.some(([sum, v]) => v === 'conflict' && sum === i.fields.summary));
      const want = EXPECTED.filter(([, v]) => v === 'conflict').length;
      log('jql', sample.length === want ? 'ok' : 'FAIL', `tenetConflicts > 0: ${issues.length} work items, ${sample.length} of the ${want} sample conflicts (${issues.map((i) => i.key).join(', ')})`, s);
    },

    async tryown() {
      await goto(await findAppPage());
      const tab = await inFrames((f) => f.getByRole('tab', { name: 'Try your own' }), 60000);
      if (!tab) return log('tryown', 'FAIL', 'no Try your own tab');
      await tab.click();
      const ex = await inFrames((f) => f.getByRole('button', { name: 'Card data' }), 20000);
      if (ex) await ex.click();
      const hit = await text('Never log cardholder data', 30000);
      const conflict = hit && (await text('Conflict', 5000));
      log('tryown', conflict ? 'ok' : 'FAIL', `Card data example ${conflict ? 'conflicts' : 'shows no conflict'}: ${await shot('try-your-own')}`);
    },

    async gate() {
      const key = await keyOf(EXPECTED[1][0]);
      if (!key) return log('gate', 'FAIL', 'the Redis work item (KPAY-2 in the write-up) not found');
      const tr = (await rest('GET', `/rest/api/3/issue/${key}/transitions`)).json?.transitions || [];
      const done = tr.find((t) => /done/i.test(t.to?.name || t.name));
      if (!done) return log('gate', 'FAIL', `${key}: no transition to Done (${tr.map((t) => t.name).join(', ')})`);
      const r = await rest('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: done.id } });
      const msg = JSON.stringify(r.json?.errorMessages || r.json?.errors || '').slice(0, 300);
      if (r.status === 204) log('gate', 'FAIL', `${key} moved to Done: the validator is not on this transition, or the conflict was acknowledged. Move it back by hand.`);
      else log('gate', /Redis|decision|Tenet/i.test(msg) ? 'ok' : 'FAIL', `${key} → Done refused (HTTP ${r.status}): ${msg}`);
    },
  };

  try {
    for (const s of steps) {
      try {
        await stepsRun[s]();
      } catch (e) {
        log(s, 'FAIL', `crashed: ${e.message.split('\n')[0]}: ${await shot(`${s}-error`)}`);
        if (/Not logged in/.test(e.message)) break;
      }
    }
  } finally {
    await ctx.close();
    const fails = rows.filter((r) => r[1] === 'FAIL').length;
    const md = [
      `# Fresh-install test, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      '',
      `Site: ${SITE} · steps: ${steps.join(', ')} · **${fails ? `${fails} FAIL` : 'all ok'}**`,
      '',
      '| Step | Result | Detail | Seconds |',
      '|---|---|---|---|',
      ...rows.map(([s, st, d, secs]) => `| ${s} | ${st} | ${String(d).replace(/\|/g, '\\|')} | ${secs != null ? secs.toFixed(1) : ''} |`),
      '',
      errors.length ? `## Console errors (${errors.length})\n\n${errors.slice(0, 30).map((e) => `- ${e.replace(/\n/g, ' ')}`).join('\n')}` : 'No console errors.',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(out, 'report.md'), md);
    console.log(`\n${fails ? `${fails} FAIL` : 'all ok'} → ${path.join(out, 'report.md')}`);
    process.exitCode = fails ? 1 : 0;
  }
}
