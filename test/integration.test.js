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
import { sweep, onCommentEvent, onIssueEvent } from '../src/triggers.js';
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
  assert.equal(a.decisions, 12);
  assert.equal(b.issueKeys.length, 14);
  assert.equal(site.pages.size, 11); // 10 sample pages + space home
  const tops = Object.fromEntries(c.results.map((r) => [r.key, r.top]));
  assert.equal(tops['KPAY-2'], 'conflict');
  assert.equal(tops['KPAY-7'], 'check');
  assert.equal(tops['KPAY-10'], 'aligned');
  const decisions = await storeMod.listDecisions({ fresh: true });
  assert.equal(decisions.length, 13, 'twelve Confluence decisions + one from a Jira comment');
  assert.ok(decisions.some((d) => d.source.type === 'jira' && /exponential backoff/.test(d.statement)));
  assert.equal(site.issues.get('KPAY-2').properties.tenet.conflictCount, 1);
});

test('seeding twice does not duplicate anything', async () => {
  await seedAll();
  await seedAll();
  assert.equal(site.issues.size, 14);
  assert.equal((await storeMod.listDecisions({ fresh: true })).length, 13);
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
  assert.equal(ov.workItems.conflicts, 7);
  assert.equal(ov.workItems.checks, 3);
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

test("a decision with no rule gets Rovo's reading, labelled as Rovo's", async () => {
  await seedAll();
  const { decision } = await service.recordDecision({ statement: 'Chargeback evidence is assembled by the disputes team.' }, { accountId: site.me });
  assert.equal(decision.ruleFrom, null, 'no rule recognised from the wording');
  const res = await actions.updateGuardrail({ decisionId: decision.id, avoid: 'chargeback evidence outside the disputes team, merchant success team', context: { accountId: site.me, jira: { issueKey: 'KPAY-6' } } });
  assert.equal(res.ruleFrom, 'rovo');
  const created = await jiraMod.createIssue({ projectKey: 'KPAY', issueTypeId: '10001', summary: 'Let the merchant success team assemble chargeback evidence', description: adf.doc([adf.p('Disputes are swamped.')]), labels: [] }, 'user');
  const ev = await service.evaluateIssue(created.key);
  const v = ev.verdicts.find((x) => x.decisionId === decision.id);
  assert.equal(v?.verdict, 'conflict');
  assert.equal(v.ruleFrom, 'rovo');
  // Edited later by a person in Tenet: labelled as theirs.
  await service.updateGuardrail(decision.id, { avoid: 'merchant success team' }, { accountId: site.me });
  assert.equal(service.decisionView(await storeMod.getDecision(decision.id)).ruleFrom, 'person');
});

test('starter guardrails install as decisions on a Confluence page and survive a re-sync', async () => {
  await seedAll();
  const res = await service.installPack('payments-change-control', { accountId: site.me });
  assert.equal(res.decisions, 12);
  const page = [...site.pages.values()].find((p) => p.title === 'Starter guardrails: card data and change control');
  assert.ok(page, 'pack page created');
  assert.match(page.body.atlas_doc_format.value, /not an interpretation of PCI DSS or SOX/);
  const syncMod = await import('../src/lib/sync.js');
  await syncMod.syncConfluence({ full: true });
  const all = (await storeMod.listDecisions()).filter((d) => d.source?.title === 'Starter guardrails: card data and change control');
  assert.equal(all.length, 12, 'no duplicates after re-reading the page');
  assert.ok(all.every((d) => service.ruleFrom(d) === 'pack'));
  const again = await service.installPack('payments-change-control', { accountId: site.me });
  assert.equal(again.added, 0, 'idempotent');
  // The pack's vocabulary catches tickets the statement's own words would miss.
  const make = async (summary) => (await jiraMod.createIssue({ projectKey: 'KPAY', issueTypeId: '10001', summary, description: adf.doc([adf.p('')]), labels: [] }, 'user')).key;
  const ids = new Set(all.map((d) => d.id));
  for (const summary of ['Hardcode the Adyen API key in the config for now', 'Restore a prod snapshot to staging to debug refunds', 'Use the shared admin login for the settlement box']) {
    const ev = await service.evaluateIssue(await make(summary));
    assert.ok(ev.verdicts.some((v) => ids.has(v.decisionId) && v.verdict === 'conflict'), summary);
  }
});

// Every step of the write-up's testing instructions, as a judge would follow it.
test('submission testing steps pass as written', async () => {
  await seedAll();
  const all = await storeMod.listDecisions();
  const byAlias = (a) => all.find((d) => d.alias === a);
  const ver = async (key) => (await service.evaluateIssue(key)).verdicts;
  // Step 3: KPAY-1 conflicts with "Never log cardholder data", quoting "card payload", linked to the meeting notes.
  const v1 = (await ver('KPAY-1')).find((v) => v.verdict === 'conflict');
  assert.match(v1.statement, /^Never log cardholder data/);
  assert.match(v1.evidence[0].snippet, /card payload/);
  assert.match(v1.source.title, /Payments platform sync/);
  assert.equal(site.issues.get('KPAY-1').properties.tenet.conflictCount, 1);
  // Step 4.
  assert.ok((await ver('KPAY-3')).some((v) => v.verdict === 'conflict' && v.decisionId === byAlias('ADR-005').id));
  assert.ok((await ver('KPAY-5')).some((v) => v.verdict === 'conflict' && /freeze/i.test(v.statement)));
  assert.ok((await ver('KPAY-6')).some((v) => v.verdict === 'check' && v.decisionId === byAlias('ADR-006').id));
  assert.ok((await ver('KPAY-10')).some((v) => v.verdict === 'aligned'));
  const v8 = await ver('KPAY-8');
  assert.ok(v8.some((v) => v.verdict === 'conflict' && v.decisionId === byAlias('ADR-004').id));
  assert.ok(v8.some((v) => v.decisionId === byAlias('ADR-002').id && v.historical), 'superseded ADR-002 shown as history');
  // Step 5: a new work item, reworded.
  for (const summary of ['Store CVV in the merchant table', 'Print the PAN to stdout when auth fails']) {
    const k = (await jiraMod.createIssue({ projectKey: 'KPAY', issueTypeId: '10001', summary, description: adf.doc([adf.p('')]), labels: [] }, 'user')).key;
    assert.ok((await ver(k)).some((v) => v.verdict === 'conflict'), summary);
  }
  // Step 6: JQL.
  const hits = await jiraMod.searchIssues('issue.property[tenet].conflictCount > 0', { max: 50 });
  assert.ok(hits.length >= 8);
  // Step 7: Rovo records a decision; it lands in the Confluence decision log and as a comment, with a rule.
  const rec = await actions.recordDecision({ statement: 'We will use SQS for async jobs and stop adding Kafka topics.', issueKey: 'KPAY-9', context: { accountId: site.me, jira: { issueKey: 'KPAY-9' } } });
  const logPage = [...site.pages.values()].find((p) => p.title === 'Decision log');
  assert.ok(logPage.body.atlas_doc_format.value.includes('We will use SQS for async jobs'));
  assert.match(commentsText('KPAY-9'), /SQS for async jobs/);
  assert.match(rec.guardrail || '', /Kafka/);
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
  assert.equal(site.issues.size, 14);
  assert.equal(c.out.results.length, 14);
  assert.equal(c.out.results.find((r) => r.key === 'KPAY-1').top, 'conflict');
  assert.equal((await storeMod.listDecisions({ fresh: true })).length, 13);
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
  assert.equal((await storeMod.listDecisions({ fresh: true })).length, 12);
});

// ---- Agent handoff: brief, acknowledgements, receipts --------------------------------------

const commentsText = (key) => site.issues.get(key).comments.map((c) => JSON.stringify(c.body)).join('\n');

test('an agent-ready work item gets a brief in its description and a comment', async () => {
  await seedAll();
  const issue = site.issues.get('KPAY-1');
  const first = issue.fields.description.content[0];
  assert.equal(first.type, 'panel');
  assert.match(JSON.stringify(first), /Tenet · rules for this work item/);
  assert.match(JSON.stringify(first), /Never log cardholder data/);
  assert.match(commentsText('KPAY-1'), /Tenet brief for the agent picking up KPAY-1/);
  // Tenet never checks its own brief text: verdicts are unchanged after re-evaluation.
  const ev = await service.evaluateIssue('KPAY-1');
  assert.equal(ev.counts.conflict, 1);
  assert.equal(ev.verdicts.filter((v) => v.verdict === 'conflict').length, 1);
  // Unchanged verdicts: no second comment.
  const n = issue.comments.length;
  await service.ensureBrief('KPAY-1');
  assert.equal(issue.comments.length, n);
  // Work items not handed to an agent get no brief.
  assert.doesNotMatch(JSON.stringify(site.issues.get('KPAY-2').fields.description), /Tenet · rules/);
});

test('assigning a work item to an agent account triggers the brief', async () => {
  await seedAll();
  const issue = site.issues.get('KPAY-2');
  issue.fields.assignee = { accountId: 'agent-1', displayName: 'Rovo Dev', accountType: 'app' };
  await onIssueEvent({ issue: { key: 'KPAY-2' } });
  assert.match(JSON.stringify(issue.fields.description), /Tenet · rules for this work item/);
  assert.match(commentsText('KPAY-2'), /Postgres advisory locks or in-process cache/);
});

const assignedTo = (key, to, from = null) => ({ issue: { key }, atlassianId: site.me, changelog: { items: [{ field: 'assignee', fieldId: 'assignee', from, to }] } });

test('assigning a work item to Tenet checks it, replies with the verdict and a receipt, and hands it back', async () => {
  await seedAll();
  const issue = site.issues.get('KPAY-1');
  const before = issue.comments.length;
  issue.fields.assignee = { accountId: 'app-user', displayName: 'Tenet', accountType: 'app' };
  await onIssueEvent(assignedTo('KPAY-1', 'app-user', 'acc-dev'));
  assert.equal(issue.fields.assignee.accountId, 'acc-dev', 'handed back to the previous assignee');
  assert.equal(issue.comments.length, before + 1, 'one reply, not the agent brief as well');
  const reply = JSON.stringify(issue.comments.at(-1).body);
  assert.match(reply, /Tenet checked KPAY-1: blocked, 1 conflict with team decisions/);
  assert.match(reply, /Never log cardholder data/);
  assert.match(reply, /Receipt: /);
  assert.match(reply, /assigned by /);
  assert.match(reply, /"id":"acc-judge"/, 'mentions the person who assigned it');
  assert.match(reply, /handed back to /);
  assert.match(reply, /"id":"acc-dev"/);
  assert.doesNotMatch(reply, /Tenet brief for the agent/);
  const [r] = await storeMod.getReceipts('KPAY-1');
  assert.equal(r.agent, 'Tenet');
  assert.equal(r.tool, 'assignment');
  assert.equal(r.counts.conflict, 1);
  assert.equal(r.conflictIds.length, 1);
  // The reply is not read back as a decision, and the verdict does not change.
  await sync.syncJiraIssueComments('KPAY-1');
  assert.equal((await service.evaluateIssue('KPAY-1')).counts.conflict, 1);
});

test('assigned with nobody to return it to: Tenet hands it to the person who assigned it, or unassigns', async () => {
  await seedAll();
  await storeMod.saveSettings({ autoCheck: false });
  const issue = site.issues.get('KPAY-10');
  await onIssueEvent(assignedTo('KPAY-10', 'app-user'));
  assert.equal(issue.fields.assignee.accountId, site.me);
  assert.match(JSON.stringify(issue.comments.at(-1).body), /Tenet checked KPAY-10: passed, follows 2 team decisions/);
  site.unassignable.add(site.me);
  await onIssueEvent(assignedTo('KPAY-10', 'app-user'));
  assert.equal(issue.fields.assignee, null);
  assert.match(JSON.stringify(issue.comments.at(-1).body), /now unassigned/);
  // Assigned to someone else: no reply from Tenet.
  const n = issue.comments.length;
  await onIssueEvent(assignedTo('KPAY-10', 'acc-dev'));
  assert.equal(issue.comments.length, n);
});

test('@Tenet in a comment gets the same check and receipt, without reassigning', async () => {
  await seedAll();
  const issue = site.issues.get('KPAY-6');
  issue.fields.assignee = { accountId: 'acc-dev', displayName: 'Dev', accountType: 'atlassian' };
  const c = { id: '9001', created: new Date().toISOString(), author: { accountId: site.me }, body: adf.doc([adf.p(adf.mention('app-user', 'Tenet'), ' can you check this one?')]) };
  issue.comments.push(c);
  await onCommentEvent({ issue: { key: 'KPAY-6' }, comment: { id: '9001' }, atlassianId: site.me });
  assert.equal(issue.fields.assignee.accountId, 'acc-dev');
  const reply = JSON.stringify(issue.comments.at(-1).body);
  assert.match(reply, /Tenet checked KPAY-6: confirm 1 item before review/);
  assert.match(reply, /asked by /);
  assert.doesNotMatch(reply, /handed back/);
  assert.equal((await storeMod.getReceipts('KPAY-6'))[0].tool, 'mention');
  // A comment that does not mention Tenet gets no reply.
  const n = issue.comments.length;
  issue.comments.push({ id: '9002', created: c.created, author: c.author, body: adf.doc([adf.p('Looks fine to me.')]) });
  await onCommentEvent({ issue: { key: 'KPAY-6' }, comment: { id: '9002' }, atlassianId: site.me });
  assert.equal(issue.comments.length, n + 1);
});

test('acknowledging a conflict needs a reason, clears the gate and leaves an audit trail', async () => {
  await seedAll();
  const id = (await service.evaluateIssue('KPAY-1')).verdicts.find((v) => v.verdict === 'conflict').decisionId;
  await assert.rejects(service.dismiss('KPAY-1', id, site.me, true, { kind: 'exception', reason: '' }), /reason/);
  assert.equal(site.issues.get('KPAY-1').properties.tenet.openConflictCount, 1);
  await service.dismiss('KPAY-1', id, site.me, true, { kind: 'exception', reason: 'Security approved a 24h debug window; logs redacted at ingest.' });
  const p = site.issues.get('KPAY-1').properties.tenet;
  assert.equal(p.openConflictCount, 0);
  assert.deepEqual(p.acknowledgedIds, [id]);
  assert.match(commentsText('KPAY-1'), /Exception logged/);
  assert.match(JSON.stringify(site.issues.get('KPAY-1').fields.description.content[0]), /Acknowledged exceptions/);
  await service.dismiss('KPAY-1', id, site.me, false);
  assert.equal(site.issues.get('KPAY-1').properties.tenet.openConflictCount, 1);
});

test('agent checks are logged as receipts on the work item', async () => {
  await seedAll();
  const ctx = { context: { accountId: site.me } };
  await actions.checkPlan({ plan: 'Log the full card payload at INFO when the gateway times out.', issueKey: 'KPAY-1', agent: 'Claude Code', ...ctx });
  await actions.checkPlan({ plan: 'Log the gateway request with PAN masked and CVV dropped, at INFO.', issueKey: 'KPAY-1', agent: 'Claude Code', ...ctx });
  const receipts = await storeMod.getReceipts('KPAY-1');
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0].version, 2);
  assert.equal(receipts[0].counts.conflict, 0, 'plan v2 passes');
  assert.equal(receipts[1].counts.conflict, 1, 'plan v1 conflicted');
  assert.equal(receipts[0].agent, 'Claude Code');
  assert.equal(receipts[0].via, 'MCP');
  // No receipts on work items the caller cannot see.
  site.hidden.add('KPAY-2');
  site.userIsAdmin = false;
  await actions.checkPlan({ plan: 'Add a Redis cache for FX rates.', issueKey: 'KPAY-2', context: { accountId: 'someone-else' } });
  assert.equal((await storeMod.getReceipts('KPAY-2')).length, 0);
});

test('no dead ends: nearest decisions, and "this should conflict" teaches an alias', async () => {
  await seedAll();
  const created = await jiraMod.createIssue({ projectKey: 'KPAY', issueTypeId: '10001', summary: 'Keep a copy of the settlement batches in Aerospike for the settlement reporting service', description: adf.doc([adf.p('Quick win for the dashboard.')]), labels: [] }, 'user');
  let ev = await service.evaluateIssue(created.key);
  assert.equal(ev.counts.conflict, 0);
  assert.ok(ev.nearest.length >= 1, 'closest decisions are shown');
  const target = (await storeMod.listDecisions()).find((d) => d.alias === 'ADR-001');
  await service.addAlias(target.id, 'Aerospike', { accountId: site.me, issueKey: created.key });
  ev = await service.evaluateIssue(created.key);
  assert.equal(ev.verdicts.find((v) => v.decisionId === target.id)?.verdict, 'conflict');
  assert.match(commentsText(created.key), /Tenet learned a team alias/);
  assert.equal((await storeMod.getDecision(target.id)).aliasLog.at(-1).phrase, 'Aerospike');
  // Flagged now: nothing to explain. A word the work item does not contain: said why (mock judge 7).
  assert.equal(await service.aliasNote(ev.item, target.id, 'Aerospike'), null);
  const other = (await storeMod.listDecisions()).find((d) => d.id !== target.id && !ev.verdicts.some((v) => v.decisionId === d.id && ['conflict', 'check'].includes(v.verdict)));
  const quiet = await actions.addAlias({ decisionId: other.id, phrase: 'Cassandra', issueKey: created.key, context: { accountId: site.me } });
  assert.match(quiet.stillNotFlagged, /does not contain “Cassandra”/);
  site.userIsAdmin = false;
  await assert.rejects(service.addAlias(target.id, 'Mongo', { accountId: 'someone-else' }), /owner/);
});

test('try your own: a miss shows the closest decisions and aliases fix it', async () => {
  const { tryOwn } = await import('../src/lib/tryit.js');
  const miss = tryOwn({ decisions: 'We will not add new Redis clusters.', work: 'Use Valkey for the session cache' });
  assert.equal(miss.counts.conflict, 0);
  assert.equal(miss.nearest[0].decisionId, 'T-1');
  assert.ok(miss.nearest[0].suggest.includes('Valkey'));
  const fixed = tryOwn({ decisions: 'We will not add new Redis clusters.', work: 'Use Valkey for the session cache', aliases: { 'T-1': ['Valkey'] } });
  assert.equal(fixed.counts.conflict, 1);
});

test('try your own: a taught word never flags work that also follows the decision', async () => {
  const { tryOwn } = await import('../src/lib/tryit.js');
  const keys = 'No long-lived IAM access keys. CI pipelines authenticate to AWS with OIDC federation only.';
  const taught = { 'T-1': ['GitHub'] };
  const bad = tryOwn({ decisions: keys, work: 'Create an IAM user with an access key for the GitHub Actions deploy job', aliases: taught });
  assert.equal(bad.counts.conflict, 1);
  const ok = tryOwn({ decisions: keys, work: 'Move the GitHub Actions deploy job to OIDC federation and revoke the IAM user key', aliases: taught });
  assert.equal(ok.counts.conflict + ok.counts.check, 0);
  assert.match(ok.verdicts[0].reasons[0], /also follows T-1/);
});

// ---- Change-control evidence -------------------------------------------------------------

test('review gate blocks open conflicts, logs the block, and lets acknowledged work through', async () => {
  const { reviewGate } = await import('../src/triggers.js');
  await seedAll();
  const blocked = await reviewGate({ issue: { key: 'KPAY-2' }, transition: { to: { id: '10002' } }, user: { accountId: site.me } });
  assert.equal(blocked.result, false);
  assert.match(blocked.errorMessage, /KPAY-2 conflicts with ADR-001: No new Redis clusters\./);
  assert.equal((await storeMod.getBlocks('KPAY-2'))[0].toName, 'Done');
  const ok = await reviewGate({ issue: { key: 'KPAY-10' }, transition: { to: { id: '10002' } } });
  assert.equal(ok.result, true);
  const unknown = await reviewGate({ issue: { key: 'NOPE-1' }, transition: { to: { id: '10002' } } });
  assert.equal(unknown.result, true, 'fails open when the state cannot be read');
});

test('review gate: a work item never checked is checked on the spot', async () => {
  const { reviewGate } = await import('../src/triggers.js');
  await seedAll();
  delete site.issues.get('KPAY-2').properties.tenet;
  const r = await reviewGate({ issue: { key: 'KPAY-2' }, transition: { to: { id: '10002' } } });
  assert.equal(r.result, false);
});

test('review gate: when Tenet fails, the move is allowed but marked "not checked" on the ticket and in the evidence', async () => {
  const { reviewGate } = await import('../src/triggers.js');
  await seedAll();
  site.failGet = /\/rest\/api\/3\/issue\/KPAY-2\?/;
  const r = await reviewGate({ issue: { key: 'KPAY-2' }, transition: { to: { id: '10002' } }, user: { accountId: site.me } });
  site.failGet = null;
  assert.equal(r.result, true);
  const [entry] = await storeMod.getBlocks('KPAY-2');
  assert.equal(entry.kind, 'not-checked');
  assert.equal(entry.toName, 'Done');
  const note = site.issues.get('KPAY-2').comments.at(-1);
  assert.match(JSON.stringify(note.body), /Tenet could not check this transition/);
  const panel = await service.evaluateIssue('KPAY-2');
  assert.ok(panel.verdicts.length);
  const res = await service.generateEvidence({ projectKey: 'KPAY', accountId: site.me });
  assert.equal(res.totals.notChecked, 1);
  assert.equal(res.totals.gateBlocks, 0);
  const page = [...site.pages.values()].find((p) => p.title === res.title);
  assert.ok(page.body.atlas_doc_format.value.includes('Not checked: move to Done allowed'));
});

test('evidence pack: a dated Confluence page with exceptions, blocks, transitions and agent checks', async () => {
  const { reviewGate } = await import('../src/triggers.js');
  await seedAll();
  const ctx = { context: { accountId: site.me } };
  const id = (await service.evaluateIssue('KPAY-1')).verdicts.find((v) => v.verdict === 'conflict').decisionId;
  await actions.checkPlan({ plan: 'Log the full card payload at INFO on gateway timeouts.', issueKey: 'KPAY-1', agent: 'Claude Code', ...ctx });
  await reviewGate({ issue: { key: 'KPAY-1' }, transition: { to: { id: '10002' } }, user: { accountId: site.me } });
  await service.dismiss('KPAY-1', id, site.me, true, { kind: 'exception', reason: 'Security approved a 24h debug window; logs redacted at ingest.' });
  site.issues.get('KPAY-1').fields.status = { name: 'Done', statusCategory: { key: 'done' } };
  await onIssueEvent({ issue: { key: 'KPAY-1' }, atlassianId: site.me, changelog: { items: [{ field: 'status', fromString: 'In Progress', toString: 'Done' }] } });
  const res = await service.generateEvidence({ projectKey: 'KPAY', accountId: site.me });
  assert.equal(res.written, true);
  assert.match(res.title, /^Change-control evidence: KPAY, /);
  const page = [...site.pages.values()].find((p) => p.title === res.title);
  const parent = site.pages.get(page.parentId);
  assert.equal(parent.title, 'Change-control evidence');
  const body = page.body.atlas_doc_format.value;
  for (const needle of ['KPAY-1', 'Exception', 'Security approved a 24h debug window', 'Blocked move to Done', 'In Progress → Done', 'Claude Code', 'not an attestation', 'ADR-007']) {
    assert.ok(body.includes(needle), `missing: ${needle}`);
  }
  // A check (KPAY-6 needs CAB approval) is named as one, not lumped with aligned work.
  assert.ok(body.includes('DEC-6 (ADR-006): check'), 'KPAY-6 listed as a check');
  assert.ok(body.includes('No conflict; to confirm: DEC-6 (ADR-006)'), 'open check shown in Resolution');
  assert.ok(body.includes('DEC-1 (ADR-001): aligned'), 'KPAY-10 listed as aligned');
  assert.ok(!body.includes('check or aligned'));
  // Once its only conflict is acknowledged, the brief does not claim that no decision applies.
  const desc = JSON.stringify(site.issues.get('KPAY-1').fields.description);
  assert.match(desc, /No other team decision applies/);
  assert.doesNotMatch(desc, /No recorded team decision applies/);
  assert.ok(res.totals.workItems >= 13);
  assert.equal(res.totals.exceptions, 1);
  assert.equal(res.totals.gateBlocks, 1);
  assert.equal(res.totals.agentChecks, 1);
  assert.equal(res.totals.reachedDoneWithOpenConflicts, 0);
  // A second pack for the same period is a new dated page, not an overwrite.
  await new Promise((r) => setTimeout(r, 1100));
  const again = await service.generateEvidence({ projectKey: 'KPAY', accountId: site.me });
  assert.notEqual(again.title, res.title);
  await assert.rejects(service.generateEvidence({ projectKey: 'not a key' }), /project key/);
});

// Scoping: a second team's decisions never change the sample's verdicts, and are shown on the
// sample's work only as context.
test("another team's decisions are context on KPAY work, and the 14 KPAY verdicts do not change", async () => {
  await seedAll();
  const keys = [...site.issues.keys()].filter((k) => k.startsWith('KPAY-'));
  assert.equal(keys.length, 14);
  const verdictsOf = async () => {
    const out = {};
    for (const k of keys) {
      const ev = await service.evaluateIssue(k);
      out[k] = ev.verdicts.filter((v) => v.verdict !== 'related').map((v) => `${v.decisionId}:${v.verdict}`).sort().join(' ');
    }
    return out;
  };
  const before = await verdictsOf();
  // Team two: project DATA with a space of the same key. Team three: space ENG, linked to nothing.
  await jiraMod.createProject({ key: 'DATA', name: 'Data platform', leadAccountId: site.me }, 'user');
  const confluenceMod = await import('../src/lib/confluence.js');
  const data = await confluenceMod.createSpace({ key: 'DATA', name: 'Data platform decisions' });
  const dp = await confluenceMod.createPage({ spaceId: data.id, title: 'Data decisions', adfDoc: adf.doc([adf.decisions(['Never log card payloads or request bodies.', 'Never use Kafka; publish events to Kinesis.'])]) });
  await confluenceMod.addLabels(dp.id, ['decision']);
  const eng = await confluenceMod.createSpace({ key: 'ENG', name: 'Engineering handbook' });
  const ep = await confluenceMod.createPage({ spaceId: eng.id, title: 'Engineering decisions', adfDoc: adf.doc([adf.decisions(['Never use MongoDB.'])]) });
  await confluenceMod.addLabels(ep.id, ['decision']);
  await storeMod.saveSettings({ watchedSpaces: ['KPAYDEC', 'DATA', 'ENG'] });
  await storeMod.setMeta('projectKeys', undefined);
  await sync.syncConfluence({ full: true });
  const all = await storeMod.listDecisions({ fresh: true });
  assert.ok(all.some((d) => d.source?.spaceKey === 'DATA') && all.some((d) => d.source?.spaceKey === 'ENG'), 'space keys resolved on sync');

  assert.deepEqual(await verdictsOf(), before, 'the sample verdicts are unchanged');
  // KPAY-1 logs card payloads: DATA's own logging decision shows as context, not a second conflict.
  const k1 = await service.evaluateIssue('KPAY-1');
  assert.equal(k1.counts.conflict, 1);
  const ctx = k1.verdicts.find((v) => v.scoped && v.statement.startsWith('Never log card payloads'));
  assert.equal(ctx.scoped.state, 'out');
  assert.equal(ctx.scoped.appliesTo, 'DATA');
  // KPAY-14 adds MongoDB: ENG's unlinked decision might be another team's, so it is context.
  const k14 = await service.evaluateIssue('KPAY-14');
  assert.equal(k14.verdicts.find((v) => v.statement === 'Never use MongoDB.').scoped.state, 'unsure');
  // DATA's own work gets DATA's decisions, and not the sample's.
  const make = async (projectKey, summary) => (await jiraMod.createIssue({ projectKey, issueTypeId: '10001', summary, description: adf.doc([adf.p('')]), labels: [] }, 'user')).key;
  const d1 = await service.evaluateIssue(await make('DATA', 'Publish ledger events to a Kafka topic'));
  assert.ok(d1.verdicts.some((v) => v.verdict === 'conflict' && /Kafka/.test(v.statement)));
  const d2 = await service.evaluateIssue(await make('DATA', 'Add Redis for session locks'));
  assert.equal(d2.counts.conflict, 0, "the sample team's Redis ADR is KPAY's");
  assert.equal(d2.verdicts.find((v) => v.scoped)?.scoped.appliesTo, 'KPAY');
  const d3 = await service.evaluateIssue(await make('DATA', 'Store CVV in the merchant table'));
  assert.equal(d3.counts.conflict, 1, "the sample's card-data rules apply to all teams");
  // An admin marks ENG company-wide: now it applies to KPAY too.
  await storeMod.saveSettings({ companySpaces: ['ENG'] });
  assert.ok((await service.evaluateIssue('KPAY-14')).verdicts.some((v) => v.verdict === 'conflict' && v.statement === 'Never use MongoDB.'));
  // The register says where each decision applies.
  const list = await service.listAllDecisions();
  assert.equal(list.find((d) => d.statement === 'Never use Kafka; publish events to Kinesis.').appliesTo.text, 'DATA');
  assert.equal(list.find((d) => d.statement === 'Never use MongoDB.').appliesTo.text, 'All teams');
  assert.equal(list.find((d) => /^Never log cardholder data/.test(d.statement)).appliesTo.text, 'All teams');
  assert.equal(list.find((d) => d.alias === 'ADR-001').appliesTo.text, 'KPAY');
});

// A judge's site already has its own projects and spaces, none linked to anything.
test("a judge's own project and space: card-data rules and their own decisions flag; KPAY's team ADRs are context", async () => {
  await seedAll();
  const kpayBefore = {};
  for (const k of [...site.issues.keys()]) kpayBefore[k] = (await service.evaluateIssue(k)).counts;
  await jiraMod.createProject({ key: 'SCRUM', name: 'My team', leadAccountId: site.me }, 'user');
  const make = async (summary) => (await jiraMod.createIssue({ projectKey: 'SCRUM', issueTypeId: '10001', summary, description: adf.doc([adf.p('')]), labels: [] }, 'user')).key;
  const conflictsWith = async (summary, re) => {
    const ev = await service.evaluateIssue(await make(summary));
    return ev.verdicts.some((v) => v.verdict === 'conflict' && re.test(v.statement));
  };
  // (a) The sample's card-data rules say "Applies to: all teams".
  assert.ok(await conflictsWith('Store CVV in the merchant table', /never store raw card numbers/), 'CVV in SCRUM');
  assert.ok(await conflictsWith('Print the PAN to stdout when auth fails', /^Never log cardholder data/), 'PAN to stdout in SCRUM');
  // (b) Their own decision, in a new space linked to nothing (and a second unlinked space).
  const confluenceMod = await import('../src/lib/confluence.js');
  const eng = await confluenceMod.createSpace({ key: 'MYENG', name: 'My engineering' });
  const pg = await confluenceMod.createPage({ spaceId: eng.id, title: 'Our decisions', adfDoc: adf.doc([adf.decisions(['Never use Kafka; use SQS for async jobs.'])]) });
  await confluenceMod.addLabels(pg.id, ['decision']);
  const other = await confluenceMod.createSpace({ key: 'HANDBOOK', name: 'Handbook' });
  const pg2 = await confluenceMod.createPage({ spaceId: other.id, title: 'Handbook decisions', adfDoc: adf.doc([adf.decisions(['Use Vitest for new frontend tests.'])]) });
  await confluenceMod.addLabels(pg2.id, ['decision']);
  await storeMod.setMeta('projectKeys', undefined);
  await sync.syncConfluence({ full: true });
  assert.ok(await conflictsWith('Publish order events to a Kafka topic', /^Never use Kafka/), 'own decision in own project');
  // A KPAY team ADR on their ticket: context, naming where it applies.
  const redis = await service.evaluateIssue(await make('Cache FX rates in Redis to cut checkout latency'));
  assert.equal(redis.counts.conflict, 0);
  const ctx = redis.verdicts.find((v) => v.scoped);
  assert.equal(ctx.scoped.state, 'out');
  assert.equal(ctx.scoped.wouldBe, 'conflict');
  assert.equal(ctx.scoped.appliesTo, 'KPAY');
  // Their unlinked space's decision on the sample project is context; the KPAY counts do not move.
  await jiraMod.createIssue({ projectKey: 'KPAY', issueTypeId: '10001', summary: 'Add a Kafka topic for refunds', description: adf.doc([adf.p('')]), labels: [] }, 'user');
  const kafka = await service.evaluateIssue('KPAY-15');
  assert.equal(kafka.verdicts.find((v) => /^Never use Kafka/.test(v.statement)).scoped.state, 'unsure');
  for (const k of Object.keys(kpayBefore)) assert.deepEqual((await service.evaluateIssue(k)).counts, kpayBefore[k], k);
});

test('the fresh-install script expects exactly what the sample team shows', async () => {
  const { EXPECTED, verdictOf } = await import('../scripts/fresh-install.mjs');
  await seedAll();
  const bySummary = new Map([...site.issues.values()].map((i) => [i.fields?.summary ?? i.summary, i]));
  assert.equal(EXPECTED.length, 14);
  for (const [summary, want] of EXPECTED) {
    const issue = bySummary.get(summary);
    assert.ok(issue, `sample work item "${summary}"`);
    assert.equal(verdictOf(issue.properties.tenet), want, summary);
  }
});
