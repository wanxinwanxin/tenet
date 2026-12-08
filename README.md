# Tenet

**Tenet checks every Jira ticket, and the plans coding agents send it, against your team's decisions, before code exists.**

Tenet is a Forge app for Jira (with Confluence) for engineering teams that work under rules: PCI DSS scope, SOX change
control, data residency, and their own architecture decisions. It reads the decisions the team writes down, flags
Jira work items that contradict them, and hands the same rules to Rovo and to coding agents such as Claude Code and
Cursor over MCP, so an agent checks its plan before it writes code.

Built for [Codegeist 2026](https://codegeist2026.devpost.com/): Apps for Specialized Industries (financial services).
Bonus prizes: Best app with Atlassian MCP, Best Agents.

> Installation link for judges: _added at submission_ · Demo video: _added at submission_

## The problem

A payments engineering team lives with decisions that have consequences: "never log card data" (PCI DSS), "EU
cardholder data stays in eu-west-1", "production changes to settlement need CAB approval" (SOX), "change freeze
from Dec 11". They live in ADR pages, in ◇ decision elements in meeting notes, and in Jira comments. Six weeks later a
ticket says "log the full card payload on gateway timeouts", and increasingly an AI coding agent is assigned that
ticket and implements it. The agent can read Jira and Confluence, but it cannot tell which of ten thousand pages hold
the rules that bind this piece of work. The result is an audit finding, an incident, or a rollback.

Compliance tools check controls after the fact, and decision logs are registers people must remember to read. Tenet
works where the work is: on the ticket, at the moment a human or an agent picks it up.

## What it does

| Where | What you see |
|---|---|
| **Every Jira work item** | A *Tenet · Team decisions* panel in the issue view with a lozenge (`2 conflicts`, `1 to check`, `Aligned`). Each verdict names the decision, quotes the text in the ticket that triggered it, links the source page and owner, and gives the preferred alternative. |
| **JQL** | `tenetConflicts > 0`, `tenetDecision = "DEC-3"`: every work item at risk, or everything one decision affects. |
| **Tenet page** (Jira → Apps) | KPIs and the upcoming change freeze, a searchable decision register with supersession history and editable guardrails, an *At risk* list, agent setup and settings. |
| **Rovo** | The *Tenet* agent: "What did we decide about EU data?", "Check this work item", "Record the decision we just made". Its tools are also a reusable `rovo:skill` (`decision-check`) other agents can use. |
| **Assign it to Tenet** | Tenet is a teammate you can hand work to: assign a work item to **Tenet** (its own app account is an assignable user) or write `@Tenet` in a comment. It checks the work item with its rules (no AI), replies with the verdict and a **receipt** (when, against how many decisions, who asked), logs the receipt on the work item and in the evidence pack, and hands an assigned work item back to whoever had it before (else to the person who assigned it). No hosting, no remote agent: it is a Jira event handled on Forge. |
| **Work handed to an agent** | Assign a work item to an agent account (or label it `agent-ready`) and Tenet writes the decisions that apply into a *Tenet · rules for this work item* block at the top of the description and posts a brief, so any agent (Rovo Dev, Copilot, a remote agent) reads them even without MCP. Every agent check through Tenet's tools is logged on the work item as an **agent receipt** ("Claude Code · plan v1: 1 conflict → plan v2: passed"). |
| **Change-control evidence** | *Generate change-control evidence* (Tenet page → Evidence, or the `generate-evidence` tool from Rovo/MCP) writes a dated Confluence page for a project and period: each checked work item, the decisions it touched, conflicts found, acknowledgements and exceptions with their reasons (who and when), review-gate blocks, status changes and agent checks. Tenet collects evidence for change-control reviews; it does not make anyone compliant. |
| **Review gate** | The `Tenet: no open conflicts` workflow validator (a Jira admin adds it to the *In Review* / *Done* transitions: a workflow edit) blocks the move while a conflict is open and records each block for the evidence pack. People acknowledge a conflict in the panel (log an exception with a reason, or mark it not relevant), which leaves an audit comment on the work item. If Tenet itself fails, the gate lets the move through rather than lock a team out, but marks it *not checked* on the work item, in the panel and in the evidence pack. |
| **Team scope** | Link a Confluence space to Jira projects (Settings, or give them the same key) and its decisions apply to those projects only; an *Applies to:* line names projects or *All teams*, and a space can be marked company-wide. Another team's decision shows on a work item as context, with the verdict it would have given, never as a conflict, and it never blocks the gate. Projects with no linked space get every decision from spaces linked to nothing, so a site with nothing linked works with no setup. In the sample, the card-data rules apply to all teams and the team's ADRs to KPAY. |
| **Closest decisions** | When nothing is flagged, the panel and *Try your own* show up to three closest decisions and the words they share: the same kind of thing first ("Valkey ≈ Redis (caches)"), then any decision that shares a word with the work. A ticket that shares no word with any decision ("Fix typo") shows none, and the panel says so; in a register of three decisions or fewer (*Try your own*, a new site), every decision is shown, marked "No shared words". **This should conflict** saves the team's wording as an alias on that decision, logged on the decision and the work item, so a miss teaches Tenet the team's vocabulary. |
| **Rovo reads what the rules can't** | A decision whose wording Tenet cannot turn into a rule is marked *No rule yet* with **Ask Rovo to read it** (one decision, or up to ten from the register). The Tenet agent proposes what it rules out, prefers and requires, in the words tickets use, and saves it after the person confirms; the rule is labelled *Rovo's reading*. Uses the site's Rovo; no Forge LLM cost. |
| **Starter guardrails** | For teams in PCI DSS scope or running SOX-scoped systems: twelve ready-made decisions (card data in logs, CVV after authorisation, tokens not PANs, card data leaving the CDE, production data in test, change tickets, self-approval, emergency changes, secrets in code, shared accounts, payment-page scripts, transfer channels). An admin adds them from the Tenet page; they land on a Confluence page as ordinary ◇ decisions, labelled as starter rules to review and adapt. A starting point, not an interpretation of PCI DSS or SOX. |
| **Second opinion in Rovo** | One click opens the Tenet agent on the work item. Rovo's model weighs the flagged decisions and the near misses Tenet returns, explains which really apply, and offers to add an alias. Uses the site's Rovo; no Forge LLM cost. |
| **Try your own** | A tab on the Tenet page: paste decisions and a ticket or plan, see how Tenet reads each decision, the verdict, the evidence and the rule that fired. Nothing is saved. |
| **Claude Code, Cursor, any MCP client** | 10 MCP tools through the Atlassian MCP server (`rovo:mcp`): `get-work-brief`, `check-plan`, `check-work-item`, `search-decisions`, `get-decision`, `list-conflicts`, `record-decision`, `update-guardrail`, `add-alias`, `generate-evidence`, plus an open-source [`SKILL.md`](agent-skills/tenet/SKILL.md) that tells the agent when to call them. |

Verdicts:

- **Conflict**: the work does something a decision rules out ("Log full **card payload**" vs *Never log cardholder
  data*; "replicate the **EU** payments database to us-east-1" vs *ADR-005*), or ships inside a change freeze.
- **Check**: the work touches something a decision constrains ("change the settlement cut-off in **production**" vs
  *ADR-006: CAB approval for settlement changes*; "new **public endpoint**" vs *OAuth 2.1 with PKCE*), or something
  allowed only with a condition (*No new microservices without a platform review*).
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

- **No new database of record.** Decisions stay in Confluence and Jira. Tenet indexes them, and decisions recorded
  through Tenet are written back to the Confluence decision log as native ◇ decisions and to the Jira work item.
- **Technology families.** A team standard covers its whole family: "we standardise on Postgres" flags MongoDB and
  DynamoDB, "use SQS for async jobs" flags Kafka and RabbitMQ, with aliases (mongo, k8s, pg, MSK).
- **Reworded tickets.** Tickets rarely use the decision's words. Tenet knows verb families (persist, retain and save
  all store; print, emit and "write to Splunk" all log), classes of things (card numbers, CVV and other sensitive
  authentication data, secrets, tokens, browser storage, log sinks; DocumentDB and Atlas are MongoDB, Redpanda and MSK
  are Kafka), code spellings (`$.ajax` is jQuery, `_.groupBy` is Lodash), negations in the ticket ("make sure we
  never log card numbers" is aligned), data residency by region code, city or jurisdiction ("must not leave the EU"
  vs "replicate to us-east-1"), and recurring deploy windows ("no payout deploys on Fridays or the business day
  before a US bank holiday").
- **Deterministic, explainable checks.** Each decision becomes a guardrail: what it rules out, what it prefers, what it
  requires, a freeze window, a review date. Every verdict carries the evidence snippet that triggered it. The rules are
  simple English patterns ("we will not…", "never log…", "use X instead of Y", "X is allowed for Y only", "all new X
  must Y", "change freeze from … to …"). Anything they miss can be set explicitly in an ADR's *Guardrail* section, in
  the register, or by an agent through `update-guardrail`.
- **Deterministic first, judgement on request.** Tenet's checks are literal and explainable; Rovo (or your coding
  agent) is the judgement layer for the near misses, and every miss can become a team alias.
- **AI does the understanding once; Tenet applies it everywhere.** When Rovo or Claude records a decision it supplies
  the guardrail. From then on every ticket, every plan and every agent is checked against it, with no LLM call and no
  cost per check. Tenet makes no Forge LLM calls; reasoning happens in Rovo or in your own agent.
- **Stays current.** Jira triggers re-check a work item when it is created or edited. Decision comments are harvested
  as they are posted. An hourly sweep pulls new and edited Confluence decisions (deleted ones are retired, not
  forgotten) and re-checks open work when decisions change.
- **Permissions.** UI and Rovo calls run as the user. When an external MCP client has no user context, Tenet reads as
  the app only after checking that the caller can browse the work item. Only a decision's owner or a Jira admin can
  change how it is enforced.

## How accurate is it?

Measured on blind sets written by agents that never saw Tenet's rules, each split so the rules are tuned on one part
and reported on another. The newest set is about reworded tickets: 52 decisions for a PCI DSS card issuer and a GDPR
SaaS team, and 218 tickets that break them in other words (persist for store, Splunk for logs, ElastiCache for Redis,
a city for a region), with negations and keyword traps as controls. Its held-out half was scored once.

| Reworded tickets, held-out half | Conflict precision / recall | Real conflicts surfaced* |
|---|---|---|
| Before round 2 | 50% / 9% | 65% (random pick of 3: 29%) |
| **After round 2** (scored once, `2a7be98`) | **69% / 26%** | **74%** (random pick of 3: 43%) |
| Same commit, with 170 other teams' decisions in the same register | 31% / 26% | 72% (random pick of 3: 27%) |
| **Current engine** (`7cd3259`, 2026-12-08; this row unchanged since `93fe254`) | **72% / 30%** | **84%** (random pick of 3: 46%) |
| Current engine, 170 other teams' decisions, not scoped | 36% / 30% | 77% (random pick of 3: 31%) |
| Current engine, every decision scoped to its team (spaces linked to projects) | 72% / 30% | 84% (random pick of 3: 31%) |

\* Flagged as a conflict or check, or shown among the three closest decisions Tenet gave no verdict on (since
2026-12-07 topped up with any decision that shares a word when nothing is flagged, as the app shows them). A
conflict shown as *aligned* does not count. Every set with the current engine:
[eval/README.md](eval/README.md#every-set-current-engine-2026-12-08).

**Payments wording.** A third blind set in payments wording (a PSP's card-acceptance team and a ledger and payouts
team: 40 decisions, 200 tickets) drove generic fixes: filler words, "X only / no Y" decisions, REST as an API
style, "without" in a ticket, and no *aligned* verdict when a ticket goes without what a decision requires.

| Payments set | Conflict precision / recall | No-conflict tickets flagged |
|---|---|---|
| Dev half, before → after (tuned on) | 38% / 15% → 89% / 47% | 6 → 3 of 47 |
| **Held-out half, before → after (scored once)** | **64% / 21% → 64% / 21%** | 7 → 7 of 60 |
| Held-out half, with the offline AI reading (designed, off in the app; 0.56 calls per ticket) | 79% / 67% | 12 of 60 |
| An outside reviewer's 12 payments pairs (never tuned on, since seen), rules only | 1 → 4 of 9 conflicts flagged (+1 check) | 0 of 3 |
| Same, with the offline AI reading (0.5 calls per ticket) | 8 of 9 conflicts (+1 check: all 9 flagged) | 0 of 3 |

**Outside wording.** Two more outside reviewers wrote 12 pairs each in their own wording: platform, security and
data engineering (Terraform, IAM keys, masked views, Airflow, EU residency), then mobile/frontend and ML (Moment.js,
localStorage, an App Store freeze, GPS in training data, Mixpanel), then game development and embedded firmware (a
content lock, a HIL regression suite, no malloc in the control loop). A fresh agent with no access to the engine wrote
another set in product/design and customer-support wording (a pricing-page limit, a design crit, Zendesk freeze,
Aircall recordings, Stripe refunds by tier). Each set was scored before any change, then after the general fixes it
prompted (for example: a stated exception is never the rule; "crontab" is cron; a store submission is a release;
"personal data" covers email addresses and phone numbers; *Aligned* only when nothing in the ticket contradicts the
decision, so "Tier 1" against "Tier 2" is a check; a required step named next to "skip" or "not needed" is never
covered; a content lock's own words set what it covers). The fixes left every held-out set above unchanged or better,
so the first-contact numbers are the ones to expect.

| Outside sets (8 conflicts, 4 not, each) | Rules only | With the offline AI reading | No-conflict pairs flagged |
|---|---|---|---|
| **Set 2, platform: first contact** | **2 of 8**, and one false *Aligned* | 7 of 8 (7 calls) | 0 of 4 |
| Set 2, after its fixes (since seen) | 4 of 8, no false *Aligned* | 8 of 8 | 0 of 4 |
| **Set 3, mobile and ML: first contact** | **2 of 8** | 7 of 8, + 1 check (9 calls) | 0 of 4 |
| Set 3, after its fixes (since seen) | 6 of 8 | 7 of 8, + 1 check | 0 of 4 |
| **Set 4, product and support: first contact** | **1 of 8**, and two false *Aligned* | 6 of 8 (8 calls) | 0 of 4 |
| Set 4, after its fixes (since seen) | 4 of 8, + 2 checks, no false *Aligned* | 6 of 8, + 2 checks | 0 of 4 |
| **Set 5, games and firmware: first contact** | **2 of 8** | 8 of 8 (8 calls) | 0 of 4 |
| Set 5, after its fixes (since seen) | 3 of 8 | 8 of 8 | 0 of 4 |

None of the dev gain carried over to the held-out half: the rules learn the phrasings they are shown. On earlier
sets (other industries) the rules now reach 92% / 34% (held out) and 46% / 31%, with no set worse than before; with
decisions written by an agent (the Rovo-reading path), 51% / 69% (held out). An outside reviewer's earlier 15 reworded pairs
(used as a dev check) all get the expected verdict.

What this means: on the reworded and payments held-out halves the literal rules are right about two times in three
(72%, 64%; 92% on the Arclight half, but 46% on Set 3) and catch about a quarter (21–30%) of reworded conflicts in
decisions they have never seen. **So most of your own rewordings will not be flagged by the rules**: an
outside reviewer's first 15 reworded pairs got a verdict on 6 (we tuned on those 15 afterwards, so they no longer
count as unseen), three later reviewers' own pairs (platform; mobile and ML; games and firmware) got 2 of 8 each,
and a blind set in product and support wording got 1 of 8, with two more read as *aligned*. Tenet never stops at "nothing found": it shows the closest decisions,
Rovo reads decisions Tenet has no rule for and gives a second opinion, "This should conflict" teaches Tenet the team's
words, and agents are told to stop and ask a person on a conflict rather than treat it as final.

In a large register, other teams' decisions used to apply literally: another team's "no Kafka" flagged this team's
Kafka ticket, and 19 of 58 tickets with no conflict were flagged. With each decision scoped to its team, the same
register gives the single-team numbers again (4 of 58 flagged, no real conflict lost) once spaces are linked to
projects. Until then nothing is scoped and the numbers are the unscoped ones, so a team trying Tenet on its own site
loses nothing. Method, every number and every error: [`eval/`](eval/README.md).

## Try it (judges: a few minutes)

**Requires:** an Atlassian Cloud site with Jira, Confluence and Rovo enabled. Rovo is used only by the Tenet agent in
Rovo chat (also opened by **Ask Tenet in Rovo**), **Ask Rovo to read it** and **Second opinion (Rovo)**. Everything
else works without Rovo: the issue panel, JQL search, the review gate, change-control evidence, **Try your own** and
the MCP tools for Claude Code. Tenet makes no Forge LLM calls.

1. Install Tenet from the installation link onto the site. (On a Jira-only site Tenet still works: the sample team's
   decisions are then kept in Tenet instead of Confluence.)
2. Open **Apps → Tenet** in Jira and click **Load the sample team**. It creates *Kestrel Payments*, a fictional card
   processor: a Confluence space with ADR pages and meeting notes containing ◇ decisions (PCI DSS, SOX, EU data
   residency, architecture), and a Jira project `KPAY` with 14 work items, then checks every one.
3. Open `KPAY-1` (*Log full card payload on gateway timeouts*): the *Team decisions* panel shows a conflict with
   *Never log cardholder data*. Then try `KPAY-3` (EU data to us-east-1), `KPAY-5` (release due inside the freeze),
   `KPAY-6` (settlement change in production: needs CAB approval), `KPAY-10` (aligned).
4. Reword a ticket: create `KPAY` work items such as *Store CVV in the merchant table* or *Print the PAN to stdout
   when auth fails* and open them: the panel shows a conflict. Or use **Try your own** on the Tenet page with your own
   decisions and tickets. **Expect misses on your own wording:** on reworded tickets it was not tuned on, the rules
   flag about one real conflict in four (21–30% in our held-out tests). When nothing is flagged, the panel shows the
   closest decisions (in our held-out tests 84–97% of real conflicts are flagged or shown there; three picked at
   random would get 44–50%), and **This should conflict**
   teaches Tenet the word.
5. Rovo: in a work item's panel click **Second opinion (Rovo)**, or on the Tenet page click **Ask Tenet in Rovo**.
6. Review gate (needs a Jira admin and a workflow edit): add the validator *Tenet: no open conflicts* to the `KPAY`
   workflow's transition to *Done*. Moving `KPAY-2` to Done is then blocked; acknowledge the conflict with a reason in
   the panel and the move goes through. **Evidence** on the Tenet page then writes the change-control record to
   Confluence.
7. Optional, MCP: a site admin enables the tools (admin.atlassian.com → Apps → Sites → your site → Connected apps →
   Tenet → Tools). Then in Claude Code:
   `claude mcp add --transport http tenet https://mcp.atlassian.com/forge/<app id>` and `/mcp` to sign in.
   The exact URL is on the *Connect agents* tab.

## Atlassian platform features used

- Forge modules: `jira:issueContext` (with `dynamicProperties` status lozenge), `jira:globalPage`,
  `jira:entityProperty` (JQL aliases), `jira:workflowValidator` (a function that reads the Tenet issue property,
  logs each block, and marks transitions it could not check),
  `trigger` (issue created/updated/commented; an assignment to Tenet's app account or an `@Tenet` comment starts a check), `scheduledTrigger`,
  `rovo:agent`, `rovo:skill`, `rovo:mcp`, 10 `action` modules, UI Kit.
- Multi-product app: Jira required, Confluence optional (`app.compatibility`).
- Forge KVS storage. Jira REST v3 (enhanced JQL search, issue properties, comments, assignee, projects, permission checks),
  Confluence REST v2 (spaces, pages with ADF bodies) and CQL search. Forge bridge `rovo.open` to open the agent from the UI.

## Development

```bash
npm install
npm test            # engine unit tests + end-to-end tests against a fake Jira/Confluence site
forge deploy && forge install
```

`manifest.yml` is the production manifest. `scripts/deploy-dev.sh` deploys to the development environment with a
dev-only diagnostics web trigger (`src/selftest.js`, which returns 404 in any other environment) and restores the
manifest afterwards.

Code map: `src/engine/` (pure logic: ADF parsing, guardrail extraction, matching), `src/lib/` (Forge storage, Jira
and Confluence clients, sync, service, sample data; `src/lib/ai.js` is the optional AI reading, designed and measured
offline by `eval/ai-reading.mjs` but not called by the app, and off until the app owner chooses to pay for Forge LLM
calls), `src/actions.js` (Rovo/MCP tools), `src/resolvers.js` (UI
backend), `src/triggers.js`, `src/frontend/` (UI Kit), `prompts/` (agent prompt), `skills/` (Rovo skill),
`agent-skills/` (open-source skill for third-party agents), `video/` (demo recording).

## Credits

Built by **Xin Wan** with **Claude (Anthropic)** as an AI teammate.

## License

MIT
