// End-to-end flows against a fake Jira + Confluence site (see test/mocks).
// Run with: node --import ./test/mocks/register.mjs --test test/integration.test.js
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { site, resetSite } from '@forge/api';
import { store as kv } from '@forge/kvs';
import * as seed from '../src/lib/seed.js';
import * as service from '../src/lib/service.js';
import * as storeMod from '../src/lib/store.js';
import * as actions from '../src/actions.js';
import * as sync from '../src/lib/sync.js';
import { sweep, onCommentEvent } from '../src/triggers.js';
import { adf } from '../src/engine/adf.js';
import * as jiraMod from '../src/lib/jira.js';

beforeEach(() => {
  resetSite();
  kv.clear();
  storeMod.invalidate();
});

async function seedAll() {
  const a = await seed.stepDecisions();
  const b = await seed.stepWorkItems({ accountId: site.me });
  const c = await seed.stepIndex();
  return { a, b, c };
}

test('sample team seeds Confluence + Jira and flags the right work items', async () => {
  const { a, b, c } = await seedAll();
  assert.equal(a.mode, 'confluence');
  assert.equal(a.decisions, 11);
  assert.equal(b.issueKeys.length, 13);
  assert.equal(site.pages.size, 10); // 9 sample pages + space home
  const tops = Object.fromEntries(c.results.map((r) => [r.key, r.top]));
  assert.equal(tops['KPAY-2'], 'conflict');
  assert.equal(tops['KPAY-7'], 'check');
  assert.equal(tops['KPAY-10'], 'aligned');
  const decisions = await storeMod.listDecisions({ fresh: true });
  assert.equal(decisions.length, 12, 'eleven Confluence decisions + one from a Jira comment');
  assert.ok(decisions.some((d) => d.source.type === 'jira' && /exponential backoff/.test(d.statement)));
  assert.equal(site.issues.get('KPAY-2').properties.tenet.conflictCount, 1);
});

test('seeding twice does not duplicate anything', async () => {
  await seedAll();
  await seedAll();
  assert.equal(site.issues.size, 13);
  assert.equal((await storeMod.listDecisions({ fresh: true })).length, 12);
});

test('without Confluence the sample decisions are stored directly', async () => {
  site.confluence = false;
  const { a, c } = await seedAll();
  assert.equal(a.mode, 'local');
  assert.equal(c.results.find((r) => r.key === 'KPAY-2').top, 'conflict');
});

test('conflicts list, overview and decision detail', async () => {
  await seedAll();
  const rows = await service.conflicts({});
  assert.ok(rows.length >= 8);
  const ov = await service.overview();
  assert.equal(ov.workItems.conflicts, 5);
  assert.equal(ov.workItems.checks, 4);
  assert.equal(ov.decisions.superseded, 1);
  const all = await storeMod.listDecisions();
  const redis = all.find((d) => d.alias === 'ADR-001');
  const detail = await service.decisionDetail(redis.id);
  assert.deepEqual(detail.impacted.map((i) => i.key).sort(), ['KPAY-10', 'KPAY-2']);
  const byAlias = await service.decisionDetail('ADR-001');
  assert.equal(byAlias.id, redis.id);
});

test('MCP/Rovo actions: brief, plan check, record with write-back, supersede', async () => {
  await seedAll();
  const ctx = { context: { accountId: site.me } };
  const brief = await actions.getWorkBrief({ issueKey: 'KPAY-2', ...ctx });
  assert.equal(brief.counts.conflict, 1);
  assert.match(brief.nextSteps[0], /Postgres advisory locks or in-process cache/);

  const plan = await actions.checkPlan({ plan: 'Add a Redis cache in front of the FX service. On gateway timeouts, log the full card payload.', ...ctx });
  assert.equal(plan.counts.conflict, 2);

  const search = await actions.searchDecisions({ query: 'GraphQL', ...ctx });
  assert.equal(search.decisions[0].alias, 'ADR-004');

  const rec = await actions.recordDecision({
    statement: 'Partner reporting uses GraphQL through the partner gateway; REST stays for writes.',
    rationale: 'Partners asked for flexible reads.',
    issueKey: 'KPAY-8',
    prefer: 'partner gateway',
    supersedes: 'ADR-004',
    ...ctx,
  });
  assert.ok(rec.recorded, JSON.stringify(rec));
  assert.equal(rec.writtenTo.length, 2);
  const logPage = [...site.pages.values()].find((p) => p.title === 'Decision log');
  assert.match(logPage.body.atlas_doc_format.value, /partner gateway/);
  assert.ok(site.issues.get('KPAY-8').comments.some((c) => JSON.stringify(c.body).includes(rec.recorded)));
  const adr4 = await storeMod.getDecision('ADR-004');
  assert.equal(adr4.status, 'superseded');
  assert.equal(adr4.supersededBy, rec.recorded);

  // A later Confluence sync must not duplicate the recorded decision or revive ADR-004.
  await sync.syncConfluence({ full: true });
  const all = await storeMod.listDecisions({ fresh: true });
  assert.equal(all.filter((d) => /partner gateway/.test(d.statement)).length, 1);
  assert.equal((await storeMod.getDecision('ADR-004')).status, 'superseded');
  assert.match((await storeMod.getDecision(rec.recorded)).rationale, /flexible reads/);
});

test('external MCP client without user consent: app fallback still respects permissions', async () => {
  await seedAll();
  site.denyUser = true;
  const ok = await actions.checkWorkItem({ issueKey: 'KPAY-1', context: { accountId: site.me } });
  assert.equal(ok.counts.conflict, 1);
  const denied = await actions.checkWorkItem({ issueKey: 'KPAY-1', context: { accountId: 'someone-else' } });
  assert.match(denied.error, /cannot see it/);
});

test('Jira decision comment is harvested by the comment trigger', async () => {
  await seedAll();
  await jiraMod.addComment('KPAY-10', adf.doc([adf.p('Decision: Experiments run through Flagpole only; no per-team experiment frameworks.')]), 'user');
  await onCommentEvent({ issue: { key: 'KPAY-10' } });
  const all = await storeMod.listDecisions({ fresh: true });
  assert.ok(all.some((d) => /Experiments run through Flagpole/.test(d.statement)));
});

test('editing a Confluence decision changes verdicts after the sweep', async () => {
  await seedAll();
  // Someone deletes the card-storage decision from the meeting notes page.
  const notes = [...site.pages.values()].find((p) => p.title.startsWith('Payments platform sync'));
  const doc = JSON.parse(notes.body.atlas_doc_format.value);
  doc.content = doc.content.filter((n) => !(n.type === 'decisionList' && JSON.stringify(n).includes('raw card numbers')));
  notes.body.atlas_doc_format.value = JSON.stringify(doc);
  await storeMod.setMeta('lastConfluenceSync', undefined);
  await sweep();
  const removed = (await storeMod.listDecisions({ fresh: true })).find((d) => /raw card numbers/.test(d.statement));
  assert.equal(removed.status, 'retired');
  assert.equal(site.issues.get('KPAY-4').properties.tenet.conflictCount, 0);
});

test('guardrail correction and dismissal', async () => {
  await seedAll();
  const v = await service.updateGuardrail('ADR-001', { avoid: 'Redis, Memcached, Valkey', replace: true }, { accountId: site.me });
  assert.match(v.guardrail, /Valkey/);
  const ev = await service.evaluateIssue('KPAY-1');
  const id = ev.verdicts[0].decisionId;
  const after = await service.dismiss('KPAY-1', id, site.me, true);
  assert.equal(after.counts.conflict, 0);
  assert.equal(site.issues.get('KPAY-1').properties.tenet.conflictCount, 0);
});

test('seeding resumes across short invocations (function time limit)', async () => {
  const { newInvocation } = await import('@forge/api');
  site.budget.start = 25000;
  site.budget.perCall = 1500; // roughly 12 REST calls per invocation before the reserve kicks in
  const run = async (fn, args) => {
    let out = { done: false };
    let calls = 0;
    while (out.done === false) {
      newInvocation();
      site.budget.used = 0;
      out = await fn(args);
      calls += 1;
      assert.ok(calls < 20, 'step never finished');
    }
    return { out, calls };
  };
  const a = await run(seed.stepDecisions);
  const b = await run(seed.stepWorkItems, { accountId: site.me });
  const c = await run(seed.stepIndex);
  assert.ok(a.calls + b.calls + c.calls > 3, 'expected batching');
  assert.equal(site.issues.size, 13);
  assert.equal(c.out.results.length, 13);
  assert.equal(c.out.results.find((r) => r.key === 'KPAY-1').top, 'conflict');
  assert.equal((await storeMod.listDecisions({ fresh: true })).length, 12);
});

// ---- Regression tests for the review findings ------------------------------------------

test('editing only "applies to" keeps conditions, requirements and freezes', async () => {
  await seedAll();
  const verdict = async (key) => (await service.evaluateIssue(key)).verdicts.find((v) => !v.dismissed)?.verdict;
  await service.updateGuardrail('ADR-004', { appliesTo: 'KPAY' }, { accountId: site.me });
  assert.equal(await verdict('KPAY-12'), 'aligned', 'GraphQL for the mobile BFF stays allowed');
  await service.updateGuardrail('ADR-003', { avoid: 'API keys', replace: true }, { accountId: site.me });
  assert.equal((await storeMod.getDecision('ADR-003')).guard.requires.must.includes('oauth'), true);
  const freeze = (await storeMod.listDecisions()).find((d) => d.guard.kind === 'freeze');
  await service.updateGuardrail(freeze.id, { avoid: '', prefer: '', replace: true }, { accountId: site.me });
  assert.equal(await verdict('KPAY-5'), 'conflict', 'freeze still applies');
});

test('update-guardrail keeps the ADR page guardrail (Avoid: Memcached)', async () => {
  await seedAll();
  await service.updateGuardrail('ADR-001', { prefer: 'Postgres advisory locks' }, { accountId: site.me });
  const g = (await storeMod.getDecision('ADR-001')).guard;
  assert.ok(g.avoid.some((t) => t.anchors.includes('memcached')));
});

test('recorded decisions keep their guardrail and scope after the log page is re-synced', async () => {
  await seedAll();
  const ctx = { context: { accountId: site.me } };
  const rec = await actions.recordDecision({ statement: 'Use SQS for async jobs.', avoid: 'Kafka', prefer: 'SQS', appliesTo: 'KPAY', ...ctx });
  await sync.syncConfluence({ full: true });
  const d = await storeMod.getDecision(rec.recorded);
  assert.equal(d.guard.kind, 'prohibition');
  assert.ok(d.guard.avoid.some((t) => t.anchors.includes('kafka')));
  assert.deepEqual(d.scope.projects, ['KPAY']);
  const logPage = [...site.pages.values()].find((p) => p.title === 'Decision log');
  assert.match(logPage.body.atlas_doc_format.value, /Use SQS for async jobs/, 'write-back without issue/rationale must be valid ADF');
});

test('supersedes "DEC-2" links to DEC-2', async () => {
  await seedAll();
  const target = (await storeMod.listDecisions()).find((d) => /cardholder/.test(d.statement));
  const rec = await service.recordDecision({ statement: 'Card data may be logged only in the PCI vault audit stream.', supersedes: target.id.replace('DEC-', 'DEC-00') }, { accountId: site.me });
  assert.deepEqual(rec.decision.supersedes.map((x) => x.id), [target.id]);
  assert.equal((await storeMod.getDecision(target.id)).status, 'superseded');
});

test('alias lookups find the right decision', async () => {
  await seedAll();
  const a = await storeMod.getDecision('ADR-004');
  assert.equal(a.alias, 'ADR-004');
  assert.equal((await storeMod.getDecision('adr 4')).id, a.id);
  const dec4 = await storeMod.getDecision('DEC-4');
  assert.equal(dec4.id, 'DEC-4');
});

test('users only see work items they can browse', async () => {
  await seedAll();
  site.hidden.add('KPAY-1');
  const mine = await service.conflicts({ accountId: site.me });
  assert.ok(!mine.some((r) => r.key === 'KPAY-1'));
  site.denyUser = true; // external MCP client: app search filtered by permission check
  const viaApp = await service.conflicts({ accountId: site.me });
  assert.ok(!viaApp.some((r) => r.key === 'KPAY-1'));
  assert.ok(viaApp.length > 0);
  const stranger = await service.conflicts({ accountId: 'someone-else' });
  assert.equal(stranger.length, 0);
  const detail = await service.decisionDetail('ADR-001', { accountId: 'someone-else' });
  assert.equal(detail.impacted.length, 0);
});

test('only owners or admins change guardrails; comments need access to the work item', async () => {
  await seedAll();
  site.userIsAdmin = false;
  await assert.rejects(service.updateGuardrail('ADR-001', { avoid: 'nothing', replace: true }, { accountId: 'someone-else' }), /owner/);
  site.hidden.add('KPAY-2');
  const before = site.issues.get('KPAY-2').comments.length;
  await service.recordDecision({ statement: 'We will retry gateway calls at most twice.', issueKey: 'KPAY-2' }, { accountId: 'someone-else' });
  assert.equal(site.issues.get('KPAY-2').comments.length, before);
});

test('a lazy sync that finds new decisions tells the sweep to re-check open work', async () => {
  await seedAll();
  await storeMod.setMeta('decisionsChangedAt', undefined);
  await jiraMod.addComment('KPAY-8', adf.doc([adf.p('Decision: Refund logic stays in the payments service until Q3.')]), 'user');
  await sync.syncJiraIssueComments('KPAY-8');
  assert.ok(await storeMod.getMeta('decisionsChangedAt'));
});

test('older decision comments are not retired on busy work items', async () => {
  await seedAll();
  const key = 'KPAY-13';
  for (let i = 0; i < 60; i++) await jiraMod.addComment(key, adf.doc([adf.p(`status update ${i}`)]), 'user');
  await sync.syncJiraIssueComments(key);
  const retry = (await storeMod.listDecisions({ fresh: true })).find((d) => /exponential backoff/.test(d.statement));
  assert.equal(retry.status, 'active');
});

test('re-seeding after storage was wiped reuses the existing sample space', async () => {
  await seedAll();
  kv.clear();
  storeMod.invalidate();
  const pagesBefore = site.pages.size;
  const a = await seed.stepDecisions();
  assert.equal(a.mode, 'confluence');
  assert.equal(site.pages.size, pagesBefore);
  assert.equal((await storeMod.listDecisions({ fresh: true })).length, 11);
});
