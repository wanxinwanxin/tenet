# No-login fallback cut

`video/fallback.mp4` (3:26) is a complete, submittable demo video that needs no browser sign-in. It exists
in case the recording browser is never logged in to Atlassian; the full cut (`video/narration.json`,
`video/demo.mp4`) replaces it when it can be recorded. Nothing here changes the full cut's files.

Every scene is a real run, replayed from the command line and labelled with where it ran:

| Badge | What ran | Scenes |
|---|---|---|
| **Live** | Tenet's deployed functions on the demo site's development install, through the dev-only selftest web trigger (`live.mjs`) | verdicts on KPAY-1, 3, 6, 10; the review gate on KPAY-2 |
| **Local** | Tenet's own code: the panel and evidence text on test copies of Jira and Confluence (`scripts/ui-text`), and `tryOwn()` (`try.mjs`) | the exception and the evidence; the learning loop |
| **Agent** | A real Claude Code session (`claude -p`), with Tenet's SKILL.md, through `bridge.mjs`, a local stdio MCP server that forwards `get-work-brief` and `check-plan` to the development install | KPAY-14 stopped before code |

Cards: the full cut's title, numbers and end cards, plus *How this cut was recorded* and *Not shown in this cut*
(`cards.html`). The narration says what is shown and nothing else; the AI reading is "not in the submitted app".

## Rebuild
From the repository root, at `nice -n 19`, one step at a time. `TENET_DEV_SITE=<site>.atlassian.net` is needed only
for the live captures and the agent session; no file holds it, the web-trigger URL or an account id.
```bash
node video/fallback/capture.mjs                       # runs every command the scenes type; output → video/build/fallback/captures/
# the agent session (its MCP config, with TENET_DEV_SITE in "env", kept outside the repository):
#   {"mcpServers":{"tenet":{"command":"node","args":["<repo>/video/fallback/bridge.mjs"],"env":{"TENET_DEV_SITE":"…","HOME":"…","PATH":"…"}}}}
cd <an empty folder named payments-api> && claude -p "Implement KPAY-14: add a MongoDB cache for card-token lookups in payments-api." \
  --output-format stream-json --verbose --strict-mcp-config --mcp-config <that file> --tools "" \
  --allowedTools "mcp__tenet__get-work-brief" "mcp__tenet__check-plan" --no-session-persistence \
  --append-system-prompt "$(cat <repo>/agent-skills/tenet/SKILL.md)" > <repo>/video/build/fallback/captures/kpay14.jsonl
node video/fallback/render-cards.mjs                  # cards and captions → video/build/fallback/cards/
.venv/bin/python video/fallback/cut.py narrate        # Piper, about 3.5 min of CPU
.venv/bin/python video/fallback/cut.py plan           # timeline, so the terminal scenes follow the narration
node video/fallback/render-terminal.mjs all           # terminal scenes → video/build/fallback/raw/
.venv/bin/python video/fallback/cut.py assemble       # → video/fallback.mp4
```
`live.mjs gate` runs the validator's handler, which records a gate block on KPAY-2 in the app's storage, as a
refused move does. `evaluate` refreshes a work item's stored verdict counts (the JQL property) when they changed,
as opening its panel does; `check` only reads.
