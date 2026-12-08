# UI text harness

Shows what a first-time user reads, without a Forge site: the issue panel rendered as plain text, and
the Confluence pages and Jira comments Tenet writes. It runs the real `src/frontend/issue.jsx` and
resolvers against the fake Jira and Confluence in `test/mocks`, with UI Kit components replaced by
named placeholders (`forge-react.mjs`) and `invoke` wired straight to the resolvers (`forge-bridge.mjs`).
Layout, colours and spacing are not shown; words, lozenges, buttons and their order are.

```bash
node --import ./scripts/ui-text/register.mjs scripts/ui-text/panel.mjs            # empty site, then KPAY-1..14
node --import ./scripts/ui-text/register.mjs scripts/ui-text/panel.mjs ack KPAY-1 # with an exception logged
node --import ./scripts/ui-text/register.mjs scripts/ui-text/writes.mjs pages     # evidence page, decision log
node --import ./scripts/ui-text/register.mjs scripts/ui-text/writes.mjs comments  # Jira comments, briefs
```
Needs TypeScript to read the JSX: the project's, or the copy bundled with the Forge CLI (`npm i -g @forge/cli`).
