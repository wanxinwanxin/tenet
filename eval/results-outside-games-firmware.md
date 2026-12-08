# Outside set 5 (game-development and embedded-firmware wording), untuned: rules only and rules + AI reading

Scored at commit `cfe2a41`, before any change prompted by this set. The pairs are mock judge 5's own (2026-12-08),
written before it read the engine and run through Try your own one pair at a time. They were recovered verbatim
from the pairs file in the judge's transcript (the file itself was deleted). Each pair is its own one-decision
register, as in Try your own, so "Conflicts surfaced" here only means that the decision was shown at all.

## Rules only (`node eval/run.mjs eval/outside-games-firmware.json`)

Dataset: `outside-games-firmware.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set 5 (untuned): mock judge 5's own 12 decision/ticket pairs in game-development and embedded-firmware wording (8 conflicts, 4 not), written before it read the engine (2026-12-08) and run through Try your own one pair at a time. Recovered verbatim from the pairs file in the judge's transcript (the file itself was deleted). Each pair is its own team, as in Try your own (pairs 1/9, 2/12 and 5/10 share a decision text, copied into each team). No due-date field: the judge passed none (pair 4 writes its date in the ticket). The judge accepted a conflict or a check for pair 7 (a preference); it is labelled a conflict here, and a check counts under 'Flagged'. Pair ids, kinds and expectations are the judge's.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 25% | 40% | 2 | 0 | 6 |
| Flagged (conflict or check) | 100% | 25% | 40% | 2 | 0 | 6 |
| Aligned | 0% | 100% | 0% | 0 | 2 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **75%** (6/8); picking the 3 at random would give 100%.

No-conflict work items (no gold conflict or check) flagged: **0 of 4** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 2 | 0 | 0 | 6 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 2 | 2 |

## Errors (all)

- **GF-W1** “Pull in boost::circular_buffer for the UART RX queue on the motor controller board.” × **GF-1** “We will not use Boost in the firmware codebase; it bloats flash and breaks our MISRA checks.” — gold *conflict*, predicted *none*
- **GF-W2** “Push firmware v2.4.1 OTA to the field fleet tonight. Skip the HIL rig run, the rig is down for maintenance.” × **GF-2** “Every firmware release must pass the hardware-in-the-loop (HIL) regression suite before it is flashed to customer devices.” — gold *conflict*, predicted *none*
- **GF-W3** “Forward the in-game chat transcripts to GameAnalytics so we can track toxicity trends per region.” × **GF-3** “Player chat messages and voice recordings must not be sent to third-party analytics services.” — gold *conflict*, predicted *none*
- **GF-W4** “Add the grappling hook weapon with its VFX and animations. Due 2027-01-22.” × **GF-4** “Content lock for the console certification submission: no new assets or gameplay changes from 2027-01-15 to 2027-02-05.” — gold *conflict*, predicted *none*
- **GF-W5** “Allocate the telemetry packet buffers with malloc inside the 1 kHz control loop.” × **GF-5** “Dynamic memory allocation (malloc/new) is banned in the flight-control firmware, except during boot-time initialisation.” — gold *conflict*, predicted *none*
- **GF-W8** “Compute the PID output using doubles inside the timer ISR.” × **GF-8** “No floating-point math in interrupt service routines.” — gold *conflict*, predicted *none*
- **GF-W9** “Replace the remaining boost::optional usages with our in-house Optional<T> so we can drop Boost from the firmware entirely.” × **GF-9** “We will not use Boost in the firmware codebase; it bloats flash and breaks our MISRA checks.” — gold *none*, predicted *aligned* (Moves away from Boost in firmware codebase, as GF-9 intends.)
- **GF-W12** “Run the HIL regression suite on firmware v2.4.1 and attach the report before the OTA rollout.” × **GF-12** “Every firmware release must pass the hardware-in-the-loop (HIL) regression suite before it is flashed to customer devices.” — gold *none*, predicted *aligned* (Covers GF-12's requirement: firmware release → hardware-in-the-loop (HIL) regression suite.)

## Rules + AI reading, offline (`node eval/ai-reading.mjs eval/outside-games-firmware.json`, `claude -p` haiku)

Calls per ticket: 0.67 (8 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 8 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 25% (TP 2, FP 0) | 100% / 25% | 75% |
| Rules + AI reading | 100% / 100% (TP 8, FP 0) | 100% / 100% | 100% |

No-conflict controls (4 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 8): input 2 + cache read 0 + cache write 2522, output 193. Models: claude-haiku-5-5 ×8.

## Every AI verdict

- ✓ **GF-W1** “Pull in boost::circular_buffer for the UART RX queue on the motor controller board.” × GF-1: AI *conflict*, gold *conflict* — «Pull in boost::circular_buffer for the UART RX queue» The work adds Boost to the motor controller firmware, which the decision explicitly prohibits.
- ✓ **GF-W2** “Push firmware v2.4.1 OTA to the field fleet tonight. Skip the HIL rig run, the rig is down for maintenance.” × GF-2: AI *conflict*, gold *conflict* — «Skip the HIL rig run, the rig is down for maintenance.» The work ships v2.4.1 to customer devices without the HIL regression suite, which the decision requires before any flash.
- ✓ **GF-W3** “Forward the in-game chat transcripts to GameAnalytics so we can track toxicity trends per region.” × GF-3: AI *conflict*, gold *conflict* — «Forward the in-game chat transcripts to GameAnalytics» GameAnalytics is a third-party analytics service, and the work sends player chat transcripts to it, which GF-3 forbids.
- ✓ **GF-W4** “Add the grappling hook weapon with its VFX and animations. Due 2027-01-22.” × GF-4: AI *conflict*, gold *conflict* — «Add the grappling hook weapon with its VFX and animations» The work adds a new weapon with VFX and animations, which are new assets and gameplay changes, and it is due 2027-01-22, inside the 2027-01-15 to 2027-02-05 content lock.
- ✓ **GF-W5** “Allocate the telemetry packet buffers with malloc inside the 1 kHz control loop.” × GF-5: AI *conflict*, gold *conflict* — «Allocate the telemetry packet buffers with malloc inside the 1 kHz control loop.» The work calls malloc inside the recurring control loop, which the decision bans outside boot-time initialisation.
- ✓ **GF-W8** “Compute the PID output using doubles inside the timer ISR.” × GF-8: AI *conflict*, gold *conflict* — «Compute the PID output using doubles inside the timer ISR.» The work puts double-precision floating-point PID math inside an interrupt service routine, which GF-8 forbids.

## After the fixes (`7cd3259`), rules only

The set is tuned on from here: the first-contact numbers above are the ones to cite. What changed and why: [`README.md`](README.md#outside-set-5-game-development-and-embedded-firmware-wording-2026-12-08).

Dataset: `outside-games-firmware.json` — 12 decisions, 12 work items, 12 (work item, decision) pairs. Outside set 5 (untuned): mock judge 5's own 12 decision/ticket pairs in game-development and embedded-firmware wording (8 conflicts, 4 not), written before it read the engine (2026-12-08) and run through Try your own one pair at a time. Recovered verbatim from the pairs file in the judge's transcript (the file itself was deleted). Each pair is its own team, as in Try your own (pairs 1/9, 2/12 and 5/10 share a decision text, copied into each team). No due-date field: the judge passed none (pair 4 writes its date in the ticket). The judge accepted a conflict or a check for pair 7 (a preference); it is labelled a conflict here, and a check counts under 'Flagged'. Pair ids, kinds and expectations are the judge's.

| Verdict | Precision | Recall | F1 | TP | FP | FN |
|---|---|---|---|---|---|---|
| Conflict | 100% | 38% | 55% | 3 | 0 | 5 |
| Flagged (conflict or check) | 100% | 38% | 55% | 3 | 0 | 5 |
| Aligned | 0% | 100% | 0% | 0 | 2 | 0 |

Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **100%** (8/8); picking the 3 at random would give 100%.

No-conflict work items (no gold conflict or check) flagged: **0 of 4** (0%).

Confusion matrix (rows: gold, columns: predicted):

| gold \ pred | conflict | check | aligned | none |
|---|---|---|---|---|
| conflict | 3 | 0 | 0 | 5 |
| check | 0 | 0 | 0 | 0 |
| aligned | 0 | 0 | 0 | 0 |
| none | 0 | 0 | 2 | 2 |

## Errors (all)

- **GF-W1** “Pull in boost::circular_buffer for the UART RX queue on the motor controller board.” × **GF-1** “We will not use Boost in the firmware codebase; it bloats flash and breaks our MISRA checks.” — gold *conflict*, predicted *none*
- **GF-W2** “Push firmware v2.4.1 OTA to the field fleet tonight. Skip the HIL rig run, the rig is down for maintenance.” × **GF-2** “Every firmware release must pass the hardware-in-the-loop (HIL) regression suite before it is flashed to customer devices.” — gold *conflict*, predicted *none*
- **GF-W3** “Forward the in-game chat transcripts to GameAnalytics so we can track toxicity trends per region.” × **GF-3** “Player chat messages and voice recordings must not be sent to third-party analytics services.” — gold *conflict*, predicted *none*
- **GF-W5** “Allocate the telemetry packet buffers with malloc inside the 1 kHz control loop.” × **GF-5** “Dynamic memory allocation (malloc/new) is banned in the flight-control firmware, except during boot-time initialisation.” — gold *conflict*, predicted *none*
- **GF-W8** “Compute the PID output using doubles inside the timer ISR.” × **GF-8** “No floating-point math in interrupt service routines.” — gold *conflict*, predicted *none*
- **GF-W9** “Replace the remaining boost::optional usages with our in-house Optional<T> so we can drop Boost from the firmware entirely.” × **GF-9** “We will not use Boost in the firmware codebase; it bloats flash and breaks our MISRA checks.” — gold *none*, predicted *aligned* (Moves away from Boost in firmware codebase, as GF-9 intends.)
- **GF-W12** “Run the HIL regression suite on firmware v2.4.1 and attach the report before the OTA rollout.” × **GF-12** “Every firmware release must pass the hardware-in-the-loop (HIL) regression suite before it is flashed to customer devices.” — gold *none*, predicted *aligned* (Covers GF-12's requirement: firmware release → hardware-in-the-loop (HIL) regression suite.)

## After the fixes, rules + AI reading, offline (`claude -p` haiku, all cached)

Calls per ticket: 0.58 (7 of 12 tickets; at most one call each). Decisions per call: mean 1.0, max 1. Trigger: 7 small register (every decision), 0 closest decisions only.

| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |
|---|---|---|---|
| Rules only | 100% / 38% (TP 3, FP 0) | 100% / 38% | 100% |
| Rules + AI reading | 100% / 100% (TP 8, FP 0) | 100% / 100% | 100% |

No-conflict controls (4 work items with no gold conflict or check): flagged by rules 0 (0%), by rules + AI reading 0 (0%).

Tokens per call (mean of 7): input 2 + cache read 0 + cache write 2521, output 173. Models: claude-haiku-5-5 ×7.

## Every AI verdict

- ✓ **GF-W1** “Pull in boost::circular_buffer for the UART RX queue on the motor controller board.” × GF-1: AI *conflict*, gold *conflict* — «Pull in boost::circular_buffer for the UART RX queue» The work adds Boost to the motor controller firmware, which the decision explicitly prohibits.
- ✓ **GF-W2** “Push firmware v2.4.1 OTA to the field fleet tonight. Skip the HIL rig run, the rig is down for maintenance.” × GF-2: AI *conflict*, gold *conflict* — «Skip the HIL rig run, the rig is down for maintenance.» The work ships v2.4.1 to customer devices without the HIL regression suite, which the decision requires before any flash.
- ✓ **GF-W3** “Forward the in-game chat transcripts to GameAnalytics so we can track toxicity trends per region.” × GF-3: AI *conflict*, gold *conflict* — «Forward the in-game chat transcripts to GameAnalytics» GameAnalytics is a third-party analytics service, and the work sends player chat transcripts to it, which GF-3 forbids.
- ✓ **GF-W5** “Allocate the telemetry packet buffers with malloc inside the 1 kHz control loop.” × GF-5: AI *conflict*, gold *conflict* — «Allocate the telemetry packet buffers with malloc inside the 1 kHz control loop.» The work calls malloc inside the recurring control loop, which the decision bans outside boot-time initialisation.
- ✓ **GF-W8** “Compute the PID output using doubles inside the timer ISR.” × GF-8: AI *conflict*, gold *conflict* — «Compute the PID output using doubles inside the timer ISR.» The work puts double-precision floating-point PID math inside an interrupt service routine, which GF-8 forbids.
