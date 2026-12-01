# Precedent

**Your team already decided. Now every ticket and every agent knows.**

Precedent is a Forge app for Jira (with Confluence) that turns the decisions your team already writes down into
guardrails. It flags Jira work items that contradict a decision, and gives the same context to Rovo and to coding
agents such as Claude Code and Cursor over MCP, so they check their plan before they write code.

Built for [Codegeist 2026](https://codegeist2026.devpost.com/) (Apps for Software Teams; bonus: Best app with
Atlassian MCP, Best Agents).

> Installation link for judges: _added at submission_ · Demo video: _added at submission_

## The problem

Teams decide things all the time: "no new Redis clusters", "never log card data", "GraphQL only for the mobile BFF",
"change freeze from Dec 18". The decisions live in ADR pages, in ◇ decision elements in meeting notes, and in Jira
comments. Six weeks later someone writes a ticket that does the opposite. Increasingly, an AI coding agent picks up
that ticket and implements it. It has access to Jira and Confluence, but it cannot tell which of ten thousand pages
hold the decisions that bind this work, or which of them were superseded. The result is rework, arguments over
questions that were already settled, and incidents.

Decision-log apps exist, but they are registers that people must fill in and remember to read. Precedent works the
other way round: it finds decisions where you already write them and brings them to the work.

## What it does

| Where | What you see |
|---|---|
| **Every Jira work item** | A *Team decisions* panel in the issue view with a lozenge (`2 conflicts`, `1 to check`, `Aligned`). Each verdict names the decision, quotes the text in the ticket that triggered it, links the source page and owner, and suggests the preferred alternative. |
| **JQL** | `precedentConflicts > 0`, `precedentDecision = "DEC-3"`: find every work item at risk, or everything a decision affects. |
| **Precedent page** (Jira → Apps) | Overview with KPIs and the upcoming freeze, a searchable decision register with supersession history and editable guardrails, an *At risk* list, agent setup, settings. |
| **Rovo** | The *Precedent* agent: "What did we decide about caching?", "Check this work item", "Record the decision we just made". Its tools are also a reusable `rovo:skill` (`decision-check`) other agents can use. |
| **Claude Code, Cursor, any MCP client** | 8 MCP tools through the Atlassian MCP server (`rovo:mcp`): `get-work-brief`, `check-plan`, `check-work-item`, `search-decisions`, `get-decision`, `list-conflicts`, `record-decision`, `update-guardrail`, plus an open-source [`SKILL.md`](agent-skills/precedent/SKILL.md) that tells the agent when to call them. |

Verdicts:

- **Conflict**: the work does something a decision rules out ("Cache FX rates in **Redis**" vs *ADR-001: We will not
  add new Redis clusters*), or ships inside a change freeze.
- **Check**: the work touches something a decision constrains ("new **public endpoint**" vs *All new public endpoints
  must use OAuth 2.1 with PKCE*), or something allowed only with a condition (*No new microservices without a
  platform review*).
- **Aligned**: the work follows a decision ("Migrate session locks **off Redis** to Postgres advisory locks").
- **Related**: background, including superseded decisions shown as history.

## How it works

```mermaid
flowchart LR
  subgraph Sources["Where decisions already live"]
    C1["Confluence ADR pages<br/>(Status / Context / Decision / Guardrail)"]
    C2["◇ decision elements<br/>in meeting notes"]
    J1["Jira comments<br/>'Decision: …'"]
    R1["Recorded from Jira, Rovo or MCP"]
  end
  Sources --> H["Harvest<br/>CQL + ADF parsing<br/>supersession links"]
  H --> G["Guardrail extraction<br/>rules out · prefers · requires · freeze window"]
  G --> I[("Decision index<br/>Forge KVS")]
  I --> M["Matcher<br/>phrase + verb + context rules,<br/>removal cues, BM25 relevance"]
  W["Jira work item<br/>(created / edited)"] --> M
  P["Agent plan text"] --> M
  M --> V["Verdicts + evidence"]
  V --> UI["Issue panel, lozenge,<br/>JQL property"]
  V --> RA["Rovo agent + skill"]
  V --> MCP["MCP tools for<br/>Claude Code / Cursor"]
  R1 -. "written back as ◇ decision<br/>+ Jira comment" .-> Sources
```

- **No new database of record.** Decisions stay in Confluence and Jira. Precedent indexes them, and decisions
  recorded through Precedent are written back to the Confluence decision log as native ◇ decisions and to the Jira
  work item as a comment.
- **Deterministic, explainable checks.** Each decision becomes a guardrail: what it rules out, what it prefers, what
  it requires, a freeze window, a review date. Every verdict carries the evidence snippet that triggered it.
  The rules are simple English patterns ("we will not…", "use X instead of Y", "X is deprecated", "X is allowed
  for Y only", "all new X must Y", "change freeze from … to …"). Anything they miss can be set explicitly in an ADR's
  *Guardrail* section, in the register, or by an agent through `update-guardrail`.
- **AI does the understanding once; Precedent enforces it everywhere.** When Rovo or Claude records a decision it
  supplies the guardrail. From then on every ticket, every plan and every agent is checked against it, with no LLM
  call and no cost per check. Precedent uses no Forge LLM calls; reasoning happens in Rovo or in your own agent.
- **Stays current.** Jira triggers re-check a work item when it is created or edited. Decision comments are harvested
  as they are posted. An hourly sweep pulls new and edited Confluence decisions (deleted ones are retired, not
  forgotten) and re-checks open work when decisions change.
- **Permissions.** UI and Rovo calls run as the user. When an external MCP client has no user context, Precedent reads
  as the app only after checking that the caller can browse the work item.

## Try it (judges: about 2 minutes)

1. Install Precedent from the installation link onto a Jira Cloud site (Confluence on the same site is recommended).
2. Open **Apps → Precedent** in Jira and click **Load the sample team**. It creates a Confluence space with ADR pages
   and meeting notes containing ◇ decisions, and a Jira project `KPAY` with 12 work items, then checks every one.
3. Open `KPAY-1` (*Cache FX rates in Redis…*): the *Team decisions* panel shows a conflict with ADR-001 and suggests
   Postgres advisory locks or an in-process cache. Try `KPAY-3` (release due inside the freeze), `KPAY-4` (public
   endpoint without OAuth), `KPAY-7` (aligned).
4. Click **Ask Precedent in Rovo**, or open Rovo chat and pick the *Precedent* agent.
5. Optional, MCP: a site admin enables the tools (admin.atlassian.com → Apps → Sites → your site → Connected apps →
   Precedent → Tools). Then in Claude Code:
   `claude mcp add --transport http precedent https://mcp.atlassian.com/forge/<app id>` and `/mcp` to sign in.
   The exact URL is on the *Connect agents* tab.

## Atlassian platform features used

- Forge modules: `jira:issueContext` (with `dynamicProperties` status lozenge), `jira:globalPage`,
  `jira:entityProperty` (JQL aliases), `trigger` (issue created/updated/commented), `scheduledTrigger`,
  `rovo:agent`, `rovo:skill`, `rovo:mcp`, 8 `action` modules, UI Kit.
- Multi-product app: Jira required, Confluence optional (`app.compatibility`).
- Forge KVS storage. Jira REST v3 (enhanced JQL search, issue properties, comments, projects), Confluence REST v2
  (spaces, pages with ADF bodies) and CQL search. Forge bridge `rovo.open` to open the agent from the UI.

## Development

```bash
npm install
npm test            # engine unit tests + end-to-end tests against a fake Jira/Confluence site
forge deploy && forge install
```

Code map: `src/engine/` (pure logic: ADF parsing, guardrail extraction, matching), `src/lib/` (Forge storage, Jira
and Confluence clients, sync, service, sample data), `src/actions.js` (Rovo/MCP tools), `src/resolvers.js` (UI
backend), `src/triggers.js`, `src/frontend/` (UI Kit), `prompts/` (agent prompt), `skills/` (Rovo skill),
`agent-skills/` (open-source skill for third-party agents).

## Credits

Built by **Xin Wan** with **Claude (Anthropic)** as an AI teammate.

## License

MIT
