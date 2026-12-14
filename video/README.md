# Demo video pipeline

The 3:00 video is built from real footage, offline narration and rendered cards. Nothing here is paid or needs keys.
Storyboard: `video-script.md` in the hackathon hub. Spoken words and captions: [`narration.json`](narration.json)
(one source: each line is spoken by Piper and burned in as the caption while it is spoken).

| Scene | Kind | Made by | Needs the login |
|---|---|---|---|
| 2 title, 9 numbers, 10 end | card | `render-cards.mjs` from `scenes/card.html` | no |
| 7 coding agent | terminal | `render-terminal.mjs` from a Claude Code transcript | yes: the Tenet MCP server needs OAuth |
| 1, 3, 4, 5, 6, 8 (7b optional) | browser | `record.mjs <scene>` (Playwright, recording profile) | yes |

## Once
```bash
python3 -m venv .venv && .venv/bin/pip install piper-tts imageio-ffmpeg   # imageio-ffmpeg: static ffmpeg with libx264/aac
mkdir -p video/voice && cd video/voice && \
  curl -LO https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/ljspeech/high/en_US-ljspeech-high.onnx && \
  curl -LO https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/ljspeech/high/en_US-ljspeech-high.onnx.json
cd video && npm install                                                    # Playwright
```
The voice is Piper's `en_US-ljspeech-high` (the LJ Speech dataset is public domain).

## Build
1. `.venv/bin/python video/narrate.py`: one WAV per line (re-speaks only changed lines; about 5 min of CPU for all).
2. `node video/render-cards.mjs`: cards, placeholder slates, caption overlays.
3. `.venv/bin/python video/assemble.py`: the cut. While any scene is missing, it writes `video/build/rough-cut.mp4`
   with labelled placeholders, never `video/demo.mp4`. It also writes `video/build/timeline.json` (scene lengths and
   when each line is spoken), which the recorders use for pacing.

## After the browser login
The browser scripts need the site: `export TENET_SITE=https://<your-site>.atlassian.net` (no default; they stop if it
is missing). `node video/check-ui.mjs` is a read-only check that the app's pages load, with screenshots.
1. Browser scenes: `node video/record.mjs s01-gate` (and s03-exception, s04-evidence, s05-sources, s06-loop, s08-rovo).
   Each take goes to `video/raw/<scene>.mp4`. The steps follow the app's labels but are untested on the live site:
   check every take by eye. `node video/record.mjs harness-check` tests the plumbing without a login.
2. Terminal scene: connect Claude Code to Tenet's MCP server (Tenet → Connect agents), then
   `claude -p "Implement KPAY-14: add a MongoDB cache for card-token lookups in payments-api." --output-format stream-json --verbose > video/transcripts/kpay14.jsonl`
   and `node video/render-terminal.mjs video/transcripts/kpay14.jsonl --prompt "Implement KPAY-14: add a MongoDB cache for card-token lookups in payments-api."`.
   Until then, `kpay14.sample.jsonl` (real `get-work-brief` output on the sample team; Claude's lines hand-written)
   renders with a *Sample transcript* badge, for the rough cut only.
3. `.venv/bin/python video/assemble.py --final` → `video/demo.mp4` (refuses placeholders and samples).

Scene 7b (assign a work item to Tenet) is off in `narration.json` until its live UI check passes.
Numbers in the narration and on the numbers card are rules-only held-out results from `eval/README.md`; the AI
reading is not in the submitted app and is not narrated.
