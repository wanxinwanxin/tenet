// "Try your own": check pasted decisions against a pasted work item or plan, so anyone can test
// the engine on their own words in a minute. Pure: nothing is stored or written.

import { deriveGuard, describeGuard } from '../engine/extract.js';
import { evaluate, nearest, suggestAlias } from '../engine/match.js';

const today = () => new Date().toISOString().slice(0, 10);

/** One decision per non-empty line (or paragraph). Leading bullets and numbers are ignored. */
export function splitDecisions(text) {
  return String(text || '')
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-*•◇]|\d+[.)])\s*/, '').trim())
    .filter((l) => l.length >= 6)
    .slice(0, 20);
}

export function tryOwn({ decisions = '', work = '', dueDate = null, index = [], aliases = {} }) {
  const t = today();
  const pasted = splitDecisions(decisions).map((statement, i) => ({
    id: `T-${i + 1}`,
    statement,
    title: statement,
    status: 'active',
    // Aliases taught in this session ("This should conflict") join the pasted decision's guardrail.
    guard: deriveGuard(statement, { refDate: t, explicit: aliases[`T-${i + 1}`]?.length ? { avoid: aliases[`T-${i + 1}`], taught: aliases[`T-${i + 1}`] } : undefined }),
    aliases: aliases[`T-${i + 1}`] || [],
  }));
  const lines = String(work || '').trim().split(/\n+/);
  const item = { summary: lines[0] || '', description: lines.slice(1).join('\n'), dueDate: dueDate || null };
  const all = [...pasted, ...index];
  const result = all.length && item.summary ? evaluate(item, all, { today: t, relatedLimit: 2 }) : { verdicts: [], counts: { conflict: 0, check: 0, aligned: 0, related: 0 } };
  const flagged = result.verdicts.filter((v) => v.verdict !== 'related').map((v) => v.decisionId);
  const byId = new Map(all.map((d) => [d.id, d]));
  const fill = !result.verdicts.some((v) => v.verdict === 'conflict' || v.verdict === 'check');
  const near = item.summary
    ? nearest(item, all, { exclude: flagged, limit: 3, today: t, fill }).map((n) => ({ ...n, fromIndex: !n.decisionId.startsWith('T-'), suggest: suggestAlias(item, byId.get(n.decisionId)) }))
    : [];
  return {
    nearest: near,
    interpreted: pasted.map((d) => ({ id: d.id, statement: d.statement, kind: d.guard.kind, aliases: d.aliases, noRule: !describeGuard(d.guard), guardrail: describeGuard(d.guard) || 'No rule recognised (add “Avoid:” / “Prefer:” lines to an ADR, or phrase it as “We will not …”).' })),
    counts: result.counts,
    verdicts: result.verdicts.map((v) => ({
      decisionId: v.decisionId,
      statement: v.statement,
      verdict: v.verdict,
      rule: v.guardSummary,
      reasons: v.reasons,
      evidence: v.evidence.map((e) => e.snippet),
      fromIndex: !v.decisionId.startsWith('T-'),
    })),
  };
}
