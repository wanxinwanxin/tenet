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

// The 15 decision/ticket pairs a mock judge tried, reworded the way people write tickets.

test('reworded tickets: the mock judge probe', () => {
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
