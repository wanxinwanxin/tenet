#!/usr/bin/env bash
# Deploy to the Forge *development* environment with the dev-only diagnostics web trigger
# (src/selftest.js, which also returns 404 in any other environment).
# manifest.yml is the production manifest and never contains it: this script adds the web trigger
# for one development deploy and restores manifest.yml afterwards, even if the deploy fails.
set -euo pipefail
cd "$(dirname "$0")/.."
cp manifest.yml .manifest.prod.bak
trap 'mv .manifest.prod.bak manifest.yml' EXIT
node - <<'JS'
const fs = require('fs');
let m = fs.readFileSync('manifest.yml', 'utf8');
const rovo = '  # ---------------------------------------------------------------- Rovo\n';
const fn = '    - key: review-gate\n      handler: index.reviewGate\n';
if (!m.includes(rovo) || !m.includes(fn)) throw new Error('manifest.yml markers not found; not deploying');
m = m.replace(rovo, '  webtrigger:\n    - key: tenet-selftest\n      function: selftest\n\n' + rovo);
m = m.replace(fn, fn + '    - key: selftest\n      handler: index.selftest\n');
fs.writeFileSync('manifest.yml', m);
JS
forge lint
forge deploy -e development --non-interactive "$@"
