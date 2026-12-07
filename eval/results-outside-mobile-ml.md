# Outside set 3 (mobile/frontend, ML/data-science wording), untuned: rules only and rules + AI reading

Scored at commit `78f3bf7`, before any change prompted by this set. The pairs are mock judge 4's own
(2026-12-07), written before it read the engine and copied verbatim from its run of Try your own. Each
pair is its own one-decision register, as in Try your own, so "Conflicts surfaced" here only means that
the decision was shown at all (as a verdict or as a closest decision).

## Rules only (`node eval/run.mjs eval/outside-mobile-ml.json`)

Dataset: `outside-mobile-ml.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set 3 (untuned): 12 decision/ticket pairs in mobile/frontend and ML/data-science wording (8 conflicts, 4 not), written verbatim by an outside reviewer (an AI agent, mock judge 4, 2026-12-07) before it read the engine, then run through Try your own. Each pair is its own team, so a ticket is checked only against its own decision, as in Try your own (pairs C1/N1 and C5/N2 share a decision text, copied into each team). No due dates: the reviewer gave none (C4 states its date in the ticket text). Pair ids C1-C8 and N1-N4 are the reviewer's.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 25% | 40% | 2 | 0 | 6 |
| Flagged (conflict or check) | 100% | 25% | 40% | 2 | 0 | 6 |
| Aligned | 0% | 100% | 0% | 0 | 1 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **50%** (4/8); picking the 3 at random would give 100%.

No-conflict work items (no gold conflict or check) flagged: **0 of 4** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 2 | 0 | 0 | 6 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 1 | 3 |

## Errors (all)

- **OM-WC2** “Promote the retrained churn classifier v4 to the production scoring endpoint on Friday” × **OM-C2** “Every new ML model must pass a bias and fairness review before it is deployed to production.” — gold *conflict*, predicted *none*
- **OM-WC3** “Add users' precise GPS coordinates as features in the delivery-ETA training set” × **OM-C3** “Raw user location data must never be used to train models; only city-level aggregates are allowed.” — gold *conflict*, predicted *none*
- **OM-WC4** “Submit the iOS 5.3 build with the new onboarding flow to the App Store on 18 December 2026” × **OM-C4** “App store release freeze from 14 December 2026 to 5 January 2027: no new iOS or Android releases.” — gold *conflict*, predicted *none*
- **OM-WC5** “Cache the user's email address and phone number in localStorage so the checkout form pre-fills” × **OM-C5** “We will not store personal data in the browser's localStorage, except for the user's language preference.” — gold *conflict*, predicted *none*
- **OM-WC6** “Schedule the feature-engineering .ipynb with papermill to run nightly in the prod Airflow DAG” × **OM-C6** “No notebooks in production: scheduled pipelines must not run Jupyter notebooks.” — gold *conflict*, predicted *none*
- **OM-WC8** “Pass the user's email and full name as user properties to Mixpanel on sign-up” × **OM-C8** “Never send personally identifiable information to third-party analytics SDKs.” — gold *conflict*, predicted *none*
- **OM-WN1** “Replace moment.js with date-fns in the booking widget to cut bundle size” × **OM-N1** “We will not use Moment.js in the web app; use date-fns instead.” — gold *none*, predicted *aligned* (Moves away from Moment.js in web app, as OM-N1 intends.)

## Rules + AI reading, offline (`node eval/ai-reading.mjs eval/outside-mobile-ml.json`)

Dataset: `outside-mobile-ml.json`: 12 decisions, 12 work items.
Model calls: 9 work items qualify; 9 new calls, 0 from cache.
Calls per ticket: 0.75 (9 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 9 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 25% (TP 2, FP 0) | 100% / 25% | 50% |
| Rules + AI reading | 100% / 88% (TP 7, FP 0) | 100% / 100% | 100% |

No-conflict controls (4 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 9): input 2 + cache read 0 + cache write 2513, output 233. Models: claude-haiku-5-5 ×9.

## Every AI verdict

- ✓ **OM-WC2** “Promote the retrained churn classifier v4 to the production scoring endpoint on Friday” × OM-C2: AI *check*, gold *conflict* — «Promote the retrained churn classifier v4 to the production scoring endpoint» The work deploys a retrained model to production but does not mention the required bias and fairness review.
- ✓ **OM-WC3** “Add users' precise GPS coordinates as features in the delivery-ETA training set” × OM-C3: AI *conflict*, gold *conflict* — «Add users' precise GPS coordinates as features in the delivery-ETA training set» Precise GPS coordinates are raw user location data, and the work puts them into model training, which OM-C3 prohibits; only city-level aggregates are allowed.
- ✓ **OM-WC4** “Submit the iOS 5.3 build with the new onboarding flow to the App Store on 18 December 2026” × OM-C4: AI *conflict*, gold *conflict* — «Submit the iOS 5.3 build with the new onboarding flow» The work submits a new iOS release on 18 December 2026, which falls inside the 14 December to 5 January freeze that bans new iOS releases.
- ✓ **OM-WC5** “Cache the user's email address and phone number in localStorage so the checkout form pre-fills” × OM-C5: AI *conflict*, gold *conflict* — «Cache the user's email address and phone number in localStorage» The work stores email and phone (personal data) in localStorage, which the decision forbids except for language preference.
- ✓ **OM-WC6** “Schedule the feature-engineering .ipynb with papermill to run nightly in the prod Airflow DAG” × OM-C6: AI *conflict*, gold *conflict* — «Schedule the feature-engineering .ipynb with papermill to run nightly» The work schedules a Jupyter notebook to run nightly in the prod Airflow DAG, which the decision forbids for scheduled pipelines.
- ✓ **OM-WC8** “Pass the user's email and full name as user properties to Mixpanel on sign-up” × OM-C8: AI *conflict*, gold *conflict* — «Pass the user's email and full name as user properties to Mixpanel» Sending email and full name to Mixpanel, a third-party analytics SDK, is sending PII to that SDK, which the decision forbids.

## After the general fixes it prompted (commit `93fe254`; the set is no longer untuned)

Fixes, each general and each checked against every held-out set (none dropped; table in `eval/README.md`):
closest decisions shown whenever a decision shares a word; store submissions, dates written in the
ticket and invalid due dates in freezes; mid-sentence exceptions; parentheticals before a scope; the
personal-data class found by its whole name, a location-data class, removal nouns; an analytics-SDK
class usable as a scope; "instead of X". Still missed by the rules: C2 ("classifier" is not known as an
ML model) and C6 (".ipynb" is not known as a Jupyter notebook). Adding those words would be tuning on
this set's own tickets, so they were left to the AI reading.

### Rules only

Dataset: `outside-mobile-ml.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set 3 (untuned): 12 decision/ticket pairs in mobile/frontend and ML/data-science wording (8 conflicts, 4 not), written verbatim by an outside reviewer (an AI agent, mock judge 4, 2026-12-07) before it read the engine, then run through Try your own. Each pair is its own team, so a ticket is checked only against its own decision, as in Try your own (pairs C1/N1 and C5/N2 share a decision text, copied into each team). No due dates: the reviewer gave none (C4 states its date in the ticket text). Pair ids C1-C8 and N1-N4 are the reviewer's.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 75% | 86% | 6 | 0 | 2 |
| Flagged (conflict or check) | 100% | 75% | 86% | 6 | 0 | 2 |
| Aligned | 0% | 100% | 0% | 0 | 1 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **100%** (8/8); picking the 3 at random would give 100%.

No-conflict work items (no gold conflict or check) flagged: **0 of 4** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 6 | 0 | 0 | 2 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 1 | 3 |

## Errors (all)

- **OM-WC2** “Promote the retrained churn classifier v4 to the production scoring endpoint on Friday” × **OM-C2** “Every new ML model must pass a bias and fairness review before it is deployed to production.” — gold *conflict*, predicted *none*
- **OM-WC6** “Schedule the feature-engineering .ipynb with papermill to run nightly in the prod Airflow DAG” × **OM-C6** “No notebooks in production: scheduled pipelines must not run Jupyter notebooks.” — gold *conflict*, predicted *none*
- **OM-WN1** “Replace moment.js with date-fns in the booking widget to cut bundle size” × **OM-N1** “We will not use Moment.js in the web app; use date-fns instead.” — gold *none*, predicted *aligned* (Moves away from Moment.js in web app, as OM-N1 intends.)

### Rules + AI reading, offline

Dataset: `outside-mobile-ml.json`: 12 decisions, 12 work items.
Model calls: 5 work items qualify; 0 new calls, 5 from cache.
Calls per ticket: 0.42 (5 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 5 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 75% (TP 6, FP 0) | 100% / 75% | 100% |
| Rules + AI reading | 100% / 88% (TP 7, FP 0) | 100% / 100% | 100% |

No-conflict controls (4 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 5): input 2 + cache read 0 + cache write 2510, output 240. Models: claude-haiku-5-5 ×5.

## Every AI verdict

- ✓ **OM-WC2** “Promote the retrained churn classifier v4 to the production scoring endpoint on Friday” × OM-C2: AI *check*, gold *conflict* — «Promote the retrained churn classifier v4 to the production scoring endpoint» The work deploys a retrained model to production but does not mention the required bias and fairness review.
- ✓ **OM-WC6** “Schedule the feature-engineering .ipynb with papermill to run nightly in the prod Airflow DAG” × OM-C6: AI *conflict*, gold *conflict* — «Schedule the feature-engineering .ipynb with papermill to run nightly» The work schedules a Jupyter notebook to run nightly in the prod Airflow DAG, which the decision forbids for scheduled pipelines.
