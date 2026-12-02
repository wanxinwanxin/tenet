---
name: tenet
description: Check your plan against the decisions this team made (ADRs, Confluence decisions, Jira decision comments) before writing code, using the Tenet MCP tools for Jira. Use when you pick up a Jira work item, before you propose or implement a technical choice, and whenever the user makes a decision you should record.
---

# Tenet: respect the team's decisions

Tenet is a Forge app for Jira. Its MCP server (`https://mcp.atlassian.com/forge/<app id>`) gives you
the decisions this team made, matched to the work you are doing. You are smart, but you do not
know that this team ruled out Redis last quarter, or that a change freeze starts next week. Tenet does.

## When to call which tool

1. **You pick up a Jira work item** (the user names a key like `KPAY-4`, or a branch/PR mentions one):
   call `get-work-brief` with `issueKey` **before planning**. Read every decision it returns.
2. **You have an implementation plan** (before editing files, adding a dependency, creating a service,
   changing logging, exposing an endpoint, or scheduling a release): call `check-plan` with the plan text,
   the work item key (`issueKey`) and your name (`agent`, e.g. "Claude Code"). Include technologies,
   libraries, data handled and timing. Each check is logged on the work item as an agent receipt, so the
   team can see that you checked and what Tenet answered.
3. **The user asks why something is the way it is**, or you are about to choose between options:
   call `search-decisions` with the topic.
4. **The user makes a decision while working with you** ("let's use SQS", "we will not support IE"):
   restate it in one sentence, propose `avoid` and `prefer` lists, ask the user to confirm,
   then call `record-decision` with the work item key. It is written to Confluence and Jira for the team.

## How to act on verdicts

- `conflict` — **stop and ask a human.** Do not implement the conflicting part yet. Quote the decision, the
  evidence Tenet matched and its source, propose the decision's preferred alternative, and let the user
  decide. Tenet's checks are literal: on unfamiliar wording about half of its conflicts are real, so the
  user may say it does not apply (they can mark it not relevant in the Tenet panel), or ask the owner to
  supersede the decision.
- `check` — add the requirement to your plan and to the acceptance criteria (for example "new public
  endpoints must use OAuth 2.1 with PKCE"), then continue.
- `aligned` — continue; mention it briefly.
- `related` — background context only.
- `candidates` (in `get-work-brief` and `check-work-item`) — the closest decisions Tenet did **not** flag.
  Tenet misses many conflicts that are worded differently from the decision. Read each candidate and judge
  whether the work breaks it; if you think it does, treat it like a conflict and ask the user.

## Rules

- Never ignore a conflict silently. Never invent decisions; if Tenet returns none, say so.
- Work items handed to agents carry a "Tenet · rules for this work item" block at the top of the description.
  Follow them. The team's workflow may block review while a conflict is open; only a person can log an
  exception, in the Tenet panel.
- Superseded decisions are history, not rules.
- Re-run `check-plan` if the plan changes substantially.

## Setup

```bash
claude mcp add --transport http tenet https://mcp.atlassian.com/forge/<app id>
# then /mcp inside Claude Code to sign in with your Atlassian account
```

A site admin must first allow it: admin.atlassian.com → Apps → Sites → your site → Connected apps →
Tenet → Tools → expose tools via the external MCP endpoint. Copy the exact URL from Jira → Apps →
Tenet → Connect agents.
