#!/usr/bin/env bash
# One-time: log the recording browser profile into Atlassian.
#
# On the VM:   video/login-browser.sh
# On the Mac:  ssh -N -L 9222:localhost:9222 agent-cloud
#              then open chrome://inspect in Chrome → Configure… → add localhost:9222 → under "Remote Target"
#              click "inspect" on the id.atlassian.com tab → log in in the DevTools screencast (Google SSO works).
#              When Jira loads, close the DevTools window and press Ctrl+C here.
# The session cookies stay in $PROFILE (never committed); video/record.mjs reuses them.
set -euo pipefail
PROFILE="${PRECEDENT_VIDEO_PROFILE:-$HOME/.config/precedent-video-profile}"
CHROME=$(ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux*/chrome 2>/dev/null | sort | tail -1)
mkdir -p "$PROFILE"
echo "Profile: $PROFILE"
echo "Chrome:  $CHROME"
exec "$CHROME" --headless=new --no-sandbox --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 \
  --user-data-dir="$PROFILE" --window-size=1280,800 --no-first-run --no-default-browser-check \
  "https://id.atlassian.com/login"
