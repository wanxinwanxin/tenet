// The Tenet brief: the rules that bind a work item, written where any assignee (a person,
// Rovo, or a coding agent reading the ticket) will see them: a block at the top of the
// description, and a comment when the work is handed to an agent.

import { adf, TENET_BLOCK_TITLE } from '../engine/adf.js';

const ICON = { conflict: '⛔', check: '⚠️', aligned: '✅' };

function line(v, d) {
  const parts = [adf.strong(`${ICON[v.verdict] || ''} ${v.decisionId}${d?.alias ? ` (${d.alias})` : ''}`), ` ${d?.statement || v.statement}`];
  const pref = (d?.guard?.prefer || []).map((p) => p.label);
  if (v.verdict === 'conflict') {
    if (v.evidence?.[0]?.snippet) parts.push(` — found: “${v.evidence[0].snippet.replace(/[«»]/g, '')}”`);
    if (pref.length) parts.push(`. Do instead: ${pref.join(' or ')}.`);
  } else if (v.verdict === 'check' && v.reasons?.[0]) {
    parts.push(` — ${v.reasons[0]}`);
  }
  if (d?.source?.url) parts.push(' ', adf.link('source', d.source.url));
  return parts;
}

function listOf(verdicts, byId) {
  return {
    type: 'bulletList',
    content: verdicts.map((v) => ({ type: 'listItem', content: [adf.p(...line(v, byId.get(v.decisionId)))] })),
  };
}

/** A stable fingerprint of the verdicts, so the brief is rewritten only when they change. */
export function briefSignature(verdicts) {
  return verdicts
    .filter((v) => ['conflict', 'check', 'aligned'].includes(v.verdict) && !v.dismissed)
    .map((v) => `${v.verdict}:${v.decisionId}`)
    .sort()
    .join('|');
}

/**
 * Build the description panel and the handoff comment from an evaluation.
 * @param {object} ev result of service.evaluateIssue
 * @param {Map} byId decisions by id
 */
export function buildBrief(ev, byId, today) {
  const live = ev.verdicts.filter((v) => !v.dismissed);
  const conflicts = live.filter((v) => v.verdict === 'conflict');
  const checks = live.filter((v) => v.verdict === 'check');
  const aligned = live.filter((v) => v.verdict === 'aligned');
  const acked = ev.verdicts.filter((v) => v.dismissed && v.verdict === 'conflict');

  const body = [adf.p(adf.strong(TENET_BLOCK_TITLE), ` (updated ${today} by Tenet; do not edit)`)];
  if (conflicts.length) {
    body.push(adf.p(adf.strong('Conflicts: change the plan, or ask a person to acknowledge the conflict with a reason in the Tenet panel. Agents: stop and ask before implementing these.')));
    body.push(listOf(conflicts, byId));
  }
  if (checks.length) {
    body.push(adf.p(adf.strong('Confirm before review:')));
    body.push(listOf(checks, byId));
  }
  if (aligned.length) {
    body.push(adf.p(adf.strong('Follows:')));
    body.push(listOf(aligned, byId));
  }
  if (acked.length) {
    body.push(adf.p(`Acknowledged exceptions: ${acked.map((v) => `${v.decisionId} (${v.dismissed.reason || v.dismissed.kind})`).join('; ')}.`));
  }
  if (!conflicts.length && !checks.length && !aligned.length) body.push(adf.p('No recorded team decision applies to this work item.'));
  body.push(adf.p('Coding agents: call get-work-brief and check-plan (Tenet MCP tools) before writing code, and pass this work item key.'));
  const panel = adf.panel(conflicts.length ? 'error' : checks.length ? 'warning' : 'info', body);

  const comment = adf.doc([
    adf.panel(conflicts.length ? 'error' : checks.length ? 'warning' : 'info', [
      adf.p(adf.strong(`Tenet brief for the agent picking up ${ev.issue.key}`)),
      conflicts.length ? adf.p(`${conflicts.length} conflict${conflicts.length > 1 ? 's' : ''} with team decisions. Resolve before writing code:`) : adf.p('No conflicts with team decisions.'),
      conflicts.length ? listOf(conflicts, byId) : null,
      checks.length ? adf.p('Also confirm:') : null,
      checks.length ? listOf(checks, byId) : null,
      adf.p('The same rules are at the top of the description. Check your plan with the check-plan tool (Tenet MCP) before you start.'),
    ].filter(Boolean)),
  ]);
  return { panel, comment, signature: briefSignature(ev.verdicts), counts: { conflicts: conflicts.length, checks: checks.length } };
}

/** Is this work item being handed to an agent? Assigned to an app account, or labelled for agents. */
export const AGENT_LABELS = ['agent-ready', 'ai-agent', 'agent'];
export function isAgentHandoff(item) {
  if (item.assignee?.accountType === 'app') return true;
  return (item.labels || []).some((l) => AGENT_LABELS.includes(String(l).toLowerCase()));
}
