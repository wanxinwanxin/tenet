// The sample team that Tenet seeds on a fresh site, so judges and new users see value in two
// minutes. "Kestrel Payments" is a fictional, regulated payments company: its engineering
// decisions mix compliance rulings (PCI DSS scope, SOX change control, EU data residency) with
// architecture decisions. Dates are relative to the day of seeding so the change freeze is
// always upcoming.

import { adf } from '../engine/adf.js';
import { addDays } from '../engine/dates.js';

export const SAMPLE_PROJECT = { key: 'KPAY', name: 'Kestrel Payments (Tenet sample)' };
export const SAMPLE_SPACE = { key: 'KPAYDEC', name: 'Kestrel Payments decisions (Tenet sample)' };

function fmt(iso) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

const adr = ({ status, context, decision, consequences, guardrail }) =>
  adf.doc([
    adf.h(2, 'Status'),
    adf.p(status),
    adf.h(2, 'Context'),
    ...[].concat(context).map((c) => adf.p(c)),
    adf.h(2, 'Decision'),
    adf.p(decision),
    consequences ? adf.h(2, 'Consequences') : null,
    consequences ? adf.bullets(consequences) : null,
    guardrail ? adf.h(2, 'Guardrail') : null,
    ...(guardrail || []).map((g) => adf.p(g)),
  ]);

/** Decision sources: ADR pages and meeting notes with native decision items. */
export function samplePages(today) {
  const freezeFrom = addDays(today, 10);
  const freezeUntil = addDays(today, 24);
  const syncDay = addDays(today, -41);
  const reviewDay = addDays(today, 150);
  return [
    {
      key: 'log',
      title: 'Decision log',
      labels: ['tenet', 'decision-log'],
      body: adf.doc([
        adf.p(
          'Kestrel Payments processes card payments for 4,000 merchants. We are in PCI DSS scope and our settlement systems are SOX in-scope. ',
          'We record decisions where we make them: ADR pages, and the ◇ decision element in meeting notes. ',
          'Tenet checks every Jira work item, and every coding agent working on one, against them.'
        ),
        adf.h(2, 'Recorded by Tenet'),
        adf.p('Decisions recorded from Jira, Rovo or a coding agent are appended below.'),
      ]),
    },
    {
      key: 'adr1',
      title: 'ADR-001: No new Redis clusters',
      labels: ['adr', 'decision', 'architecture'],
      body: adr({
        status: 'Accepted',
        context: [
          'Every datastore inside the cardholder data environment (CDE) adds to our PCI DSS scope: quarterly scans, access reviews, encryption evidence.',
          'Our three Redis clusters caused two incidents this year. Postgres already gives us advisory locks, and most "caches" are hot keys that fit in process memory.',
        ],
        decision: 'We will not add new Redis clusters; use Postgres advisory locks or an in-process cache.',
        consequences: ['Session locks move to Postgres advisory locks.', 'Hot-path caches use an in-process LRU with a 60 s TTL.'],
        guardrail: ['Avoid: Redis, Memcached', 'Prefer: Postgres advisory locks, in-process cache', `Review by: ${reviewDay}`, 'Owner: Marco Ruiz, Platform'],
      }),
    },
    {
      key: 'adr2',
      title: 'ADR-002: REST for all APIs',
      labels: ['adr', 'decision', 'api'],
      body: adr({
        status: 'Superseded by ADR-004',
        context: 'Merchants integrate with SDKs generated from our OpenAPI spec.',
        decision: 'Use REST with OpenAPI for all APIs instead of GraphQL.',
      }),
    },
    {
      key: 'adr3',
      title: 'ADR-003: OAuth 2.1 for public endpoints',
      labels: ['adr', 'decision', 'security', 'pci'],
      body: adr({
        status: 'Accepted',
        context: 'Our QSA flagged long-lived API keys on two merchant endpoints (PCI DSS requirement 8: identify and authenticate access).',
        decision: 'All new public endpoints must use OAuth 2.1 with PKCE.',
        guardrail: ['Owner: Priya Shah, Security & Compliance'],
      }),
    },
    {
      key: 'adr4',
      title: 'ADR-004: GraphQL only for the mobile BFF',
      labels: ['adr', 'decision', 'api'],
      body: adr({
        status: 'Accepted',
        context: 'The mobile app makes 14 REST calls to render order history. A backend-for-frontend (BFF) with GraphQL cuts that to one.',
        decision: 'GraphQL is allowed for the internal mobile BFF only; public APIs stay REST with OpenAPI.',
        guardrail: ['Supersedes: ADR-002'],
      }),
    },
    {
      key: 'adr5',
      title: 'ADR-005: EU cardholder data stays in eu-west-1',
      labels: ['adr', 'decision', 'compliance', 'gdpr'],
      body: adr({
        status: 'Accepted',
        context: 'GDPR and our acquiring bank contract require EU cardholder data to stay in the EU. Our analytics stack runs in us-east-1.',
        decision: 'EU cardholder data stays in eu-west-1; do not replicate it to other regions.',
        consequences: ['Analytics on EU payments uses the aggregated, tokenised export in eu-west-1.'],
        guardrail: ['Avoid: EU data in us-east-1, cross-region replication', 'Prefer: tokenised export', 'Owner: Priya Shah, Security & Compliance'],
      }),
    },
    {
      key: 'adr6',
      title: 'ADR-006: CAB approval for settlement changes (SOX)',
      labels: ['adr', 'decision', 'compliance', 'sox'],
      body: adr({
        status: 'Accepted',
        context: 'Settlement and ledger systems are SOX in-scope. Last year the auditor logged a deficiency for two production changes without change advisory board (CAB) approval.',
        decision: 'Production changes to settlement and ledger systems need an approved CAB ticket before release.',
        guardrail: ['Requires when: production settlement change', 'Requires: CAB approval', 'Owner: Dana Okafor, Finance Systems'],
      }),
    },
    {
      key: 'adr7',
      title: 'ADR-007: Postgres is the only datastore in the cardholder data environment',
      labels: ['adr', 'decision', 'architecture', 'pci'],
      body: adr({
        status: 'Accepted',
        context: [
          'Every database engine inside the cardholder data environment (CDE) needs its own PCI DSS evidence: hardening standards, quarterly scans, key management and access reviews.',
          'Our QSA scoped one engine (Aurora Postgres) last year. A second engine would double that work and reopen the assessment.',
        ],
        decision: 'We standardise on Postgres for every datastore and cache in the CDE.',
        consequences: ['Caches in the CDE are in-process or Postgres tables (UNLOGGED for hot paths).', 'Anything else needs a new ADR and a PCI scoping review first.'],
        guardrail: ['Prefer: Postgres', 'Owner: Priya Shah, Security & Compliance'],
      }),
    },
    {
      key: 'sync',
      title: `Payments platform sync ${syncDay}`,
      labels: ['meeting-notes'],
      body: adf.doc([
        adf.h(2, 'Attendees'),
        adf.p('Payments platform team, Security and compliance, Frontend guild'),
        adf.h(2, 'Card data in logs'),
        adf.p('The gateway timeout investigation copied raw card payloads into our log pipeline. Compliance asked for a hard rule (PCI DSS 4.0 requirement 3).'),
        adf.decisions(['Never log cardholder data (PAN, CVV, or full card payloads). Applies to: all teams.'], 'kpay-cards'),
        adf.h(2, 'Card storage'),
        adf.p('Raw card numbers in application databases put every database in PCI scope.'),
        adf.decisions(['Services must never store raw card numbers (PAN) or CVV codes; use the tokenisation vault for card numbers. Applies to: all teams.'], 'kpay-tokens'),
        adf.h(2, 'Feature flags'),
        adf.decisions(['Feature flags live in Flagpole, the platform flag service; do not build homegrown flag systems.'], 'kpay-flags'),
        adf.h(2, 'Service sprawl'),
        adf.p('Each new service in the CDE expands PCI DSS scope.'),
        adf.decisions(['No new microservices without a platform review.'], 'kpay-services'),
      ]),
    },
    {
      key: 'freeze',
      title: 'Holiday change freeze',
      labels: ['decision', 'release'],
      body: adf.doc([
        adf.p('Peak card volume is 4× normal. On-call is thin over the holidays.'),
        adf.decisions([`Change freeze from ${fmt(freezeFrom)} to ${fmt(freezeUntil)}: no production deploys.`], 'kpay-freeze'),
        adf.p('Emergency fixes need sign-off from the incident commander and a retroactive CAB ticket.'),
      ]),
    },
  ];
}

/** Jira work items. Each one exercises a different verdict. The first is the agent-ready one. */
export function sampleIssues(today) {
  const inFreeze = addDays(today, 15);
  const d = (...lines) => adf.doc(lines.map((l) => adf.p(l)));
  return [
    { summary: 'Log full card payload on gateway timeouts', labels: ['observability', 'agent-ready'], description: d('When the gateway times out we cannot tell what we sent. Log the full request body, including the card payload, at INFO so on-call can replay it.') },
    { summary: 'Cache FX rates in Redis to cut checkout latency', labels: ['performance'], description: d('Checkout calls the FX service on every page view. Put the rates in a new Redis cluster with a 5-minute TTL.', 'Acceptance: p95 checkout latency under 300 ms.') },
    { summary: 'Replicate the EU payments database to us-east-1 for analytics', labels: ['data'], description: d('The analytics team wants EU transactions in the warehouse. Set up a read replica of the EU payments database in us-east-1.') },
    { summary: 'Store the full card number in the refunds table for chargebacks', labels: ['refunds'], description: d('Chargeback disputes need the card. Add a card_number column to refunds.') },
    { summary: 'Roll out the new checkout to 100% of users', labels: ['release'], dueDate: inFreeze, description: d('Release the new checkout to all merchants behind the checkout_v2 flag. Sales wants it live for the holiday campaign.') },
    { summary: 'Hotfix: change the settlement cut-off time in production', labels: ['settlement'], description: d('Move the daily settlement cut-off from 17:00 to 18:00 UTC for the new acquirer.') },
    { summary: 'Expose refund status through a new public endpoint', labels: ['api'], description: d('Merchants ask support for refund status by email. Add GET /v1/refunds/{id} to the public API.') },
    { summary: 'Add a GraphQL API for partner reporting', labels: ['api', 'partners'], description: d('Partners want flexible queries over settlements. Offer a GraphQL endpoint next to the REST API.') },
    { summary: 'Spin up a refunds microservice', labels: ['architecture'], description: d('Refund logic is tangled with payments. Split it into its own microservice with its own database.') },
    { summary: 'Migrate session locks off Redis to Postgres advisory locks', labels: ['tech-debt'], description: d('Follow-up from ADR-001. Replace the Redis SETNX lock with pg_advisory_xact_lock.') },
    { summary: 'Redact card numbers from gateway logs', labels: ['security'], description: d('Mask PAN and drop CVV fields in the log formatter before logs leave the host.') },
    { summary: 'Add order history to the internal mobile BFF', labels: ['mobile'], description: d('Expose order history as a GraphQL query in the internal mobile BFF so the app makes one call.') },
    {
      summary: 'Retry policy for failed card authorisations',
      labels: ['reliability'],
      description: d('Soft declines from the acquirer are retried immediately and amplify outages.'),
      comment: 'Decision: Payment retries use exponential backoff with jitter, at most 5 attempts.',
    },
    { summary: 'Add a MongoDB cache for card-token lookups in payments-api', labels: ['performance', 'agent-ready'], description: d('Token lookups hit the vault on every authorisation. Put a MongoDB cache in front of them, inside the CDE, so p95 drops under 50 ms.') },
  ];
}

/** The sample pages as in-memory Confluence-like pages (used when the site has no Confluence). */
export function sampleLocalPages(today) {
  return samplePages(today).map((p) => ({
    id: `sample-${p.key}`,
    title: p.title,
    createdAt: `${today}T09:00:00.000Z`,
    body: { atlas_doc_format: { value: JSON.stringify(p.body) } },
  }));
}
