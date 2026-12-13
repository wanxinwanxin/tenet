// Issue panel as plain text, on a fake site: an empty site, then every sample work item.
//   node --import ./scripts/ui-text/register.mjs scripts/ui-text/panel.mjs [empty] [ack] [KPAY-1 ...] [--labels]
// "ack" logs an exception on KPAY-1 first. No Forge, no network: see scripts/ui-text/README.md.
import { site, resetSite } from '@forge/api';
import { store as kv } from '@forge/kvs';
import { state } from './forge-react.mjs';
import { log } from './forge-bridge.mjs';
import { text, mount, settle, act } from './dump.mjs';
const seed = await import('../../src/lib/seed.js');
const storeMod = await import('../../src/lib/store.js');
const jiraMod = await import('../../src/lib/jira.js');
const { adf } = await import('../../src/engine/adf.js');
await import('../../src/frontend/issue.jsx');
const App = state.root;
const ctxFor = (key) => ({ accountId: site.me, extension: { type: 'jira:issueContext', issue: { key, id: '1', type: 'Task' }, project: { key: key.split('-')[0] } }, siteUrl: site.baseUrl });
async function show(key, label) {
  state.ctx = ctxFor(key);
  const r = mount(App);
  await settle(12);
  console.log('\n==================== ' + (label || key) + ' ====================');
  console.log(text(r.toJSON()));
  act(() => r.unmount());
  return r;
}
resetSite(); kv.clear(); storeMod.invalidate();
const want = process.argv.slice(2).filter((a) => !a.startsWith('--'));
// 1. Before the sample team: a project with one work item and no decisions anywhere.
site.projects.set?.('KPAY', { key: 'KPAY', id: '10000', name: 'Kestrel Payments' });
try {
  const c = await jiraMod.createIssue({ projectKey: 'KPAY', issueTypeId: '10001', summary: 'Add a Redis cache for FX rates', description: adf.doc([adf.p('Cache FX rates for 60 seconds.')]), labels: [] }, 'user');
  if (!want.length || want.includes('empty')) await show(c.key, c.key + ' (no decisions on the site yet)');
} catch (e) { console.log('empty-state setup failed:', e.message); }
// 2. The sample team.
resetSite(); kv.clear(); storeMod.invalidate();
await seed.stepDecisions(); await seed.stepWorkItems({ accountId: site.me }); await seed.stepIndex();
if (want.includes('ack')) { const service = await import('../../src/lib/service.js'); await service.dismiss('KPAY-1', 'DEC-8', site.me, true, { kind: 'exception', reason: 'Security approved a 24h debug window; logs redacted at ingest.' }); }
const keys = want.filter((k) => /^KPAY-\d+$/.test(k));
for (const k of keys.length ? keys : [...site.issues.keys()]) await show(k, k + ': ' + site.issues.get(k).fields.summary);
if (log.length) console.log('\nbridge calls:', JSON.stringify(log).slice(0, 400));
