// What the no-login fallback cut shows of the deployed app: Tenet's own functions on the development
// install, called through the dev-only selftest web trigger (src/selftest.js), printed as plain text.
//   TENET_DEV_SITE=<site>.atlassian.net node video/fallback/live.mjs evaluate KPAY-1 [KPAY-3 …]
//   TENET_DEV_SITE=<site>.atlassian.net node video/fallback/live.mjs gate KPAY-2
// No URL, site name or account id is printed. `gate` runs the workflow validator's handler, as Jira
// would on a move to Done; the app records the refusal like any other gate block.
import { call, noUrls } from './selftest.mjs';

const [cmd, ...keys] = process.argv.slice(2);
const LABEL = { conflict: 'CONFLICT', check: 'CHECK', aligned: 'ALIGNED' };
const pad = (s, n) => String(s).padEnd(n);
const out = (s = '') => process.stdout.write(`${s}\n`);

async function evaluate(key) {
  const r = noUrls((await call({ step: 'evaluate', key })).out);
  out(`${key}  ${r.issue?.summary || ''}`);
  const shown = r.verdicts.filter((v) => LABEL[v.verdict]);
  for (const v of shown) {
    out(`  ${pad(LABEL[v.verdict], 9)}${pad(v.decisionId, 7)}${v.statement}`);
    for (const reason of v.reasons.slice(0, 1)) out(`${' '.repeat(18)}${reason}`);
    const quote = [...new Set((v.evidence || []).map((e) => e.snippet))][0];
    if (quote) out(`${' '.repeat(18)}quoted: “${quote}”`);
    const from = v.source?.title ? `${v.source.title} (${v.source.type === 'confluence' ? 'Confluence' : v.source.type})` : null;
    const owner = v.ownerLabel || null; // a display label only: never the account id
    if (from || owner) out(`${' '.repeat(18)}${[from && `from: ${from}`, owner && `owner: ${owner}`].filter(Boolean).join(' · ')}`);
  }
  if (!shown.length) out('  nothing flagged');
  out(`  checked against the ${r.decisionCount} active decisions${r.counts.related ? ` · ${r.counts.related} related` : ''}`);
}

// The validator's handler, called directly with the move Jira would send it; no workflow transition happens.
async function gate(key) {
  const r = noUrls((await call({ step: 'gate', key })).out);
  out(`Review-gate handler, ${key} → Done: ${r.result === false ? 'REFUSED' : r.result === true ? 'allowed' : JSON.stringify(r)}`);
  if (r.errorMessage) out(`  ${r.errorMessage}`);
}

if (cmd === 'evaluate' && keys.length) {
  for (const [i, k] of keys.entries()) {
    if (i) out();
    await evaluate(k);
  }
  // Ids run past the active count: superseded and retired decisions keep theirs (ADR-007 was added later here).
  out('  (decision ids also count superseded and retired decisions)');
} else if (cmd === 'gate' && keys.length === 1) {
  await gate(keys[0]);
} else {
  console.error('usage: node video/fallback/live.mjs evaluate <KEY> [<KEY> …] | gate <KEY>');
  process.exit(2);
}
