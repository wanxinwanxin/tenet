# Held-out evaluation

How well does Tenet's deterministic engine flag work items that contradict decisions it has never seen?

## The data

- `heldout.json`: 40 decisions and 200 work items for two fictional, non-payments teams: *Meridian Health* (a HIPAA
  telehealth platform) and *Arclight Logistics* (shipment tracking). Written by a separate agent that was told not to
  read Tenet's code, from general knowledge of how teams phrase ADRs, meeting-note decisions, Jira comments and
  tickets. About 44% of work items are unrelated to any decision, including keyword traps ("log in" vs logging,
  Kafka the author, expired rules).
- Labels: for each work item, the decisions it relates to and the verdict a senior engineer would give: `conflict`,
  `check` (touches a requirement's area without saying it complies) or `aligned`. Every other pair is `none`.
  4,000 (work item, decision) pairs are scored.
- `ai-guardrails.json`: guardrails (what each decision rules out, prefers or requires) written by another agent that
  saw **only the 40 decision statements**, never the work items or labels. This simulates the intended workflow, in
  which Rovo or a coding agent records a decision with `record-decision` and supplies its guardrail.

## Method

1. Baseline: the engine as it was before it ever saw this data.
2. The rules were then improved using **only the Meridian half** (the dev set). Arclight was not inspected.
3. Arclight was scored once after tuning. The same run is reported here; nothing was changed after seeing it.
4. Separately: the engine with the agent-written guardrails, so the agent supplies the vocabulary (what things count)
   and the parsed sentence supplies the structure (where and how, e.g. "in logs or analytics").

## A third set, scored once

After the "no dead ends" work, a third blind set was written by a new agent (`heldout-3.json`: an electric
utility's grid-operations team under NERC CIP and a K-12 EdTech team under FERPA/COPPA; 40 decisions, 200 work items,
many violations only via aliases such as pika, dd-trace, CFN, GA4, MSK). It was scored **once**, at commit `38c03cd`,
with no changes before or after: [`results-3.md`](results-3.md).

| Set (none seen by the rules' author) | Conflict precision / recall | Conflicts surfaced (flagged or in the 3 closest shown) | Same, if the 3 were random |
|---|---|---|---|
| Set 1, Arclight half (held out) | 52% / 34% | 94% | 47% |
| Set 3 (fresh, scored once) | 35% / 20% | **87%** | 37% |

The literal rules alone are weak on unseen wording. What a person sees is better: when Tenet does not flag a real
conflict, the right decision is almost always in the three it shows, one click from "This should conflict", and the
Rovo second opinion is there to judge it.

## Results (conflict detection)

| Setup | Arclight (held out) precision / recall | All 200 work items precision / recall |
|---|---|---|
| Rules only, before tuning | 75% / 28% | 50% / 27% |
| Rules only, after tuning on Meridian | **52% / 34%** | 66% / 45% |
| Rules + agent-written guardrails | **40% / 66%** | 34% / 75% |

Meridian (the dev set the rules were tuned on) went from 36% / 25% to 78% / 56%. Most of that did not transfer to
the held-out team, which is the honest headline: hand-written rules recognise the phrasings they were built for and
miss many others.

## What this means for Tenet

- **Rules alone are cautious**: about half of their conflicts are real, and they find about a third of the
  conflicts in unfamiliar decisions. Every verdict shows its evidence, and people acknowledge or dismiss verdicts in
  the panel, so a false alarm costs a click, not a blocked release.
- **Agent-written guardrails find most conflicts** (two thirds held out) but raise more false alarms. That is the
  trade-off when Rovo or Claude records decisions: recall is the point of a guard that runs before code exists, and
  the reviewable verdict is the safety valve.
- Simple, direct decisions ("We will not add new Redis clusters", "Never log card data", "Use SQS for async jobs")
  are caught reliably; long, multi-clause rulings with exceptions are where the engine is weakest. Writing an ADR
  *Guardrail* section (`Avoid:`, `Prefer:`, `Requires when:` / `Requires:`) closes the gap for important decisions.

Full results and every error: [`results.md`](results.md) (rules only), [`results-ai-guardrails.md`](results-ai-guardrails.md),
baseline before tuning: [`results-baseline.md`](results-baseline.md). Reproduce:

```bash
node eval/run.mjs                                   # rules only
node eval/run.mjs --team=Arclight                   # held-out half
node eval/run.mjs --guardrails=eval/ai-guardrails.json
```
