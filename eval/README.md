# Held-out evaluation

How well does Tenet's deterministic engine flag work items that contradict decisions it has never seen?

Each table gives the numbers at the commit or round it names; they move as the engine changes. The current
engine's numbers for every set are in [Every set, current engine](#every-set-current-engine-2026-12-08).

## Summary (the table in the README)

*Blind sets* are written by AI agents that never saw Tenet's rules. The two large sets (reworded tickets, payments
wording) are split in half by decision; the rules were tuned on one half and never on the other, *held-out*, half.
*Flagged* means a Conflict or Check verdict. Rules only at `321dda6` (the same numbers as `8fc914a`; the same
held-out numbers as `7cd3259`), unless a row says otherwise.

| Figure | Scope | Result | Source |
|---|---|---|---|
| Conflict verdicts that are right (precision) | Held-out halves: reworded tickets · payments wording | 72% · 64% | [Every set, current engine](#every-set-current-engine-2026-12-08) |
| Same, counting Check verdicts too | Same two halves | 64% (14 of 22) · 42% (10 of 24) | same (*Flagged P*) |
| Real conflicts given a Conflict verdict (recall) | Same two halves | 30% · 21% | same |
| Real conflicts flagged, or shown among the 3 closest decisions | Same two halves (3 picked at random: 46% · 49%) | 84% · 85% | same |
| False alarms: tickets with nothing to flag that are flagged | Same two halves | 4 of 58 · 7 of 60 | same |
| Real conflicts given a Conflict verdict, first contact | Outside sets 1–5 in reviewers' own wording | 8 of 41 | [Outside sets at a glance](#outside-sets-at-a-glance) |
| Same, with the AI reading (measured offline; not in the submitted app) | Same 5 sets; no false alarms either way (0 of 15) | 33 of 41 | same |

- **Limits stated with it:** precision is 92% on the Arclight half and 46% on Set 3, the two other held-out sets; 1
  of 163 real conflicts across the four held-out sets reads as *Aligned* (RP-T29, Set 3).
- **The AI reading on the payments held-out half:** precision / recall 64% / 21% → 79% / 67%, false alarms 7 → 12
  of 60 ([Which decisions are sent](#which-decisions-are-sent-small-registers-and-try-your-own-2026-12-02)). Measured
  at `54d1c7a` and re-scored from the cache with the current engine on 2026-12-08 (`node eval/ai-reading.mjs
  eval/blind-payments.json --split=test --dry`: 56 of the 57 qualifying work items cached, same numbers).
- The video's numbers card uses the Conflict precision, recall and surfaced rows.

### Outside sets at a glance

Five outside reviewers (AI agents) wrote decision/ticket pairs in their own wording. Each pair is checked on its own,
as in **Try your own**. *First contact* is the score before any change the set prompted; every set has since been
seen, and sets 2–5 prompted general fixes, so first contact is the number to expect on a stranger's wording. The
fixes left every held-out set unchanged or better.

| Outside set (conflicts / non-conflicts) | Rules, first contact | + AI reading, first contact | Rules, after its fixes | + AI reading, after | Non-conflicts flagged |
|---|---|---|---|---|---|
| [1, payments](#an-outside-set-untuned-but-seen-2026-12-02) (9 / 3) | 1, + 1 check | 5, + 1 check | 4, + 1 check (never tuned on) | 8, + 1 check | 0 of 3 |
| [2, platform, security, data](#outside-set-2-platform-security-and-data-wording-2026-12-05) (8 / 4) | 2, one false *Aligned* | 7 | 4 | 8 | 0 of 4 |
| [3, mobile/frontend and ML](#outside-set-3-mobilefrontend-and-ml-wording-2026-12-07) (8 / 4) | 2 | 7, + 1 check | 6 | 7, + 1 check | 0 of 4 |
| [4, product and support](#outside-set-4-productdesign-and-customer-support-wording-2026-12-08) (8 / 4) | 1, two false *Aligned* | 6 | 4, + 2 checks | 6, + 2 checks | 0 of 4 |
| [5, games and firmware](#outside-set-5-game-development-and-embedded-firmware-wording-2026-12-08) (8 / 4) | 2 | 8 | 3 | 8 | 0 of 4 |
| **Total** (41 / 15) | **8** | **33** | 21 | 37 | 0 of 15 |

Counts are Conflict verdicts on the set's real conflicts ("+ 1 check": one more flagged as a Check). Non-conflicts
were flagged by neither the rules nor the AI reading, at first contact or after. Set 1's "after" is the current
engine (`7cd3259`); it was never tuned on, but the payments-wording fixes moved it from 1 to 4.

Earlier, a first outside reviewer's 15 reworded pairs got a verdict on 6 ([Round 2](#round-2-reworded-tickets-2026-12-02));
they were tuned on afterwards and are now a dev check, which all 15 pass.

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

## Round 2: reworded tickets (2026-12-02)

An outside review (an AI agent reading only the public material) found that the key question is whether a reader's
own reworded tickets get flagged. Its probe (15 decision/ticket pairs) found 9 with no verdict and one false conflict ("Make sure we never log card
numbers"). So, before touching any rule:

1. A new agent that never read Tenet's code wrote [`paraphrase.json`](paraphrase.json): 52 decisions for a PCI DSS
   card issuer and a GDPR SaaS team, 218 tickets that break them in other words (persist/retain/save for store,
   print/emit/"write to Splunk" for log, ElastiCache for Redis, `$.ajax` for jQuery, regions by city or code),
   negation and compliant controls ("make sure we never…", "move the token out of localStorage"), and keyword traps.
   Another agent wrote [`distractors.json`](distractors.json): 90 decisions from six other teams of the same company.
2. The set is split in half **by decision** (`--split=dev|test`, a fixed hash of the id): each half has its own
   decisions and the tickets labelled against them, so tuning on dev never sees a test decision or ticket.
3. Baseline on both halves ([`results-paraphrase-baseline-dev.md`](results-paraphrase-baseline-dev.md),
   [`-test`](results-paraphrase-baseline-test.md)), then the rules were improved on the dev half only: verb families,
   classes of things (card numbers, sensitive authentication data, secrets, tokens, browser storage, log sinks, source
   code, product equivalents such as DocumentDB/Atlas for MongoDB, Redpanda/MSK/Confluent for Kafka), code hints,
   negations in tickets, data residency by region and jurisdiction, recurring deploy windows (weekdays, the business
   day before a US bank holiday), "only sent over", rival members of a required family (bcrypt when Argon2 is
   required), and fixes for false alarms in large registers.
4. The test half was scored **once**, at commit `2a7be98`, with nothing changed after:
   [`results-paraphrase-test.md`](results-paraphrase-test.md).

"Surfaced" is now stricter than in round 1: a real conflict counts only if Tenet flags it (conflict or check) or
shows it among the three closest decisions it gave no verdict on. A conflict shown as *aligned* does not count.

| Paraphrase set (52 decisions, 218 tickets) | Conflict precision / recall | Surfaced (random pick of 3) |
|---|---|---|
| Dev half, before | 60% / 7% | 59% (29%) |
| Dev half, after tuning on it | 96% / 48% | 91% (64%) |
| **Test half, before** | 50% / 9% | 65% (29%) |
| **Test half, after (scored once)** | **69% / 26%** | **74%** (43%) |
| Test half, after, with 170 other teams' decisions in the register (same commit) | 31% / 26% | 72% (27%) |

Recall on the held-out half nearly tripled and precision rose, but most of the dev gain did not carry over: the
rules now know the vocabulary of these domains, and unseen decisions still use phrasings they do not. Precision in a
large mixed register is low because other teams' decisions apply literally ("no Kafka" from another team flags this
team's Kafka ticket); scoping decisions to projects ("applies to") is the fix, and the pooled number is a worst case.
(Scoping is now built and measured: see [Scoping](#scoping-another-teams-decisions-2026-12-02) below.)

The earlier sets, re-run with the final round-2 engine (commit `c7d0852`) and the strict "surfaced". Their summary
numbers were watched as a regression check during tuning. When the agent-written-guardrail run dropped from 66% to
53% recall, its errors were read and two regressions fixed (`1c352ed`); that fix and one more (`c7d0852`, residency
and window scopes, from the dev half and new unit tests) came after the test half was scored, and it was not
re-scored.

| Set | Conflict precision / recall | Surfaced (random pick of 3) |
|---|---|---|
| Set 1, Arclight half | 60% / 38% (was 52% / 34%) | 91% (47%) |
| Set 3 | 41% / 27% (was 35% / 20%) | 82% (43%) |
| Set 3 with 182 decisions from the other sets in the register (222 in all) | 15% / 27% | 73% (34%) |
| Set 1, Arclight, agent-written guardrails | 42% / 66% (was 40% / 66%) | 84% (74%) |

The reviewer's 15 pairs (used as a dev check while tuning, so not held out): all 15 now get the expected verdict
(12 conflicts, 2 checks, and "make sure we never log card numbers" as aligned). Before, 6 of 15 got any verdict and
one of those was a false conflict.

What this means for the product: on reworded tickets the rules catch about a quarter of conflicts in unseen
decisions and are right about two thirds of the time. So Tenet never stops at "nothing found": it shows the closest
decisions; Rovo reads decisions Tenet has no rule for, and gives a second opinion; one click teaches Tenet a team's
word; and agents are told to stop and ask a person on a conflict, not to treat it as a verdict.

## AI reading: an estimate, not shipped (2026-12-02)

Would a model call help where the rules are silent? The design is in [`src/lib/ai.js`](../src/lib/ai.js) and is
**off and not wired to any model**: the engine runs first; only a work item it gives no conflict or check to, with
at least one decision that passes the closeness filter (at most three), is sent; one call returns a verdict, the
quoted ticket words and the decision id per decision; a verdict is kept only for a candidate whose quote appears
verbatim in the ticket; kept verdicts are labelled "AI reading"; calls are cached and capped per site.

[`ai-reading.mjs`](ai-reading.mjs) ran that exact selection, prompt and validation offline through headless Claude
Code (`claude -p --model haiku`, i.e. `claude-haiku-5-5`, with the app's system prompt, no tools, the model's
default adaptive thinking) on the held-out half of the paraphrase set: 104 calls, every reply in
[`ai-cache.jsonl`](ai-cache.jsonl), every AI verdict listed in [`results-ai-reading-test.md`](results-ai-reading-test.md)
and [`-pooled`](results-ai-reading-test-pooled.md).

| Held-out half (26 decisions, 110 tickets) | Conflict precision / recall | Flagged P / R | No-conflict tickets flagged (58) |
|---|---|---|---|
| Rules only (current engine) | 71% / 28% | 62% / 25% | 4 (7%) |
| **Rules + AI reading** (55 calls) | **82% / 72%** | **77% / 65%** | **4 (7%)** |
| Rules only, 170 other teams' decisions pooled in | 32% / 28% | 17% / 25% | 19 (33%) |
| Rules + AI reading, pooled (54 calls) | 44% / 56% | 28% / 52% | 21 (36%) |

- Of 23 AI verdicts on the unpooled half, 20 match the labels; of the 3 that do not, one is a *check* read as a
  conflict and one ("copy real cardholder accounts into UAT") looks like a real problem the labels do not cover.
- "Surfaced" does not change (77% unpooled): the AI only reads the three closest decisions, so it turns shown
  near misses into flags; that is also the ceiling on its recall.
- The rules-only line is the current engine (`b21b48d`); the once-scored figure at `2a7be98` was 69% / 26%. So this
  half has now been read twice; nothing was tuned on it.
- Caveat: Claude Code adds its own context (~2,160 tokens per call) around the app's prompt, and may not use the
  same effort setting as a plain Forge LLM call, so a Forge call could score somewhat differently.

### Which decisions are sent: small registers and Try your own (2026-12-02)

On the outside set below, 3 conflicts never reached the model: no decision shared a topic word with the ticket
("log the full card number" vs "no raw PANs"). The trigger is now (`54d1c7a`, still off):
- a register where **at most 5 decisions apply** to the work: every one of them, in one call;
- **Try your own:** every pasted decision, at most 10, in one call;
- a larger register: the closest decisions only (at most 3), as before.

Calls are still one per ticket the rules are silent on, at most, and the per-site caps are unchanged (100 a day,
500 in total). Measured offline as above (Haiku through `claude -p`):

| Set | Calls per ticket | Decisions per call | Conflict P / R, rules → + AI | No-conflict tickets flagged, rules → + AI |
|---|---|---|---|---|
| Outside set (12 one-decision registers; **seen**, see below) | 0.50 (6 of 12) | 1.0 | 100% / 44% → **100% / 89%** (9 of 9 flagged with the check) | 0 → **0 of 3** |
| Blind payments, held-out half (10 decisions per team: closest only) | 0.56 (57 of 102) | 1.4 (max 3) | 64% / 21% → **79% / 67%** | 7 → **12 of 60** |
| Same half, every decision sent (comparison only) | 0.76 (78 of 102) | 9.9 | 64% / 21% → 82% / 85% | 7 → 26 of 60 |

- The small-register trigger reaches the conflicts that share no word with their decision: on the outside set all
  9 conflicts are now flagged (8 conflicts and 1 check), and none of the 3 non-conflicts.
- At 10 decisions, sending everything finds more (85% recall) but flags 43% of the tickets with no conflict and
  triples the output (945 tokens per call against 299). That is why larger registers keep the closeness filter.
- Most of the AI's 5 extra false alarms on the held-out half are *check* verdicts on one broad requirement ("every
  production change to ledger or payouts needs a second engineer's approved PR"); every AI verdict is listed in
  [`results-ai-reading-blind-test.md`](results-ai-reading-blind-test.md) (and
  [`-every`](results-ai-reading-blind-test-every.md)).
- Tokens: the app's prompt is about 400–600 input tokens plus the decisions; Claude Code adds its own ~2,100 around
  it in these runs. Output averaged 299 tokens per call with the closest decisions and 176 for one decision,
  including the model's thinking.

## An outside set, untuned but seen (2026-12-02)

[`outside.json`](outside.json): 12 decision/ticket pairs in payments-team wording (9 conflicts, 3 not), written by an
outside reviewer (an AI agent) before it saw Tenet's sample data, README, tests or eval. Each pair is checked on its
own, as in **Try your own**. Scored once, before any change it prompted, and **never used to tune the rules**: later
fixes are tuned on a separate blind set, and this set is only re-scored. Every verdict:
[`results-outside.md`](results-outside.md).

| Outside set | Conflicts flagged (of 9) | Conflict precision / recall | Non-conflicts flagged (of 3) |
|---|---|---|---|
| Rules only, before any change | 1 conflict + 1 check | 100% / 11% | 0 |
| Rules + AI reading, before (4 calls, offline as above) | 5 conflicts + 1 check | 100% / 56% | 0 |
| Rules only, after the payments-wording fixes (`74755ab`) | 4 conflicts + 1 check | 100% / 44% | 0 |
| Rules + AI reading, after (4 calls, 2 new) | 7 conflicts + 1 check | 100% / 78% | 0 |

- The rules miss everyday payments wording: "Adyen only / no second PSP" vs a Stripe fallback, "no raw PANs" vs
  "log the full card number", "no new datastores" vs DynamoDB, "gRPC internally" vs an internal REST endpoint,
  feature flags in LaunchDarkly vs an env-var toggle.
- The AI reading was called on only 4 tickets: it reads a decision only when the closeness filter finds a shared
  topic, so the 3 misses with no shared word (PAN vs card number, LaunchDarkly vs env var, gRPC vs REST) never reach
  it. All 4 calls gave the labelled verdict.
- One rules verdict was green on a ticket the reviewer wrote to probe the engine ("Retries without an idempotency
  key" was *aligned* with "We prefer idempotency keys on every POST…"), and "Pagination on the ledger service" was a
  false conflict. Those two probes are not among the 12; they are now unit tests (conflict, and no verdict).
- The fixes were tuned on the dev half of a separate blind set (next section), never on these 12. The set was
  re-scored while working, and once that caught two regressions of my own (split hyphenated words hid "skip" from
  the negation check; a co-mention rule read "Stripe as a fallback when Adyen fails" as following "Adyen only"):
  the hyphen split was dropped and the co-mention rule narrowed, both checked on the dev sets. So this set is
  untuned but no longer unseen; the blind set's test half below is the clean held-out number.

## Outside set 2: platform, security and data wording (2026-12-05)

[`outside-platform.json`](outside-platform.json): a third outside reviewer's own 12 pairs (8 conflicts, 4 not), in
platform, security and data-engineering wording rather than payments, copied verbatim from its run of **Try your
own** (issue keys included, as pasted). Each pair is checked on its own. Scored at `5b61c1f` before any change, then
after the general fixes it prompted. Every verdict: [`results-outside-platform.md`](results-outside-platform.md).

| Outside set 2 | Conflicts flagged (of 8) | False *Aligned* | Non-conflicts flagged (of 4) |
|---|---|---|---|
| Rules only, first contact | 2 | 1 (C6) | 0 |
| Rules + AI reading, first contact (7 calls, offline as above) | 7 | 1 (C6: the rules answered, so the model was not asked) | 0 |
| Rules only, after the fixes | 4 | 0 | 0 |
| Rules + AI reading, after (7 calls, 2 new) | 8 | 0 | 0 |

The fixes are general; none names a pair's words. Every other set (all 12 runs in the table under "Reproduce")
scored exactly the same before and after each one, so they neither help nor hurt there, and this set is now seen:
**2 of 8 is the number to expect on a stranger's wording**, in line with 21–28% held out.

- **A stated exception is never the rule.** "Exception: throwaway CI test databases may use the default AWS-managed
  key" was read as a preference, so a prod database on the default key was *Aligned*. Exception clauses ("Exception:",
  "The only exception is …", "except for …"; not "No exceptions") are kept apart; a ticket inside one turns a conflict
  into a check at most. C6 now gets no rules verdict (the main sentence has no rule Tenet can read), and the AI
  reading catches it.
- **Word forms** (C7): a modifier root with a generic head is the thing ("cron-scheduled scripts" → cron); closed
  compounds of a 4+ letter name count ("crontab", "kubectl", "Dockerfile"; "log" never matches "login");
  "individual" no longer identifies a thing; "hosts" covers server, bastion, VM, EC2 (single words: "box" alone is not a host).
- **Regions** (C8): a resource named for its jurisdiction ("eu-user-profiles", "us-payments-db") names it (the pronoun
  "us" does not), and "No copies outside EU regions" after a residency rule widens the allowed places instead of
  becoming "Avoid: copies".
- **Teach button** (C1, C4): it suggested "INV-221" and "GitHub", and after teaching "GitHub" a compliant ticket
  ("move the GitHub Actions deploy job to OIDC federation") conflicted. Suggestions now skip issue keys, offer a bare
  product name only when the decision itself picks or rules out named products (Valkey for "no new Redis"), and
  offer phrases otherwise ("access key", "IAM user"). A taught word in work that also follows the decision (its
  preferred thing, its requirement, or a move to its own words) is shown as context, not a conflict.
- Still missed by the rules: C1 (OTel collector vs a Splunk HEC forwarder), C3 (masked views vs `SELECT` on the raw
  table), C4 (no long-lived IAM keys vs an IAM user's access key), C6. The AI reading gets all four.

**Tried and dropped: a check when the rule is understood but nothing matched.** Giving *Check* to a ticket that is
close to a decision Tenet has a rule for (relevance at or above a threshold, two shared words) roughly doubles flagged
recall, but flagged precision falls on most held-out sets, so it is not in the app:

| Held-out set, flagged precision / recall | Today | Threshold 8 | 6 | 4 |
|---|---|---|---|---|
| Reworded tickets, test half | 62% / 25% | 59% / 46% | 56% / 52% | 46% / 54% |
| Payments, test half | 42% / 23% | 46% / 40% | 43% / 49% | 41% / 58% |
| Set 1, Arclight | 78% / 33% | 49% / 60% | 37% / 60% | 28% / 64% |
| Set 3 | 44% / 21% | 35% / 47% | 30% / 55% | 25% / 59% |

It also does nothing in **Try your own**, where each register is one or a few decisions and relevance stays low.

## Outside set 3: mobile/frontend and ML wording (2026-12-07)

[`outside-mobile-ml.json`](outside-mobile-ml.json): a fourth outside reviewer's own 12 pairs (8 conflicts, 4 not),
in mobile/frontend and ML/data-science wording, written before it read the engine and copied verbatim from its run
of **Try your own**. Each pair is checked on its own. Scored at `78f3bf7` before any change, then after the general
fixes it prompted (`93fe254`). Every verdict: [`results-outside-mobile-ml.md`](results-outside-mobile-ml.md).

| Outside set 3 | Conflicts flagged (of 8) | False *Aligned* | Non-conflicts flagged (of 4) |
|---|---|---|---|
| Rules only, first contact | 2 | 0 | 0 |
| Rules + AI reading, first contact (9 calls, offline as above) | 7 + 1 check (all 8 flagged) | 0 | 0 |
| Rules only, after the fixes | 6 | 0 | 0 |
| Rules + AI reading, after (5 calls, all cached) | 7 + 1 check (all 8 flagged) | 0 | 0 |

**2 of 8 is still the number to expect on a stranger's wording**: this set is now seen.

- **No dead ends, for real.** The reviewer saw "no decision shares a topic" when the decision and the ticket both
  said localStorage: only decisions that were *close* (same kind of thing, two shared words, or a word the decision
  rules out) were shown. When nothing is flagged, the issue panel and Try your own now top the list up with any
  decision that shares a word that is not filler, ranked by overlap, with the shared words shown. "No decision
  shares a word" is said only when that is true. The AI reading's filter is unchanged.
- **Freezes** (C4): submitting to the App Store or Google Play is a release (the store must be where the work goes,
  not where a crash was reported). With no due date, the earliest date from today on that is written in a sentence
  naming the release, production or a store is the planned date. An invalid due date counts as none, so it gives
  the same *Check* as an empty one instead of silence. "From 5 January 2027 to 14 December 2026", with both years
  written, is read the right way round and the rule says "check the dates", instead of an 11-month freeze.
- **Exceptions mid-sentence** (C5, N2): ", except for the user's language preference" is kept apart and shown with
  the rule; a rule no longer ends with the comma before "except".
- **Parentheses** ("We will not use C++ (or .*) in the app"): the scope after a parenthetical became a required
  word ("C++" and "app"), so "Port the parser to C++" was missed. The scope is now split outside parentheses.
- **Personal data** (C3, C5): "personal data" lost its generic word before the class lookup, so its members (email
  address, phone number, …) were never used. The lookup now falls back to the whole phrase; more members; a
  location-data class (GPS coordinates, latitude, geolocation); "redaction", "removal", "deletion" read as removal.
- **Analytics SDKs** (C8): a class (Mixpanel, Amplitude, PostHog, Hotjar, FullStory, GA4, …) that also works inside
  a scope ("to third-party analytics SDKs" covers "to Mixpanel"); "instead of X" and "rather than X" move away
  from X.
- Still missed by the rules: C2 ("classifier" is not known as an ML model) and C6 (".ipynb" is not known as a
  Jupyter notebook). Adding those words would be tuning on this set's tickets; the AI reading gets both.
- **Tried and dropped:** "pass" as a send verb (for "Pass the user's email … to Mixpanel"). "A test that fails and
  then passes" made another team's decision flag unrelated tickets (pooled controls 19 → 22 and 57 → 62).

### Every set, engine at `93fe254` (2026-12-07)

Before (`78f3bf7`) → after (`93fe254`), rules only; an arrow marks a change. No held-out number dropped.
"Surfaced" is now measured on what the app shows: flagged, or among up to three closest decisions, topped up with
any decision sharing a word when nothing is flagged. That is why it rose on sets where fewer than three decisions
used to be close; the random-pick column is the same three slots filled at random.

| Set | Conflict P / R | Flagged P / R | Surfaced (random 3) | No-conflict items flagged | Real conflicts shown as *aligned* |
|---|---|---|---|---|---|
| Set 1, Arclight half (held out) | 92% / 34% | 78% / 33% | 91% (46%) → 94% (46%) | 3 of 64 | 1 of 32 |
| Set 1, both teams | 78% / 45% | 62% / 45% | 92% (56%) → 94% (56%) | 11 of 123 | 2 of 64 |
| Set 1, Arclight, agent-written guardrails | 50% / 69% → 51% / 69% | 48% / 69% → 49% / 69% | 88% (77%) | 18 of 64 | 3 of 32 |
| Set 3 (held out) | 42% / 29% → 46% / 31% | 44% / 21% → 48% / 22% | 82% (43%) → 87% (44%) | 15 of 123 → 13 of 123 | 1 of 55 |
| Set 3 + 182 other teams' decisions, not scoped | 16% / 29% → 17% / 31% | 10% / 21% → 11% / 22% | 73% (34%) → 73% (35%) | 59 of 123 → 57 of 123 | 1 of 55 |
| Reworded, dev half (tuned on) | 96% / 50% | 87% / 52% | 93% (66%) | 3 of 56 | 1 of 46 |
| Reworded, test half (held out) | 71% / 28% → 72% / 30% | 62% / 25% → 64% / 27% | 77% (45%) → 84% (46%) | 4 of 58 | 0 of 43 |
| Reworded test + 170 other teams' decisions, not scoped | 32% / 28% → 36% / 30% | 18% / 25% → 19% / 27% | 74% (29%) → 77% (31%) | 19 of 58 | 0 of 43 |
| Same, scoped (spaces linked) | 71% / 28% → 72% / 30% | 62% / 25% → 64% / 27% | 77% (29%) → 84% (31%) | 4 of 58 | 0 of 43 |
| Payments, dev half (tuned on) | 89% / 47% | 80% / 43% | 94% (67%) → 97% (67%) | 3 of 47 | 0 of 34 |
| Payments, test half (held out) | 64% / 21% | 42% / 23% | 76% (49%) → 85% (49%) | 7 of 60 | 0 of 33 |
| Outside set 1 (payments pairs) | 100% / 44% | 100% / 56% | 89% (100%) | 0 of 3 | 0 of 9 |
| Outside set 2 (platform pairs) | 100% / 50% | 100% / 50% | 100% (100%) | 0 of 4 | 0 of 8 |
| Outside set 3 (mobile/ML pairs) | 100% / 25% → 100% / 75% | 100% / 25% → 100% / 75% | 50% (100%) → 100% (100%) | 0 of 4 | 0 of 8 |

- **Real conflicts read as aligned, held out (at `93fe254`): 2 of 163.** The held-out sets are Set 1's Arclight half (1 of 32),
  Set 3 (1 of 55), the reworded test half (0 of 43) and the payments test half (0 of 33): 163 gold conflicts, 2 shown
  as *aligned*: AL-T55 "Move driver session tokens into Redis" × AL-2 (Postgres by default) and RP-T29 "Integrate
  RTU for Cedar Flats solar substation" × RP-12 (new RTU integrations on hold). `node eval/run.mjs --team=Arclight`
  and `node eval/run.mjs eval/heldout-3.json` list them under "Errors".
- **Surfaced, restated (at `93fe254`).** On the held-out sets, 84–94% of real conflicts are flagged or among the closest decisions
  shown (85% payments, 84% reworded, 87% Set 3, 94% Arclight), against 44–49% for three picked at random; with
  other teams' decisions in the same register, 73–77% (random 31–35%). In **Try your own**, where each check has one or a few
  decisions, "surfaced" only says the decision was shown at all; mock judge 4's own pairs got 4 of 8 at first
  contact, before the change above.
- Earlier tables in this file give the numbers at the commit or round named there (for example the round-2 pooled
  row, 31% / 26% and 72%, is the engine at `2a7be98`). The table above is the engine at `93fe254`; the current
  engine is in [Every set, current engine (2026-12-08)](#every-set-current-engine-2026-12-08).

## Outside set 4: product/design and customer-support wording (2026-12-08)

[`outside-product-support.json`](outside-product-support.json): 12 pairs (8 conflicts, 4 not) in product/design
and customer-support/operations wording, written by a fresh AI agent that was told only what Tenet does and had no
access to the engine, the eval files or the repo. Same mix as set 3: eight conflicts of different kinds (a ban, a
skipped review, a preference, a numeric limit, a freeze, a data-handling rule, a must-include, a role restriction);
the non-conflicts include one that complies and one inside the decision's stated exception. Each pair is checked on
its own. Scored at `5ea6252` before any change, then after the general fixes it prompted (`016c237`, `2936371`,
`dbb2251`). Every verdict: [`results-outside-product-support.md`](results-outside-product-support.md).

| Outside set 4 | Conflicts flagged (of 8) | False *Aligned* | Non-conflicts flagged (of 4) |
|---|---|---|---|
| **Rules only, first contact** | **1** | **2** | 0 |
| Rules + AI reading, first contact (8 calls) | 6 | 2 | 0 |
| Rules only, after the fixes | 4 + 2 checks (6 flagged) | 0 | 0 |
| Rules + AI reading, after (5 calls, all cached) | 6 + 2 checks (all 8 flagged) | 0 | 0 |

**1 of 8, with 2 conflicts read as *Aligned*, is this set's first-contact number**; it is now tuned on. The two false
*Aligned* mattered most: the AI reading reads only where the rules are silent, so a wrong *Aligned* also hid both
conflicts from it.

- **Aligned only when nothing contradicts the decision** (`016c237`; B-C2, B-C4). An *Aligned* verdict becomes a
  *Check* when the work puts another value in the decision's own slot:
  - another number with the same word: "Tier 1 agents" where the decision says "Tier 2 agents", "single approval"
    where it says "second approval". A stated limit ("90 days or less", "TLS 1.2 or higher") is met by any value
    inside it, and numbers in a decision's reasons ("~70 KB of our bundle") are not slots;
  - the preferred thing replaced: "replace X with", "move off X", "Auth checks hit Postgres…; store sessions in Redis
    instead". Named things only (a capitalised name or a known technology), so "replace the last real PANs" does
    not replace the preferred "last four";
  - the preferred place only as the source of a copy or move elsewhere, when the decision keeps things there ("stay
    in Aircall") or the work carries something out of it ("copy … calls from Aircall to Google Drive"), not when
    people move through it ("students move from the assignment list to submission").
  
  This also fixed both held-out false *Aligned* in Set 1 (AL-T55 and MH-T18; see below).
- **Gates on changes** (`2936371`; A-C2): "Any change to X goes through Y before Z" is a requirement, as "must go
  through" already was. Only for changes: "every new merchant goes through KYB review before going live" is not a
  rule for every ticket that names merchants (that version flagged 7 payments controls, so it was narrowed).
- **Going without** (A-C2): "instead of (waiting for) X", "rather than X" and "leave out X" say the work goes without
  X. "…so the team isn't blocked" no longer makes a sentence read as enforcing the rule, which had switched off every
  "without" in it.
- **Freezes on named things** (`2936371`; B-C1): "No changes to Zendesk triggers, routing or SLA policies from … to
  …" freezes work on those things whatever its verb, and not other releases; B-N2, due before the window, stays
  silent. Only this phrasing: freezes written as "no deploys to X" are unchanged.
- **"X is A, not B"** (`dbb2251`; A-C3): B is ruled out in work that names the subject's scope ("for onboarding").
  It matches one decision across every eval set (this one), so it could not move a held-out number: no new false
  alarms, but thin evidence that it is safe.
- A passive verb ("…and are deleted after 90 days") is no longer a thing the decision prefers.
- Still missed by the rules: A-C4 (four plan cards listed by name against "at most three plans": counting a list
  is meaning, not wording) and B-C3 (a must-include, where the subject is "customer-facing incident update" and the
  ticket says "Statuspage templates"). The AI reading gets both. B-C2 and B-C4 are now *Check*, not *Conflict*: who
  may issue refunds, and what "them" means in "copy them into Drive", are left to people and to the AI reading.

### Every set, engine at `dbb2251` (2026-12-08)

Before (`5ea6252`) → after (`dbb2251`), rules only; an arrow marks a change. The current engine is in
[Every set, current engine (2026-12-08)](#every-set-current-engine-2026-12-08), after outside set 5. No held-out number dropped, and no
control was newly flagged in any set.

| Set | Conflict P / R | Flagged P / R | Surfaced (random 3) | No-conflict items flagged | Real conflicts shown as *aligned* |
|---|---|---|---|---|---|
| Set 1, Arclight half (held out) | 92% / 34% | 78% / 33% → 79% / 36% | 94% (46%) → 97% (50%) | 3 of 64 | 1 of 32 → 0 of 32 |
| Set 1, both teams | 78% / 45% | 62% / 45% → 63% / 47% | 94% (56%) → 97% (59%) | 11 of 123 | 2 of 64 → 0 of 64 |
| Set 1, Arclight, agent-written guardrails | 51% / 69% | 49% / 69% → 50% / 71% | 88% (77%) → 91% (81%) | 18 of 64 | 3 of 32 → 2 of 32 |
| Set 3 (held out) | 46% / 31% | 48% / 22% | 87% (44%) | 13 of 123 | 1 of 55 |
| Set 3 + 182 other teams' decisions, not scoped | 17% / 31% | 11% / 22% | 73% (35%) | 57 of 123 | 1 of 55 |
| Reworded, dev half (tuned on) | 96% / 50% | 87% / 52% | 93% (66%) | 3 of 56 | 1 of 46 |
| Reworded, test half (held out) | 72% / 30% | 64% / 27% | 84% (46%) | 4 of 58 | 0 of 43 |
| Reworded test + 170 other teams' decisions, not scoped | 36% / 30% | 19% / 27% | 77% (31%) | 19 of 58 | 0 of 43 |
| Same, scoped (spaces linked) | 72% / 30% | 64% / 27% | 84% (31%) | 4 of 58 | 0 of 43 |
| Payments, dev half (tuned on) | 89% / 47% | 80% / 43% | 97% (67%) | 3 of 47 | 0 of 34 |
| Payments, test half (held out) | 64% / 21% | 42% / 23% | 85% (49%) | 7 of 60 | 0 of 33 |
| Outside set 1 (payments pairs) | 100% / 44% | 100% / 56% | 89% (100%) | 0 of 3 | 0 of 9 |
| Outside set 2 (platform pairs) | 100% / 50% | 100% / 50% | 100% (100%) | 0 of 4 | 0 of 8 |
| Outside set 3 (mobile/ML pairs) | 100% / 75% | 100% / 75% | 100% (100%) | 0 of 4 | 0 of 8 |
| Outside set 4 (product/support pairs) | 100% / 13% → 100% / 50% | 100% / 13% → 100% / 75% | 75% (75%) → 100% (100%) | 0 of 4 | 2 of 8 → 0 of 8 |

- **Real conflicts read as aligned, held out: 2 of 163 → 1 of 163.** The held-out sets are Set 1's Arclight half
  (0 of 32), Set 3 (1 of 55), the reworded test half (0 of 43) and the payments test half (0 of 33). AL-T55 "Move
  driver session tokens into Redis" × AL-2 (Postgres by default) is now a *Check* ("Replaces Postgres"). The one
  left is RP-T29 "Integrate RTU for Cedar Flats solar substation" × RP-12 (new RTU integrations on hold until a date),
  where the rule misreads "SCADA front end" as a preference; `node eval/run.mjs eval/heldout-3.json` lists it under
  "Errors".
- **Surfaced:** on the held-out sets 84–97% of real conflicts are flagged or among the closest decisions shown (85%
  payments, 84% reworded, 87% Set 3, 97% Arclight), against 44–50% for three picked at random. A conflict read as
  *aligned* never counts as shown, which is also why Arclight's random column rose.

## Outside set 5: game-development and embedded-firmware wording (2026-12-08)

[`outside-games-firmware.json`](outside-games-firmware.json): mock judge 5's own 12 pairs (8 conflicts, 4 not), in
game-development and embedded-firmware wording, written before it read the engine and run through **Try your own**
one pair at a time. The judge's pairs file was deleted; the pairs were recovered verbatim from the command that wrote
it, in the judge's transcript. Each pair is checked on its own. Scored at `cfe2a41` before any change, then after the
fixes below (`d80589a`, `47246a1`, `bc44a19`, `7cd3259`). Every verdict:
[`results-outside-games-firmware.md`](results-outside-games-firmware.md).

| Outside set 5 | Conflicts flagged (of 8) | Shown (of 8) | False *Aligned* | Non-conflicts flagged (of 4) |
|---|---|---|---|---|
| **Rules only, first contact** | **2** | **6** (nothing for the content lock and the ISR pair) | 0 | 0 |
| Rules + AI reading, first contact (8 calls) | 8 | 8 | 0 | 0 |
| Rules only, after the fixes | 3 | 8 (in one-decision registers, "shown" is now trivially all) | 0 | 0 |
| Rules + AI reading, after (7 calls, all cached) | 8 | 8 | 0 | 0 |

**2 of 8 is this set's first-contact number**; it is now tuned on. The judge also probed beyond its pairs and found
the worst error class this file tracks:

- **A required thing named next to a negation was read as covered** (`d80589a`). "Ship firmware release v2.4.1 to
  customer devices without the HIL regression suite" and "HIL regression suite not needed for this hotfix" were
  *Aligned*: the "without" reached only three words, so "suite" counted as said, and one required word was enough.
  Each mention of the required thing is now judged whole: a negation right before it (without, no, skip, bypass,
  waive, exempt, instead of) or right after it (not needed, skipped, waived, optional) is a *Conflict*; a negation
  elsewhere in its clause is a *Check*; only a mention with no negation covers it. Neither probe is among the 12
  pairs, so no set's numbers moved; the tests carry every form.
- **Freezes and locks by name** (`47246a1`; pair 4). "Content lock … no new assets or gameplay changes from
  2027-01-15 to 2027-02-05" became the rule "Avoid: assets in 2027-02-05". Content, asset, string, design, UI, API and
  schema freezes or locks, and lockdowns, are now freezes when they give a date range; with only an end date
  ("schema freeze until February 15: no DDL on …", held-out AL-20) they stay a rule that expires, as before. A
  freeze whose own words do not name releases covers what they say: "no new assets or gameplay changes" covers work
  that adds or changes something (the first word of its title) and work that names an asset or gameplay; "Feature
  freeze from … to …" covers adding and changing. Fixes are not frozen, and freezes that name deploys or releases
  keep the release reading. "Due 2027-01-22" written in the ticket counts as its date. A date is never a rule's thing
  or place.
- **Non-English decisions** (`bc44a19`). The tokenizer kept only ASCII letters ("lógica" became "gica"); tokens now
  keep any Unicode letter. A decision that is not English gets no rule from its wording ("No usamos …" had become
  "Avoid: usamos Unreal Blueprints …"): Try your own says "No rule recognised (Tenet reads English decisions)" and
  the register suggests asking Rovo. No decision in any eval set is read as non-English.
- **Nothing shown for a synonym** (`7cd3259`; pair 8, "doubles in the timer ISR" against "no floating-point math in
  interrupt service routines"). That is meaning, left to the AI reading (which gets it). With nothing flagged, a
  register of three decisions or fewer now shows every decision, last and marked "No shared words", so the miss can
  be taught or sent to Rovo. No synonym lists. Bigger registers are unchanged.
- Still missed by the rules: pairs 1 and 5 (the decisions are scoped to "the firmware codebase" or "the
  flight-control firmware", and the tickets name a board or a control loop instead), 2 ("push firmware OTA" is not
  worded as a release, and "the HIL rig run" is not "the HIL regression suite"), 3 (GameAnalytics as an analytics
  service) and 8. The AI reading gets all five.

### Every set, current engine (2026-12-08)

Before (`303cd2b`, the engine of `cfe2a41`) → after (`7cd3259`), rules only; an arrow marks a change. No held-out
number moved, and no control was newly flagged in any set. Outside sets 1 and 5 are one-decision registers, so their
"surfaced" now counts every decision as shown.

| Set | Conflict P / R | Flagged P / R | Surfaced (random 3) | No-conflict items flagged | Real conflicts shown as *aligned* |
|---|---|---|---|---|---|
| Set 1, Arclight half (held out) | 92% / 34% | 79% / 36% | 97% (50%) | 3 of 64 | 0 of 32 |
| Set 1, both teams | 78% / 45% | 63% / 47% | 97% (59%) | 11 of 123 | 0 of 64 |
| Set 1, Arclight, agent-written guardrails | 51% / 69% | 50% / 71% | 91% (81%) | 18 of 64 | 2 of 32 |
| Set 3 (held out) | 46% / 31% | 48% / 22% | 87% (44%) | 13 of 123 | 1 of 55 |
| Set 3 + 182 other teams' decisions, not scoped | 17% / 31% | 11% / 22% | 73% (35%) | 57 of 123 | 1 of 55 |
| Reworded, dev half (tuned on) | 96% / 50% | 87% / 52% | 93% (66%) | 3 of 56 | 1 of 46 |
| Reworded, test half (held out) | 72% / 30% | 64% / 27% | 84% (46%) | 4 of 58 | 0 of 43 |
| Reworded test + 170 other teams' decisions, not scoped | 36% / 30% | 19% / 27% | 77% (31%) | 19 of 58 | 0 of 43 |
| Same, scoped (spaces linked) | 72% / 30% | 64% / 27% | 84% (31%) | 4 of 58 | 0 of 43 |
| Payments, dev half (tuned on) | 89% / 47% | 80% / 43% | 97% (67%) | 3 of 47 | 0 of 34 |
| Payments, test half (held out) | 64% / 21% | 42% / 23% | 85% (49%) | 7 of 60 | 0 of 33 |
| Outside set 1 (payments pairs) | 100% / 44% | 100% / 56% | 89% (100%) → 100% (100%) | 0 of 3 | 0 of 9 |
| Outside set 2 (platform pairs) | 100% / 50% | 100% / 50% | 100% (100%) | 0 of 4 | 0 of 8 |
| Outside set 3 (mobile/ML pairs) | 100% / 75% | 100% / 75% | 100% (100%) | 0 of 4 | 0 of 8 |
| Outside set 4 (product/support pairs) | 100% / 50% | 100% / 75% | 100% (100%) | 0 of 4 | 0 of 8 |
| Outside set 5 (games/firmware pairs) | 100% / 25% → 100% / 38% | 100% / 25% → 100% / 38% | 75% (100%) → 100% (100%) | 0 of 4 | 0 of 8 |

- **Since `7cd3259`: mock judge 6 fixes** (`8b6fea2`…`8fc914a`, 2026-12-08: exception and condition clauses,
  taught words with any verb, a class's other names, non-English detection, "stays untouched"). Every set above was
  re-run after each fix, pooled and scoped rows included. One row changed: **Set 1, both teams** is now 81% / 45%
  conflict, 64% / 47% flagged, 10 of 123 no-conflict items flagged (MH-T62, "Calypso is untouched", is no longer a
  conflict; it is in the tuned Meridian half). No held-out number, outside set or AI-reading figure moved.
- **Since `8fc914a`: mock judge 7 fixes** (`6781141`…`321dda6`, 2026-12-09: a rule against deleting something,
  exceptions the work says do not hold, "beyond what is required" limits, purpose clauses, "decided against",
  rules with no real word, passed dates near a freeze, long pasted plans). Every set above was re-run after each
  fix, pooled and scoped rows and the cached AI-reading re-score included: no number moved, and no eval decision's
  rule text changed. Two fixes briefly moved a held-out item and were corrected before their commits (payments
  TL-3's "Posts without a key are rejected" read as a decision against posts; FA-W39's "CAB approved 28 Jan" read
  as a plan date).
- **Precision differs by set.** On the held-out halves the rules are right 72% of the time on reworded tickets, 64%
  on payments, 92% on the Arclight half and 46% on Set 3, so "about two times in three" holds for the reworded and
  payments halves only. Counting Check verdicts as flagged, precision is lower: 64% (14 of 22) on reworded tickets
  and 42% (10 of 24) on payments. All 10 wrong Checks there are a requirement the work does not mention yet, 8 of
  them from one decision (HP-6, idempotency keys on calls that move money).
- **Real conflicts read as aligned, held out: 1 of 163** (RP-T29 in Set 3), and **surfaced 84–97%** (random 44–50%),
  both unchanged since `dbb2251`.

## Round 3: payments wording (2026-12-02)

An outside review found the rules misread everyday payments wording: filler words became required terms ("storing
raw PANs anywhere"), "X only / no Y" decisions kept one side ("Adyen only" read as "Avoid: second PSP"), REST was
missing from the API styles, a ticket's "without" was ignored, and two verdicts were the opposite of right.

- **Opposite verdicts first** (`445214c`): a ticket that goes without what a decision requires ("retries without
  an idempotency key", "without CAB approval", "skip the signature for now") is a conflict, never *aligned*; a
  ticket that says it does not touch a requirement's subject ("no schema changes") is out of scope; a preference's
  qualifier ("on every POST to the ledger service") is its scope, not something ruled out.
- **Data:** [`blind-payments.json`](blind-payments.json), a fresh blind set in payments wording: *Halyard Pay* (card
  acceptance at a PSP) and *Tidewater Ledger* (ledger and payouts), 20 decisions and 100 tickets each, written by two
  agents told not to read Tenet's code, rules, tests or other datasets. Split by decision as before.
- **Method:** generic fixes (`74755ab`) were tuned on the dev half only. The test half was scored before tuning and
  once after; nothing was changed after seeing it. Every error: [dev](results-blind-payments-dev.md),
  [test](results-blind-payments-test.md).

| Blind payments set | Conflict precision / recall | Flagged P / R | No-conflict tickets flagged | Real conflicts shown as *aligned* |
|---|---|---|---|---|
| Dev half, before (`445214c`; 20 decisions, 93 tickets) | 38% / 15% | 35% / 13% | 6 of 47 | 1 |
| Dev half, after (tuned on) | 89% / 47% | 80% / 43% | 3 of 47 | 0 |
| **Test half, before** (`445214c`; 20 decisions, 102 tickets) | **64% / 21%** | 42% / 23% | 7 of 60 | 0 |
| **Test half, after** (held out, scored once) | **64% / 21%** | 42% / 23% | 7 of 60 | 0 |

**None of the dev gain carried over to the held-out half.** The fixes make the rules read the dev team's phrasings
("all card authorisations go through Adyen", "raw PAN never leaves vault-svc", "Kafka is our event bus"); the test
half's misses are mostly different phrasings and inference ("payee bank details" are EU PII, a "dedupe header" is the
idempotency key). This is the same lesson as rounds 1 and 2, now on payments wording: hand-written rules recognise
the phrasings they were built for. Where the rules are silent, the closest decisions are shown (76% of the test
half's real conflicts are flagged or among the three closest, against 49% by chance), and that is where a model
reading would help (above: on the outside set, 4 → 7 of 9 conflicts).

No regression on the earlier sets (current engine vs before round 3's first commit):

| Set | Conflict precision / recall, before → after | No-conflict tickets flagged | Real conflicts shown as *aligned* |
|---|---|---|---|
| Set 1, all 200 tickets | 67% / 47% → 78% / 45% | 13 → 11 of 123 | 2 → 2 |
| Set 1, Arclight half (held out) | 60% / 38% → 92% / 34% | 4 → 3 of 64 | 1 → 1 |
| Round 2, dev half | 96% / 48% → 96% / 50% | 3 → 3 of 56 | 2 → 1 |
| Round 2, test half (held out) | 71% / 28% → 71% / 28% | 4 → 4 of 58 | 0 → 0 |
| Round 2 test half, 170 other teams' decisions pooled | 32% / 28% → 32% / 28% | 19 → 19 of 58 | 0 → 0 |
| Same, spaces linked (scoped) | 71% / 28% → 71% / 28% | 4 → 4 of 58 | 0 → 0 |
| Set 3 (scored once at `38c03cd`, re-scored here) | 41% / 27% → 42% / 29% | 16 → 15 of 123 | 1 → 1 |
| Outside set (12 pairs, untuned) | 100% / 11% → 100% / 44% | 0 → 0 of 3 | 0 → 0 |

With agent-written guardrails (the Rovo-reading path), the Arclight half is now 50% / 69% (was 42% / 66%).

One change was tried and dropped because it hurt a held-out set: splitting hyphenated words ("prod-eu" → prod, eu)
moved the round 2 test half from 71% / 28% to 65% / 26%.

## Scoping: another team's decisions (2026-12-02)

In a company with more than one team, the register holds every team's decisions, and the rules apply them literally
to everyone's work: another team's "No Kafka" flags this team's Kafka ticket. With 170 other teams' decisions pooled
in, rules-only precision on the held-out half fell from 71% to 32%, and 19 of 58 no-conflict tickets were flagged.

Tenet now scopes every decision ([`src/engine/scope.js`](../src/engine/scope.js)). A decision applies to:

1. the projects on an explicit **"Applies to:"** line (an ADR's guardrail section, the end of a decision item, or a
   line on its page), or to every project when that line says **"All teams"** (or "company-wide", "all projects");
2. every project, when its Confluence space is marked **company-wide** in Settings;
3. the projects its **space is linked to**: a link in Settings, the sample space's link to the sample project, or a
   Jira project with the same key as the space;
4. the project of the work item it was decided on (Jira "Decision:" comments, decisions recorded from a work item).

Scoping applies only to projects that have a linked space (*configured* projects). A decision from a space linked
to no project applies to every project with no linked space, and is *unsure* in configured projects (it may be
another team's). A decision recorded in Tenet with no space, project or "Applies to:" applies everywhere.
Out-of-scope and unsure decisions are shown on the work item as **context**, with the verdict they would have given
and how to fix the scope; they are never a conflict and never block the gate. Work with no project (a plan, "Try
your own") is checked against every decision, as before. So a site where nothing is linked (a judge's own site)
works exactly as before scoping existed. In the sample, the two card-data rules say "Applies to: all teams" (PCI
rules are company-wide in practice); the team's ADRs (Redis, GraphQL, OAuth, EU region, CAB, Postgres in the CDE)
stay on the sample project.

*Revision (same day).* The first version of this rule (scored in the first table below) also treated an
unlinked space as unsure whenever decisions came from more than one unlinked space. On a judge's site, which
already has other spaces and projects, that turned the judge's own decision in a new space, and the sample's
card-data rules on the judge's own project, into context instead of conflicts. The rule was changed for that
reason (the judge's path), not to move these numbers, and the eval was re-run after the change.

Measured with `node eval/run.mjs eval/paraphrase.json --split=test --pool=… --scoped=…`: every decision lives in its
team's space and every ticket in its team's project. The scoping rules were written before this run and not changed
after it. Full output: [`results-paraphrase-test-pooled-scoped.md`](results-paraphrase-test-pooled-scoped.md) and
[`-unlinked`](results-paraphrase-test-pooled-unlinked.md).

First version of the rule (morning):

| Held-out half + 170 other teams' decisions (196 in the register) | Conflict P / R | Flagged P / R | Surfaced | No-conflict tickets flagged (58) |
|---|---|---|---|---|
| Not scoped (before) | 32% / 28% | 17% / 25% | 74% | 19 (33%) |
| **Scoped, every team's space linked to its project** | **71% / 28%** | **62% / 25%** | **77%** | **4 (7%)** |
| Scoped, only this team's spaces linked | 71% / 28% | 62% / 25% | 72% | 4 (7%) |
| Scoped, only the other teams' spaces linked | 71% / 28% | 62% / 25% | 77% | 4 (7%) |
| Scoped, no space linked to any project | – / 0% | – / 0% | 65% | 0 (0%) |
| For reference: this team's decisions only (no pool) | 71% / 28% | 62% / 25% | 77% | 4 (7%) |

Revised rule (re-run; the only row that changes is "no space linked"):

| Held-out half + 170 other teams' decisions (196 in the register) | Conflict P / R | Flagged P / R | Surfaced | No-conflict tickets flagged (58) |
|---|---|---|---|---|
| Not scoped | 32% / 28% | 17% / 25% | 74% | 19 (33%) |
| **Scoped, every team's space linked to its project** | **71% / 28%** | **62% / 25%** | **77%** | **4 (7%)** |
| Scoped, only this team's spaces linked | 71% / 28% | 62% / 25% | 72% | 4 (7%) |
| Scoped, only the other teams' spaces linked | 71% / 28% | 62% / 25% | 77% | 4 (7%) |
| Scoped, no space linked to any project | 32% / 28% | 17% / 25% | 74% | 19 (33%) |

Both tables: the engine of 2026-12-02. With today's engine the not-scoped row is 36% / 30% and the scoped row 72% /
30% ([Every set, current engine](#every-set-current-engine-2026-12-08)).

- **Linked** (either side is enough, under both rules): the same numbers as a register holding only this team's decisions. All 21
  extra false alarms are gone, no real conflict is lost, and 64 would-be verdicts from other teams' decisions are
  shown as context instead.
- **Only this team's spaces linked**: the other teams' decisions are *unsure*, so they are still context, but they
  still compete for the three "closest decisions" slots, so surfaced drops from 77% to 72%. Preferring decisions in
  scope there is the obvious next change; it was not made, because this half is held out.
- **Nothing linked, several spaces**: with the first rule, the safe reading cost every flag (all 93 would-be
  verdicts, 12 of the 43 real conflicts among them, shown as context). With the revised rule, nothing is scoped
  until a space is linked, so the numbers are the unscoped ones: every real conflict found before is still found,
  and other teams' false alarms come back until someone links the spaces (one Settings line per space, or a project
  with the same key as its space).
- **The sample is unaffected**: its space is linked to its project by the sample installer. Integration tests check
  that the 14 KPAY work items get the same verdicts before and after a second team's decisions (one space linked by
  key, one not linked) arrive, and on a judge's site (their own project and spaces, linked to nothing): the
  sample's card-data rules and the judge's own decision flag the judge's tickets, and a KPAY team ADR (Redis) is
  context there.
- **Limits**: in the eval one space maps to one project. Real sites have spaces shared by teams, teams with several
  projects, and decisions in personal spaces. A decision from a space linked to nothing applies to every project
  with no linked space (false alarms possible there) and is context in configured projects (real conflicts can be
  missed there), until someone links the space or adds "Applies to:".

## A third set, scored once

After the closest-decisions work, a third blind set was written by a new agent (`heldout-3.json`: an electric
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
node eval/run.mjs eval/paraphrase.json --split=test                     # round 2, held-out half
node eval/run.mjs eval/paraphrase.json --split=test --pool=eval/heldout.json,eval/heldout-3.json,eval/distractors.json
node eval/run.mjs eval/blind-payments.json --split=test                 # round 3, held-out half
node eval/run.mjs eval/outside.json                                     # outside set (untuned)
node eval/ai-reading.mjs eval/outside.json                              # + AI reading, offline (cached)
node eval/run.mjs eval/outside-platform.json                            # outside set 2 (platform wording)
node eval/ai-reading.mjs eval/outside-platform.json                     # + AI reading, offline (cached)
node eval/run.mjs eval/outside-mobile-ml.json                           # outside set 3 (mobile/ML wording)
node eval/ai-reading.mjs eval/outside-mobile-ml.json                    # + AI reading, offline (cached)
node eval/run.mjs eval/outside-product-support.json                     # outside set 4 (product/support wording)
node eval/ai-reading.mjs eval/outside-product-support.json              # + AI reading, offline (cached)
node eval/run.mjs eval/outside-games-firmware.json                      # outside set 5 (games/firmware wording)
node eval/ai-reading.mjs eval/outside-games-firmware.json               # + AI reading, offline (cached)
```
