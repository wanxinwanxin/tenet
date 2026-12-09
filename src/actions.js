// Rovo actions. The same functions back the Tenet Rovo agent, the reusable rovo:skill,
// and the MCP tools (rovo:mcp) that Claude Code, Cursor and other clients call.
//
// Inputs from an LLM can be wrong or invented, so identity always comes from the invocation
// context, never from inputs.

import * as service from './lib/service.js';
import * as sync from './lib/sync.js';
import * as store from './lib/store.js';

function who(payload, context) {
  const c = payload?.context || {};
  return {
    // Rovo opened on a work item passes the Jira context; MCP clients do not.
    via: c.jira ? 'Rovo' : 'MCP',
    // The platform's principal is authoritative; never take identity from LLM inputs.
    accountId: context?.principal?.accountId || c.accountId || context?.accountId || null,
    issueKey: c.jira?.issueKey || c.jira?.issue?.key || null,
    projectKey: c.jira?.projectKey || c.jira?.project?.key || null,
  };
}

const ISSUE_KEY = /\b([A-Z][A-Z0-9_]{1,9}-\d+)\b/;

function issueKeyFrom(value, fallback) {
  const m = String(value || '').toUpperCase().match(ISSUE_KEY);
  return m ? m[1] : fallback || null;
}

// Refresh the index if it is old, but never let that hold up an agent for long.
async function freshen() {
  await Promise.race([sync.syncIfStale(10 * 60 * 1000).catch(() => null), new Promise((r) => setTimeout(r, 6000))]);
}

function wrap(name, fn) {
  return async (payload, context) => {
    try {
      await freshen();
      return await fn(payload || {}, who(payload, context));
    } catch (e) {
      console.error(`action ${name} failed`, e);
      return { error: e.message || String(e) };
    }
  };
}

// An "agent receipt" on the work item: which agent checked it, when, and what Tenet answered.
async function receipt(key, tool, w, p, res, plan = null) {
  try {
    const live = (res.verdicts || []).filter((v) => !v.dismissed);
    await service.recordReceipt(key, {
      tool,
      via: w.via,
      agent: p.agent || null,
      counts: { conflict: res.counts?.conflict || 0, check: res.counts?.check || 0 },
      conflictIds: live.filter((v) => v.verdict === 'conflict').map((v) => v.decisionId),
      plan,
    });
  } catch (e) {
    console.log(`receipt failed for ${key}: ${e.message}`);
  }
}

const slimVerdict = (v) => ({
  verdict: v.verdict,
  decisionId: v.decisionId,
  decision: v.decision?.statement || v.statement,
  reasons: v.reasons,
  evidence: (v.evidence || []).map((e) => (typeof e === 'string' ? e : e.snippet)),
  preferred: v.decision?.prefer || undefined,
  source: v.decision?.source?.url || v.source?.url || null,
  owner: v.decision?.ownerLabel || v.ownerLabel || v.decision?.owner?.accountId || v.owner?.accountId || null,
  status: v.decision?.status || v.status,
});

export const searchDecisions = wrap('search-decisions', async (p) => {
  const results = await service.searchDecisionList(p.query || '', { includeHistory: Boolean(p.includeHistory), limit: 8 });
  return {
    query: p.query,
    count: results.length,
    decisions: results.map((d) => ({
      id: d.id,
      alias: d.alias,
      statement: d.statement,
      why: d.rationale?.slice(0, 600) || null,
      guardrail: d.guardrail || null,
      status: d.status,
      supersededBy: d.supersededBy?.id || null,
      decidedAt: d.decidedAt,
      reviewBy: d.reviewBy,
      stale: d.stale,
      owner: d.ownerLabel || d.owner?.accountId || null,
      source: d.source?.url || null,
    })),
    note: results.length ? undefined : 'No recorded decision matches. If the team decides now, record it with record-decision.',
  };
});

export const checkWorkItem = wrap('check-work-item', async (p, w) => {
  const key = issueKeyFrom(p.issueKey, w.issueKey);
  if (!key) return { error: 'Which work item? Give a key such as KPAY-1.' };
  const brief = await service.workBrief(key, { accountId: w.accountId });
  await receipt(key, 'check-work-item', w, p, brief);
  return {
    workItem: { key: brief.workItem.key, summary: brief.workItem.summary, status: brief.workItem.status },
    counts: brief.counts,
    verdicts: brief.verdicts.filter((v) => !v.dismissed).map(slimVerdict),
    candidates: brief.nearest,
    nextSteps: brief.nextSteps,
    note: 'candidates are the closest decisions Tenet did NOT flag. Use your judgement: if one applies, say so and offer to add the work item wording as an alias with add-alias (after the user confirms).',
  };
});

export const checkPlan = wrap('check-plan', async (p, w) => {
  const text = String(p.plan || '').trim();
  if (text.length < 10) return { error: 'Send the plan or change description to check (a few sentences).' };
  const res = await service.checkPlan(text, { projectKey: p.projectKey || w.projectKey || null });
  const verdicts = res.verdicts.map(slimVerdict);
  const key = issueKeyFrom(p.issueKey, w.issueKey);
  if (key) {
    try {
      await service.readIssueFor(key, w.accountId); // only record receipts on work items the caller can see
      await receipt(key, 'check-plan', w, p, { counts: res.counts, verdicts: res.verdicts }, text);
    } catch (e) {
      console.log(`receipt skipped for ${key}: ${e.message}`);
    }
  }
  return {
    counts: res.counts,
    verdicts,
    summary:
      res.counts.conflict > 0
        ? `The plan conflicts with ${res.counts.conflict} team decision(s). Change the plan or propose superseding the decision before proceeding.`
        : res.counts.check > 0
          ? `No conflicts, but ${res.counts.check} decision(s) need a compliance check.`
          : 'No conflicts with recorded team decisions.',
  };
});

export const getWorkBrief = wrap('get-work-brief', async (p, w) => {
  const key = issueKeyFrom(p.issueKey, w.issueKey);
  if (!key) return { error: 'Which work item? Give a key such as KPAY-1.' };
  const brief = await service.workBrief(key, { accountId: w.accountId });
  await receipt(key, 'get-work-brief', w, p, brief);
  return {
    workItem: brief.workItem,
    counts: brief.counts,
    decisions: brief.verdicts.filter((v) => !v.dismissed).map((v) => ({
      ...slimVerdict(v),
      why: v.decision?.rationale?.slice(0, 600) || null,
      guardrail: v.decision?.guardrail || null,
    })),
    candidates: brief.nearest,
    nextSteps: brief.nextSteps,
    instructions:
      'For each conflict, stop and ask a human before implementing that part: quote the decision and evidence, offer its preferred alternative. ' +
      'Tenet matches literally and misses differently worded conflicts, so also judge the candidates (closest decisions not flagged). ' +
      'If you make a new decision while working, call record-decision with the work item key.',
  };
});

export const recordDecision = wrap('record-decision', async (p, w) => {
  const issueKey = issueKeyFrom(p.issueKey, w.issueKey);
  const res = await service.recordDecision(
    {
      statement: p.statement,
      rationale: p.rationale,
      issueKey,
      avoid: p.avoid,
      prefer: p.prefer,
      appliesTo: p.appliesTo,
      supersedes: p.supersedes,
      reviewBy: p.reviewBy,
    },
    { accountId: w.accountId, via: p.via || 'Rovo' }
  );
  await store.setMeta('decisionsChangedAt', new Date().toISOString());
  return {
    recorded: res.decision.id,
    statement: res.decision.statement,
    guardrail: res.decision.guardrail,
    supersedes: res.decision.supersedes.map((s) => s.id),
    notSuperseded: res.notSuperseded?.length ? `${res.notSuperseded.join(', ')}: only the owner or a Jira admin can supersede these.` : undefined,
    writtenTo: res.writeBacks,
  };
});

export const listConflicts = wrap('list-conflicts', async (p, w) => {
  const rows = await service.conflicts({ projectKey: p.projectKey || null, includeChecks: p.includeChecks !== false, accountId: w.accountId });
  return {
    count: rows.length,
    workItems: rows.map((r) => ({
      key: r.key,
      summary: r.summary,
      status: r.status,
      assignee: r.assignee,
      conflicts: r.decisions.filter((d) => d.conflict).map((d) => `${d.id}: ${d.title}`),
      toCheck: r.decisions.filter((d) => !d.conflict).map((d) => `${d.id}: ${d.title}`),
    })),
    project: p.projectKey || w.projectKey || 'all projects',
  };
});

export const getDecision = wrap('get-decision', async (p, w) => {
  const d = await service.decisionDetail(p.decisionId, { accountId: w.accountId });
  if (!d) return { error: `No decision ${p.decisionId}. Use search-decisions to find one.` };
  return {
    id: d.id,
    alias: d.alias,
    statement: d.statement,
    why: d.rationale,
    status: d.status,
    guardrail: d.guardrail,
    supersedes: d.supersedes,
    supersededBy: d.supersededBy,
    decidedAt: d.decidedAt,
    reviewBy: d.reviewBy,
    owner: d.ownerLabel || d.owner?.accountId || null,
    source: d.source?.url || null,
    affectedWorkItems: d.impacted,
  };
});

export const updateGuardrail = wrap('update-guardrail', async (p, w) => {
  const view = await service.updateGuardrail(
    p.decisionId,
    {
      avoid: p.avoid,
      prefer: p.prefer,
      requiresWhen: p.requiresWhen,
      requiresMust: p.requiresMust,
      appliesTo: p.appliesTo,
      replace: p.replace,
      status: p.status,
    },
    { accountId: w.accountId, via: w.via === 'MCP' ? 'MCP' : 'Rovo' }
  );
  await store.setMeta('decisionsChangedAt', new Date().toISOString());
  return { updated: view.id, guardrail: view.guardrail, ruleFrom: view.ruleFrom, status: view.status };
});

export const addAlias = wrap('add-alias', async (p, w) => {
  const issueKey = issueKeyFrom(p.issueKey, w.issueKey);
  const view = await service.addAlias(p.decisionId, p.phrase, { accountId: w.accountId, via: w.via === 'Rovo' ? 'Rovo' : 'MCP', issueKey });
  // With a work item the caller can see: whether the decision now flags it, and if not, why.
  let stillQuiet = null;
  if (issueKey) {
    try {
      const { issue } = await service.readIssueFor(issueKey, w.accountId);
      const ev = await service.evaluateIssue(issueKey, { issue, persist: false });
      stillQuiet = await service.aliasNote(ev.item, view.id, p.phrase);
    } catch (e) {
      console.log(`alias note ${issueKey}: ${e.message}`);
    }
  }
  return { learned: p.phrase, decision: view.id, guardrail: view.guardrail, loggedOn: issueKey || null, ...(stillQuiet ? { stillNotFlagged: stillQuiet } : {}) };
});

export const generateEvidence = wrap('generate-evidence', async (p, w) => {
  const res = await service.generateEvidence({ projectKey: p.projectKey || w.projectKey, from: p.from || null, to: p.to || null, spaceKey: p.spaceKey || null, accountId: w.accountId, via: w.via });
  return res.written
    ? { page: res.url, title: res.title, totals: res.totals, note: 'Evidence collected by Tenet for a change-control review; it is not an attestation of compliance.' }
    : { written: false, reason: res.reason, totals: res.totals };
});
