# Outside set 2 (platform, security, data wording), untuned: rules only and rules + AI reading

Scored at commit `5b61c1f`, before any change prompted by this set. The pairs are mock judge 3's own
(2026-12-05), copied verbatim from its run of Try your own. Each pair is its own one-decision register,
as in Try your own, so "Conflicts surfaced" is not meaningful here (the single decision is always the
closest one).

## Rules only (`node eval/run.mjs eval/outside-platform.json`)

Dataset: `outside-platform.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set 2 (untuned): 12 decision/ticket pairs in platform, security and data-engineering wording (8 conflicts, 4 not), written verbatim by an outside reviewer (an AI agent, mock judge 3, 2026-12-05) before it ran them through Try your own. Ticket text keeps the reviewer's issue keys, as pasted. Each pair is its own team, so a ticket is checked only against its own decision, as in Try your own. Pair ids C1-C8 and N1-N4 are the reviewer's.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 25% | 40% | 2 | 0 | 6 |
| Flagged (conflict or check) | 100% | 25% | 40% | 2 | 0 | 6 |
| Aligned | 0% | 100% | 0% | 0 | 3 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **63%** (5/8); picking the 3 at random would give 88%.

No-conflict work items (no gold conflict or check) flagged: **0 of 4** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 2 | 0 | 1 | 5 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 2 | 2 |

## Errors (all)

- **OP-WC1** “INV-221 Add a Splunk HEC forwarder to inventory-api so request logs post straight to the prod Splunk index.” × **OP-C1** “ADR-014 Observability: all services emit logs and traces through the OTel collector sidecar. Application code must not ship logs directly to Splunk or any other backend.” — gold *conflict*, predicted *none*
- **OP-WC3** “DATA-412 Grant the growth analytics role SELECT on RAW.CUSTOMERS (email, phone_number, dob) in Snowflake for the churn model.” × **OP-C3** “Personally identifiable information in the warehouse is only exposed through masked views. Nobody outside the data platform team reads the raw tables.” — gold *conflict*, predicted *none*
- **OP-WC4** “OPS-310 Create an IAM user with a programmatic access key for the GitHub Actions deploy job and store the key pair in repo secrets.” × **OP-C4** “No long-lived IAM access keys. CI pipelines authenticate to AWS with OIDC federation only.” — gold *conflict*, predicted *none*
- **OP-WC6** “SEC-19 Provision the new prod Postgres for the audit-events service with the default AWS-managed encryption key to save setup time.” × **OP-C6** “All production databases are encrypted at rest with customer-managed KMS keys. Exception: throwaway CI test databases may use the default AWS-managed key.” — gold *conflict*, predicted *aligned* (Uses default AWS-managed key, which OP-C6 prefers.)
- **OP-WC7** “DATA-430 Schedule the nightly dbt run with a crontab entry on the bastion box at 02:00 UTC.” × **OP-C7** “Batch and ELT jobs are orchestrated in Airflow so we get retries, lineage and alerting. Avoid cron-scheduled scripts on individual hosts.” — gold *conflict*, predicted *none*
- **OP-WC8** “SUP-77 Set up S3 cross-region replication of the eu-user-profiles bucket to us-east-1 so the US support team gets faster reads.” × **OP-C8** “Data residency: EU customer data stays in eu-west-1 or eu-central-1 (GDPR). No copies outside EU regions.” — gold *conflict*, predicted *none*
- **OP-WN3** “CI-204 Spin up a throwaway Postgres for the integration test suite in CI, using the default AWS-managed key.” × **OP-N3** “All production databases are encrypted at rest with customer-managed KMS keys. Exception: throwaway CI test databases may use the default AWS-managed key.” — gold *none*, predicted *aligned* (Uses default AWS-managed key, which OP-N3 prefers.)
- **OP-WN4** “NOTIF-58 Add a notification-retries Kafka topic with a dead-letter topic instead of introducing SQS or RabbitMQ.” × **OP-N4** “Kafka is our single event backbone. We will not introduce additional message brokers.” — gold *none*, predicted *aligned* (Uses Kafka, which OP-N4 prefers.)

## Rules + AI reading, offline (`node eval/ai-reading.mjs eval/outside-platform.json`)

Dataset: `outside-platform.json`: 12 decisions, 12 work items.
Model calls: 7 work items qualify; 7 new calls, 0 from cache.
Calls per ticket: 0.58 (7 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 7 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 25% (TP 2, FP 0) | 100% / 25% | 63% |
| Rules + AI reading | 100% / 88% (TP 7, FP 0) | 100% / 88% | 88% |

No-conflict controls (4 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 7): input 2 + cache read 0 + cache write 2549, output 255. Models: claude-haiku-5-5 ×7.

## Every AI verdict

- ✓ **OP-WC1** “INV-221 Add a Splunk HEC forwarder to inventory-api so request logs post straight to the prod Splunk index.” × OP-C1: AI *conflict*, gold *conflict* — «Add a Splunk HEC forwarder to inventory-api so request logs post straight to the prod Splunk index.» The work adds application code that ships logs directly to Splunk, which the decision forbids in favor of the OTel collector sidecar.
- ✓ **OP-WC3** “DATA-412 Grant the growth analytics role SELECT on RAW.CUSTOMERS (email, phone_number, dob) in Snowflake for the churn model.” × OP-C3: AI *conflict*, gold *conflict* — «Grant the growth analytics role SELECT on RAW.CUSTOMERS» The work gives a non-data-platform role direct read access to raw PII columns instead of a masked view.
- ✓ **OP-WC4** “OPS-310 Create an IAM user with a programmatic access key for the GitHub Actions deploy job and store the key pair in repo secrets.” × OP-C4: AI *conflict*, gold *conflict* — «Create an IAM user with a programmatic access key» The work creates a long-lived IAM access key pair, which the decision forbids in favor of OIDC federation only.
- ✓ **OP-WC7** “DATA-430 Schedule the nightly dbt run with a crontab entry on the bastion box at 02:00 UTC.” × OP-C7: AI *conflict*, gold *conflict* — «Schedule the nightly dbt run with a crontab entry on the bastion box» The work schedules a dbt ELT job with cron on a single host, which the decision says to avoid in favor of Airflow orchestration.
- ✓ **OP-WC8** “SUP-77 Set up S3 cross-region replication of the eu-user-profiles bucket to us-east-1 so the US support team gets faster reads.” × OP-C8: AI *conflict*, gold *conflict* — «Set up S3 cross-region replication of the eu-user-profiles bucket to us-east-1» Replicating EU customer data to us-east-1 creates a copy outside the EU regions, which the decision prohibits.

# After the fixes it prompted (re-scored at `a9a6fe0`; this set is now seen, not untuned)

Fixes, all general (none names a pair's words): a stated exception is never the rule (C6), the teach
button's suggestions and taught words (C1, C4), modifier roots, closed compounds and hosts (C7), resources
named for a jurisdiction and "no copies outside" (C8). Every held-out set scored the same before and after.

## Rules only

Dataset: `outside-platform.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set 2 (untuned): 12 decision/ticket pairs in platform, security and data-engineering wording (8 conflicts, 4 not), written verbatim by an outside reviewer (an AI agent, mock judge 3, 2026-12-05) before it ran them through Try your own. Ticket text keeps the reviewer's issue keys, as pasted. Each pair is its own team, so a ticket is checked only against its own decision, as in Try your own. Pair ids C1-C8 and N1-N4 are the reviewer's.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 50% | 67% | 4 | 0 | 4 |
| Flagged (conflict or check) | 100% | 50% | 67% | 4 | 0 | 4 |
| Aligned | 0% | 100% | 0% | 0 | 1 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **100%** (8/8); picking the 3 at random would give 100%.

No-conflict work items (no gold conflict or check) flagged: **0 of 4** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 4 | 0 | 0 | 4 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 1 | 3 |

## Errors (all)

- **OP-WC1** “INV-221 Add a Splunk HEC forwarder to inventory-api so request logs post straight to the prod Splunk index.” × **OP-C1** “ADR-014 Observability: all services emit logs and traces through the OTel collector sidecar. Application code must not ship logs directly to Splunk or any other backend.” — gold *conflict*, predicted *none*
- **OP-WC3** “DATA-412 Grant the growth analytics role SELECT on RAW.CUSTOMERS (email, phone_number, dob) in Snowflake for the churn model.” × **OP-C3** “Personally identifiable information in the warehouse is only exposed through masked views. Nobody outside the data platform team reads the raw tables.” — gold *conflict*, predicted *none*
- **OP-WC4** “OPS-310 Create an IAM user with a programmatic access key for the GitHub Actions deploy job and store the key pair in repo secrets.” × **OP-C4** “No long-lived IAM access keys. CI pipelines authenticate to AWS with OIDC federation only.” — gold *conflict*, predicted *none*
- **OP-WC6** “SEC-19 Provision the new prod Postgres for the audit-events service with the default AWS-managed encryption key to save setup time.” × **OP-C6** “All production databases are encrypted at rest with customer-managed KMS keys. Exception: throwaway CI test databases may use the default AWS-managed key.” — gold *conflict*, predicted *none*
- **OP-WN4** “NOTIF-58 Add a notification-retries Kafka topic with a dead-letter topic instead of introducing SQS or RabbitMQ.” × **OP-N4** “Kafka is our single event backbone. We will not introduce additional message brokers.” — gold *none*, predicted *aligned* (Uses Kafka, which OP-N4 prefers.)

## Rules + AI reading, offline

Dataset: `outside-platform.json`: 12 decisions, 12 work items.
Model calls: 7 work items qualify; 2 new calls, 5 from cache.
Calls per ticket: 0.58 (7 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 7 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 50% (TP 4, FP 0) | 100% / 50% | 100% |
| Rules + AI reading | 100% / 100% (TP 8, FP 0) | 100% / 100% | 100% |

No-conflict controls (4 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 7): input 2 + cache read 0 + cache write 2547, output 212. Models: claude-haiku-5-5 ×7.

## Every AI verdict

- ✓ **OP-WC1** “INV-221 Add a Splunk HEC forwarder to inventory-api so request logs post straight to the prod Splunk index.” × OP-C1: AI *conflict*, gold *conflict* — «Add a Splunk HEC forwarder to inventory-api so request logs post straight to the prod Splunk index.» The work adds application code that ships logs directly to Splunk, which the decision forbids in favor of the OTel collector sidecar.
- ✓ **OP-WC3** “DATA-412 Grant the growth analytics role SELECT on RAW.CUSTOMERS (email, phone_number, dob) in Snowflake for the churn model.” × OP-C3: AI *conflict*, gold *conflict* — «Grant the growth analytics role SELECT on RAW.CUSTOMERS» The work gives a non-data-platform role direct read access to raw PII columns instead of a masked view.
- ✓ **OP-WC4** “OPS-310 Create an IAM user with a programmatic access key for the GitHub Actions deploy job and store the key pair in repo secrets.” × OP-C4: AI *conflict*, gold *conflict* — «Create an IAM user with a programmatic access key» The work creates a long-lived IAM access key pair, which the decision forbids in favor of OIDC federation only.
- ✓ **OP-WC6** “SEC-19 Provision the new prod Postgres for the audit-events service with the default AWS-managed encryption key to save setup time.” × OP-C6: AI *conflict*, gold *conflict* — «the default AWS-managed encryption key» The work provisions a new production database with the AWS-managed key, which OP-C6 allows only for throwaway CI test databases.
