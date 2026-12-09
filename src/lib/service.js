// Tenet's operations. The Jira UI (resolvers), the Rovo agent and the MCP tools (actions)
// all call these, so people and agents always see the same answer.

import * as store from './store.js';
import * as jira from './jira.js';
import * as confluence from './confluence.js';
import * as sync from './sync.js';
import { evaluate, search as searchDecisions, isActive, nearest, suggestAlias, taughtButQuiet } from '../engine/match.js';
import { aliasProblem, describeGuard, deriveGuard, guardrailProblem } from '../engine/extract.js';
import { toRecord, scopeFrom, mergeExplicit } from '../engine/records.js';
import { scopeContext, scopeLabel } from '../engine/scope.js';
import { adf, normaliseRef } from '../engine/adf.js';
import { addDays } from '../engine/dates.js';
import { hasTime } from './memo.js';
import { buildBrief, buildReview, isAgentHandoff } from './brief.js';
import { evidenceDoc, evidenceTotals } from './evidence.js';
import { withTenetBlock } from '../engine/adf.js';

export const today = () => new Date().toISOString().slice(0, 10);

const csv = (s) =>
  (Array.isArray(s) ? s : String(s || '').split(/\s*[,;\n]\s*/))
    .map((x) => String(x).trim())
    .filter(Boolean);

// ---------- Presentation helpers ----------------------------------------------------------

/**
 * Where a decision's rule comes from: 'rovo' (Rovo's reading, saved through the Tenet agent),
 * 'person' (edited in Tenet), 'page' (a Guardrail section), 'wording' (parsed from the statement),
 * or null when Tenet recognised no rule at all.
 */
export function ruleFrom(d) {
  if (!describeGuard(d?.guard)) return null;
  const by = d.manualGuard?.by?.via;
  if (by === 'Rovo' || by === 'MCP') return by === 'Rovo' ? 'rovo' : 'agent';
  if (by === 'Tenet starter pack') return 'pack';
  if (d.manualGuard && (d.manualGuard.avoid?.length || d.manualGuard.prefer?.length || d.manualGuard.requires)) return 'person';
  if (d.sourceGuard) return 'page';
  return 'wording';
}

export function decisionView(d, byId = null, scoping = null) {
  return {
    id: d.id,
    alias: d.alias || null,
    title: d.title,
    statement: d.statement,
    rationale: d.rationale || '',
    status: d.status || 'active',
    kind: d.guard?.kind || 'note',
    guardrail: describeGuard(d.guard),
    notEnglish: d.guard?.language === 'other',
    ruleFrom: ruleFrom(d),
    avoid: (d.guard?.avoid || []).filter((t) => !t.any).map((t) => t.label),
    prefer: (d.guard?.prefer || []).map((t) => t.label),
    requires: d.guard?.requires?.label || null,
    window: d.guard?.window || null,
    reviewBy: d.reviewBy || null,
    stale: Boolean(d.reviewBy && d.reviewBy < today() && (d.status || 'active') === 'active'),
    decidedAt: d.decidedAt || null,
    owner: d.owner || null,
    ownerLabel: d.ownerLabel || null,
    source: d.source || null,
    supersedes: (d.supersedes || []).map((id) => ({ id, title: byId?.get(id)?.title || null })),
    supersededBy: d.supersededBy ? { id: d.supersededBy, title: byId?.get(d.supersededBy)?.title || null } : null,
    scope: d.scope || null,
    appliesTo: scopeLabel(d, scoping),
  };
}

// ---------- Scope: which decisions apply to which projects --------------------------------

const PROJECT_KEYS_TTL = 3600 * 1000; // a new project is linked to its same-key space within the hour

async function projectKeys() {
  const cached = await store.getMeta('projectKeys');
  if (cached?.at && Date.now() - Date.parse(cached.at) < PROJECT_KEYS_TTL) return cached.keys || [];
  try {
    const keys = (await jira.listProjects('app')).map((p) => p.key);
    await store.setMeta('projectKeys', { at: new Date().toISOString(), keys });
    return keys;
  } catch (e) {
    console.log(`project keys: ${e.message}`);
    return cached?.keys || [];
  }
}

/** The links scoping needs: space→project links and company-wide spaces from Settings, the sample's own link, project keys. */
export async function scopeLinks(settings = null) {
  const s = settings || (await store.getSettings());
  const spaceProjects = { ...(s.spaceProjects || {}) };
  const sample = s.sample || {};
  if (sample.projectKey) {
    if (sample.spaceKey && !spaceProjects[sample.spaceKey]) spaceProjects[sample.spaceKey] = [sample.projectKey];
    if (sample.spaceId && !spaceProjects[`#${sample.spaceId}`]) spaceProjects[`#${sample.spaceId}`] = spaceProjects[sample.spaceKey] || [sample.projectKey];
  }
  return { spaceProjects, companySpaces: s.companySpaces || [], projectKeys: await projectKeys(), sampleProject: sample.projectKey || null };
}

/** All decisions, with what evaluate() needs to scope them. */
export async function register() {
  const [decisions, links] = await Promise.all([store.listDecisions(), scopeLinks()]);
  return { decisions, links, scoping: scopeContext(decisions, links) };
}

function propertySummary(result) {
  const active = result.verdicts.filter((v) => !v.dismissed);
  const ids = (verdict) => active.filter((v) => v.verdict === verdict).map((v) => v.decisionId);
  const acked = result.verdicts.filter((v) => v.dismissed && v.verdict === 'conflict').map((v) => v.decisionId);
  return {
    conflictCount: ids('conflict').length,
    // Read by the "Tenet: no open conflicts" workflow validator.
    openConflictCount: ids('conflict').length,
    acknowledgedCount: acked.length,
    acknowledgedIds: acked,
    checkCount: ids('check').length,
    alignedCount: ids('aligned').length,
    conflictIds: ids('conflict'),
    decisionIds: [...ids('conflict'), ...ids('check'), ...ids('aligned')],
    top: active[0]?.verdict || 'clear',
    evaluatedAt: new Date().toISOString(),
  };
}

function samePropertyCounts(a, b) {
  if (!a || !b) return false;
  return (
    a.conflictCount === b.conflictCount &&
    a.checkCount === b.checkCount &&
    a.openConflictCount === b.openConflictCount &&
    JSON.stringify(a.decisionIds) === JSON.stringify(b.decisionIds) &&
    JSON.stringify(a.acknowledgedIds || []) === JSON.stringify(b.acknowledgedIds || [])
  );
}

// ---------- Reading issues with the right permissions -----------------------------------

/**
 * Fetch an issue as the user; if there is no usable user context (e.g. an external MCP
 * client without a consent entry), fetch as the app but only after checking that the
 * caller can browse it.
 */
export async function readIssueFor(key, accountId) {
  try {
    return { issue: await jira.getIssue(key, 'user'), as: 'user' };
  } catch (e) {
    if (e.status === 404) throw new Error(`Work item ${key} was not found, or you cannot see it.`);
    const issue = await jira.getIssue(key, 'app');
    if (!(await jira.userCanBrowse(accountId, issue.id))) throw new Error(`Work item ${key} was not found, or you cannot see it.`);
    return { issue, as: 'app' };
  }
}

/**
 * JQL search that only returns work items the caller can see: as the user, or (when there is no
 * usable user context, e.g. an external MCP client) as the app filtered by a permission check.
 */
export async function searchVisible(jql, opts, accountId) {
  try {
    return await jira.searchIssues(jql, { ...opts, as: 'user' });
  } catch (e) {
    if (e.status === 400) throw e;
    if (!accountId) return [];
    const issues = await jira.searchIssues(jql, { ...opts, as: 'app' });
    const ok = await jira.filterBrowsable(accountId, issues.map((i) => i.id));
    return issues.filter((i) => ok.has(String(i.id)));
  }
}

/** Owners and Jira admins may change how a decision is enforced. */
export async function canManage(decision, accountId) {
  if (accountId && decision?.owner?.accountId === accountId) return true;
  return jira.isAdmin();
}

// ---------- Evaluate ----------------------------------------------------------------------

export async function evaluateIssue(key, { issue = null, accountId = null, persist = true, as = 'app' } = {}) {
  const raw = issue || (as === 'user' ? (await readIssueFor(key, accountId)).issue : await jira.getIssue(key, 'app'));
  const item = jira.toWorkItem(raw);
  const { decisions, scoping } = await register();
  const dismissed = await store.getDismissals(item.key);
  const result = evaluate(item, decisions, { today: today(), relatedLimit: 3, scoping });
  const byId = new Map(decisions.map((d) => [d.id, d]));
  for (const v of result.verdicts) {
    const d = byId.get(v.decisionId);
    v.title = d?.title || v.statement;
    v.alias = d?.alias || null;
    v.supersededBy = d?.supersededBy || null;
    v.ownerLabel = d?.ownerLabel || null;
    v.ruleFrom = d ? ruleFrom(d) : null;
    if (dismissed[v.decisionId]) v.dismissed = dismissed[v.decisionId];
  }
  const summary = propertySummary(result);
  // No dead ends: the closest decisions that were not flagged, and words that could teach Tenet.
  const flagged = result.verdicts.filter((v) => v.verdict !== 'related').map((v) => v.decisionId);
  // When nothing is flagged, top the list up with any decision that shares a word, so the panel
  // never says "nothing shares a word" when something does.
  const fill = !result.verdicts.some((v) => v.verdict === 'conflict' || v.verdict === 'check');
  const near = nearest(item, decisions, { exclude: flagged, limit: 3, today: today(), scoping, fill }).map((n) => ({
    ...n,
    suggest: suggestAlias(item, byId.get(n.decisionId)),
  }));
  if (persist && !samePropertyCounts(item.property, summary)) {
    try {
      await jira.setIssueProperty(item.key, summary, 'app');
    } catch (e) {
      console.log(`set property ${item.key}: ${e.message}`);
    }
  }
  return {
    issue: {
      key: item.key,
      summary: item.summary,
      status: item.status,
      projectKey: item.projectKey,
      dueDate: item.dueDate,
      done: item.done,
      agentHandoff: isAgentHandoff(item),
    },
    item,
    verdicts: result.verdicts,
    counts: { conflict: summary.conflictCount, check: summary.checkCount, aligned: summary.alignedCount, related: result.counts.related },
    decisionCount: decisions.filter((d) => isActive(d, today())).length,
    nearest: near,
    property: summary,
  };
}

/** Check free text (an agent's plan, a draft ticket) against decisions. */
export async function checkPlan(text, { projectKey = null } = {}) {
  const { decisions, scoping } = await register();
  const result = evaluate({ summary: '', description: String(text || ''), projectKey }, decisions, { today: today(), relatedLimit: 5, scoping });
  const byId = new Map(decisions.map((d) => [d.id, d]));
  return {
    counts: result.counts,
    verdicts: result.verdicts.map((v) => ({ ...v, decision: decisionView(byId.get(v.decisionId), byId, scoping) })),
  };
}

/** A context pack for someone (or some agent) about to work on an issue. */
export async function workBrief(key, { accountId = null } = {}) {
  const { issue: raw } = await readIssueFor(key, accountId);
  const ev = await evaluateIssue(key, { issue: raw, accountId });
  const decisions = await store.listDecisions();
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const item = jira.toWorkItem(raw);
  const nextSteps = [];
  for (const v of ev.verdicts.filter((x) => !x.dismissed)) {
    const d = byId.get(v.decisionId);
    if (v.verdict === 'conflict') {
      const pref = d?.guard?.prefer?.map((p) => p.label) || [];
      nextSteps.push(
        `Resolve the conflict with ${v.decisionId} (${d?.title}) before implementing` +
          (pref.length ? `: use ${pref.join(' or ')} instead.` : '. Change the plan, or propose superseding the decision.')
      );
    } else if (v.verdict === 'check') {
      nextSteps.push(`Confirm compliance with ${v.decisionId} (${d?.title}): ${v.reasons[0]}`);
    }
  }
  if (!nextSteps.length) nextSteps.push('No decisions block this work. Record any new decision you make with record-decision.');
  return {
    workItem: {
      key: item.key,
      summary: item.summary,
      description: item.description.slice(0, 4000),
      status: item.status,
      labels: item.labels,
      components: item.components,
      dueDate: item.dueDate,
      assignee: item.assignee,
    },
    verdicts: ev.verdicts.map((v) => ({
      verdict: v.verdict,
      decisionId: v.decisionId,
      reasons: v.reasons,
      evidence: v.evidence.map((e) => e.snippet),
      dismissed: Boolean(v.dismissed),
      decision: decisionView(byId.get(v.decisionId), byId),
    })),
    counts: ev.counts,
    nearest: (ev.nearest || []).map((n) => ({ decisionId: n.decisionId, statement: n.statement, sharedWith: n.matched, suggestedAlias: n.suggest })),
    nextSteps,
  };
}

// ---------- Search and detail -------------------------------------------------------------

export async function searchDecisionList(query, { includeHistory = false, limit = 8 } = {}) {
  const decisions = await store.listDecisions();
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const res = searchDecisions(query, decisions, { includeInactive: includeHistory, limit: limit * 2 })
    .filter((r) => includeHistory || (r.decision.status || 'active') === 'active' || r.score >= 50)
    .slice(0, limit);
  return res.map((r) => ({ ...decisionView(r.decision, byId), score: r.score, matched: r.matched }));
}

export async function decisionDetail(id, { accountId = null } = {}) {
  const d = await store.getDecision(id);
  if (!d) return null;
  const { decisions, scoping } = await register();
  const byId = new Map(decisions.map((x) => [x.id, x]));
  let impacted = [];
  try {
    const issues = await searchVisible(`issue.property[tenet].decisionIds = "${d.id}" ORDER BY updated DESC`, { max: 25, fields: ['summary', 'status'] }, accountId);
    impacted = issues.map((i) => {
      const p = i.properties?.tenet || {};
      const verdict = p.conflictIds?.includes(d.id) ? 'conflict' : 'check-or-aligned';
      return { key: i.key, summary: i.fields?.summary, status: i.fields?.status?.name, verdict };
    });
  } catch (e) {
    console.log(`impacted search failed: ${e.message}`);
  }
  return { ...decisionView(d, byId, scoping), impacted, manual: d.manual || {}, guard: d.guard };
}

export async function listAllDecisions() {
  const { decisions, scoping } = await register();
  const byId = new Map(decisions.map((d) => [d.id, d]));
  return decisions.map((d) => decisionView(d, byId, scoping));
}

export async function conflicts({ projectKey = null, includeChecks = true, max = 50, accountId = null } = {}) {
  const parts = [includeChecks ? '(issue.property[tenet].conflictCount > 0 OR issue.property[tenet].checkCount > 0)' : 'issue.property[tenet].conflictCount > 0', 'statusCategory != Done'];
  if (projectKey) parts.unshift(`project = "${projectKey}"`);
  const issues = await searchVisible(`${parts.join(' AND ')} ORDER BY updated DESC`, { max, fields: ['summary', 'status', 'duedate', 'assignee'] }, accountId);
  const decisions = await store.listDecisions();
  const byId = new Map(decisions.map((d) => [d.id, d]));
  return issues.map((i) => {
    const p = i.properties?.tenet || {};
    return {
      key: i.key,
      summary: i.fields?.summary,
      status: i.fields?.status?.name,
      assignee: i.fields?.assignee?.displayName || null,
      conflictCount: p.conflictCount || 0,
      checkCount: p.checkCount || 0,
      decisions: (p.decisionIds || []).map((id) => ({ id, title: byId.get(id)?.title || id, conflict: (p.conflictIds || []).includes(id) })),
    };
  });
}

// ---------- Writing -----------------------------------------------------------------------

/**
 * Record a decision made in Jira, in Rovo chat, or by a coding agent. It is written back to
 * where people will see it: the Confluence decision log (if any) and the Jira work item.
 */
// A guardrail item Tenet could never match ("+)+)+)") is refused with a reason, never silently dropped.
function refuseUnmatchable(input) {
  for (const side of ['avoid', 'prefer']) {
    for (const item of csv(input[side])) {
      const problem = guardrailProblem(item, side);
      if (problem) throw new Error(problem);
    }
  }
}

export async function recordDecision(input, { accountId = null, via = 'Tenet' } = {}) {
  const statement = String(input.statement || '').trim();
  if (statement.length < 8) throw new Error('A decision needs a statement, e.g. "We will use date-fns for all date formatting."');
  refuseUnmatchable(input);
  const settings = await store.getSettings();
  const supersedes = csv(input.supersedes).map(normaliseRef);
  const decidedAt = today();
  const raw = {
    sourceKey: `tenet:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    statement,
    title: input.title || null,
    rationale: String(input.rationale || '').trim(),
    status: 'active',
    ownerAccountId: accountId,
    decidedAt,
    scope: scopeFrom(csv(input.appliesTo)),
    supersedesRefs: [],
    reviewBy: input.reviewBy || null,
    source: { type: 'tenet', kind: 'recorded', via, issueKey: input.issueKey || null },
    // Kept as "manual" so re-reading the decision log page never drops them.
    manualGuard: csv(input.avoid).length || csv(input.prefer).length ? { avoid: csv(input.avoid), prefer: csv(input.prefer) } : null,
    manual: {
      rationale: String(input.rationale || '').trim() || undefined,
      scope: csv(input.appliesTo).length ? scopeFrom(csv(input.appliesTo)) : undefined,
      reviewBy: input.reviewBy || undefined,
    },
  };
  // Only decisions the caller may manage can be superseded.
  const notSuperseded = [];
  for (const ref of supersedes) {
    const old = await store.getDecision(ref);
    if (old && (await canManage(old, accountId))) raw.supersedesRefs.push(old.id);
    else notSuperseded.push(ref);
  }
  const writeBacks = [];

  // 1. Confluence decision log: a native ◇ decision item, so the decision lives in Confluence.
  if (settings.logPageId && (await confluence.isAvailable())) {
    try {
      const page = await confluence.getPage(settings.logPageId);
      const doc = JSON.parse(page.body.atlas_doc_format.value);
      const list = adf.decisions([statement]);
      const item = list.content[0];
      const by = accountId ? [adf.mention(accountId), ' '] : [];
      const meta = adf.p(...by, `${decidedAt} · via ${via}`, input.issueKey ? ` · ${input.issueKey}` : '', raw.rationale ? ` · Why: ${raw.rationale}` : '');
      doc.content.push(list, meta);
      await confluence.updatePage({ id: page.id, title: page.title, adfDoc: doc, version: page.version.number + 1, message: `Decision recorded via ${via}` });
      const base = await confluence.wikiBase();
      raw.sourceKey = `confluence:${page.id}:${item.attrs.localId}`;
      raw.source = { type: 'confluence', kind: 'decision-item', pageId: String(page.id), title: page.title, url: `${base}${page._links?.webui || ''}`, localId: item.attrs.localId, via, issueKey: input.issueKey || null };
      writeBacks.push({ type: 'confluence', title: page.title, url: raw.source.url });
    } catch (e) {
      console.log(`decision log write-back failed: ${e.message}`);
    }
  }

  const rec = toRecord(raw, null);
  await store.saveDecision(rec);
  await sync.relink();

  // 2. Jira: a comment on the work item where the decision was made — as the user, or as the
  //    app only after checking the caller can see that work item.
  if (input.issueKey) {
    const body = adf.doc([
      adf.panel('note', [
        adf.p(adf.strong(`◇ ${rec.id} recorded by Tenet`), ` (via ${via})`),
        adf.p(statement),
        raw.rationale ? adf.p(`Why: ${raw.rationale}`) : null,
      ].filter(Boolean)),
    ]);
    try {
      await jira.addComment(input.issueKey, body, 'user');
      writeBacks.push({ type: 'jira', issueKey: input.issueKey });
    } catch (e) {
      if (e.status !== 404) {
        try {
          const issue = await jira.getIssue(input.issueKey, 'app');
          if (await jira.userCanBrowse(accountId, issue.id)) {
            await jira.addComment(input.issueKey, body, 'app');
            writeBacks.push({ type: 'jira', issueKey: input.issueKey });
          }
        } catch (e2) {
          console.log(`jira write-back failed: ${e2.message}`);
        }
      }
    }
    try {
      await evaluateIssue(input.issueKey);
    } catch (e) {
      console.log(`re-evaluate failed: ${e.message}`);
    }
  }
  await store.logActivity({ type: 'recorded', decisionId: rec.id, title: rec.title, via, by: accountId });
  await store.setMeta('decisionsChangedAt', new Date().toISOString());
  const fresh = await store.getDecision(rec.id);
  return { decision: decisionView(fresh || rec), writeBacks, notSuperseded };
}

/** Correct or extend the guardrail Tenet derived for a decision. */
export async function updateGuardrail(id, input, { accountId = null, via = 'Tenet' } = {}) {
  const d = await store.getDecision(id);
  if (!d) throw new Error(`No decision ${id}.`);
  if (!(await canManage(d, accountId))) throw new Error(`Only the owner of ${d.id} or a Jira admin can change how it is enforced.`);
  refuseUnmatchable(input);
  const mg = { ...(d.manualGuard || {}) };
  if (input.avoid !== undefined) mg.avoid = csv(input.avoid);
  if (input.prefer !== undefined) mg.prefer = csv(input.prefer);
  if (input.requiresWhen && input.requiresMust) mg.requires = { when: input.requiresWhen, must: input.requiresMust };
  if (input.replace !== undefined) mg.replace = Boolean(input.replace);
  // Who supplied the rule: a person in Tenet, or Rovo's reading of the decision (labelled as such).
  if (input.avoid !== undefined || input.prefer !== undefined || input.requiresWhen) mg.by = { via, accountId, at: new Date().toISOString() };
  d.manualGuard = mg;
  d.manual = { ...(d.manual || {}) };
  if (input.appliesTo !== undefined) d.manual.scope = scopeFrom(csv(input.appliesTo));
  if (input.reviewBy !== undefined) d.manual.reviewBy = input.reviewBy || undefined;
  if (input.rationale) d.manual.rationale = input.rationale;
  if (input.status) d.statusOverride = input.status === 'active' ? null : input.status;
  d.guard = deriveGuard(d.statement, { refDate: d.decidedAt, explicit: mergeExplicit(d.sourceGuard, mg) });
  if (d.manual.scope) d.scope = d.manual.scope;
  if (d.manual.reviewBy) d.reviewBy = d.manual.reviewBy;
  if (d.manual.rationale) d.rationale = d.manual.rationale;
  if (input.status) d.status = input.status;
  d.updatedAt = new Date().toISOString();
  await store.saveDecision(d);
  await store.logActivity({ type: 'guardrail', decisionId: d.id, title: d.title, via, by: accountId });
  await store.setMeta('decisionsChangedAt', new Date().toISOString());
  return decisionView(d);
}

/**
 * Acknowledge a verdict on a work item: log an exception (proceed anyway, with a reason) or mark
 * it not relevant. Exceptions leave an audit comment on the work item.
 */
export async function dismiss(issueKey, decisionId, accountId, on = true, { kind = 'not-relevant', reason = '' } = {}) {
  if (on && kind === 'exception' && String(reason).trim().length < 5) throw new Error('An exception needs a reason (at least a few words).');
  await store.setDismissal(issueKey, decisionId, accountId, on, { kind, reason });
  if (on) {
    const d = await store.getDecision(decisionId);
    const label = kind === 'exception' ? 'Exception logged' : 'Marked not relevant';
    try {
      await jira.addComment(
        issueKey,
        adf.doc([
          adf.panel('note', [
            adf.p(adf.strong(`⚑ ${label}: ${decisionId}`), d ? ` ${d.statement}` : ''),
            reason ? adf.p(`Reason: ${reason}`) : null,
            accountId ? adf.p('By ', adf.mention(accountId), ' via Tenet') : adf.p('Via Tenet'),
          ].filter(Boolean)),
        ]),
        'user'
      );
    } catch (e) {
      console.log(`audit comment failed: ${e.message}`);
    }
    await store.logActivity({ type: 'acknowledged', decisionId, title: `${label} on ${issueKey}${reason ? `: ${reason}` : ''}`, by: accountId });
  }
  const ev = await evaluateIssue(issueKey, { as: 'user', accountId });
  await refreshBriefIfPresent(issueKey, ev);
  return ev;
}

// ---------- Agent handoff ---------------------------------------------------------------

/**
 * When work is handed to an agent (assigned to an app account, or labelled agent-ready), put the
 * rules where the agent will read them: a block at the top of the description and a comment.
 * Rewrites only when the verdicts changed since the last brief.
 */
export async function ensureBrief(key, { ev = null, force = false } = {}) {
  const evaluation = ev || (await evaluateIssue(key));
  if (!force && !evaluation.issue.agentHandoff) return { posted: false, reason: 'not an agent handoff' };
  const decisions = await store.listDecisions();
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const brief = buildBrief(evaluation, byId, today());
  const prev = await store.getBriefState(key);
  if (!force && prev?.signature === brief.signature) return { posted: false, reason: 'unchanged' };
  await jira.updateDescription(key, withTenetBlock(evaluation.item.descriptionAdf, brief.panel), 'app');
  let commentId = prev?.commentId || null;
  if (!prev || prev.signature !== brief.signature) {
    const c = await jira.addComment(key, brief.comment, 'app');
    commentId = c?.id || commentId;
  }
  await store.setBriefState(key, { signature: brief.signature, at: new Date().toISOString(), commentId });
  await store.logActivity({ type: 'brief', title: `Brief posted on ${key} for an agent handoff (${brief.counts.conflicts} conflicts, ${brief.counts.checks} checks)` });
  return { posted: true, counts: brief.counts };
}

/** Tenet's own account (the app user): people can assign work items to it or @mention it. */
export async function appAccountId() {
  const cached = await store.getMeta('appAccountId');
  if (cached) return cached;
  const me = await jira.myself('app');
  if (me?.accountId) await store.setMeta('appAccountId', me.accountId);
  return me?.accountId || null;
}

/**
 * Someone assigned a work item to Tenet, or @mentioned Tenet in a comment. Tenet checks it now,
 * hands an assigned work item back (to whoever had it before, else to the person who assigned it),
 * and replies with the verdict and a receipt. The receipt is also logged on the work item for the
 * panel and the evidence pack. Rules only: no AI, no Forge LLM.
 */
export async function reviewOnRequest(key, { via = 'assignment', requestedBy = null, previousAssignee = null } = {}) {
  const ev = await evaluateIssue(key);
  const decisions = await store.listDecisions();
  const byId = new Map(decisions.map((d) => [d.id, d]));
  let handBack = 'none';
  let handedBackTo = null;
  if (via === 'assignment') {
    handBack = 'failed';
    const self = await appAccountId();
    const targets = [...new Set([previousAssignee, requestedBy].filter((a) => a && a !== self)), null];
    for (const target of targets) {
      try {
        await jira.assign(key, target, 'app');
        handedBackTo = target;
        handBack = target ? 'returned' : 'unassigned';
        break;
      } catch (e) {
        console.log(`hand back ${key} (${target ? 'to a person' : 'unassign'}) failed: ${e.message}`); // no account ids in logs
      }
    }
  }
  const review = buildReview(ev, byId, { via, requestedBy, handBack, handedBackTo });
  await jira.addComment(key, review.comment, 'app');
  await recordReceipt(key, {
    tool: via === 'mention' ? 'mention' : 'assignment',
    via: 'Jira',
    agent: 'Tenet',
    counts: { conflict: review.counts.conflicts, check: review.counts.checks },
    conflictIds: review.conflictIds,
  });
  await store.logActivity({ type: 'review', title: `${key} ${via === 'mention' ? '@mentioned Tenet' : 'assigned to Tenet'}: ${review.outcome}` });
  return { outcome: review.outcome, counts: review.counts, handBack, handedBackTo };
}

/** Keep an existing description brief in step with the verdicts (no new comment). */
async function refreshBriefIfPresent(key, ev) {
  const prev = await store.getBriefState(key);
  if (!prev) return;
  try {
    const decisions = await store.listDecisions();
    const brief = buildBrief(ev, new Map(decisions.map((d) => [d.id, d])), today());
    if (brief.signature === prev.signature) return;
    await jira.updateDescription(key, withTenetBlock(ev.item.descriptionAdf, brief.panel), 'app');
    await store.setBriefState(key, { ...prev, signature: brief.signature, at: new Date().toISOString() });
  } catch (e) {
    console.log(`brief refresh ${key}: ${e.message}`);
  }
}

/**
 * "This should conflict": teach a decision the team's own wording. The phrase becomes part of the
 * decision's guardrail (it inherits the decision's context, e.g. "in logs", but not its verb), and the change is
 * audit-logged on the decision, in the activity feed and on the work item.
 */
export async function addAlias(decisionId, phrase, { accountId = null, via = 'Tenet', issueKey = null } = {}) {
  const words = String(phrase || '').trim().replace(/\s+/g, ' ');
  if (words.length < 2 || words.length > 60) throw new Error('An alias is a word or short phrase (2–60 characters).');
  const problem = aliasProblem(words);
  if (problem) throw new Error(problem);
  const d = await store.getDecision(decisionId);
  if (!d) throw new Error(`No decision ${decisionId}.`);
  if (!(await canManage(d, accountId))) throw new Error(`Only the owner of ${d.id} or a Jira admin can teach it new words.`);
  const mg = { ...(d.manualGuard || {}) };
  const current = mg.avoid || [];
  if (!current.some((a) => a.toLowerCase() === words.toLowerCase())) mg.avoid = [...current, words];
  if (!(mg.taught || []).some((a) => a.toLowerCase() === words.toLowerCase())) mg.taught = [...(mg.taught || []), words];
  d.manualGuard = mg;
  d.guard = deriveGuard(d.statement, { refDate: d.decidedAt, explicit: mergeExplicit(d.sourceGuard, mg) });
  d.aliasLog = [...(d.aliasLog || []), { phrase: words, by: accountId, at: new Date().toISOString(), via, issueKey }].slice(-50);
  d.updatedAt = new Date().toISOString();
  await store.saveDecision(d);
  await store.setMeta('decisionsChangedAt', new Date().toISOString());
  await store.logActivity({ type: 'alias', decisionId: d.id, title: `Learned “${words}” for ${d.id}${issueKey ? ` from ${issueKey}` : ''}`, via, by: accountId });
  if (issueKey) {
    try {
      await jira.addComment(
        issueKey,
        adf.doc([
          adf.panel('note', [
            adf.p(adf.strong(`⚑ Tenet learned a team alias: “${words}”`), ` now counts against ${d.id}.`),
            adf.p(d.statement),
            accountId ? adf.p('Taught by ', adf.mention(accountId), ` via ${via}`) : adf.p(`Via ${via}`),
          ]),
        ]),
        'user'
      );
    } catch (e) {
      console.log(`alias comment failed: ${e.message}`);
    }
  }
  return decisionView(d);
}

/** After "This should conflict": why the decision still does not flag the work item, or null. */
export async function aliasNote(item, decisionId, phrase) {
  const { decisions, scoping } = await register();
  const d = decisions.find((x) => x.id === decisionId);
  return d ? taughtButQuiet(item, d, String(phrase || '').trim(), { today: today(), scoping }) : null;
}

/** Record that an agent checked this work item (shown in the panel as an "agent receipt"). */
export async function recordReceipt(issueKey, { tool, via, agent, counts, conflictIds, plan }) {
  if (!issueKey) return;
  const prior = await store.getReceipts(issueKey);
  const version = tool === 'check-plan' ? prior.filter((r) => r.tool === 'check-plan').length + 1 : null;
  await store.addReceipt(issueKey, {
    tool,
    via: via || 'Agent',
    agent: agent ? String(agent).slice(0, 40) : null,
    counts,
    conflictIds: conflictIds || [],
    version,
    plan: plan ? String(plan).replace(/\s+/g, ' ').slice(0, 160) : null,
  });
}

/** Re-check open work items (after decisions change). Writes properties only when they change. */
export async function recheckOpenWork({ max = 100, projectKey = null } = {}) {
  const jql = `${projectKey ? `project = "${projectKey}" AND ` : ''}statusCategory != Done ORDER BY updated DESC`;
  const issues = await jira.searchIssues(jql, { max });
  let changed = 0;
  let checked = 0;
  let failed = 0;
  for (const i of issues) {
    if (!hasTime()) break;
    checked += 1;
    const before = i.properties?.tenet;
    try {
      const ev = await evaluateIssue(i.key, { issue: i });
      if (!before || before.conflictCount !== ev.counts.conflict || before.checkCount !== ev.counts.check) changed++;
    } catch (e) {
      // One odd or vanished work item must not stop the re-check of the rest.
      failed += 1;
      console.log(`re-check ${i.key} failed: ${e.message}`);
    }
  }
  return { checked, changed, failed, remaining: issues.length - checked };
}

// ---------- Overview ----------------------------------------------------------------------

export async function overview({ accountId = null } = {}) {
  const [decisions, settings, activity, lastSync] = await Promise.all([store.listDecisions(), store.getSettings(), store.getActivity(), store.getMeta('lastSyncAt')]);
  const t = today();
  const active = decisions.filter((d) => isActive(d, t));
  let conflictCount = null;
  let checkCount = null;
  try {
    const c = await conflicts({ includeChecks: true, max: 100, accountId });
    conflictCount = c.filter((x) => x.conflictCount > 0).length;
    checkCount = c.filter((x) => x.conflictCount === 0 && x.checkCount > 0).length;
  } catch (e) {
    console.log(`conflict count failed: ${e.message}`);
  }
  return {
    decisions: {
      total: decisions.length,
      active: active.length,
      superseded: decisions.filter((d) => d.status === 'superseded').length,
      stale: active.filter((d) => d.reviewBy && d.reviewBy < t).length,
      guarded: active.filter((d) => ['prohibition', 'requirement', 'freeze', 'standard'].includes(d.guard?.kind)).length,
      bySource: {
        confluence: decisions.filter((d) => d.source?.type === 'confluence').length,
        jira: decisions.filter((d) => d.source?.type === 'jira').length,
        recorded: decisions.filter((d) => d.source?.type === 'tenet').length,
      },
    },
    workItems: { conflicts: conflictCount, checks: checkCount },
    activity: activity.slice(0, 12),
    settings,
    lastSync,
    confluence: await confluence.isAvailable(),
    upcomingFreezes: active
      .filter((d) => d.guard?.kind === 'freeze' && d.guard.window?.from && d.guard.window.from >= addDays(t, -30))
      .map((d) => ({ id: d.id, title: d.title, window: d.guard.window })),
  };
}

// ---------- Change-control evidence -------------------------------------------------------

/**
 * Gather the evidence for a project and period: every work item updated in the period that Tenet
 * checked, with decisions, conflicts, acknowledgements, gate blocks, transitions and agent checks.
 * Only work items the caller can see are included.
 */
export async function collectEvidence({ projectKey, from = null, to = null, accountId = null, max = 200 }) {
  const key = String(projectKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(key)) throw new Error('Give a Jira project key, e.g. KPAY.');
  const end = to || today();
  const start = from || addDays(end, -30);
  const jql = `project = "${key}" AND updated >= "${start}" AND updated < "${addDays(end, 1)}" ORDER BY updated DESC`;
  const issues = await searchVisible(jql, { max, fields: ['summary', 'status'] }, accountId);
  const base = await jira.baseUrl();
  const decisions = await store.listDecisions();
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const items = [];
  const touched = new Set();
  for (const i of issues) {
    if (!hasTime(6000)) break;
    const p = i.properties?.tenet || null;
    const [acks, receipts, blocks, transitions, brief] = await Promise.all([
      store.getDismissals(i.key),
      store.getReceipts(i.key),
      store.getBlocks(i.key),
      store.getTransitions(i.key),
      store.getBriefState(i.key),
    ]);
    const inPeriod = (x) => !x.at || (x.at.slice(0, 10) >= start && x.at.slice(0, 10) <= end);
    const acknowledgements = Object.entries(acks).map(([decisionId, a]) => ({ decisionId, ...a, verdict: 'conflict' })).filter(inPeriod);
    if (!p && !acknowledgements.length && !receipts.length && !blocks.length) continue;
    const ids = [...(p?.decisionIds || []), ...(p?.acknowledgedIds || [])];
    ids.forEach((id) => touched.add(id));
    const conflictIds = p?.conflictIds || [];
    // The property lists decision ids as conflicts, then checks, then aligned (propertySummary).
    const checkIds = (p?.decisionIds || []).slice(conflictIds.length, conflictIds.length + (p?.checkCount || 0));
    items.push({
      key: i.key,
      summary: i.fields?.summary || '',
      status: i.fields?.status?.name || null,
      url: `${base}/browse/${i.key}`,
      decisions: [...new Set(ids)].map((id) => ({
        id,
        verdict: conflictIds.includes(id) ? 'conflict' : (p?.acknowledgedIds || []).includes(id) ? 'conflict (acknowledged)' : checkIds.includes(id) ? 'check' : 'aligned',
      })),
      conflicts: conflictIds,
      checks: checkIds,
      openConflicts: p?.openConflictCount ?? conflictIds.length,
      acknowledgements,
      receipts: receipts.filter(inPeriod),
      blocks: blocks.filter(inPeriod),
      transitions: transitions.filter(inPeriod),
      brief: brief || null,
    });
  }
  const relevant = decisions.filter((d) => touched.has(d.id) || (d.status || 'active') === 'active');
  return {
    project: key,
    from: start,
    to: end,
    generatedAt: new Date().toISOString(),
    generatedBy: accountId,
    items,
    decisions: relevant.map((d) => ({ id: d.id, alias: d.alias, statement: d.statement, ownerLabel: d.ownerLabel || null, owner: d.owner || null, status: d.status || 'active', source: d.source || null })),
    truncated: items.length < issues.length && !hasTime(6000),
    byIdSize: byId.size,
  };
}

/** Write the evidence pack as a dated Confluence page (under "Change-control evidence"). */
export async function generateEvidence({ projectKey, from, to, spaceKey = null, accountId = null, via = 'Tenet', as = 'user' }) {
  const model = await collectEvidence({ projectKey, from, to, accountId });
  const totals = evidenceTotals(model);
  const doc = evidenceDoc(model);
  if (!(await confluence.isAvailable())) return { written: false, reason: 'Confluence is not available on this site.', totals, model };
  const settings = await store.getSettings();
  let spaceId = null;
  if (spaceKey) spaceId = (await confluence.findSpaceByKey(spaceKey))?.id || null;
  if (!spaceId && settings.sample?.spaceId) spaceId = settings.sample.spaceId;
  if (!spaceId && settings.evidenceSpaceId) spaceId = settings.evidenceSpaceId;
  if (!spaceId) throw new Error('Choose a Confluence space for the evidence (space key).');
  let parent = await confluence.findPageByTitle(spaceId, 'Change-control evidence', as).catch(() => null);
  if (!parent) {
    parent = await confluence.createPage(
      { spaceId, title: 'Change-control evidence', adfDoc: adf.doc([adf.p('Evidence packs generated by Tenet for change-control reviews, one page per project and period.')]) },
      as
    );
  }
  // Titles are unique per space: the generation time (to the second) keeps every pack.
  const title = `Change-control evidence: ${model.project}, ${model.from} to ${model.to} (generated ${model.generatedAt.slice(0, 19).replace('T', ' ')} UTC)`;
  const page = await confluence.createPage({ spaceId, title, adfDoc: doc, parentId: parent.id }, as);
  const wiki = await confluence.wikiBase();
  const url = page?._links?.webui ? `${wiki}${page._links.webui}` : null;
  await store.logActivity({ type: 'evidence', title: `Evidence pack for ${model.project} (${model.from} to ${model.to}): ${totals.workItems} work items`, via, by: accountId });
  return { written: true, url, title, totals };
}

/** The issue property the review gate reads (as the app). */
/** The review gate's view of a work item: its stored verdict summary, or a fresh check. */
export async function readGateState(key) {
  const issue = await jira.getIssue(key, 'app');
  const p = issue?.properties?.tenet;
  if (p) return p;
  // Never checked (e.g. created before Tenet was installed): check it now.
  return (await evaluateIssue(key, { issue })).property;
}

/** A visible note on the work item when the review gate could not check a transition. */
export async function noteNotChecked(key, { toName, reason }) {
  const doc = adf.doc([
    adf.p(
      adf.strong('Tenet could not check this transition'),
      `${toName ? ` (to ${toName})` : ''} against the team's decisions, so it was allowed. Reason: ${reason}. `,
      'Open the Tenet panel and choose Re-check; the miss is listed in the change-control evidence.'
    ),
  ]);
  await jira.addComment(key, doc, 'app');
}

export async function statusName(id) {
  if (!id) return null;
  return jira.statusName(id);
}

// ---------- Starter guardrails ----------------------------------------------------------------

/** The page body for a starter pack: one ◇ decision per guardrail, with why and the rule. */
function packDoc(pack) {
  const content = [adf.panel('note', [adf.p(pack.intro)])];
  for (const it of pack.items) {
    const rule = [
      it.avoid?.length ? `Rules out: ${it.avoid.join(', ')}` : null,
      it.prefer?.length ? `Prefers: ${it.prefer.join(', ')}` : null,
      it.requires ? `Requires: ${it.requires.must} (when: ${it.requires.when})` : null,
    ].filter(Boolean);
    content.push(adf.decisions([it.statement], `tenet-pack-${it.key}`));
    content.push(adf.p(`Why: ${it.why}`));
    if (rule.length) content.push(adf.p(`Tenet rule: ${rule.join(' · ')}`));
  }
  return adf.doc(content);
}

/**
 * Install a starter pack as ordinary team decisions: a Confluence page with one ◇ decision per
 * guardrail (when Confluence is available), each with its rule. Re-installing updates nothing a
 * person has already edited. Owners or admins can then edit or retire each decision.
 */
export async function installPack(packKey, { spaceKey = null, accountId = null, as = 'user' } = {}) {
  const { packByKey } = await import('./packs.js');
  const pack = packByKey(packKey);
  if (!pack) throw new Error(`No starter pack ${packKey}.`);
  const settings = await store.getSettings();
  const decidedAt = today();
  let page = null;
  let base = '';
  if (await confluence.isAvailable()) {
    let spaceId = null;
    if (spaceKey) spaceId = (await confluence.findSpaceByKey(spaceKey))?.id || null;
    if (!spaceId && settings.sample?.spaceId) spaceId = settings.sample.spaceId;
    if (!spaceId && settings.evidenceSpaceId) spaceId = settings.evidenceSpaceId;
    if (!spaceId) throw new Error('Choose a Confluence space for the starter guardrails (space key).');
    page = await confluence.findPageByTitle(spaceId, pack.title, as).catch(() => null);
    if (!page) {
      page = await confluence.createPage({ spaceId, title: pack.title, adfDoc: packDoc(pack) }, as);
      await confluence.addLabels(page.id, ['decision', 'tenet', 'starter-guardrails'], as).catch(() => null);
    }
    base = await confluence.wikiBase();
  }
  const raws = pack.items.map((it) => {
    const localId = `tenet-pack-${it.key}-1`; // adf.decisions numbers items from 1
    const source = page
      ? { type: 'confluence', kind: 'decision-item', pageId: String(page.id), title: pack.title, url: `${base}${page._links?.webui || ''}`, localId, via: 'Tenet starter pack' }
      : { type: 'tenet', kind: 'starter-pack', title: pack.title, via: 'Tenet starter pack' };
    return {
      sourceKey: page ? `confluence:${page.id}:${localId}` : `tenet:pack:${pack.key}:${it.key}`,
      statement: it.statement,
      title: null,
      rationale: it.why,
      status: 'active',
      ownerAccountId: null,
      ownerLabel: 'Starter guardrail: assign an owner',
      decidedAt,
      supersedesRefs: [],
      source,
      // Kept as "manual" so re-reading the page never drops the rule; marked as the pack's.
      manualGuard: { avoid: it.avoid || [], prefer: it.prefer || [], requires: it.requires || null, by: { via: 'Tenet starter pack', accountId, at: new Date().toISOString() } },
      manual: { rationale: it.why },
    };
  });
  // Re-installing refreshes the pack's own rules, but never one a person has edited since.
  const existing = new Map((await store.listDecisions({ fresh: true })).filter((d) => d.sourceKey).map((d) => [d.sourceKey, d]));
  for (const raw of raws) {
    const d = existing.get(raw.sourceKey);
    if (d && d.manualGuard?.by?.via === 'Tenet starter pack' && JSON.stringify({ ...d.manualGuard, by: null }) !== JSON.stringify({ ...raw.manualGuard, by: null })) {
      d.manualGuard = raw.manualGuard;
      d.guard = deriveGuard(d.statement, { refDate: d.decidedAt, explicit: mergeExplicit(d.sourceGuard, d.manualGuard) });
      await store.saveDecision(d);
    }
  }
  const touched = await sync.upsertRaw(raws);
  await store.setMeta(`pack:${pack.key}`, { installedAt: new Date().toISOString(), by: accountId, pageId: page?.id || null });
  await store.logActivity({ type: 'pack', title: pack.title, via: 'Tenet', by: accountId });
  return { pack: pack.key, title: pack.title, decisions: raws.length, added: touched.length, page: page ? { id: String(page.id), url: `${base}${page._links?.webui || ''}` } : null };
}
