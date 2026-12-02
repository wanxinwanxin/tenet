# Held-out evaluation

Dataset: `paraphrase.json` (test half) + 170 decisions from other teams in every register, scoped (no space linked to any project) — 26 decisions, 110 work items, 20130 (work item, decision) pairs. Hand-written blind paraphrase set for two fictional teams: Fernhill Card Issuing (a PCI DSS card issuer/processor with SOX-scoped ledger and settlement) and Lumen Analytics (a GDPR-bound B2B analytics SaaS). Decisions were written in the voice of ADRs, terse meeting-note rulings, Jira 'Decision:' comments and policy text, without looking at the tool or any existing dataset. For every decision there are two tickets that break it (or, for requirement decisions, sit squarely in its area without the required review, labelled check, unless the ticket openly skips the requirement) using different words from the decision: verb synonyms, brand/product names and abbreviations, region codes and city names, and library call syntax. There is also one control ticket that reuses the decision's vocabulary but does not break it (a fix, a negation, or stated compliance), labelled aligned when it implements the decision. Time-window decisions are tested through dueDate values inside and outside the window relative to 'today'. About 30 unlabelled tickets per team are unrelated work or keyword traps that share a word with a decision but not its meaning. Each ticket relates to at most one decision; work-item ids are shuffled so they do not reveal grouping.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 0% | 0% | 0 | 0 | 43 |
| Flagged (conflict or check) | 100% | 0% | 0% | 0 | 0 | 52 |
| Aligned | 100% | 0% | 0% | 0 | 0 | 24 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **65%** (28/43); picking the 3 at random would give 2%.

No-conflict work items (no gold conflict or check) flagged: **0 of 58** (0%).

Shown as context instead of a verdict: 0 would-be verdicts from other teams' decisions, 93 from decisions Tenet could not place; 12 of the 43 gold conflicts were among them.

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 0 | 0 | 0 | 43 |
| check | 0 | 0 | 0 | 9 |
| aligned | 0 | 0 | 0 | 24 |
| none | 0 | 0 | 0 | 20054 |
