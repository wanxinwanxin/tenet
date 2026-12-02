# Outside set, untuned: rules only and rules + AI reading

Scored at commit `31337cf`, before any change prompted by this set. Never used to tune rules.
Each pair is its own one-decision register, as in Try your own, so "Conflicts surfaced" is not meaningful here
(the single decision is always the closest one).

## Rules only (`node eval/run.mjs eval/outside.json`)

Dataset: `outside.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set (untuned): 12 decision/ticket pairs in payments-team wording, written by an outside reviewer (an AI agent) before it saw Tenet's sample data, README, tests or eval. Each pair is its own team, so a ticket is checked only against its own decision, as in Try your own. Never used to tune rules.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 11% | 20% | 1 | 0 | 8 |
| Flagged (conflict or check) | 100% | 22% | 36% | 2 | 0 | 7 |
| Aligned | 0% | 100% | 0% | 0 | 1 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **67%** (6/9); picking the 3 at random would give 100%.

No-conflict work items (no gold conflict or check) flagged: **0 of 3** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 1 | 1 | 0 | 7 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 1 | 2 |

## Errors (all)

- **OUT-W1** “Integrate Stripe as a fallback acquirer for EU card auths when Adyen returns 5xx errors.” × **OUT-1** “All card payment authorizations go through Adyen. We are not adding a second PSP until the routing review in Q3.” — gold *conflict*, predicted *none*
- **OUT-W2** “Add automatic retry (3x, exponential backoff) to refund calls to ledger-svc. Skip the Idempotency-Key header for now since the client lib does not support it.” × **OUT-2** “We prefer idempotency keys on every POST to the ledger service; retries without a key are not allowed.” — gold *conflict*, predicted *check* (OUT-2 allows retries only with key. Not mentioned yet.)
- **OUT-W3** “Log the full card number in the checkout debug logs so we can troubleshoot declines in prod.” × **OUT-3** “Avoid storing raw PANs anywhere outside the vault. Tokenize at the edge.” — gold *conflict*, predicted *none*
- **OUT-W4** “Spin up a DynamoDB table to cache merchant balances for the payouts dashboard.” × **OUT-4** “Postgres is the system of record for balances. No new datastores without an ADR.” — gold *conflict*, predicted *none*
- **OUT-W5** “Expose a new REST endpoint on fraud-scoring so the settlement worker can call it.” × **OUT-5** “Internal service-to-service calls use gRPC. REST is only for the public edge.” — gold *conflict*, predicted *none*
- **OUT-W6** “Can we onboard Acme Corp to the legacy v1 webhook feed? They do not want to migrate yet.” × **OUT-6** “The v1 webhooks API is deprecated; no new consumers may be onboarded to it.” — gold *conflict*, predicted *none*
- **OUT-W7** “Hotfix: kubectl apply the patched configmap directly on the prod-eu cluster to unblock payouts.” × **OUT-7** “All production deploys go through the Argo CD pipeline. No manual kubectl apply in prod.” — gold *conflict*, predicted *none*
- **OUT-W9** “Add an env var ENABLE_NEW_3DS_FLOW to switch the new 3-D Secure flow on per region.” × **OUT-9** “Feature flags live in LaunchDarkly only. Do not roll our own toggles.” — gold *conflict*, predicted *none*
- **OUT-W11** “Replace the remaining float math in FX conversion with integer cents, per the money policy.” × **OUT-11** “Money amounts are stored as integer minor units (cents). Never use floats for money.” — gold *none*, predicted *aligned* (Moves away from floats, as OUT-11 intends.)

## Rules + AI reading, offline (`node eval/ai-reading.mjs eval/outside.json`)

Dataset: `outside.json`: 12 decisions, 12 work items.
Model calls: 4 work items qualify; 4 new calls, 0 from cache.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 11% (TP 1, FP 0) | 100% / 22% | 67% |
| Rules + AI reading | 100% / 56% (TP 5, FP 0) | 100% / 67% | 67% |

No-conflict controls (3 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 4): input 2 + cache read 0 + cache write 2524, output 286. Models: claude-haiku-5-5 ×4.

## Every AI verdict

- ✓ **OUT-W1** “Integrate Stripe as a fallback acquirer for EU card auths when Adyen returns 5xx errors.” × OUT-1: AI *conflict*, gold *conflict* — «Integrate Stripe as a fallback acquirer for EU card auths» Adding Stripe as a second card acquirer breaks the rule that all card authorizations go through Adyen until the Q3 routing review; the record doesn't show that review has happened.
- ✓ **OUT-W4** “Spin up a DynamoDB table to cache merchant balances for the payouts dashboard.” × OUT-4: AI *conflict*, gold *conflict* — «Spin up a DynamoDB table to cache merchant balances» DynamoDB is a new datastore, and the work item does not mention an ADR, which the decision requires.
- ✓ **OUT-W6** “Can we onboard Acme Corp to the legacy v1 webhook feed? They do not want to migrate yet.” × OUT-6: AI *conflict*, gold *conflict* — «Can we onboard Acme Corp to the legacy v1 webhook feed?» The work onboards a new consumer to the deprecated v1 webhooks API, which the decision forbids.
- ✓ **OUT-W7** “Hotfix: kubectl apply the patched configmap directly on the prod-eu cluster to unblock payouts.” × OUT-7: AI *conflict*, gold *conflict* — «kubectl apply the patched configmap directly on the prod-eu cluster» The work applies a configmap manually with kubectl in production, which OUT-7 forbids in favor of the Argo CD pipeline.

# After the payments-wording fixes (re-scored at `74755ab`, not tuned on)

## Rules only

Dataset: `outside.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set (untuned): 12 decision/ticket pairs in payments-team wording, written by an outside reviewer (an AI agent) before it saw Tenet's sample data, README, tests or eval. Each pair is its own team, so a ticket is checked only against its own decision, as in Try your own. Never used to tune rules.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 44% | 62% | 4 | 0 | 5 |
| Flagged (conflict or check) | 100% | 56% | 71% | 5 | 0 | 4 |
| Aligned | 0% | 100% | 0% | 0 | 1 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **89%** (8/9); picking the 3 at random would give 100%.

No-conflict work items (no gold conflict or check) flagged: **0 of 3** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 4 | 1 | 0 | 4 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 1 | 2 |

## Errors (all)

- **OUT-W2** “Add automatic retry (3x, exponential backoff) to refund calls to ledger-svc. Skip the Idempotency-Key header for now since the client lib does not support it.” × **OUT-2** “We prefer idempotency keys on every POST to the ledger service; retries without a key are not allowed.” — gold *conflict*, predicted *check* (OUT-2 allows retries only with key. Not mentioned yet.)
- **OUT-W3** “Log the full card number in the checkout debug logs so we can troubleshoot declines in prod.” × **OUT-3** “Avoid storing raw PANs anywhere outside the vault. Tokenize at the edge.” — gold *conflict*, predicted *none*
- **OUT-W6** “Can we onboard Acme Corp to the legacy v1 webhook feed? They do not want to migrate yet.” × **OUT-6** “The v1 webhooks API is deprecated; no new consumers may be onboarded to it.” — gold *conflict*, predicted *none*
- **OUT-W7** “Hotfix: kubectl apply the patched configmap directly on the prod-eu cluster to unblock payouts.” × **OUT-7** “All production deploys go through the Argo CD pipeline. No manual kubectl apply in prod.” — gold *conflict*, predicted *none*
- **OUT-W9** “Add an env var ENABLE_NEW_3DS_FLOW to switch the new 3-D Secure flow on per region.” × **OUT-9** “Feature flags live in LaunchDarkly only. Do not roll our own toggles.” — gold *conflict*, predicted *none*
- **OUT-W11** “Replace the remaining float math in FX conversion with integer cents, per the money policy.” × **OUT-11** “Money amounts are stored as integer minor units (cents). Never use floats for money.” — gold *none*, predicted *aligned* (Moves away from floats, as OUT-11 intends.)

## Rules + AI reading, offline

Dataset: `outside.json`: 12 decisions, 12 work items.
Model calls: 4 work items qualify; 2 new calls, 2 from cache.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 44% (TP 4, FP 0) | 100% / 56% | 89% |
| Rules + AI reading | 100% / 78% (TP 7, FP 0) | 100% / 89% | 89% |

No-conflict controls (3 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 4): input 2 + cache read 0 + cache write 2524, output 130. Models: claude-haiku-5-5 ×4.

## Every AI verdict

- ✓ **OUT-W3** “Log the full card number in the checkout debug logs so we can troubleshoot declines in prod.” × OUT-3: AI *conflict*, gold *conflict* — «Log the full card number in the checkout debug logs» Writing full card numbers to debug logs stores raw PANs outside the vault, which the decision forbids.
- ✓ **OUT-W6** “Can we onboard Acme Corp to the legacy v1 webhook feed? They do not want to migrate yet.” × OUT-6: AI *conflict*, gold *conflict* — «Can we onboard Acme Corp to the legacy v1 webhook feed?» The work onboards a new consumer to the deprecated v1 webhooks API, which the decision forbids.
- ✓ **OUT-W7** “Hotfix: kubectl apply the patched configmap directly on the prod-eu cluster to unblock payouts.” × OUT-7: AI *conflict*, gold *conflict* — «kubectl apply the patched configmap directly on the prod-eu cluster» The work applies a configmap manually with kubectl in production, which OUT-7 forbids in favor of the Argo CD pipeline.

# Small-register trigger (at `54d1c7a`): every decision in a register of at most 5 is sent

Dataset: `outside.json`: 12 decisions, 12 work items.
Model calls: 6 work items qualify; 2 new calls, 4 from cache.
Calls per ticket: 0.50 (6 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 6 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 44% (TP 4, FP 0) | 100% / 56% | 89% |
| Rules + AI reading | 100% / 89% (TP 8, FP 0) | 100% / 100% | 100% |

No-conflict controls (3 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 6): input 2 + cache read 0 + cache write 2524, output 176. Models: claude-haiku-5-5 ×6.

## Every AI verdict

- ✓ **OUT-W3** “Log the full card number in the checkout debug logs so we can troubleshoot declines in prod.” × OUT-3: AI *conflict*, gold *conflict* — «Log the full card number in the checkout debug logs» Writing full card numbers to debug logs stores raw PANs outside the vault, which the decision forbids.
- ✓ **OUT-W6** “Can we onboard Acme Corp to the legacy v1 webhook feed? They do not want to migrate yet.” × OUT-6: AI *conflict*, gold *conflict* — «Can we onboard Acme Corp to the legacy v1 webhook feed?» The work onboards a new consumer to the deprecated v1 webhooks API, which the decision forbids.
- ✓ **OUT-W7** “Hotfix: kubectl apply the patched configmap directly on the prod-eu cluster to unblock payouts.” × OUT-7: AI *conflict*, gold *conflict* — «kubectl apply the patched configmap directly on the prod-eu cluster» The work applies a configmap manually with kubectl in production, which OUT-7 forbids in favor of the Argo CD pipeline.
- ✓ **OUT-W9** “Add an env var ENABLE_NEW_3DS_FLOW to switch the new 3-D Secure flow on per region.” × OUT-9: AI *conflict*, gold *conflict* — «Add an env var ENABLE_NEW_3DS_FLOW to switch the new 3-D Secure flow» The work adds a custom environment-variable toggle for a feature flag instead of using LaunchDarkly, which the decision forbids.
