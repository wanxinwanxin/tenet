// Harvests decisions from Confluence pages and Jira comments into the Tenet index.

import * as confluence from './confluence.js';
import * as jira from './jira.js';
import * as store from './store.js';
import { decisionsFromPage, decisionsFromJiraComment, toRecord, linkSupersession, mergeExplicit } from '../engine/records.js';
import { deriveGuard } from '../engine/extract.js';
import { hasTime } from './memo.js';

// Pages likely to hold decisions. Native decision items on other pages are picked up when
// those pages are in a watched space.
const DEFAULT_CQL = 'type = page AND (label in ("decision", "decisions", "adr", "decision-log", "meeting-notes", "architecture") OR title ~ "ADR" OR title ~ "decision")';

function cqlFor(settings, sinceISO) {
  let cql = settings.cql?.trim() || DEFAULT_CQL;
  const spaces = settings.watchedSpaces || [];
  if (spaces.length) cql = `(${cql}) OR (type = page AND space in (${spaces.map((s) => `"${s}"`).join(', ')}))`;
  if (sinceISO) {
    // Relative windows avoid time-zone mistakes (absolute CQL/JQL dates use the user's zone).
    cql = `(${cql}) AND lastmodified >= now("-${minutesSince(sinceISO)}m")`;
  }
  return cql;
}

// Minutes since an ISO time, plus an hour of overlap; at least 60.
function minutesSince(iso) {
  return Math.max(60, Math.ceil((Date.now() - Date.parse(iso)) / 60000) + 60);
}

/** Upsert raw decisions (from one source) and retire ones that disappeared from it. */
export async function upsertRaw(raws, { sourcePrefix = null, complete = true } = {}) {
  const all = await store.listDecisions({ fresh: true });
  const bySource = new Map(all.filter((d) => d.sourceKey).map((d) => [d.sourceKey, d]));
  const touched = [];
  const seen = new Set();
  for (const raw of raws) {
    seen.add(raw.sourceKey);
    const existing = bySource.get(raw.sourceKey) || null;
    const rec = toRecord(raw, existing);
    if (existing && sameContent(existing, rec)) continue;
    await store.saveDecision(rec);
    touched.push(rec);
  }
  // A decision item deleted from its page is retired, not deleted: history matters.
  if (sourcePrefix && complete) {
    for (const d of all) {
      if (d.sourceKey?.startsWith(sourcePrefix) && !seen.has(d.sourceKey) && d.status !== 'retired') {
        d.status = 'retired';
        d.retiredReason = 'Removed from its source page';
        d.updatedAt = new Date().toISOString();
        await store.saveDecision(d);
        touched.push(d);
      }
    }
  }
  if (touched.length) {
    await relink();
    // Tells the hourly sweep to re-check open work, so JQL and the panel agree.
    await store.setMeta('decisionsChangedAt', new Date().toISOString());
  }
  return touched;
}

function sameContent(a, b) {
  return (
    a.statement === b.statement &&
    a.status === b.status &&
    a.rationale === b.rationale &&
    JSON.stringify(a.guard) === JSON.stringify(b.guard) &&
    JSON.stringify(a.scope) === JSON.stringify(b.scope) &&
    a.reviewBy === b.reviewBy
  );
}

/** Resolve supersession references across the whole index and persist changes. */
export async function relink() {
  const all = await store.listDecisions({ fresh: true });
  const changed = new Set(linkSupersession(all));
  for (const d of all) if (changed.has(d.id)) await store.saveDecision(d);
  return changed.size;
}

export async function syncPage(pageId, { spaceKey = null } = {}) {
  const page = await confluence.getPage(pageId);
  const base = await confluence.wikiBase();
  // The space key decides which projects the page's decisions apply to (see engine/scope.js).
  const key = spaceKey || (await confluence.spaceKeyOf(page.spaceId));
  const raws = decisionsFromPage(page, { baseUrl: base, spaceKey: key });
  return upsertRaw(raws, { sourcePrefix: `confluence:${page.id}:` });
}

/**
 * Pull decisions from Confluence. Incremental (pages modified since the last sync) unless
 * `full` is set. Returns { pages, changed, available }.
 */
export async function syncConfluence({ full = false } = {}) {
  if (!(await confluence.isAvailable())) return { available: false, pages: 0, changed: 0 };
  const settings = await store.getSettings();
  const last = full ? null : await store.getMeta('lastConfluenceSync');
  const startedAt = new Date().toISOString();
  const ids = await confluence.searchPageIds(cqlFor(settings, last), { max: full ? 300 : 100 });
  let changed = 0;
  let done = 0;
  let failedPages = 0;
  for (const id of ids) {
    if (!hasTime(9000)) break; // the next sync continues from the last completed sync time
    done += 1;
    try {
      changed += (await syncPage(id)).length;
    } catch (e) {
      failedPages += 1;
      console.log(`sync page ${id} failed: ${e.message}`);
    }
  }
  // Only advance the high-water mark when every page was processed.
  if (done === ids.length && !failedPages) await store.setMeta('lastConfluenceSync', startedAt);
  return { available: true, pages: done, changed, remaining: ids.length - done };
}

/** Decisions written as Jira comments ("Decision: …" or native ◇ decision items). */
export async function syncJiraIssueComments(issueKey) {
  const issue = await jira.getIssue(issueKey);
  const { comments, complete } = await jira.getAllComments(issueKey);
  const base = await jira.baseUrl();
  const raws = comments.flatMap((c) => decisionsFromJiraComment(issue, c, { baseUrl: base }));
  // Only retire decisions missing from the comments when we saw every comment.
  return upsertRaw(raws, { sourcePrefix: `jira:${issueKey}:`, complete });
}

export async function syncJira({ full = false } = {}) {
  const last = full ? null : await store.getMeta('lastJiraSync');
  const startedAt = new Date().toISOString();
  const since = last ? ` AND updated >= -${minutesSince(last)}m` : '';
  let issues = [];
  try {
    issues = await jira.searchIssues(`comment ~ "decision"${since} ORDER BY updated DESC`, { max: full ? 100 : 50, fields: ['summary'] });
  } catch (e) {
    console.log(`jira decision search failed: ${e.message}`);
  }
  let changed = 0;
  let done = 0;
  let failed = false;
  for (const i of issues) {
    if (!hasTime(9000)) break;
    done += 1;
    try {
      changed += (await syncJiraIssueComments(i.key)).length;
    } catch (e) {
      failed = true;
      console.log(`sync comments ${i.key} failed: ${e.message}`);
    }
  }
  if (done === issues.length && !failed) await store.setMeta('lastJiraSync', startedAt);
  return { issues: done, changed, remaining: issues.length - done };
}

// Bump when the guardrail extractor changes, so stored guardrails are re-derived after an upgrade.
export const ENGINE_VERSION = 4;

/** Re-derive every stored guardrail if they were derived by an older engine. */
export async function migrateIfNeeded() {
  const v = Number((await store.getMeta('engineVersion')) || 0);
  if (v >= ENGINE_VERSION) return 0;
  const all = await store.listDecisions({ fresh: true });
  for (const d of all) {
    const status = d.status;
    d.guard = deriveGuard(d.statement, { refDate: d.decidedAt, explicit: mergeExplicit(d.sourceGuard, d.manualGuard) });
    d.status = status;
    await store.saveDecision(d);
  }
  await store.setMeta('engineVersion', ENGINE_VERSION);
  if (all.length) await store.setMeta('decisionsChangedAt', new Date().toISOString());
  return all.length;
}

/** Sync both sources if the last sync is older than `maxAgeMs` (lazy refresh on reads). */
export async function syncIfStale(maxAgeMs = 5 * 60 * 1000) {
  await migrateIfNeeded();
  const last = await store.getMeta('lastSyncAt');
  if (last && Date.now() - Date.parse(last) < maxAgeMs) return null;
  await store.setMeta('lastSyncAt', new Date().toISOString());
  const [c, j] = await Promise.all([syncConfluence().catch((e) => ({ error: e.message })), syncJira().catch((e) => ({ error: e.message }))]);
  return { confluence: c, jira: j };
}
