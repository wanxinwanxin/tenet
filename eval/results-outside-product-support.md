# Outside set 4 (product/design, customer-support/operations wording), untuned: rules only and rules + AI reading

Scored at commit `5ea6252`, before any change prompted by this set. The 12 pairs were written on 2026-12-08 by a
fresh AI agent that was told only what Tenet does: it had no access to the engine, the eval files or the repo.
They are copied verbatim into `outside-product-support.json`. Each pair is its own one-decision register, as in
Try your own, so "Conflicts surfaced" here only means that the decision was shown at all (as a verdict or as a
closest decision, not as *Aligned*).

## Rules only (`node eval/run.mjs eval/outside-product-support.json`)

Dataset: `outside-product-support.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set 4 (untuned): 12 decision/ticket pairs in product/design and customer-support/operations wording (8 conflicts, 4 not), written verbatim by a fresh AI agent (2026-12-08) that was told only what Tenet does and had no access to the engine, the eval files or the repo. Same mix as outside set 3: conflicts of varied kinds (ban, skipped review, preference, numeric limit, freeze, data handling, must-include, role restriction); non-conflicts include one that complies (A-N1) and one inside the decision's stated exception (B-N1). Each pair is its own team, so a ticket is checked only against its own decision, as in Try your own (A-C4/A-N2 and B-C1/B-N2 share a decision text, copied into each team). Due dates are the writer's (B-C1, B-N2). Pair ids and the 'kind' and 'why' notes are the writer's.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 13% | 22% | 1 | 0 | 7 |
| Flagged (conflict or check) | 100% | 13% | 22% | 1 | 0 | 7 |
| Aligned | 0% | 100% | 0% | 0 | 3 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **75%** (6/8); picking the 3 at random would give 75%.

No-conflict work items (no gold conflict or check) flagged: **0 of 4** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 1 | 0 | 2 | 5 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 1 | 3 |

## Errors (all)

- **PS-WA-C2** “Publish new Button variants to Figma library and @acme/ui” × **PS-A-C2** “Any change to shared components (the Figma library or @acme/ui) goes through the Tuesday design system crit before it is published.” — gold *conflict*, predicted *none*
- **PS-WA-C3** “Set up unmoderated Maze test for new onboarding checklist” × **PS-A-C3** “Usability testing for onboarding is moderated (Zoom + Lookback), not unmoderated. Unmoderated Maze tests kept missing why people dropped off.” — gold *conflict*, predicted *none*
- **PS-WA-C4** “Add Team Plus plan card to pricing page” × **PS-A-C4** “The pricing page shows at most three plans side by side; anything else lives behind the "Compare all plans" link.” — gold *conflict*, predicted *none*
- **PS-WA-N1** “Switch Settings page buttons and headings to sentence case” × **PS-A-N1** “Buttons, headings and menu items use sentence case, not Title Case (per Brand voice guide v3).” — gold *none*, predicted *aligned* (Uses sentence case, which PS-A-N1 prefers.)
- **PS-WB-C1** “Split billing tickets into their own Zendesk group with new routing triggers” × **PS-B-C1** “Holiday freeze: no changes to Zendesk triggers, routing or SLA policies from 14 December 2026 to 4 January 2027.” — gold *conflict*, predicted *none*
- **PS-WB-C2** “Copy best Q3 support calls from Aircall to Google Drive for onboarding” × **PS-B-C2** “Call recordings stay in Aircall and are deleted after 90 days. Don't download them or copy them into Drive, Slack or Notion.” — gold *conflict*, predicted *aligned* (Uses Aircall, which PS-B-C2 prefers.)
- **PS-WB-C3** “Create short Statuspage templates for login and payment incidents” × **PS-B-C3** “Every customer-facing incident update on Statuspage must say when the next update will be posted.” — gold *conflict*, predicted *none*
- **PS-WB-C4** “Give Tier 1 agents refund access in Stripe” × **PS-B-C4** “Only Tier 2 agents and team leads issue refunds in Stripe. Tier 1 escalates refund requests with the "Refund request" macro.” — gold *conflict*, predicted *aligned* (Uses Tier 2 agents with Stripe, as PS-B-C4 allows.)

## Rules + AI reading, offline (`node eval/ai-reading.mjs eval/outside-product-support.json`, `claude -p` haiku)

The AI reading reads only where the rules are silent, so the two conflicts the rules call *Aligned* (B-C2, B-C4) are never read. 8 model calls, made once and cached in `ai-cache.jsonl`.

Calls per ticket: 0.67 (8 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 8 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 13% (TP 1, FP 0) | 100% / 13% | 75% |
| Rules + AI reading | 100% / 75% (TP 6, FP 0) | 100% / 75% | 75% |

No-conflict controls (4 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 8): input 2 + cache read 0 + cache write 2564, output 301. Models: claude-haiku-5-5 ×8.

## Every AI verdict

- ✓ **PS-WA-C2** “Publish new Button variants to Figma library and @acme/ui” × PS-A-C2: AI *conflict*, gold *conflict* — «Publishing today instead of waiting for Tuesday crit» The work publishes changes to the shared Figma library and @acme/ui before the required Tuesday design system crit.
- ✓ **PS-WA-C3** “Set up unmoderated Maze test for new onboarding checklist” × PS-A-C3: AI *conflict*, gold *conflict* — «Set up unmoderated Maze test for new onboarding checklist» The work sets up an unmoderated test for onboarding, which the decision says must be moderated via Zoom and Lookback.
- ✓ **PS-WA-C4** “Add Team Plus plan card to pricing page” × PS-A-C4: AI *conflict*, gold *conflict* — «the page has Free, Pro, Team Plus and Business cards» The work puts four plan cards side by side on the pricing page, but the decision allows at most three.
- ✓ **PS-WB-C1** “Split billing tickets into their own Zendesk group with new routing triggers” × PS-B-C1: AI *conflict*, gold *conflict* — «with new routing triggers» The work adds new Zendesk routing triggers with a due date of 2026-12-17, which falls inside the 14 Dec 2026 to 4 Jan 2027 freeze.
- ✓ **PS-WB-C3** “Create short Statuspage templates for login and payment incidents” × PS-B-C3: AI *conflict*, gold *conflict* — «Leaving out the next-update time since we keep missing it.» The templates would omit the next-update time, which the decision requires in every customer-facing Statuspage update.

## After the general fixes (`dbb2251`), rules only

The set is tuned on from here: the first-contact numbers above are the ones to cite. What changed and why: [`README.md`](README.md#outside-set-4-productdesign-and-customer-support-wording-2026-12-08).

Dataset: `outside-product-support.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set 4 (untuned): 12 decision/ticket pairs in product/design and customer-support/operations wording (8 conflicts, 4 not), written verbatim by a fresh AI agent (2026-12-08) that was told only what Tenet does and had no access to the engine, the eval files or the repo. Same mix as outside set 3: conflicts of varied kinds (ban, skipped review, preference, numeric limit, freeze, data handling, must-include, role restriction); non-conflicts include one that complies (A-N1) and one inside the decision's stated exception (B-N1). Each pair is its own team, so a ticket is checked only against its own decision, as in Try your own (A-C4/A-N2 and B-C1/B-N2 share a decision text, copied into each team). Due dates are the writer's (B-C1, B-N2). Pair ids and the 'kind' and 'why' notes are the writer's.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 50% | 67% | 4 | 0 | 4 |
| Flagged (conflict or check) | 100% | 75% | 86% | 6 | 0 | 2 |
| Aligned | 0% | 100% | 0% | 0 | 1 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **100%** (8/8); picking the 3 at random would give 100%.

No-conflict work items (no gold conflict or check) flagged: **0 of 4** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 4 | 2 | 0 | 2 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 1 | 3 |

## Errors (all)

- **PS-WA-C4** “Add Team Plus plan card to pricing page” × **PS-A-C4** “The pricing page shows at most three plans side by side; anything else lives behind the "Compare all plans" link.” — gold *conflict*, predicted *none*
- **PS-WA-N1** “Switch Settings page buttons and headings to sentence case” × **PS-A-N1** “Buttons, headings and menu items use sentence case, not Title Case (per Brand voice guide v3).” — gold *none*, predicted *aligned* (Uses sentence case, which PS-A-N1 prefers.)
- **PS-WB-C2** “Copy best Q3 support calls from Aircall to Google Drive for onboarding” × **PS-B-C2** “Call recordings stay in Aircall and are deleted after 90 days. Don't download them or copy them into Drive, Slack or Notion.” — gold *conflict*, predicted *check* (Takes it from Aircall to Google Drive, but PS-B-C2 prefers Aircall: confirm this work fits it.)
- **PS-WB-C3** “Create short Statuspage templates for login and payment incidents” × **PS-B-C3** “Every customer-facing incident update on Statuspage must say when the next update will be posted.” — gold *conflict*, predicted *none*
- **PS-WB-C4** “Give Tier 1 agents refund access in Stripe” × **PS-B-C4** “Only Tier 2 agents and team leads issue refunds in Stripe. Tier 1 escalates refund requests with the "Refund request" macro.” — gold *conflict*, predicted *check* (Names “Tier 1” where PS-B-C4 says “Tier 2”: confirm this work fits it.)

## After the general fixes, rules + AI reading, offline (`claude -p` haiku, all cached)

Calls per ticket: 0.42 (5 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 5 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 50% (TP 4, FP 0) | 100% / 75% | 100% |
| Rules + AI reading | 100% / 75% (TP 6, FP 0) | 100% / 100% | 100% |

No-conflict controls (4 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 5): input 2 + cache read 0 + cache write 2560, output 311. Models: claude-haiku-5-5 ×5.

## Every AI verdict

- ✓ **PS-WA-C4** “Add Team Plus plan card to pricing page” × PS-A-C4: AI *conflict*, gold *conflict* — «the page has Free, Pro, Team Plus and Business cards» The work puts four plan cards side by side on the pricing page, but the decision allows at most three.
- ✓ **PS-WB-C3** “Create short Statuspage templates for login and payment incidents” × PS-B-C3: AI *conflict*, gold *conflict* — «Leaving out the next-update time since we keep missing it.» The templates would omit the next-update time, which the decision requires in every customer-facing Statuspage update.
