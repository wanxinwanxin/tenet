// Turns raw sources (Confluence pages, Jira comments, agent/UI input) into decision records.
// Pure functions: callers fetch the source data and persist the results.

import { extractDecisionItems, parseAdr, adfToText, normaliseRef } from './adf.js';
import { deriveGuard } from './extract.js';
import { isAllTeams } from './scope.js';

const DECISION_COMMENT = /^\s*(?:◇\s*)?(?:decision|decided|we decided(?: that)?|final decision|agreed)\s*[:\-–—]\s*(.+)$/is;

export function scopeFrom(appliesTo = []) {
  const scope = { projects: [], components: [], labels: [] };
  for (const raw of appliesTo) {
    const v = raw.trim();
    if (!v) continue;
    if (isAllTeams(v)) {
      scope.all = true;
      continue;
    }
    const m = v.match(/^(project|component|label)s?\s*[:=]?\s*(.+)$/i);
    if (m) {
      const k = m[1].toLowerCase();
      scope[k === 'project' ? 'projects' : k === 'component' ? 'components' : 'labels'].push(m[2].trim());
    } else if (/^[A-Z][A-Z0-9]{1,9}$/.test(v)) scope.projects.push(v);
    else scope.components.push(v);
  }
  return scope;
}

// "… Applies to: all teams." at the end of a decision, or on its own line on the page.
const APPLIES_TAIL = /\s*[([]?\s*\bapplies to\s*[:\-–]\s*([^)\]\n]+?)\s*[)\]]?\s*\.?\s*$/i;
const APPLIES_LINE = /^\s*applies to\s*[:\-–]\s*(.+?)\s*\.?\s*$/im;

/** Split a trailing "Applies to: …" off a decision's text. */
export function splitAppliesTo(text) {
  const m = APPLIES_TAIL.exec(String(text || ''));
  if (!m) return { text: String(text || ''), appliesTo: [] };
  return { text: String(text).slice(0, m.index).trim(), appliesTo: m[1].split(/\s*(?:,|;|\band\b)\s*/).filter(Boolean) };
}

function firstSentence(text, max = 160) {
  const s = String(text || '').split(/(?<=[.!?])\s/)[0];
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Decisions found on one Confluence page: every native decision item, plus the page itself
 * when it is an ADR. `page` is a Confluence v2 page with an atlas_doc_format body.
 */
export function decisionsFromPage(page, { baseUrl = '', spaceKey = null } = {}) {
  const body = page?.body?.atlas_doc_format?.value ?? page?.body?.value ?? page?.body;
  const url = page?._links?.webui ? `${baseUrl}${page._links.webui}` : page?.url || null;
  const decidedAt = (page?.createdAt || page?.version?.createdAt || '').slice(0, 10) || null;
  const out = [];
  const common = {
    source: { type: 'confluence', pageId: String(page.id), title: page.title, url, spaceKey, spaceId: page.spaceId || null },
  };

  const adr = parseAdr(body, page.title || '');
  if (adr && adr.statement) {
    const g = adr.guardrail;
    out.push({
      ...common,
      sourceKey: `confluence:${page.id}:adr`,
      statement: adr.statement,
      title: page.title,
      rationale: adr.rationale,
      consequences: adr.consequences,
      status: adr.status,
      alias: adr.alias,
      supersededByRef: adr.supersededByRef,
      supersedesRefs: g.supersedes,
      ownerAccountId: page.authorId || page.version?.authorId || null,
      ownerLabel: g.owner || null,
      decidedAt,
      reviewBy: g.reviewBy,
      scope: scopeFrom(g.appliesTo),
      explicit: {
        avoid: g.avoid,
        prefer: g.prefer,
        requires: g.requiresWhen && g.requiresMust ? { when: g.requiresWhen, must: g.requiresMust } : null,
      },
      source: { ...common.source, kind: 'adr' },
    });
  }

  // A page-wide "Applies to:" line scopes every decision item on the page that has none of its own.
  const pageLine = APPLIES_LINE.exec(adfToText(body) || '');
  const pageApplies = pageLine ? pageLine[1].split(/\s*(?:,|;|\band\b)\s*/).filter(Boolean) : [];
  for (const item of extractDecisionItems(body)) {
    const own = splitAppliesTo(item.text);
    const text = own.appliesTo.length ? own.text : item.text;
    out.push({
      ...common,
      sourceKey: `confluence:${page.id}:${item.localId || item.text.slice(0, 40)}`,
      statement: text,
      title: firstSentence(text, 90),
      rationale: item.heading ? `From “${page.title}” › ${item.heading}` : `From “${page.title}”`,
      status: 'active',
      ownerAccountId: item.mentions[0]?.id || page.authorId || page.version?.authorId || null,
      decidedAt: item.dates[0] || decidedAt,
      scope: scopeFrom(own.appliesTo.length ? own.appliesTo : pageApplies),
      source: { ...common.source, kind: 'decision-item', localId: item.localId },
    });
  }
  return out;
}

/** A Jira comment that starts with "Decision:" (or contains native decision items). */
export function decisionsFromJiraComment(issue, comment, { baseUrl = '' } = {}) {
  const out = [];
  const url = `${baseUrl}/browse/${issue.key}?focusedCommentId=${comment.id}`;
  const base = {
    source: { type: 'jira', kind: 'comment', issueKey: issue.key, commentId: String(comment.id), url, title: issue.fields?.summary || issue.key },
    ownerAccountId: comment.author?.accountId || null,
    decidedAt: (comment.created || '').slice(0, 10) || null,
    status: 'active',
    rationale: `Decided on ${issue.key}: ${issue.fields?.summary || ''}`.trim(),
    scope: { projects: issue.fields?.project?.key ? [] : [], components: [], labels: [] },
  };
  for (const item of extractDecisionItems(comment.body)) {
    out.push({ ...base, sourceKey: `jira:${issue.key}:${comment.id}:${item.localId}`, statement: item.text, title: firstSentence(item.text, 90) });
  }
  if (!out.length) {
    const text = adfToText(comment.body).trim();
    const m = DECISION_COMMENT.exec(text);
    if (m) {
      const statement = m[1].replace(/\s+/g, ' ').trim();
      out.push({ ...base, sourceKey: `jira:${issue.key}:${comment.id}`, statement, title: firstSentence(statement, 90) });
    }
  }
  return out;
}

/**
 * Build or refresh a full decision record.
 * @param {object} raw from decisionsFromPage / decisionsFromJiraComment / agent input
 * @param {object|null} existing the stored record with the same sourceKey (keeps id, owner name, notes)
 */
/**
 * Combine the guardrail written in the source (an ADR's "Guardrail" section) with corrections
 * made in Tenet. Corrections add to the source unless they say `replace`.
 */
export function mergeExplicit(source, manual) {
  const src = source || {};
  const man = manual || {};
  const list = (a, b) => [...new Set([...(a || []), ...(b || [])])];
  return {
    avoid: man.replace && man.avoid ? man.avoid : list(src.avoid, man.avoid),
    prefer: man.replace && man.prefer ? man.prefer : list(src.prefer, man.prefer),
    requires: man.requires || src.requires || null,
    window: man.window || src.window || null,
    taught: list(src.taught, man.taught),
    replace: Boolean(man.replace),
  };
}

export function toRecord(raw, existing = null, now = new Date().toISOString()) {
  // Fields set by people or agents in Tenet survive re-harvesting the source.
  const manual = existing?.manual || raw.manual || {};
  const manualGuard = existing?.manualGuard || raw.manualGuard || null;
  const sourceGuard = raw.explicit || null;
  const explicit = mergeExplicit(sourceGuard, manualGuard);
  const guard = deriveGuard(raw.statement, { refDate: raw.decidedAt || now.slice(0, 10), explicit });
  return {
    id: existing?.id || raw.id || null,
    sourceKey: raw.sourceKey,
    alias: raw.alias || existing?.alias || null,
    title: raw.title || firstSentence(raw.statement, 90),
    statement: raw.statement,
    rationale: manual.rationale || raw.rationale || '',
    consequences: raw.consequences || '',
    status: existing?.statusOverride || (existing?.supersededBy ? 'superseded' : raw.status || 'active'),
    supersededBy: existing?.supersededBy || null,
    supersededByRef: raw.supersededByRef || null,
    supersedesRefs: raw.supersedesRefs || existing?.supersedesRefs || [],
    supersedes: existing?.supersedes || [],
    owner: raw.owner || existing?.owner || (raw.ownerAccountId ? { accountId: raw.ownerAccountId } : null),
    ownerLabel: raw.ownerLabel || existing?.ownerLabel || null,
    decidedAt: raw.decidedAt || existing?.decidedAt || now.slice(0, 10),
    reviewBy: manual.reviewBy || raw.reviewBy || guard.reviewBy || existing?.reviewBy || null,
    scope: manual.scope || raw.scope || existing?.scope || { projects: [], components: [], labels: [] },
    tags: raw.tags || existing?.tags || [],
    guard,
    manualGuard,
    sourceGuard,
    manual,
    source: raw.source || existing?.source || { type: 'tenet' },
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

/** Resolve "superseded by ADR-007" / "supersedes DEC-3" references between records. */
export function linkSupersession(records) {
  const byRef = new Map();
  for (const r of records) {
    if (r.id) byRef.set(normaliseRef(r.id), r);
    if (r.alias) byRef.set(normaliseRef(r.alias), r);
  }
  const changed = new Set();
  for (const r of records) {
    if (r.supersededByRef && !r.supersededBy) {
      const newer = byRef.get(normaliseRef(r.supersededByRef));
      if (newer) {
        r.supersededBy = newer.id;
        r.status = 'superseded';
        newer.supersedes = [...new Set([...(newer.supersedes || []), r.id])];
        changed.add(r.id).add(newer.id);
      }
    }
    for (const ref of r.supersedesRefs || []) {
      const older = byRef.get(normaliseRef(ref));
      if (older && older.id !== r.id && older.supersededBy !== r.id) {
        older.supersededBy = r.id;
        older.status = 'superseded';
        r.supersedes = [...new Set([...(r.supersedes || []), older.id])];
        changed.add(r.id).add(older.id);
      }
    }
  }
  return [...changed];
}
