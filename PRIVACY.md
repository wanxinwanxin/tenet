# Tenet privacy policy

Tenet is a Forge app for Jira and Confluence, built for the Codegeist 2026 hackathon by Xin Wan with Claude
(Anthropic) as AI teammate. This page describes what it does with data.

## Where data lives

- Tenet runs entirely on Atlassian Forge. It has no servers of its own, makes no calls outside Atlassian
  (no egress), and shares data with no third party.
- What it stores is kept in Forge storage for the site it is installed on. Atlassian hosts and encrypts that
  storage and deletes it after the app is uninstalled, under Atlassian's Forge data policies.

## What Tenet stores

- **Decisions:** statement, rationale, source link and the owner's Atlassian account ID.
- **Per work item:** acknowledgements (account ID, the reason typed, time), gate blocks and status changes
  (account ID, time), agent receipts (agent name, counts, the first 160 characters of a plan) and brief state.
- **Settings** and a short activity list (at most 50 entries).

Tenet stores Atlassian account IDs, not names or email addresses. It also writes ordinary site content (comments,
issue properties and Confluence pages), which belongs to the site and stays after uninstalling.

## Logs

Function logs hold issue keys, decision IDs, counts and error messages. They hold no ticket text, plans or
account IDs, and stay in Atlassian's developer console.

## No AI calls

The submitted app makes no calls to AI models. Rovo agents and MCP clients that use Tenet's tools are run by
Atlassian as the signed-in user, under Atlassian's own terms.

## Contact

Questions or deletion requests: open an issue at https://github.com/wanxinwanxin/tenet/issues.
