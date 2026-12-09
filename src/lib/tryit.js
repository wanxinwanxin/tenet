// "Try your own": check pasted decisions against a pasted work item or plan, so anyone can test
// the engine on their own words in a minute. Pure: nothing is stored or written.

import { aliasProblem, deriveGuard, describeGuard } from '../engine/extract.js';
import { dueDay, evaluate, nearest, suggestAlias, taughtButQuiet } from '../engine/match.js';

const today = () => new Date().toISOString().slice(0, 10);

// At most this many pasted decisions are checked in one run; the result says when more were pasted.
export const MAX_DECISIONS = 20;

/** One decision per non-empty line (or paragraph). Leading bullets and numbers are ignored. */
export function splitDecisions(text) {
  return String(text || '')
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-*•◇]|\d+[.)])\s*/, '').trim())
    .filter((l) => l.length >= 6);
}

export function tryOwn({ decisions = '', work = '', dueDate = null, index = [], aliases = {}, taughtNow = null }) {
  const t = today();
  const lines = splitDecisions(decisions);
  const pasted = lines.slice(0, MAX_DECISIONS).map((statement, i) => {
    // Aliases taught in this session ("This should conflict") join the pasted decision's guardrail;
    // one Tenet could never match is left out and said so.
    const taught = aliases[`T-${i + 1}`] || [];
    const good = taught.filter((a) => !aliasProblem(a));
    return {
      id: `T-${i + 1}`,
      statement,
      title: statement,
      status: 'active',
      guard: deriveGuard(statement, { refDate: t, explicit: good.length ? { avoid: good, taught: good } : undefined }),
      aliases: good,
      aliasProblems: taught.map(aliasProblem).filter(Boolean),
    };
  });
  const workLines = String(work || '').trim().split(/\n+/);
  const item = { summary: workLines[0] || '', description: workLines.slice(1).join('\n'), dueDate: dueDate ? String(dueDate).trim() : null };
  const all = [...pasted, ...index];
  const result = all.length && item.summary ? evaluate(item, all, { today: t, relatedLimit: 2 }) : { verdicts: [], counts: { conflict: 0, check: 0, aligned: 0, related: 0 } };
  const flagged = result.verdicts.filter((v) => v.verdict !== 'related').map((v) => v.decisionId);
  const byId = new Map(all.map((d) => [d.id, d]));
  const fill = !result.verdicts.some((v) => v.verdict === 'conflict' || v.verdict === 'check');
  const near = item.summary
    ? nearest(item, all, { exclude: flagged, limit: 3, today: t, fill }).map((n) => ({ ...n, fromIndex: !n.decisionId.startsWith('T-'), suggest: suggestAlias(item, byId.get(n.decisionId)) }))
    : [];
  // "This should conflict" just taught a word: if the decision still does not flag the work, say why.
  const taughtDecision = taughtNow?.decisionId ? byId.get(taughtNow.decisionId) : null;
  const taughtNote = taughtDecision && item.summary ? taughtButQuiet(item, taughtDecision, String(taughtNow.phrase || ''), { today: t }) : null;
  return {
    taughtNote,
    // Said in the UI, never silent: how many decisions were pasted and checked, and a due date
    // that is not a real YYYY-MM-DD day (it is then treated as no due date).
    pastedCount: lines.length,
    checkedCount: pasted.length,
    dueDateIgnored: Boolean(String(dueDate || '').trim()) && !dueDay(String(dueDate).trim()),
    nearest: near,
    // What the Verdicts section says when nothing is flagged (null when something is): with no
    // decisions at all, that there was nothing to check, not that no decision shares a word.
    notFlaggedNote: result.verdicts.length
      ? null
      : !all.length
        ? 'No decisions to check: paste your team\'s decisions above, one per line, or turn on “Also check against this site\'s decisions”.'
        : near.length
          ? 'Not flagged.'
          : 'Not flagged, and no decision shares a word with this text (common words such as “add” or “new” aside).',
    interpreted: pasted.map((d) => ({ id: d.id, statement: d.statement, kind: d.guard.kind, aliases: d.aliases, aliasProblems: d.aliasProblems, noRule: !describeGuard(d.guard), guardrail: describeGuard(d.guard) ? `${describeGuard(d.guard)}${d.guard.otherLanguage ? ` (${d.guard.otherLanguage} sentence${d.guard.otherLanguage > 1 ? 's' : ''} not in English ${d.guard.otherLanguage > 1 ? 'were' : 'was'} not read)` : ''}` : (d.guard.language === 'other' ? 'No rule recognised (Tenet reads English decisions).' : 'No rule recognised (add “Avoid:” / “Prefer:” lines to an ADR, or phrase it as “We will not …”).') })),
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
