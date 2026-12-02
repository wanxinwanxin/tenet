---
name: decision-check
description: Check a plan, design, or Jira work item against the decisions this team made (ADRs, ◇ decisions in Confluence meeting notes, Jira decision comments), and record new decisions. Use before proposing or implementing a technical or process choice, and whenever someone asks what was decided or why.
---

# Decision check

Use this skill whenever work is about to start or a choice is about to be made, so the team's past decisions are respected.

## Steps

1. Find the work:
   - A Jira work item key is in context or named → call `get-work-brief` with it.
   - A plan or design described in text → call `check-plan` with the full plan text (and the work item key, if there is one, so the check is logged on it).
   - A question about past choices → call `search-decisions` with the topic.
2. Read the verdicts:
   - `conflict`: the work does something a decision rules out, or ships inside a change freeze. Stop and ask a human before going further: quote the decision and the matched evidence, offer the decision's preferred alternative, and let the person decide. Tenet's checks are literal and about half of its conflicts on unfamiliar wording are real, so the person may mark it not relevant, log an exception with a reason, or ask the owner to supersede the decision.
   - `check`: the work touches something a decision constrains (for example a requirement such as "public endpoints must use OAuth 2.1 with PKCE"). Ask for it to be confirmed in the acceptance criteria.
   - `aligned`: the work follows a decision. Say so briefly.
   - `related`: background only.
   - `candidates`: the closest decisions Tenet did not flag. Tenet misses conflicts worded differently from the decision; judge each candidate yourself and raise any that the work breaks.
3. Quote the evidence snippet and link the decision's source for every conflict or check.
4. If the user makes a new decision, restate it in one sentence, propose `avoid` and `prefer` lists, and call `record-decision` only after they confirm.

## Rules

- Never invent decisions or ids. If nothing applies, say no recorded decision covers it.
- Superseded decisions are history, not rules.
