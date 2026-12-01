// The sample team that Precedent seeds on a fresh site, so judges and new users see value in
// two minutes. "Kestrel Payments" is fictional. Dates are relative to the day of seeding so the
// change freeze is always upcoming.

import { adf } from '../engine/adf.js';
import { addDays } from '../engine/dates.js';

export const SAMPLE_PROJECT = { key: 'KPAY', name: 'Kestrel Payments (Precedent sample)' };
export const SAMPLE_SPACE = { key: 'KPAYDEC', name: 'Kestrel Payments decisions (Precedent sample)' };

function fmt(iso) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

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
      labels: ['precedent', 'decision-log'],
      body: adf.doc([
        adf.p('Kestrel Payments records decisions where we make them: ADR pages, and the ◇ decision element in meeting notes. ',
          'Precedent indexes every decision in this space and checks Jira work items and AI coding agents against them.'),
        adf.h(2, 'Recorded by Precedent'),
        adf.p('Decisions recorded from Jira, Rovo or a coding agent are appended below.'),
      ]),
    },
    {
      key: 'adr1',
      title: 'ADR-001: No new Redis clusters',
      labels: ['adr', 'decision', 'architecture'],
      body: adf.doc([
        adf.h(2, 'Status'),
        adf.p('Accepted'),
        adf.h(2, 'Context'),
        adf.p('We run three Redis clusters that nobody owns. Two incidents this year (cache stampede on checkout, an expired TLS cert on the session cluster) came from them. ',
          'Postgres already gives us advisory locks, and most of our "caches" are hot keys that fit in process memory.'),
        adf.h(2, 'Decision'),
        adf.p('We will not add new Redis clusters; use Postgres advisory locks or an in-process cache.'),
        adf.h(2, 'Consequences'),
        adf.bullets(['Session locks move to Postgres advisory locks (KPAY-7).', 'Hot-path caches use an in-process LRU with a 60 s TTL.']),
        adf.h(2, 'Guardrail'),
        adf.p('Avoid: Redis, Memcached'),
        adf.p('Prefer: Postgres advisory locks, in-process cache'),
        adf.p(`Review by: ${reviewDay}`),
      ]),
    },
    {
      key: 'adr2',
      title: 'ADR-002: REST for all APIs',
      labels: ['adr', 'decision', 'api'],
      body: adf.doc([
        adf.h(2, 'Status'),
        adf.p('Superseded by ADR-004'),
        adf.h(2, 'Context'),
        adf.p('Partners integrate with generated SDKs from our OpenAPI spec.'),
        adf.h(2, 'Decision'),
        adf.p('Use REST with OpenAPI for all APIs instead of GraphQL.'),
      ]),
    },
    {
      key: 'adr3',
      title: 'ADR-003: OAuth 2.1 for public endpoints',
      labels: ['adr', 'decision', 'security'],
      body: adf.doc([
        adf.h(2, 'Status'),
        adf.p('Accepted'),
        adf.h(2, 'Context'),
        adf.p('Our PCI assessor flagged long-lived API keys on two partner endpoints.'),
        adf.h(2, 'Decision'),
        adf.p('All new public endpoints must use OAuth 2.1 with PKCE.'),
      ]),
    },
    {
      key: 'adr4',
      title: 'ADR-004: GraphQL only for the mobile BFF',
      labels: ['adr', 'decision', 'api'],
      body: adf.doc([
        adf.h(2, 'Status'),
        adf.p('Accepted'),
        adf.h(2, 'Context'),
        adf.p('The mobile app makes 14 REST calls to render order history. A backend-for-frontend (BFF) with GraphQL cuts that to one.'),
        adf.h(2, 'Decision'),
        adf.p('GraphQL is allowed for the internal mobile BFF only; public APIs stay REST with OpenAPI.'),
        adf.h(2, 'Guardrail'),
        adf.p('Supersedes: ADR-002'),
      ]),
    },
    {
      key: 'sync',
      title: `Payments platform sync ${syncDay}`,
      labels: ['meeting-notes'],
      body: adf.doc([
        adf.h(2, 'Attendees'),
        adf.p('Payments platform team, Security, Frontend guild'),
        adf.h(2, 'Card data in logs'),
        adf.p('The gateway timeout investigation copied raw card payloads into our log pipeline. Security asked for a hard rule.'),
        adf.decisions(['Never log cardholder data (card numbers, CVV, or full card payloads).'], 'kpay-cards'),
        adf.h(2, 'Frontend dates'),
        adf.p('Moment.js adds 70 KB to every bundle and is in maintenance mode.'),
        adf.decisions(['Moment.js is deprecated in all frontends; use date-fns.'], 'kpay-dates'),
        adf.h(2, 'Feature flags'),
        adf.decisions(['Feature flags live in Flagpole, the platform flag service; do not build homegrown flag systems.'], 'kpay-flags'),
        adf.h(2, 'Service sprawl'),
        adf.decisions(['No new microservices without a platform review.'], 'kpay-services'),
      ]),
    },
    {
      key: 'freeze',
      title: 'Holiday change freeze',
      labels: ['decision', 'release'],
      body: adf.doc([
        adf.p('Peak shopping traffic is 4× normal. On-call is thin over the holidays.'),
        adf.decisions([`Change freeze from ${fmt(freezeFrom)} to ${fmt(freezeUntil)}: no production deploys.`], 'kpay-freeze'),
        adf.p('Emergency fixes need sign-off from the incident commander.'),
      ]),
    },
  ];
}

/** Jira work items. Each one exercises a different verdict. */
export function sampleIssues(today) {
  const inFreeze = addDays(today, 15);
  const d = (...lines) => adf.doc(lines.map((l) => adf.p(l)));
  return [
    { summary: 'Cache FX rates in Redis to cut checkout latency', labels: ['performance'], description: d('Checkout calls the FX service on every page view. Put the rates in a new Redis cluster with a 5-minute TTL.', 'Acceptance: p95 checkout latency under 300 ms.') },
    { summary: 'Log full card payload on gateway timeouts', labels: ['observability'], description: d('When the gateway times out we cannot tell what we sent. Log the full request body at INFO so on-call can replay it.') },
    { summary: 'Roll out the new checkout to 100% of users', labels: ['release'], dueDate: inFreeze, description: d('Release the new checkout to all users behind the checkout_v2 flag. Marketing wants it live for the holiday campaign.') },
    { summary: 'Expose refund status through a new public endpoint', labels: ['api'], description: d('Partners ask support for refund status by email. Add GET /v1/refunds/{id} to the public API.') },
    { summary: 'Add a GraphQL API for partner reporting', labels: ['api', 'partners'], description: d('Partners want flexible queries over settlements. Offer a GraphQL endpoint next to the REST API.') },
    { summary: 'Format invoice dates with moment.js in the billing UI', labels: ['frontend'], description: d('Invoices show ISO dates. Use moment.js to format them in the customer locale.') },
    { summary: 'Migrate session locks off Redis to Postgres advisory locks', labels: ['tech-debt'], description: d('Follow-up from ADR-001. Replace the Redis SETNX lock with pg_advisory_xact_lock.') },
    { summary: 'Spin up a refunds microservice', labels: ['architecture'], description: d('Refund logic is tangled with payments. Split it into its own microservice with its own database.') },
    { summary: 'Redact card numbers from gateway logs', labels: ['security'], description: d('Mask PAN and drop CVV fields in the log formatter before shipping logs.') },
    { summary: 'Build our own feature flag service for checkout experiments', labels: ['experimentation'], description: d('We need percentage rollouts per country. Build a small flag service backed by Postgres.') },
    { summary: 'Add order history to the internal mobile BFF', labels: ['mobile'], description: d('Expose order history as a GraphQL query in the internal mobile BFF so the app makes one call.') },
    {
      summary: 'Retry policy for failed card authorisations',
      labels: ['reliability'],
      description: d('Soft declines from the acquirer are retried immediately and amplify outages.'),
      comment: 'Decision: Payment retries use exponential backoff with jitter, at most 5 attempts.',
    },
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
