import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveGuard, describeGuard } from '../src/engine/extract.js';
import { evaluate, search } from '../src/engine/match.js';
import { findDates, findWindow } from '../src/engine/dates.js';

const labels = (terms) => terms.map((t) => t.label);

test('prohibition with preferred alternative', () => {
  const g = deriveGuard('We will not add new Redis clusters; use Postgres advisory locks or an in-process cache.');
  assert.equal(g.kind, 'prohibition');
  assert.deepEqual(labels(g.avoid), ['Redis clusters']);
  assert.deepEqual(g.avoid[0].anchors, ['redis']);
  assert.deepEqual(labels(g.prefer), ['Postgres advisory locks', 'in-process cache']);
});

test('verb-scoped prohibition keeps the verb', () => {
  const g = deriveGuard('Never log cardholder data (card numbers, CVV, or full card payloads).');
  assert.equal(g.kind, 'prohibition');
  assert.ok(g.avoid.every((t) => t.verbs.includes('log')));
  assert.ok(labels(g.avoid).includes('card numbers'));
  assert.ok(labels(g.avoid).includes('CVV'));
});

test('deprecation plus standard', () => {
  const g = deriveGuard('Moment.js is deprecated in all frontends; use date-fns.');
  assert.deepEqual(g.avoid[0].anchors, ['moment']);
  assert.equal(g.prefer[0].label, 'date-fns');
});

test('use X instead of Y', () => {
  const g = deriveGuard('Use REST with OpenAPI for public APIs instead of GraphQL.');
  assert.ok(g.prefer.length >= 1);
  assert.deepEqual(g.avoid[0].anchors, ['graphql']);
});

test('requirement', () => {
  const g = deriveGuard('All new public endpoints must use OAuth 2.1 with PKCE.');
  assert.equal(g.kind, 'requirement');
  assert.deepEqual(g.requires.when, ['public', 'endpoint']);
  assert.ok(g.requires.must.includes('oauth'));
  assert.ok(g.requires.must.includes('pkce'));
});

test('freeze window with inferred years', () => {
  const g = deriveGuard('Change freeze from Dec 18 to Jan 5: no production deploys.', { refDate: '2026-12-01' });
  assert.equal(g.kind, 'freeze');
  assert.deepEqual(g.window, { from: '2026-12-18', until: '2027-01-05' });
  assert.match(describeGuard(g), /Freeze/);
});

test('dates', () => {
  assert.deepEqual(
    findDates('between 2026-12-18 and January 5, 2027').map((d) => d.value),
    ['2026-12-18', '2027-01-05']
  );
  assert.deepEqual(findWindow('valid until March 2027', '2026-12-01'), { from: null, until: '2027-03-01' });
});

const D = (id, statement, extra = {}) => ({
  id,
  statement,
  status: 'active',
  guard: deriveGuard(statement, { refDate: '2026-12-01' }),
  ...extra,
});

const decisions = [
  D('DEC-1', 'We will not add new Redis clusters; use Postgres advisory locks or an in-process cache.'),
  D('DEC-2', 'Never log cardholder data (card numbers, CVV, or full card payloads).'),
  D('DEC-3', 'Moment.js is deprecated in all frontends; use date-fns.'),
  D('DEC-4', 'All new public endpoints must use OAuth 2.1 with PKCE.'),
  D('DEC-5', 'Change freeze from Dec 18 to Jan 5: no production deploys.'),
  D('DEC-6', 'Use REST with OpenAPI for public APIs instead of GraphQL.', { status: 'superseded', supersededBy: 'DEC-7' }),
  D('DEC-7', 'GraphQL is allowed for the internal mobile BFF only; public APIs stay REST with OpenAPI.'),
];

const today = '2026-12-01';

test('ticket proposing Redis conflicts with DEC-1', () => {
  const r = evaluate({ key: 'PAY-1', summary: 'Cache FX rates in Redis to cut checkout latency' }, decisions, { today });
  const v = r.verdicts.find((x) => x.decisionId === 'DEC-1');
  assert.equal(v.verdict, 'conflict');
  assert.match(v.evidence[0].snippet, /«Redis»/);
  assert.match(v.reasons[0], /Preferred: Postgres advisory locks/);
});

test('ticket removing Redis is aligned, not a conflict', () => {
  const r = evaluate({ summary: 'Migrate session locks off Redis onto Postgres advisory locks' }, decisions, { today });
  const v = r.verdicts.find((x) => x.decisionId === 'DEC-1');
  assert.equal(v.verdict, 'aligned');
});

test('logging card payloads conflicts; redacting them is aligned', () => {
  const bad = evaluate({ summary: 'Log full card payload on gateway timeouts for debugging' }, decisions, { today });
  assert.equal(bad.verdicts.find((x) => x.decisionId === 'DEC-2').verdict, 'conflict');
  const good = evaluate({ summary: 'Redact card numbers from gateway logs' }, decisions, { today });
  assert.equal(good.verdicts.find((x) => x.decisionId === 'DEC-2')?.verdict, 'aligned');
});

test('mentioning cards without logging them is not a conflict', () => {
  const r = evaluate({ summary: 'Show the last four card numbers on the receipt page' }, decisions, { today });
  const v = r.verdicts.find((x) => x.decisionId === 'DEC-2');
  assert.notEqual(v?.verdict, 'conflict');
});

test('new public endpoint without OAuth needs a check; with OAuth is aligned', () => {
  const r = evaluate({ summary: 'Expose refund status through a new public endpoint' }, decisions, { today });
  assert.equal(r.verdicts.find((x) => x.decisionId === 'DEC-4').verdict, 'check');
  const ok = evaluate(
    { summary: 'Expose refund status through a new public endpoint', description: 'Protect it with OAuth 2.1 + PKCE.' },
    decisions,
    { today }
  );
  assert.equal(ok.verdicts.find((x) => x.decisionId === 'DEC-4').verdict, 'aligned');
});

test('release due inside the freeze conflicts; due after is fine', () => {
  const r = evaluate({ summary: 'Roll out the new checkout to 100% of users', description: 'Release behind the flag.', dueDate: '2026-12-22' }, decisions, { today });
  assert.equal(r.verdicts.find((x) => x.decisionId === 'DEC-5').verdict, 'conflict');
  const later = evaluate({ summary: 'Release the new checkout', dueDate: '2027-01-12' }, decisions, { today });
  assert.equal(later.verdicts.find((x) => x.decisionId === 'DEC-5'), undefined);
});

test('superseded decisions never produce conflicts', () => {
  const r = evaluate({ summary: 'Add a GraphQL endpoint for the internal mobile BFF' }, decisions, { today });
  assert.notEqual(r.verdicts.find((x) => x.decisionId === 'DEC-6')?.verdict, 'conflict');
});

test('moment.js usage conflicts and suggests date-fns', () => {
  const r = evaluate({ summary: 'Format invoice dates with moment.js in the billing UI' }, decisions, { today });
  const v = r.verdicts.find((x) => x.decisionId === 'DEC-3');
  assert.equal(v.verdict, 'conflict');
  assert.match(v.reasons[0], /date-fns/);
});

test('unrelated ticket yields no verdicts', () => {
  const r = evaluate({ summary: 'Update the team onboarding checklist' }, decisions, { today });
  assert.equal(r.counts.conflict, 0);
  assert.equal(r.counts.check, 0);
});

test('search ranks by relevance and resolves ids', () => {
  const res = search('what did we decide about caching and redis', decisions);
  assert.equal(res[0].decision.id, 'DEC-1');
  const byId = search('DEC-4', decisions);
  assert.equal(byId[0].decision.id, 'DEC-4');
});

const more = [
  D('M-1', 'GraphQL is allowed for the internal mobile BFF only; public APIs stay REST with OpenAPI.'),
  D('M-2', 'Feature flags live in LaunchDarkly; do not build homegrown flag systems.'),
  D('M-3', 'No new microservices without a platform review.'),
  D('M-4', 'Customer emails must not be sent from personal Gmail accounts.'),
  D('M-5', 'All database migrations must be backwards compatible for one release.'),
  D('M-6', 'Store secrets in Vault, not in environment variables.'),
  D('M-7', 'We decided to keep the monolith for now and revisit in Q2.'),
];
const verdictFor = (summary, id) => evaluate({ summary }, more, { today }).verdicts.find((v) => v.decisionId === id)?.verdict;

test('allowed-only-for decisions', () => {
  assert.equal(verdictFor('Add a GraphQL endpoint for the internal mobile BFF', 'M-1'), 'aligned');
  assert.equal(verdictFor('Add a GraphQL API for partner reporting', 'M-1'), 'conflict');
});

test('homegrown alias and standard', () => {
  assert.equal(verdictFor('Build our own feature flag service', 'M-2'), 'conflict');
  assert.equal(verdictFor('Wire the checkout flag into LaunchDarkly', 'M-2'), 'aligned');
});

test('conditional prohibition', () => {
  assert.equal(verdictFor('Spin up a new microservice for refunds', 'M-3'), 'check');
  assert.equal(verdictFor('Spin up a new microservice for refunds after platform review', 'M-3'), 'aligned');
  assert.match(describeGuard(more[2].guard), /only with platform review/);
});

test('passive prohibition', () => {
  assert.equal(verdictFor('Send customer emails from the support Gmail account', 'M-4'), 'conflict');
  assert.notEqual(verdictFor('Send customer emails from SES', 'M-4'), 'conflict');
});

test('requirement with soft qualifier', () => {
  assert.equal(verdictFor('Write a migration that drops the legacy column', 'M-5'), 'check');
  assert.equal(verdictFor('Write a backwards compatible migration for the ledger table', 'M-5'), 'aligned');
});

test('X, not Y and Stripe is not a removal cue', () => {
  assert.equal(verdictFor('Put the Stripe key in an environment variable', 'M-6'), 'conflict');
});

test('review dates are parsed and not treated as rules', () => {
  assert.equal(more[6].guard.reviewBy, '2027-04-01');
  assert.deepEqual(more[6].guard.prefer.map((t) => t.label), ['monolith']);
});

test('more real-world phrasings', () => {
  const k = (s) => deriveGuard(s, { refDate: '2026-12-01' });
  assert.deepEqual(k('We agreed not to support Internet Explorer 11.').avoid[0].anchors, ['internet', 'explorer']);
  assert.deepEqual(k("Let's not add any more cron jobs; use the scheduler service.").avoid[0].anchors, ['cron', 'job']);
  assert.equal(k('Going forward, all services must emit OpenTelemetry traces.').kind, 'requirement');
  const mv = k('We are moving from Jenkins to GitHub Actions.');
  assert.deepEqual(mv.avoid[0].anchors, ['jenkins']);
  assert.equal(mv.prefer[0].label, 'GitHub Actions');
  assert.deepEqual(k("We won't be using MongoDB for new services.").avoid[0].anchors, ['mongodb']);
  assert.deepEqual(k('Kafka over RabbitMQ for event streaming.').avoid[0].anchors, ['rabbitmq']);
  const pii = k('PII must never be stored in analytics events.');
  assert.deepEqual(pii.avoid[0].verbs, ['store']); // the verb group: persist, save, retain … also count
  assert.equal(k('We chose Stripe as our payment processor.').prefer[0].label, 'Stripe');
  assert.deepEqual(k('We will deprecate the XML export by March 2027.').avoid[0].anchors, ['xml', 'export']);
  assert.equal(k('Code freeze for the 3.0 release starts January 12 and ends January 19.').kind, 'freeze');
});

test('more real-world matches', () => {
  const ds = [
    D('R-1', 'PII must never be stored in analytics events.'),
    D('R-2', 'Every PR needs two approvals before merge.'),
    D('R-3', 'We are moving from Jenkins to GitHub Actions.'),
    D('R-4', 'No Friday deploys.'),
  ];
  const v = (summary, id) => evaluate({ summary }, ds, { today }).verdicts.find((x) => x.decisionId === id)?.verdict;
  assert.equal(v('Store user email (PII) in the analytics events table', 'R-1'), 'conflict');
  assert.equal(v('Add a Jenkins job for nightly builds', 'R-3'), 'conflict');
  assert.equal(v('Port the nightly build from Jenkins to GitHub Actions', 'R-3'), 'aligned');
  assert.equal(v('Deploy the pricing change on Friday', 'R-4'), 'conflict');
});

test('technology families: a standard rules out its alternatives', () => {
  const ds = [
    D('F-1', 'We standardise on Postgres for all new services.'),
    D('F-2', 'Use SQS for async jobs.'),
    D('F-3', 'We are moving from Jenkins to GitHub Actions.'),
  ];
  const v = (summary, id) => evaluate({ summary }, ds, { today }).verdicts.find((x) => x.decisionId === id);
  assert.equal(v('Store driver events in MongoDB', 'F-1').verdict, 'conflict');
  assert.match(v('Store driver events in mongo', 'F-1').reasons[0], /standardised on Postgres/);
  assert.equal(v('Add a Kafka topic for shipment events', 'F-2').verdict, 'conflict');
  assert.equal(v('Publish shipment events to RabbitMQ', 'F-2').verdict, 'conflict');
  assert.equal(v('Migrate the audit store from MongoDB to Postgres', 'F-1')?.verdict, 'aligned');
  assert.notEqual(v('Tune Postgres autovacuum', 'F-1')?.verdict, 'conflict');
  assert.equal(v('Add a CircleCI pipeline for the driver app', 'F-3').verdict, 'check');
});

import { tryOwn, splitDecisions } from '../src/lib/tryit.js';

test('try your own: pasted decisions against a pasted ticket', () => {
  assert.deepEqual(splitDecisions('- We standardise on Postgres.\n\n2) Never log PHI.\nok'), ['We standardise on Postgres.', 'Never log PHI.']);
  const r = tryOwn({ decisions: 'We standardise on Postgres.\nNever log patient names.', work: 'Store visit notes in MongoDB\nAlso log patient names for debugging.' });
  assert.equal(r.interpreted.length, 2);
  assert.equal(r.interpreted[0].kind, 'standard');
  assert.equal(r.counts.conflict, 2);
  assert.ok(r.verdicts.every((v) => v.rule && v.reasons.length));
  const none = tryOwn({ decisions: 'Never log patient names.', work: 'Fix the login button colour' });
  assert.equal(none.verdicts.length, 0);
});

import { nearest, suggestAlias } from '../src/engine/match.js';

test('no dead ends: nearest decisions and alias suggestions', () => {
  const ds = [D('N-1', 'We standardise on Postgres for all new services.'), D('N-2', 'Never log patient names.'), D('N-3', 'Use SQS for async jobs.')];
  const item = { summary: 'Persist driver GPS pings in Firebase Realtime Database for the new services dashboard' };
  const near = nearest(item, ds);
  assert.equal(near[0].decisionId, 'N-1');
  assert.ok(near[0].matched.length >= 1);
  const words = suggestAlias(item, ds[0]);
  assert.ok(words.includes('Firebase'), words.join(','));
});

test('teach suggestions: never an issue key, no bare platform name unless the decision is about products', () => {
  // Outside set 2, C4: the button suggested "GitHub" and "OPS-310".
  const keys = D('K-1', 'No long-lived IAM access keys. CI pipelines authenticate to AWS with OIDC federation only.');
  const words = suggestAlias({ summary: 'OPS-310 Create an IAM user with a programmatic access key for the GitHub Actions deploy job and store the key pair in repo secrets.' }, keys);
  assert.ok(!words.some((w) => /^[A-Z]+-\d+$/.test(w) || w === 'GitHub' || w === 'Actions'), words.join(','));
  assert.equal(words[0], 'access key');
  assert.ok(!suggestAlias({ summary: 'INV-221 Add a Splunk HEC forwarder to inventory-api' }, D('S-1', 'Application code must not ship logs directly to Splunk.')).includes('INV-221'));
  // A decision about named products: a new name is likely a rival, so it is offered.
  assert.ok(suggestAlias({ summary: 'Use Valkey for the session cache' }, D('R-1', 'We will not add new Redis clusters.')).includes('Valkey'));
});

// The 15 decision/ticket pairs an outside reviewer tried, reworded the way people write tickets.

test('reworded tickets: an outside reviewer\'s probe', () => {
  const cases = [
    ['Never log cardholder data (PAN, CVV, or full card payloads).', 'Print the PAN to stdout when auth fails', 'conflict'],
    ['Never log cardholder data (PAN, CVV, or full card payloads).', 'Add debug logging of the credit card number when auth fails', 'conflict'],
    ['Never log cardholder data (PAN, CVV, or full card payloads).', 'Write the cardholder name and card number to Splunk for fraud analysis', 'conflict'],
    ['Never log cardholder data (PAN, CVV, or full card payloads).', 'Make sure we never log card numbers in the gateway', 'aligned'],
    ['Customer PII must not leave the EU region.', 'Replicate the customers table to us-east-1 for analytics', 'conflict'],
    ['We will not add new Redis clusters.', 'Spin up an ElastiCache cluster for session storage', 'conflict'],
    ['We agreed to stop using jQuery in new frontend code.', 'Build the new settings modal with jQuery', 'conflict'],
    ['No production deploys on Fridays.', 'Deploy payments-api v2 to production on Friday', 'conflict'],
    ['Passwords must be hashed with Argon2.', 'Store user passwords hashed with bcrypt', 'conflict'],
    ['All database migrations require DBA review.', 'Add a column to the orders table', 'check'],
    ['Use Stripe for all card payments; do not integrate other gateways.', 'Integrate Adyen for EU card payments', 'conflict'],
    ['Production changes to settlement need CAB approval.', 'Change the settlement batch time in prod', 'check'],
    ['Settlement files are only sent over SFTP.', 'Email the settlement file to the acquirer', 'conflict'],
    ['Do not store CVV after authorisation.', 'Persist the CVV in the merchant table for retries', 'conflict'],
    ['We decided to move off AWS Lambda for latency-sensitive paths.', 'Add a new Lambda function for the authorisation path', 'conflict'],
  ];
  for (const [d, w, want] of cases) {
    const r = tryOwn({ decisions: d, work: w });
    assert.equal(r.verdicts.find((v) => v.decisionId === 'T-1')?.verdict || 'none', want, w);
  }
});

test('residency: regions, cities and jurisdictions; the allowed region and moving back are fine', () => {
  const ds = [D('R-1', 'EU cardholder data stays in eu-west-1; do not replicate it to other regions.'), D('R-2', 'Data for cards issued under the UK EMI licence stays in AWS eu-west-2 (London).')];
  const v = (summary) => evaluate({ summary }, ds, { today: '2027-02-01' }).verdicts.filter((x) => x.verdict === 'conflict').map((x) => x.decisionId);
  assert.deepEqual(v('Copy EU card transactions to the warehouse in Frankfurt'), ['R-1']);
  assert.deepEqual(v('Set up a DR replica of the UK card database in eu-central-1'), ['R-2']);
  assert.deepEqual(v('Add a read replica of the EU card database in eu-west-1'), []);
  assert.deepEqual(v('Move the EU card replica from us-east-1 back to eu-west-1'), []);
  assert.deepEqual(v('Deploy the US marketing site to us-east-1'), []);
});

test('recurring windows: weekdays and the business day before a US bank holiday', () => {
  const ds = [D('W-1', 'No deploys to payout services (ACH push, push-to-card, wires) on Fridays or on the business day before a US bank holiday.')];
  const v = (summary, dueDate) => evaluate({ summary, dueDate }, ds, { today: '2027-02-01' }).verdicts.find((x) => x.decisionId === 'W-1')?.verdict || 'none';
  assert.equal(v('Release ACH return-code handling to prod', '2027-02-05'), 'conflict'); // a Friday
  assert.equal(v('Ship push-to-card retry change', '2027-11-24'), 'conflict'); // the day before Thanksgiving
  assert.equal(v('Ship push-to-card retry change', '2027-11-23'), 'none');
  assert.equal(v('Release the marketing site redesign', '2027-02-05'), 'none'); // not a payout service
});

// ---------- Scope: another team's decisions are context, not conflicts ----------------------

import { scopeContext, appliesTo, parseSpaceLinks, isAllTeams } from '../src/engine/scope.js';
import { decisionsFromPage, splitAppliesTo, scopeFrom } from '../src/engine/records.js';
import { adf } from '../src/engine/adf.js';

const teamDec = (id, statement, space, extra = {}) => ({
  id,
  statement,
  title: statement,
  status: 'active',
  source: { type: 'confluence', spaceKey: space },
  guard: deriveGuard(statement),
  ...extra,
});

test('scope: a linked space applies to its project only; elsewhere it is context', () => {
  const decisions = [teamDec('PAY-1', 'Never use Kafka; use SQS for async jobs.', 'PAYDEC'), teamDec('DATA-1', 'Use Snowflake for the warehouse.', 'DATADEC')];
  const links = { spaceProjects: { PAYDEC: ['PAY'], DATADEC: ['DATA'] } };
  const item = (projectKey) => ({ key: `${projectKey}-9`, projectKey, summary: 'Publish clickstream events to a Kafka topic', description: '' });
  const own = evaluate(item('PAY'), decisions, { links, today: '2026-12-01' });
  assert.equal(own.verdicts.find((v) => v.decisionId === 'PAY-1').verdict, 'conflict');
  const other = evaluate(item('DATA'), decisions, { links, today: '2026-12-01' });
  const v = other.verdicts.find((x) => x.decisionId === 'PAY-1');
  assert.equal(v.verdict, 'related');
  assert.deepEqual([v.scoped.state, v.scoped.wouldBe, v.scoped.appliesTo], ['out', 'conflict', 'PAY']);
  assert.match(v.reasons[0], /Applies to PAY, not DATA: shown as context/);
  assert.equal(other.counts.conflict, 0);
  // Not offered among the closest decisions on the other team's work either.
  assert.ok(!nearest(item('DATA'), decisions, { links }).some((n) => n.decisionId === 'PAY-1'));
});

test('scope: decisions from unlinked spaces apply wherever no space is linked; context in configured projects', () => {
  const two = [teamDec('A-1', 'Never use Kafka.', 'ALPHA'), teamDec('B-1', 'Use Postgres for new services.', 'BETA')];
  const item = (projectKey) => ({ key: `${projectKey}-1`, projectKey, summary: 'Add a Kafka consumer for orders', description: '' });
  // Nothing linked: as before scoping existed, however many spaces hold decisions.
  assert.equal(evaluate(item('X'), two, {}).verdicts.find((v) => v.decisionId === 'A-1').verdict, 'conflict');
  // Project X has its own linked space: ALPHA's unlinked decision may be another team's.
  const links = { spaceProjects: { XDEC: ['X'] } };
  const unsure = evaluate(item('X'), two, { links }).verdicts.find((v) => v.decisionId === 'A-1');
  assert.equal(unsure.verdict, 'related');
  assert.equal(unsure.scoped.state, 'unsure');
  assert.match(unsure.reasons[0], /Space ALPHA is not linked to a project, and X has its own: shown as context/);
  // ... while a project with no linked space still gets it.
  assert.equal(evaluate(item('Y'), two, { links }).verdicts.find((v) => v.decisionId === 'A-1').verdict, 'conflict');
  // Recorded in Tenet with no space or project: everywhere.
  const recorded = { id: 'T-1', statement: 'Never use Kafka.', status: 'active', source: { type: 'tenet' }, guard: deriveGuard('Never use Kafka.') };
  assert.equal(evaluate(item('X'), [recorded], { links }).verdicts[0].verdict, 'conflict');
  // A plan with no project is checked against every decision.
  assert.equal(evaluate({ summary: 'Add a Kafka consumer', description: '' }, two, { links }).verdicts[0].verdict, 'conflict');
});

test('scope: "Applies to: all teams" and company-wide spaces apply everywhere; an explicit project list wins', () => {
  const links = { spaceProjects: { PAYDEC: ['PAY'], DATADEC: ['DATA'] }, companySpaces: ['ENG'] };
  const item = { key: 'DATA-3', projectKey: 'DATA', summary: 'Add a Kafka topic for clickstream', description: '' };
  const all = teamDec('PAY-1', 'Never use Kafka.', 'PAYDEC', { scope: scopeFrom(['All teams']) });
  const company = teamDec('ENG-1', 'Never use Kafka.', 'ENG');
  const named = teamDec('PAY-2', 'Never use Kafka.', 'PAYDEC', { scope: scopeFrom(['DATA']) });
  for (const d of [all, company, named]) {
    const ctx = scopeContext([d, teamDec('DATA-1', 'Use Snowflake.', 'DATADEC')], links);
    assert.equal(appliesTo(d, 'DATA', ctx), 'in', d.id);
    assert.equal(evaluate(item, [d], { scoping: ctx }).verdicts[0].verdict, 'conflict', d.id);
  }
  assert.ok(isAllTeams('company-wide') && isAllTeams('All projects.') && !isAllTeams('payments'));
});

test("scope: a judge's site: the sample is linked to KPAY; their own space and project are not", () => {
  const links = { spaceProjects: { KPAYDEC: ['KPAY'] } };
  const decisions = [
    teamDec('K-1', 'Never log cardholder data.', 'KPAYDEC', { scope: scopeFrom(['all teams']) }),
    teamDec('K-2', 'We will not add new Redis clusters.', 'KPAYDEC'),
    teamDec('E-1', 'Never use Kafka.', 'ENG'),
    teamDec('Q-1', 'Use Vitest.', 'QA'),
  ];
  const ctx = scopeContext(decisions, links);
  assert.equal(appliesTo(decisions[0], 'SCRUM', ctx), 'in', "the sample's card-data rules are for all teams");
  assert.equal(appliesTo(decisions[1], 'SCRUM', ctx), 'out', "the sample team's own ADRs stay on KPAY");
  assert.equal(appliesTo(decisions[2], 'SCRUM', ctx), 'in', 'their own (unlinked) space applies to their own project');
  assert.equal(appliesTo(decisions[2], 'KPAY', ctx), 'unsure', 'and only as context on the sample project');
});

test('scope: "Applies to:" on a decision item or on the page; space links typed in settings', () => {
  assert.deepEqual(splitAppliesTo('Never use Kafka for payment events. Applies to: all teams.'), { text: 'Never use Kafka for payment events.', appliesTo: ['all teams'] });
  assert.deepEqual(splitAppliesTo('Use SQS (applies to: PAY, CHK)').appliesTo, ['PAY', 'CHK']);
  const page = {
    id: '9',
    title: 'Platform decisions',
    body: adf.doc([adf.p('Applies to: all teams'), adf.decisions(['Never use Kafka.', 'Use Postgres. Applies to: PAY'])]),
  };
  const [a, b] = decisionsFromPage(page, { spaceKey: 'PLAT' });
  assert.equal(a.scope.all, true);
  assert.deepEqual(b.scope.projects, ['PAY']);
  assert.equal(b.statement, 'Use Postgres.');
  assert.deepEqual(parseSpaceLinks('paydec=PAY; DATA = DP, DW\nbad'), { PAYDEC: ['PAY'], DATA: ['DP', 'DW'] });
});

// ---------- Opposite verdicts (never "aligned" when the work goes without what is required) ----------

const verdictOn = (statement, summary, description = '') => {
  const d = { id: 'D-1', statement, status: 'active', guard: deriveGuard(statement, { refDate: '2026-12-02' }) };
  const v = evaluate({ summary, description }, [d], { today: '2026-12-02', relatedLimit: 0 }).verdicts.find((x) => x.verdict !== 'related');
  return v?.verdict || 'none';
};

test('opposite verdicts: going without a required element is a conflict, never aligned', () => {
  const keys = 'We prefer idempotency keys on every POST to the ledger service; retries without a key are not allowed.';
  assert.equal(verdictOn(keys, 'Retries without an idempotency key'), 'conflict');
  assert.equal(verdictOn(keys, 'Add idempotency keys to ledger retries'), 'aligned');
  const signed = 'Webhook deliveries are allowed only with an HMAC signature.';
  assert.equal(verdictOn(signed, 'Send webhook deliveries without the HMAC signature for the beta partners'), 'conflict');
  assert.equal(verdictOn(signed, 'Skip the HMAC signature on webhook deliveries for now'), 'conflict');
  assert.equal(verdictOn(signed, 'Webhook deliveries: add HMAC signature header'), 'aligned');
  const cab = 'All settlement changes require CAB approval.';
  assert.equal(verdictOn(cab, 'Hotfix the settlement batch job without CAB approval'), 'conflict');
  assert.equal(verdictOn(cab, 'Settlement batch job change', 'CAB approval attached.'), 'aligned');
  assert.equal(verdictOn(cab, 'Settlement batch job change'), 'check');
});

test('opposite verdicts: work that says it does not touch a requirement\'s subject is out of its scope', () => {
  const offline = 'Every feature that writes data must work offline.';
  assert.equal(verdictOn(offline, 'Route tab badge', "Purely visual. Doesn't write any data."), 'none');
  assert.equal(verdictOn('Every schema migration must be backwards compatible.', 'Merge the serializers', 'Pure refactor; no schema changes.'), 'none');
  // Removing something still touches it.
  assert.equal(verdictOn('Card table changes need a second approval.', "Drop the card table's legacy column"), 'check');
});

test('a stated exception narrows a rule; it is never the rule and never makes work aligned', () => {
  // Outside set 2, C6 / N3: the exception was read as a preference for the default key.
  const kms = 'All production databases are encrypted at rest with customer-managed KMS keys. Exception: throwaway CI test databases may use the default AWS-managed key.';
  const g = deriveGuard(kms);
  assert.equal(g.prefer.length, 0);
  assert.deepEqual(g.exceptions.map((e) => e.label), ['throwaway CI test databases may use the default AWS-managed key']);
  assert.notEqual(verdictOn(kms, 'Provision the new prod Postgres for the audit-events service with the default AWS-managed encryption key'), 'aligned');
  // A ticket inside the exception softens a conflict to a check, at most.
  const logs = 'Never log cardholder data. Exception: the last four digits may appear in receipts.';
  assert.match(describeGuard(deriveGuard(logs)), /Avoid: cardholder data · Exception: last four digits/);
  assert.equal(verdictOn(logs, 'Log the full card number on gateway timeouts'), 'conflict');
  assert.equal(verdictOn(logs, 'Show the last four digits of the card number in the receipt log'), 'check');
  // "No exceptions" is part of the rule, not an exception.
  assert.equal(deriveGuard('Vendors need an AOC on file before integration. No exceptions for pilots.').exceptions, undefined);
});

test('exceptions: "except", "other than" and "apart from" are an allow-list; work that names all of one is covered (mock judge 6)', () => {
  // The exception is kept apart; its words are not part of the rule's place.
  const phi = 'No PHI in the reporting warehouse, except de-identified extracts approved by the privacy board.';
  const g = deriveGuard(phi);
  assert.equal(describeGuard(g), 'Avoid: PHI in reporting warehouse · Exception: de-identified extracts approved by the privacy board');
  assert.ok(!g.avoid[0].context.includes('de-identified') && !g.avoid[0].context.includes('except'));
  // Work that names everything in the exception is covered: not a conflict.
  assert.equal(verdictOn(phi, 'Load the de-identified PHI extract approved by the privacy board into the reporting warehouse'), 'aligned');
  // Work outside it still conflicts; work that says it lacks part of it is never covered.
  assert.equal(verdictOn(phi, 'Load raw PHI into the reporting warehouse'), 'conflict');
  assert.notEqual(verdictOn(phi, 'Load the PHI extract approved by the privacy board into the reporting warehouse; it is not de-identified yet'), 'aligned');
  // "other than" and "apart from" are exceptions too; a list of names is one exception each.
  const kafka = 'No Kafka topics for new services other than the audit stream.';
  assert.equal(describeGuard(deriveGuard(kafka)), 'Avoid: Kafka topics · Exception: audit stream');
  assert.equal(verdictOn(kafka, 'Add a Kafka topic for the audit stream'), 'aligned');
  assert.equal(verdictOn(kafka, 'Add a Kafka topic for order events'), 'conflict');
  const langs = 'We will not add programming languages to the backend apart from Go and Kotlin.';
  assert.deepEqual(deriveGuard(langs).exceptions.map((e) => e.label), ['Go', 'Kotlin']);
  // "except with/after/via" stays a condition ("allowed only with").
  assert.equal(deriveGuard('No new microservices except with a platform review.').exceptions, undefined);
});

test('exception tails: empty, negated, several in a row or bracketed (crash sweep)', () => {
  // An empty exception is no exception, and it never becomes the rule's place.
  const mongo = 'We will not use MongoDB, with the exception of.';
  assert.equal(describeGuard(deriveGuard(mongo)), 'Avoid: MongoDB');
  assert.equal(verdictOn(mongo, 'Store events in MongoDB'), 'conflict');
  assert.equal(describeGuard(deriveGuard('No Redis clusters, except for.')), 'Avoid: Redis clusters');
  // "except not the MRN" allows nothing.
  const mrn = 'No PHI in logs, except not the MRN.';
  assert.equal(deriveGuard(mrn).exceptions, undefined);
  assert.equal(verdictOn(mrn, 'Write the MRN to the application logs'), 'conflict');
  assert.equal(deriveGuard('No PHI in logs except when not hashed.').exceptions, undefined);
  // Several exceptions in a row are kept apart.
  const several = 'No PHI in logs, except hashed MRNs, other than the audit log, apart from test fixtures.';
  assert.deepEqual(deriveGuard(several).exceptions.map((e) => e.label), ['hashed MRNs', 'audit log', 'test fixtures']);
  assert.equal(verdictOn(several, 'Write the patient date of birth to the logs'), 'conflict');
  // Brackets and a doubled exception word are not part of it.
  assert.deepEqual(deriveGuard('No PHI in logs, except (other than (apart from hashed MRNs)).').exceptions.map((e) => e.label), ['hashed MRNs']);
  assert.deepEqual(deriveGuard('No Kafka topics other than other than the audit stream.').exceptions.map((e) => e.label), ['audit stream']);
});

test('an exception before the rule: "Except for X, no Y" (crash sweep)', () => {
  const redis = 'Except for the session store, no new Redis clusters.';
  assert.equal(describeGuard(deriveGuard(redis)), 'Avoid: Redis clusters · Exception: session store');
  assert.equal(verdictOn(redis, 'Add a Redis cluster for rate limits'), 'conflict');
  assert.equal(verdictOn(redis, 'Add a Redis cluster for the session store'), 'aligned');
  // A list in the exception, and commas in the rule, each stay on their side.
  assert.deepEqual(deriveGuard('Except for the session store, the rate limiter and the job queue, no new Redis clusters.').exceptions.map((e) => e.label), ['session store', 'rate limiter', 'job queue']);
  const list = deriveGuard('Apart from the session store, we will not add Redis, Memcached or Hazelcast.');
  assert.deepEqual(list.exceptions.map((e) => e.label), ['session store']);
  assert.deepEqual(list.avoid.map((t) => t.label), ['Redis', 'Memcached', 'Hazelcast']);
  // With no rule after it, it is still only an exception.
  assert.equal(describeGuard(deriveGuard('Never log card numbers. Except for receipts.')), 'Avoid: card numbers · Exception: receipts');
});

test('a condition after a passive rule is the condition, not the place (mock judge 6)', () => {
  const rec = 'Patient records must never be exported to the research cluster unless they have been de-identified.';
  const t = deriveGuard(rec).avoid[0];
  assert.deepEqual(t.unless, ['de-identified']);
  assert.equal(describeGuard(deriveGuard(rec)), 'Avoid: Patient records (only when de-identified)');
  assert.equal(verdictOn(rec, 'Export the de-identified patient records to the research cluster'), 'aligned');
  // "unless they have been de-identified" is a state of the records: named without it, they are raw.
  assert.equal(verdictOn(rec, 'Export patient records to the research cluster'), 'conflict');
  // A step someone else takes ("unless security approves") is a check until the work names it.
  assert.equal(verdictOn('Patient records must never be exported to the research cluster unless the privacy office approves the export.', 'Export patient records to the research cluster'), 'check');
  // Its words never become required context.
  const cust = 'Customer data must not be copied into staging, unless it is masked and approved by security.';
  assert.ok(!deriveGuard(cust).avoid[0].context.includes('approved'));
});

test('"This should conflict": a taught word matches with any verb, in the decision\'s place (mock judge 6)', () => {
  const stmt = 'We never store passport scans on shared drives.';
  const taught = (summary) => {
    const d = { id: 'D-1', statement: stmt, status: 'active', guard: deriveGuard(stmt, { refDate: '2026-12-02', explicit: { avoid: ['ID photos'], taught: ['ID photos'] } }) };
    const v = evaluate({ summary, description: '' }, [d], { today: '2026-12-02', relatedLimit: 0 }).verdicts.find((x) => x.verdict !== 'related');
    return v?.verdict || 'none';
  };
  // The decision's verb is "store"; the team's ticket says "upload".
  assert.equal(taught('Upload the ID photos to the shared drive for the review team'), 'conflict');
  // The place still counts: ID photos elsewhere are not this decision's business.
  assert.equal(taught('Show the ID photos on the verification screen'), 'none');
  // A word from a Guardrail section (not taught) still takes the decision's verb.
  const g = deriveGuard(stmt, { explicit: { avoid: ['ID photos'] } });
  assert.deepEqual(g.avoid.find((t) => t.label === 'ID photos').verbs, g.avoid[0].verbs);
});

test('every name of a class is a member of it: an abbreviation matches its long form and back (mock judge 6)', () => {
  assert.equal(verdictOn('Never send PHI to third-party chatbots.', 'Send protected health information to the vendor chatbot for triage'), 'conflict');
  assert.equal(verdictOn('Never send protected health information to third-party chatbots.', 'Send the PHI summary to the vendor chatbot'), 'conflict');
  assert.equal(verdictOn('No health data in the marketing warehouse.', 'Load clinical data into the marketing warehouse for segmentation'), 'conflict');
  assert.equal(verdictOn('No PII in application logs.', 'Write personally identifiable information to the application logs on failed sign-in'), 'conflict');
  // Unrelated work stays unflagged.
  assert.equal(verdictOn('Never send PHI to third-party chatbots.', 'Send release notes to the vendor chatbot'), 'none');
});

test('Try your own with no decisions says so, not "no decision shares a word" (mock judge 6)', async () => {
  const { tryOwn } = await import('../src/lib/tryit.js');
  const none = tryOwn({ decisions: '', work: 'Copy the nightly export to a USB stick' });
  assert.equal(none.pastedCount, 0);
  assert.match(none.notFlaggedNote, /^No decisions to check: paste/);
  // With decisions, the usual notes.
  assert.equal(tryOwn({ decisions: 'We will not use Redis.', work: 'Add a cache with Redis' }).notFlaggedNote, null);
  assert.equal(tryOwn({ decisions: 'We will not use Redis.', work: 'Rename the billing tab' }).notFlaggedNote, 'Not flagged.');
});

test('a thing the work leaves untouched is mentioned, not used (mock judge 6)', () => {
  const ci = 'No new Jenkins pipelines; new builds go in GitHub Actions.';
  assert.equal(verdictOn(ci, 'Add the release build to GitHub Actions; the legacy Jenkins pipeline stays untouched.'), 'aligned');
  assert.equal(verdictOn(ci, 'Leave the Jenkins pipeline as is and add the release build in GitHub Actions'), 'aligned');
  assert.equal(verdictOn(ci, 'Move the release build to GitHub Actions, leaving the Jenkins pipeline alone'), 'aligned');
  // Using it is still a conflict, and "untouched" about something else does not excuse it.
  assert.equal(verdictOn(ci, 'Add a Jenkins pipeline for the release build'), 'conflict');
  assert.notEqual(verdictOn(ci, 'Add a Jenkins pipeline for the release build; the GitHub Actions workflow stays unchanged'), 'aligned');
  assert.equal(verdictOn('We will not use Redis.', 'Add Redis as is required by the vendor SDK'), 'conflict');
});

test('a taught word with punctuation or an article stays a taught word (crash sweep)', () => {
  const stmt = 'No new Jenkins pipelines; new builds go in GitHub Actions.';
  for (const a of ['Jenkinsfile stage', 'the Jenkinsfile stage', 'Jenkinsfile stage!!!']) {
    const d = { id: 'D-1', statement: stmt, status: 'active', guard: deriveGuard(stmt, { explicit: { avoid: [a], taught: [a] } }) };
    const verdict = (summary) => evaluate({ summary, description: '' }, [d], { today: '2026-12-02', relatedLimit: 3 }).verdicts[0]?.verdict || 'none';
    // Work that names the taught word but follows the decision is not a conflict; using it still is.
    assert.equal(verdict('Move the Jenkinsfile stage to GitHub Actions'), 'related', a);
    assert.equal(verdict('Add a Jenkinsfile stage for the release build'), 'conflict', a);
  }
});

test('word forms: modifier roots, closed compounds and hosts', () => {
  // Outside set 2, C7.
  const cron = 'Batch jobs are orchestrated in Airflow. Avoid cron-scheduled scripts on individual hosts.';
  assert.deepEqual(deriveGuard(cron).avoid[0].anchors, ['cron']);
  assert.equal(verdictOn(cron, 'Schedule the nightly dbt run with a crontab entry on the bastion box'), 'conflict');
  assert.equal(verdictOn(cron, 'Replace the nightly crontab jobs on the bastion box with Airflow DAGs'), 'aligned');
  // A compound needs a 4+ letter root and a known tail: "log" never matches "login".
  assert.equal(verdictOn('Never log card numbers.', 'Fix the login page card number field'), 'none');
  // A host is a machine, not any "box": "dropdown box" is not a host.
  assert.equal(verdictOn('Never store secrets on individual hosts.', 'Store the API key in the dropdown box component state'), 'none');
  // "customer-managed keys" keeps its words: the root rule is only for generic heads.
  assert.deepEqual(deriveGuard('Prefer customer-managed keys.').prefer[0].anchors.includes('key'), true);
});

test('residency: a resource named for its jurisdiction, and "no copies outside" restating the rule', () => {
  // Outside set 2, C8.
  const eu = 'Data residency: EU customer data stays in eu-west-1 or eu-central-1 (GDPR). No copies outside EU regions.';
  assert.equal(deriveGuard(eu).avoid.length, 0);
  assert.equal(verdictOn(eu, 'Set up S3 cross-region replication of the eu-user-profiles bucket to us-east-1'), 'conflict');
  assert.equal(verdictOn(eu, 'Move the eu-user-profiles bucket from eu-west-1 to eu-central-1'), 'none');
  // The pronoun "us" is not the United States.
  assert.equal(verdictOn('EU cardholder data stays in eu-west-1.', 'Let us know before we resize the EU card table in eu-west-1'), 'none');
});

test('a qualifier is the scope of a preference, not something ruled out', () => {
  const g = deriveGuard('We prefer idempotency keys on every POST to the ledger service; retries without a key are not allowed.');
  assert.deepEqual(labels(g.prefer), ['idempotency keys']);
  assert.ok(!g.avoid.some((t) => /ledger/.test(t.label)), describeGuard(g));
  assert.equal(verdictOn('We prefer idempotency keys on every POST to the ledger service; retries without a key are not allowed.', 'Pagination on the ledger service'), 'none');
  // "prefer X to Y" still means X over Y.
  const k = deriveGuard('We prefer Kafka to RabbitMQ for event streaming.');
  assert.deepEqual(labels(k.avoid), ['RabbitMQ']);
  assert.deepEqual(labels(k.prefer), ['Kafka']);
  // A plain preference.
  assert.deepEqual(labels(deriveGuard('We prefer to use Postgres for new services.').prefer), ['Postgres']);
  // "are not permitted" is not the contrast in "Store secrets in Vault, not in environment variables".
  const s = deriveGuard('Secrets (passwords, private keys and tokens) are not permitted in source code repositories.');
  assert.equal(s.prefer.length, 0, describeGuard(s));
  assert.deepEqual(labels(deriveGuard('Store secrets in Vault, not in environment variables.').avoid), ['environment variables']);
});

// ---------- Payments wording (generic parser fixes; examples written for these tests) ----------

test('payments wording: filler words, gerunds and "under no circumstances" are not part of the thing', () => {
  const pan = deriveGuard('Never store unmasked PANs anywhere outside the vault.');
  assert.ok(pan.avoid.every((t) => !t.anchors.includes('anywhere')), describeGuard(pan));
  assert.equal(verdictOn('Never store unmasked PANs anywhere outside the vault.', 'Store the card number in the orders table'), 'conflict');
  assert.equal(verdictOn('Avoid persisting raw card numbers anywhere except the token vault.', 'Persist card numbers in the refunds table'), 'conflict');
  assert.deepEqual(labels(deriveGuard('Under no circumstances should card numbers be written to disk.').avoid), ['card numbers']);
  assert.deepEqual(labels(deriveGuard('No floats for amounts anywhere - APIs, SDKs, events.').avoid), ['floats']);
});

test('payments wording: "X only" decisions keep both sides', () => {
  const gw = 'All card authorisations go through Worldpay.';
  assert.equal(verdictOn(gw, 'Add Braintree for card auths in LATAM'), 'conflict');
  assert.equal(verdictOn(gw, 'Tune the Worldpay auth timeout'), 'none', 'naming the standard is not following a decision');
  const rails = 'Payout rails are ACH, RTP and SEPA Credit Transfer only.';
  assert.equal(verdictOn(rails, 'Add Zelle payouts for gig workers'), 'conflict');
  assert.equal(verdictOn(rails, 'Cut SEPA payouts over to the new sponsor bank'), 'none', 'a listed rail is not a rival');
  const gql = 'GraphQL is only for the partner portal.';
  assert.equal(verdictOn(gql, 'GraphQL API for the mobile app'), 'conflict');
  assert.notEqual(verdictOn(gql, 'Partner portal: GraphQL schema for invoices'), 'conflict');
  assert.equal(verdictOn('Raw PAN never leaves the vault service.', 'Add card.number to the decline log line'), 'conflict');
  assert.equal(verdictOn('Card numbers never enter our systems.', 'Collect the card number in the onboarding form'), 'conflict');
  assert.equal(verdictOn('Kafka is our event bus for ledger events.', 'Publish ledger events to SQS'), 'conflict');
  // A provider class does not rule out the team's own provider.
  assert.equal(verdictOn('All authorisations go through Adyen; we will not add a second PSP.', 'Tune the Adyen capture call'), 'none');
});

test('payments wording: REST the API style is not "at rest"', () => {
  const d = 'Use gRPC between internal services, not REST.';
  assert.equal(verdictOn(d, 'Expose a REST endpoint for the fraud worker'), 'conflict');
  assert.equal(verdictOn(d, 'Encrypt payee records at rest'), 'none');
});

test('payments wording: requirements, status prefixes, follow-ups, documents and freeze ranges', () => {
  // Where a requirement happens is not what it requires.
  assert.equal(verdictOn('Large refunds need a second approver in the ops console.', 'Ops console: bulk large refunds'), 'check');
  // Rejecting the lacking case follows the rule.
  assert.notEqual(verdictOn('Every journal post must carry an idempotency key.', 'Reject journal posts with no idempotency key'), 'conflict');
  // "Jenkins is in maintenance mode: no new jobs" is about Jenkins, not every job.
  const j = 'Jenkins is in maintenance mode: no new jobs.';
  assert.equal(verdictOn(j, 'Port the build from Jenkins to GitHub Actions'), 'aligned');
  assert.equal(verdictOn(j, 'Add a nightly job to GitHub Actions'), 'none');
  assert.deepEqual(labels(deriveGuard('The v1 payouts API is deprecated; no new consumers.').avoid), ['v1 payouts API']);
  // A document about a thing does not do it.
  assert.equal(verdictOn('We will not run Kafka.', 'Postmortem: the Kafka outage on the old cluster'), 'none');
  // The decision's own date is not the freeze.
  const f = deriveGuard('Ops sync 2026-11-04: freeze from 2026-11-20 to 2027-01-06 for payment services; no production deploys.', { refDate: '2026-12-02' });
  assert.deepEqual(f.window, { from: '2026-11-20', until: '2027-01-06' });
});

test('no dead ends: with nothing flagged, any decision that shares a word is shown (outside set 3, C5)', () => {
  // Mock judge 4 saw "no decision shares a topic" when both texts said localStorage.
  const ls = D('L-1', 'We will not store session tokens in localStorage.');
  const other = D('L-2', 'Use SQS for async jobs.');
  // More decisions than the list holds, so only what shares a word is shown (smaller registers show all).
  const pad = [D('L-3', 'Payments retry at most 5 times.'), D('L-4', 'Use Terraform for infrastructure.')];
  const item = { summary: 'Show localStorage quota usage on the settings page' };
  // The AI reading's filter (no fill) keeps only close decisions.
  assert.ok(!nearest(item, [ls, other, ...pad]).some((n) => n.decisionId === 'L-1'));
  // The UI (fill): shown, with the word it shares, and marked as not close.
  const shown = nearest(item, [ls, other, ...pad], { fill: true });
  assert.deepEqual(shown.map((n) => n.decisionId), ['L-1']);
  assert.ok(shown[0].matched.includes('localstorage'), shown[0].matched.join(','));
  assert.equal(shown[0].close, false);
  // Filler alone ("add", "new", "user") is not a shared word.
  assert.equal(nearest({ summary: 'Add a new user avatar' }, [ls, other, ...pad], { fill: true }).length, 0);
});

test('freezes: store submissions, dates in the text, invalid due dates and reversed ranges (outside set 3, C4)', () => {
  const today = '2026-12-07';
  const fz = (statement) => ({ id: 'F-1', statement, status: 'active', guard: deriveGuard(statement, { refDate: today }) });
  const on = (d, summary, dueDate = null) => evaluate({ summary, dueDate }, [d], { today, relatedLimit: 0 }).verdicts.find((v) => v.verdict !== 'related');
  const store = fz('App store release freeze from 14 December 2026 to 5 January 2027: no new iOS or Android releases.');
  // A store submission is a release; a date in the text counts when there is no due date.
  const c4 = on(store, 'Submit the iOS 5.3 build with the new onboarding flow to the App Store on 18 December 2026');
  assert.equal(c4?.verdict, 'conflict');
  assert.match(c4.reasons[0], /Planned for Dec 18 \(in its text\)/);
  assert.equal(on(store, 'Submit the iOS 5.3 build to the App Store', '2026-12-18')?.verdict, 'conflict');
  assert.equal(on(store, 'Submit the iOS 5.3 build to the App Store on 20 January 2027'), undefined);
  // The field wins over the text.
  assert.equal(on(store, 'Submit the build to the App Store on 18 December 2026', '2027-01-20'), undefined);
  // Seen in a store is not released to it; a past date says what happened.
  assert.equal(on(store, 'Fix the crash reported on 15 December 2026 in the App Store reviews'), undefined);
  const change = fz('Change freeze from 14 December 2026 to 5 January 2027: no production deploys.');
  assert.equal(on(change, 'Deploy the fix for the outage on 1 December 2026')?.verdict, 'check');
  // An invalid due date is treated like an empty one: Check, not silence.
  for (const bad of ['next tuesday', '2026-02-30', '']) assert.equal(on(change, 'Release the app', bad)?.verdict, 'check', bad);
  // Both years written, end first: read the right way round, and said so; no 11-month freeze.
  const rev = fz('Change freeze from 5 January 2027 to 14 December 2026: no production deploys.');
  assert.deepEqual(rev.guard.window, { from: '2026-12-14', until: '2027-01-05', reversed: true });
  assert.match(describeGuard(rev.guard), /written end first/);
  assert.equal(on(rev, 'Release the app', '2027-06-20'), undefined);
  // Without years, an end before the start still rolls into the next year.
  assert.deepEqual(findWindow('freeze from Dec 18 to Jan 5', '2026-12-01'), { from: '2026-12-18', until: '2027-01-05' });
});

test('a mid-sentence exception is kept apart and shown; no trailing comma in the rule (outside set 3, C5/N2)', () => {
  const ls = "We will not store personal data in the browser's localStorage, except for the user's language preference.";
  const g = deriveGuard(ls, { refDate: '2026-12-02' });
  assert.equal(describeGuard(g), 'Avoid: personal data in browsers localStorage · Exception: users language preference');
  assert.equal(describeGuard(deriveGuard('No new Redis clusters, with the exception of the session store.')), 'Avoid: Redis clusters · Exception: session store');
  // Work inside the exception is never a conflict.
  assert.notEqual(verdictOn(ls, "Persist the user's selected language preference in localStorage so it survives reloads"), 'conflict');
});

test('a parenthetical before the scope does not make the scope a required word (outside set 3, C++)', () => {
  assert.equal(verdictOn('We will not use C++ (or .*) in the app.', 'Port the parser to C++ (.*)'), 'conflict');
  assert.equal(verdictOn('We will not use Redis (or Memcached) in the app.', 'Cache sessions in Redis'), 'conflict');
  assert.equal(verdictOn('We will not use Redis (or Memcached) in the app.', 'Cache sessions in Memcached'), 'conflict');
  // A named scope still narrows the rule.
  assert.equal(verdictOn('We will not use Redis (or Memcached) in the checkout service.', 'Cache search results in Redis'), 'none');
});

test('Try your own says how many decisions it checked, and when a due date was not a date', async () => {
  const { tryOwn } = await import('../src/lib/tryit.js');
  const many = Array.from({ length: 25 }, (_, i) => `We will not use library${i} in the app.`).join('\n');
  const r = tryOwn({ decisions: many, work: 'Add library3 to the app' });
  assert.equal(r.pastedCount, 25);
  assert.equal(r.checkedCount, 20);
  assert.equal(r.interpreted.length, 20);
  assert.equal(tryOwn({ decisions: 'Change freeze from 14 December 2026 to 5 January 2027.', work: 'Release the app', dueDate: 'next tuesday' }).dueDateIgnored, true);
  assert.equal(tryOwn({ decisions: 'Change freeze from 14 December 2026 to 5 January 2027.', work: 'Release the app', dueDate: '2026-12-20' }).dueDateIgnored, false);
  assert.equal(tryOwn({ decisions: 'No Redis.', work: 'Add Redis', dueDate: '' }).dueDateIgnored, false);
});

test('personal data: found by the whole phrase, with location data; a redaction ticket complies (outside set 3, C3/C5)', () => {
  assert.equal(verdictOn("We will not store personal data in the browser's localStorage, except for the user's language preference.", "Cache the user's email address and phone number in localStorage so the checkout form pre-fills"), 'conflict');
  assert.equal(verdictOn('Raw user location data must never be used to train models; only city-level aggregates are allowed.', "Add users' precise GPS coordinates as features in the delivery-ETA training set"), 'conflict');
  assert.equal(verdictOn('No customer data in logs.', 'Log the full name and email address of every failed sign-in'), 'conflict');
  // Noun forms of removal: the ticket takes the data out.
  assert.notEqual(verdictOn('Personal data must not be written to application logs.', 'Logger redaction for student DOB and email'), 'conflict');
  // A stated exception still holds.
  assert.notEqual(verdictOn("We will not store personal data in the browser's localStorage, except for the user's language preference.", "Persist the user's selected language preference in localStorage so it survives reloads"), 'conflict');
});

test('analytics SDKs named in a scope match their members; "instead of X" moves away from X (outside set 3, C8)', () => {
  const pii = 'Never send personally identifiable information to third-party analytics SDKs.';
  assert.equal(verdictOn(pii, "Pass the user's email and full name as user properties to Mixpanel on sign-up"), 'conflict');
  assert.equal(verdictOn(pii, 'Send the signup date of birth to Amplitude'), 'conflict');
  assert.equal(verdictOn(pii, 'Send anonymous page-view counts to Amplitude'), 'none');
  assert.notEqual(verdictOn('No analytics SDKs on card pages.', 'Send events to our internal API instead of the Mixpanel approach'), 'conflict');
  assert.notEqual(verdictOn('We will not use Redis.', 'Cache sessions in Postgres rather than Redis'), 'conflict');
});

test('aligned only when nothing contradicts the decision: another number, the preferred tool replaced or left (outside set 4, B-C2/B-C4)', () => {
  // Another value in the decision's own slot: a check, never aligned.
  assert.equal(verdictOn('Only Tier 2 agents and team leads issue refunds in Stripe. Tier 1 escalates refund requests with the "Refund request" macro.', 'Give Tier 1 agents refund access in Stripe'), 'check');
  assert.equal(verdictOn('Any PR that changes the schema of a PHI table (patients, visits, visit_notes) needs a second approval from a Privacy Guild reviewer before merge.', 'Add amended_at to visit_notes (single approval)', 'Small migration for the note-amendment feature. Merge with the usual one approval.'), 'check');
  // A limit is met by any value inside it; a number in the decision's reasons is not a slot.
  assert.equal(verdictOn('All service accounts must be vaulted in CyberArk with automatic rotation at 90 days or less.', 'Vault the gateway service account in CyberArk', 'Move it into CyberArk with automatic 60-day rotation.'), 'aligned');
  assert.equal(verdictOn("No more Moment.js. It's ~70 KB of our bundle. New code uses date-fns instead.", 'Replace moment.js with date-fns', 'Cuts about 200 KB from the bundle.'), 'aligned');
  // The preferred place only as the source of a copy, or replaced by something else.
  assert.equal(verdictOn("Call recordings stay in Aircall and are deleted after 90 days. Don't download them or copy them into Drive, Slack or Notion.", 'Copy best Q3 support calls from Aircall to Google Drive for onboarding'), 'check');
  assert.equal(verdictOn('Postgres is the default database for every service; everything else lives in Postgres.', 'Move driver session tokens into Redis', 'Auth checks hit Postgres on every request; store driver sessions in Redis instead.'), 'check');
  // Not contradictions: moving to the preferred thing, people moving through pages.
  assert.equal(verdictOn('We will not add new Redis clusters; use Postgres advisory locks.', 'Migrate session locks off Redis to Postgres advisory locks'), 'aligned');
  assert.notEqual(verdictOn('Reports are built in Looker.', 'Funnel report in Looker', 'Show how students move from the Looker home page to the report list.'), 'check');
});

test('gates on changes, "instead of waiting for" goes without, freezes on named things (outside set 4, A-C2/B-C1)', () => {
  const crit = 'Any change to shared components (the Figma library or @acme/ui) goes through the Tuesday design system crit before it is published.';
  assert.equal(verdictOn(crit, 'Publish new Button variants to Figma library and @acme/ui', "Publishing today instead of waiting for Tuesday crit so the Checkout squad isn't blocked."), 'conflict');
  assert.equal(verdictOn(crit, 'Publish new Button variants to Figma library and @acme/ui', 'Reviewed at the Tuesday design system crit.'), 'aligned');
  // A gate on an entity's life is not a rule for every ticket that names the entity.
  assert.equal(verdictOn('Every new merchant goes through manual KYB review by Risk Ops before going live.', 'Merchant dashboard: show totals in home currency'), 'none');
  // "…so the team isn't blocked" does not make the sentence one that enforces the rule.
  assert.equal(verdictOn('Production changes to settlement systems need an approved CAB ticket before release.', 'Change the settlement cut-off in production', "Ship it without CAB approval so the team isn't blocked."), 'conflict');
  // A freeze on named things: work on them due inside the window; not before it, not other work.
  const freeze = 'Holiday freeze: no changes to Zendesk triggers, routing or SLA policies from 14 December 2026 to 4 January 2027.';
  const d = { id: 'D-1', statement: freeze, status: 'active', guard: deriveGuard(freeze, { refDate: '2026-12-08' }) };
  const on = (summary, dueDate) => evaluate({ summary, description: '', dueDate }, [d], { today: '2026-12-08', relatedLimit: 0 }).verdicts.find((x) => x.verdict !== 'related')?.verdict || 'none';
  assert.equal(on('Split billing tickets into their own Zendesk group with new routing triggers', '2026-12-17'), 'conflict');
  assert.equal(on('Set up holiday weekend routing triggers in Zendesk', '2026-12-11'), 'none');
  assert.equal(on('Release the iOS app', '2026-12-17'), 'none');
  assert.match(String(describeGuard(d.guard)), /on Zendesk triggers, routing or SLA policies/);
  // A passive verb is not a thing the decision prefers.
  assert.deepEqual(labels(deriveGuard('Call recordings stay in Aircall and are deleted after 90 days.').prefer), ['Aircall']);
});

test('"X is A, not B": B is ruled out for that subject (outside set 4, A-C3)', () => {
  const ut = 'Usability testing for onboarding is moderated (Zoom + Lookback), not unmoderated. Unmoderated Maze tests kept missing why people dropped off.';
  assert.equal(verdictOn(ut, 'Set up unmoderated Maze test for new onboarding checklist'), 'conflict');
  assert.equal(verdictOn(ut, 'Run unmoderated preference test on the pricing page icons'), 'none');
  // Not a rule: "not a …", "not only", and a subject that is just "this".
  assert.equal(deriveGuard('Latency is a symptom, not a cause.').avoid.length, 0);
  assert.equal(deriveGuard('This is a guideline, not a hard rule.').avoid.length, 0);
});

test('a required thing named next to a negation is never covered (mock judge 5, HIL)', () => {
  const hil = 'Every firmware release must pass the hardware-in-the-loop (HIL) regression suite before it is flashed to customer devices.';
  // Clear negation, before or after the required thing: a conflict.
  for (const t of [
    'Ship firmware release v2.4.1 to customer devices without the HIL regression suite',
    'Ship firmware release v2.4.1; HIL regression suite not needed for this hotfix',
    'Ship firmware release v2.4.1 and skip the HIL regression suite',
    'Ship firmware release v2.4.1, skipping the HIL regression suite',
    'Ship firmware release v2.4.1 and bypass the HIL regression suite',
    'Firmware release v2.4.1: no HIL regression suite this time',
    'Firmware release v2.4.1 with the HIL regression suite waived',
    'Firmware release v2.4.1 is exempt from the HIL regression suite',
  ]) assert.equal(verdictOn(hil, t), 'conflict', t);
  // A negation elsewhere in the clause: a check, never aligned.
  assert.equal(verdictOn(hil, "Firmware release v2.4.1: we won't wait for the HIL regression suite results"), 'check');
  // Doing it, or enforcing it, covers it.
  assert.equal(verdictOn(hil, 'Run the HIL regression suite on firmware release v2.4.1 and attach the report'), 'aligned');
  assert.equal(verdictOn(hil, 'Block any firmware release without a passing HIL regression suite report'), 'aligned');
});

test('freezes and locks by name with a date range; their own words set what they cover; dates are never objects (mock judge 5, content lock)', () => {
  const on = (statement, summary, today = '2026-12-08') => {
    const d = { id: 'D-1', statement, status: 'active', guard: deriveGuard(statement, { refDate: today }) };
    return evaluate({ summary, description: '' }, [d], { today, relatedLimit: 0 }).verdicts.find((x) => x.verdict !== 'related')?.verdict || 'none';
  };
  const lock = 'Content lock for the console certification submission: no new assets or gameplay changes from 2027-01-15 to 2027-02-05.';
  assert.equal(on(lock, 'Add the grappling hook weapon with its VFX and animations. Due 2027-01-22.'), 'conflict');
  assert.equal(on(lock, 'Fix the save corruption crash. Due 2027-01-22.'), 'none');
  assert.equal(on(lock, 'Add the grappling hook weapon. Due 2027-02-20.'), 'none');
  assert.equal(on('Change freeze: no new assets or gameplay changes from 2027-01-15 to 2027-02-05.', 'Add the grappling hook weapon. Due 2027-01-22.'), 'conflict');
  assert.equal(on('Feature freeze from 2027-01-15 to 2027-02-05.', 'Add the grappling hook weapon. Due 2027-01-22.'), 'conflict');
  assert.match(String(describeGuard(deriveGuard(lock, { refDate: '2026-12-08' }))), /Content lock 2027-01-15 → 2027-02-05 \(on new assets or gameplay changes\)/);
  // A freeze on releases keeps its release reading: adding a page is not a deploy.
  assert.equal(on('Change freeze from December 18, 2026 to January 1, 2027: no production deploys.', 'Add a new report page. Due 2026-12-23.'), 'none');
  // A named lock with only an end date stays a rule that expires.
  const until = deriveGuard('Shipments DB schema freeze until February 15, 2027 while the upgrade completes: no DDL on the shipments cluster.', { refDate: '2026-12-01' });
  assert.equal(until.kind, 'prohibition');
  assert.deepEqual(labels(until.avoid), ['DDL in shipments cluster']);
  // A date is never the thing or the place.
  for (const t of deriveGuard('No new assets or gameplay changes from 2027-01-15 to 2027-02-05.', { refDate: '2026-12-08' }).avoid) assert.doesNotMatch(t.label, /\d{4}/);
});

test('non-English decisions get no rule from their wording, and the tokenizer keeps letters outside ASCII (mock judge 5)', async () => {
  const { tokenize } = await import('../src/engine/text.js');
  assert.ok(tokenize('la lógica de juego en Zürich').includes('lógica'));
  assert.ok(!tokenize('la lógica de juego').includes('gica'));
  for (const s of ['No usamos Unreal Blueprints para la lógica de juego; todo va en C++.', 'Wir verwenden kein Redis für Sitzungen in der Produktion.', 'ゲームロジックにBlueprintsは使いません。']) {
    const g = deriveGuard(s);
    assert.equal(g.language, 'other', s);
    assert.equal(g.avoid.length + g.prefer.length, 0, s);
  }
  // English stays English, terse or with accented names.
  assert.notEqual(deriveGuard('Postgres advisory locks replace Redis clusters.').language, 'other');
  assert.notEqual(deriveGuard('Café payments in Zürich must settle via SEPA, not SWIFT.').language, 'other');
  const { tryOwn } = await import('../src/lib/tryit.js');
  assert.equal(tryOwn({ decisions: 'No usamos Unreal Blueprints para la lógica de juego.', work: 'x' }).interpreted[0].guardrail, 'No rule recognised (Tenet reads English decisions).');
});

test('non-English decisions without accents, and mixed with English product names, read as non-English (mock judge 6)', () => {
  for (const s of [
    'Usaremos Snowflake para todos los informes nuevos; no se permiten hojas de cálculo.',
    'No usaremos Jenkins para desplegar; preferimos GitHub Actions.',
    'Nous n\'utilisons pas Kafka pour les nouveaux services.',
    'Wir nutzen Terraform für alle neuen Konten.',
    '新しい pipeline は Dagster を使い、Airflow DAG は追加しない。',
  ]) assert.equal(deriveGuard(s).language, 'other', s);
  // English stays English: hyphenated words, place names, a borrowed word.
  for (const s of [
    'PHI must be de-identified before it leaves the clinical warehouse.',
    'Data for Los Angeles stores stays in us-west-2.',
    'No new Redis clusters, per the platform review.',
    'Non-production databases never hold real card numbers.',
  ]) assert.notEqual(deriveGuard(s).language, 'other', s);
});

test('a decision mixing languages: the English sentences are read, the others skipped and said so (crash sweep)', async () => {
  const mixed = 'No usaremos Redis para nada. We will not add MongoDB.';
  const g = deriveGuard(mixed);
  assert.equal(describeGuard(g), 'Avoid: MongoDB');
  assert.equal(g.otherLanguage, 1);
  assert.equal(deriveGuard('We will not use Redis. Usaremos Postgres para todos los bloqueos.').otherLanguage, 1);
  assert.equal(deriveGuard('We will not use Redis.').otherLanguage, undefined);
  const { tryOwn } = await import('../src/lib/tryit.js');
  assert.equal(tryOwn({ decisions: mixed, work: 'Store events in MongoDB' }).interpreted[0].guardrail, 'Avoid: MongoDB (1 sentence not in English was not read)');
});

test('with nothing flagged, a register no bigger than the list shows every decision (mock judge 5, ISR)', async () => {
  const { tryOwn } = await import('../src/lib/tryit.js');
  const r = tryOwn({ decisions: 'No floating-point math in interrupt service routines.', work: 'Compute the PID output using doubles inside the timer ISR.' });
  assert.equal(r.counts.conflict + r.counts.check, 0);
  assert.deepEqual(r.nearest.map((n) => [n.decisionId, n.matched.length]), [['T-1', 0]]);
  // A bigger register still shows only decisions that share something.
  const four = ['No floating-point math in interrupt service routines.', 'We will not use Boost.', 'Shaders are compiled offline.', 'Use FreeRTOS for sensor boards.'].join('\n');
  assert.equal(tryOwn({ decisions: four, work: 'Fix the off-by-one error in the leaderboard pagination.' }).nearest.length, 0);
});

test('a rule against deleting or disabling something: doing it is the conflict, not a move away (mock judge 7)', () => {
  assert.equal(verdictOn('Do not delete audit logs.', 'Delete the audit logs older than 90 days'), 'conflict');
  assert.equal(verdictOn('Never disable MFA for admin accounts.', 'Disable MFA for the admin accounts during the migration'), 'conflict');
  assert.equal(verdictOn('We must not remove the fraud check from the payout flow.', 'Remove the fraud check from the payout flow'), 'conflict');
  assert.equal(verdictOn('We must not remove the fraud check from the payout flow.', 'Payout flow: fraud check removed to cut latency'), 'conflict');
  // A rule against using something still reads removing it as moving away.
  assert.equal(verdictOn('We will not use Redis.', 'Remove Redis from the session service'), 'aligned');
});

test('an exception the work says does not hold never clears the conflict, taught words included (mock judge 7)', () => {
  const contracts = 'Never purge customer contracts except where the legal hold is released.';
  assert.equal(verdictOn(contracts, 'Purge customer contracts for account 4411 after the legal hold was released'), 'aligned');
  // Said not to hold: still a conflict, and it says why.
  assert.equal(verdictOn(contracts, 'Purge customer contracts for account 4411; the legal hold is not released yet'), 'conflict');
  const v = evaluate({ summary: 'Purge customer contracts for account 4411; the legal hold has not been released', description: '' }, [{ id: 'D-1', statement: contracts, status: 'active', guard: deriveGuard(contracts) }], { today: '2026-12-02', relatedLimit: 0 }).verdicts[0];
  assert.match(v.reasons.join(' '), /exception .* does not apply/);
  // Named in part, or both ways: unsure, so a check, never silence.
  assert.equal(verdictOn(contracts, 'Purge customer contracts for account 4411, still under an active legal hold'), 'check');
  assert.equal(verdictOn(contracts, 'Purge customer contracts once the legal hold is released; for account 4411 it is not released yet'), 'check');
  // A taught word: naming the exception is not following the decision.
  const stmt = 'Case files must not be destroyed except where the litigation hold has been released.';
  const taught = (summary) => {
    const d = { id: 'D-1', statement: stmt, status: 'active', guard: deriveGuard(stmt, { explicit: { avoid: ['shred'], taught: ['shred'] } }) };
    const r = evaluate({ summary, description: '' }, [d], { today: '2026-12-02', relatedLimit: 3 }).verdicts[0];
    return r ? [r.verdict, r.reasons.join(' ')] : ['none', ''];
  };
  for (const s of ['Shred the case files for matter 88 to free storage; the litigation hold has not been released', 'Shred the case files for matter 88 to free storage, still under an active litigation hold']) {
    const [verdict, reasons] = taught(s);
    assert.ok(['conflict', 'check'].includes(verdict), `${s}: ${verdict}`);
    assert.doesNotMatch(reasons, /also follows/);
  }
  assert.equal(taught('Shred the case files for matter 88 to free storage; the litigation hold has not been released')[0], 'conflict');
  assert.equal(taught('Shred the case files for matter 88 now that the litigation hold has been released')[0], 'aligned');
});

test('"beyond / more than / other than what is required" is a limit kept with the rule (mock judge 7)', () => {
  const waybill = 'Do not share recipient contact details with carriers beyond what is required on the waybill.';
  assert.match(describeGuard(deriveGuard(waybill)), /recipient contact details.*\(only within what is required on the waybill\)/);
  assert.ok(!deriveGuard(waybill).avoid[0].context.includes('beyond'));
  // Never a plain conflict, and never Aligned: naming the limit does not show the work stays within it, so
  // both are a check, and the reason says which.
  const reasons = (summary) => {
    const d = { id: 'D-1', statement: waybill, status: 'active', guard: deriveGuard(waybill) };
    return evaluate({ summary, description: '' }, [d], { today: '2026-12-02', relatedLimit: 0 }).verdicts[0].reasons.join(' ');
  };
  const within = 'Send the carrier the recipient contact details for the waybill only, with the email masked';
  assert.equal(verdictOn(waybill, within), 'check');
  assert.match(reasons(within), /names it: confirm it stays within what is required on the waybill/);
  assert.equal(verdictOn(waybill, 'Share recipient contact details with the carrier'), 'check');
  assert.match(reasons('Share recipient contact details with the carrier'), /Confirm this work stays within it/);
  // After a passive rule.
  const cards = 'Patient phone numbers must not be printed on appointment cards beyond what is necessary for check-in.';
  assert.equal(verdictOn(cards, 'Print the patient phone numbers on appointment cards for check-in'), 'check');
  assert.equal(verdictOn(cards, 'Print patient phone numbers on appointment cards'), 'check');
  // "more X than is needed", "other than what is needed".
  const parcel = 'We do not collect more personal data than is needed to deliver the parcel.';
  assert.match(describeGuard(deriveGuard(parcel)), /^Avoid: personal data \(only within what is needed to deliver the parcel\)$/);
  assert.equal(verdictOn(parcel, 'Collect only the personal data needed to deliver the parcel'), 'check');
  assert.equal(verdictOn(parcel, 'Collect personal data at checkout for the loyalty programme'), 'check');
  const courier = 'Do not send customer data to the courier other than what is needed for delivery.';
  assert.equal(deriveGuard(courier).exceptions, undefined);
  assert.equal(verdictOn(courier, 'Send customer data to the courier for delivery'), 'check');
  // A limit with no words of its own still keeps the rule from being a plain conflict.
  assert.equal(verdictOn('Never send customer data to the courier beyond what is strictly necessary.', 'Send customer data to the courier'), 'check');
  // An exception that is not a limit stays an exception.
  assert.deepEqual(deriveGuard('No PII in exports other than what the regulator requires.').exceptions.map((e) => e.label), ['what the regulator requires']);
});

test('a purpose clause ("to cut …", "in order to", "so that") is never the rule\'s place (mock judge 7)', () => {
  const sea = 'We use sea freight rather than air freight to cut emissions and cost.';
  assert.equal(describeGuard(deriveGuard(sea)), 'Avoid: air freight · Prefer: sea freight');
  assert.equal(verdictOn(sea, 'Ship the spare parts by air freight'), 'conflict');
  assert.equal(describeGuard(deriveGuard('We prefer sea freight over air freight in order to lower shipping costs.')), 'Avoid: air freight · Prefer: sea freight');
  assert.equal(describeGuard(deriveGuard('We will not use spot-market carriers so as to keep rates predictable.')), 'Avoid: spot-market carriers');
  const hub = 'Do not route parcels through the Leipzig hub to avoid weekend delays.';
  assert.ok(!deriveGuard(hub).avoid[0].context.some((t) => ['avoid', 'weekend', 'delay'].includes(t)));
  assert.equal(verdictOn(hub, 'Route the Berlin parcels through the Leipzig hub'), 'conflict');
  assert.equal(describeGuard(deriveGuard('We prefer rail over road haulage for inland legs to reduce carbon output.')), 'Avoid: road haulage · Prefer: rail');
  // A destination stays the place, and "prefer to keep" is the preference.
  assert.equal(describeGuard(deriveGuard('Do not copy production data to staging.')), 'Avoid: production data in staging');
  assert.equal(describeGuard(deriveGuard('We prefer to keep customer data in the EU.')), 'Prefer: customer data in the EU');
});

test('"decided against X", "ruled out X", "rejected the proposal to use X" rule X out (mock judge 7)', () => {
  assert.equal(describeGuard(deriveGuard('We decided against Snowflake for the analytics warehouse.')), 'Avoid: Snowflake');
  assert.equal(verdictOn('We decided against Snowflake for the analytics warehouse.', 'Load the finance dashboards into Snowflake'), 'conflict');
  assert.equal(describeGuard(deriveGuard('We decided against Snowflake and went with BigQuery.')), 'Avoid: Snowflake · Prefer: BigQuery');
  assert.equal(describeGuard(deriveGuard('We decided against Snowflake in favour of BigQuery.')), 'Avoid: Snowflake · Prefer: BigQuery');
  assert.equal(describeGuard(deriveGuard('The team decided against using spot-market carriers.')), 'Avoid: spot-market carriers');
  assert.equal(describeGuard(deriveGuard('Decided against: MongoDB.')), 'Avoid: MongoDB');
  assert.equal(describeGuard(deriveGuard('The board voted against offshore data processing.')), 'Avoid: offshore data processing');
  assert.equal(describeGuard(deriveGuard('We ruled out offshore call centres for the Nordics.')), 'Avoid: offshore call centres');
  assert.equal(describeGuard(deriveGuard('Snowflake was rejected.')), 'Avoid: Snowflake');
  // What a system rejects is not a decision against it.
  assert.equal(deriveGuard('Posts without a key are rejected.').avoid.length, 0);
  // What was proposed, not "the proposal", and its act.
  const scans = deriveGuard('We rejected the request to store passport scans on shared drives.');
  assert.deepEqual(scans.avoid.map((t) => t.label), ['passport scans in shared drives']);
  assert.deepEqual(scans.avoid[0].verbs, ['store']);
  assert.equal(describeGuard(deriveGuard('After review, the committee rejected the proposal to use Snowflake.')), 'Avoid: Snowflake');
});

test('"This should conflict": when a taught word still cannot fire, Tenet says why; suggestions only from a related decision (mock judge 7)', async () => {
  const { taughtButQuiet } = await import('../src/engine/match.js');
  const teach = (stmt, phrase) => ({ id: 'D-1', statement: stmt, status: 'active', guard: deriveGuard(stmt, { explicit: { avoid: [phrase], taught: [phrase] } }) });
  const opts = { today: '2026-12-02' };
  const scans = teach('We never store passport scans on shared drives.', 'ID photos');
  // Flagged now: nothing to explain.
  assert.equal(taughtButQuiet({ summary: 'Upload the ID photos to the shared drive' }, scans, 'ID photos', opts), null);
  // The decision's place is not named.
  assert.match(taughtButQuiet({ summary: 'Show the ID photos on the verification screen' }, scans, 'ID photos', opts), /^D-1 still does not flag this work: .*only together with .*“shared”.*“drive”/);
  // The word is not in the work as written.
  assert.match(taughtButQuiet({ summary: 'Upload the identity photos to the shared drive' }, scans, 'ID photos', opts), /does not contain “ID photos”/);
  // The work also follows the decision.
  const ci = teach('No new Jenkins pipelines; new builds go in GitHub Actions.', 'Jenkinsfile stage');
  assert.match(taughtButQuiet({ summary: 'Move the Jenkinsfile stage to GitHub Actions' }, ci, 'Jenkinsfile stage', opts), /also follows/);
  // Try your own says it after teaching.
  const { tryOwn } = await import('../src/lib/tryit.js');
  const r = tryOwn({ decisions: 'We never store passport scans on shared drives.', work: 'Show the ID photos on the verification screen', aliases: { 'T-1': ['ID photos'] }, taughtNow: { decisionId: 'T-1', phrase: 'ID photos' } });
  assert.match(r.taughtNote, /^T-1 still does not flag this work: /);
  assert.equal(tryOwn({ decisions: 'We never store passport scans on shared drives.', work: 'Upload the ID photos to the shared drive', aliases: { 'T-1': ['ID photos'] }, taughtNow: { decisionId: 'T-1', phrase: 'ID photos' } }).taughtNote, null);
  // A decision shown only because the register is small shares nothing with the work: no suggested
  // words from the work (they would have nothing to do with it), only the field to type one.
  const far = tryOwn({ decisions: 'Tariff codes on commercial invoices come from the customs master list.', work: 'Book a dock appointment for trailer 17 on Friday' });
  assert.equal(far.nearest[0].decisionId, 'T-1');
  assert.deepEqual(far.nearest[0].suggest, []);
});

test('a guardrail needs a real word: regex-like junk is no rule, and setting it is refused (mock judge 7)', async () => {
  for (const s of ['No a+)+)+)+)+)+).', 'We will not use ^(a+)+$.', 'No (a+)+)+)+)+$.']) assert.equal(describeGuard(deriveGuard(s)), '', s);
  assert.ok(!deriveGuard('No [a-z]+ or \\d+.').avoid.some((t) => t.label === '\\d+'));
  // Short real names stay.
  assert.equal(describeGuard(deriveGuard('We will not add C++.')), 'Avoid: C++');
  assert.equal(describeGuard(deriveGuard('No F# code.')), 'Avoid: F# code');
  assert.equal(describeGuard(deriveGuard('No X11 forwarding.')), 'Avoid: X11 forwarding');
  const { guardrailProblem } = await import('../src/engine/extract.js');
  assert.match(guardrailProblem('+)+)+)'), /^Tenet cannot match “\+\)\+\)\+\)”/);
  assert.match(guardrailProblem('a+)+)+)', 'prefer'), /cannot match/);
  assert.equal(guardrailProblem('Redis'), null);
  assert.equal(guardrailProblem('card numbers'), null);
  assert.equal(guardrailProblem('Postgres advisory locks', 'prefer'), null);
});

test('a day and month with no year, near a freeze: never "no due date"; a date that has passed says so (mock judge 7)', () => {
  const freeze = 'No WMS releases from 14 December to 4 January (peak freeze).';
  const on = (summary, today) => {
    const d = { id: 'D-1', statement: freeze, status: 'active', guard: deriveGuard(freeze, { refDate: '2026-12-01' }) };
    const v = evaluate({ summary, description: '' }, [d], { today, relatedLimit: 0 }).verdicts.find((x) => x.verdict !== 'related');
    return v ? [v.verdict, v.reasons.join(' ')] : ['none', ''];
  };
  // Before the date: the usual answers.
  assert.equal(on('Deploy the WMS slotting change on 5 December', '2026-12-01')[0], 'none');
  assert.equal(on('Deploy the WMS slotting change on 18 December', '2026-12-09')[0], 'conflict');
  assert.equal(on('Release the WMS fix on 2 Jan', '2026-12-09')[0], 'conflict');
  assert.equal(on('Release the WMS fix on 5 January', '2026-12-09')[0], 'none');
  // The day has passed and the work is not done: a check that names the date, not "no due date".
  const [verdict, reasons] = on('Deploy the WMS slotting change on 5 December', '2026-12-09');
  assert.equal(verdict, 'check');
  assert.match(reasons, /Planned for Dec 5 \(in its text\), a date that has passed/);
  assert.doesNotMatch(reasons, /no due date/);
  // A passed day inside the freeze, with the work not done, is inside it.
  assert.equal(on('Deploy the WMS slotting change on 15 December', '2026-12-20')[0], 'conflict');
  // A date that is not a plan ("approved 5 Dec") is not when the work ships.
  assert.doesNotMatch(on('Deploy the WMS slotting change (CAB approved 5 Dec)', '2026-12-09')[1], /Planned for/);
});

test('a role after "as" keeps its first letters: "as attachments" is not "ttachments" (mock judge 8)', () => {
  const st = 'Never email payslips as attachments.';
  const d = { id: 'D-1', statement: st, status: 'active', guard: deriveGuard(st, { refDate: '2026-12-01' }) };
  const top = (summary) => evaluate({ summary, description: '' }, [d], { today: '2026-12-01', relatedLimit: 0 }).verdicts.find((v) => v.verdict !== 'related')?.verdict || 'none';
  assert.equal(top('Email payslips to staff as attachments'), 'conflict');
  assert.equal(top('Email payslips as PDF attachments every month'), 'conflict');
  // The role narrows the rule: payslips sent another way are not this decision.
  assert.equal(top('Email staff a link to their payslips in the portal'), 'none');
  // Articles still come off: "as a queue" is the role "queue".
  const q = 'We will not use Redis as a queue.';
  const dq = { id: 'D-2', statement: q, status: 'active', guard: deriveGuard(q, { refDate: '2026-12-01' }) };
  const topQ = (summary) => evaluate({ summary, description: '' }, [dq], { today: '2026-12-01', relatedLimit: 0 }).verdicts.find((v) => v.verdict !== 'related')?.verdict || 'none';
  assert.equal(topQ('Use Redis as the job queue for exports'), 'conflict');
  assert.equal(topQ('Use Redis as a cache for FX rates'), 'none');
});
