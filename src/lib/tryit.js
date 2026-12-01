// "Try your own": check pasted decisions against a pasted work item or plan, so anyone can test
// the engine on their own words in a minute. Pure: nothing is stored or written.

import { deriveGuard, describeGuard } from '../engine/extract.js';
import { evaluate } from '../engine/match.js';

const today = () => new Date().toISOString().slice(0, 10);

/** One decision per non-empty line (or paragraph). Leading bullets and numbers are ignored. */
export function splitDecisions(text) {
  return String(text || '')
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-*•◇]|\d+[.)])\s*/, '').trim())
    .filter((l) => l.length >= 6)
    .slice(0, 20);
}

export function tryOwn({ decisions = '', work = '', dueDate = null, index = [] }) {
  const t = today();
  const pasted = splitDecisions(decisions).map((statement, i) => ({
    id: `T-${i + 1}`,
    statement,
    title: statement,
    status: 'active',
    guard: deriveGuard(statement, { refDate: t }),
  }));
  const lines = String(work || '').trim().split(/\n+/);
  const item = { summary: lines[0] || '', description: lines.slice(1).join('\n'), dueDate: dueDate || null };
  const all = [...pasted, ...index];
  const result = all.length && item.summary ? evaluate(item, all, { today: t, relatedLimit: 2 }) : { verdicts: [], counts: { conflict: 0, check: 0, aligned: 0, related: 0 } };
  return {
    interpreted: pasted.map((d) => ({ id: d.id, statement: d.statement, kind: d.guard.kind, guardrail: describeGuard(d.guard) || 'No rule recognised (add “Avoid:” / “Prefer:” lines to an ADR, or phrase it as “We will not …”).' })),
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
