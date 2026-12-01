// Forge KVS persistence for decisions, settings and per-issue state.
// Decisions themselves live in Confluence and Jira; this store is the index Tenet
// rebuilds from them (plus decisions recorded through Tenet).

import { kvs, WhereConditions } from '@forge/kvs';
import { memo, forget } from './memo.js';
import { normaliseRef } from '../engine/adf.js';

const DECISION = 'decision:';
const SOURCE = 'src:';
const SETTINGS = 'settings';
const META = 'meta:';

// FNV-1a: stable short keys for arbitrary source identifiers (KVS keys allow a limited charset).
export function hashKey(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function invalidate() {
  forget('decisions');
}

export async function listDecisions({ fresh = false } = {}) {
  if (fresh) invalidate();
  return memo('decisions', loadDecisions);
}

async function loadDecisions() {
  const list = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(DECISION)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results) list.push(r.value);
    cursor = page.nextCursor;
  } while (cursor);
  list.sort((a, b) => idNum(a.id) - idNum(b.id));
  return list;
}

function idNum(id) {
  return Number(String(id || '').replace(/\D/g, '')) || 0;
}

export async function getDecision(id) {
  if (!id) return null;
  const ref = normaliseRef(id);
  if (/^DEC-\d+$/.test(ref)) return (await kvs.get(`${DECISION}${ref}`)) || null;
  const all = await listDecisions();
  const byAlias = all.find((d) => d.alias && normaliseRef(d.alias) === ref);
  if (byAlias) return byAlias;
  // Bare numbers mean DEC ids ("3" → DEC-3).
  if (/^\d+$/.test(ref)) return (await kvs.get(`${DECISION}DEC-${Number(ref)}`)) || null;
  return null;
}

export async function idForSource(sourceKey) {
  return kvs.get(`${SOURCE}${hashKey(sourceKey)}`);
}

/**
 * Save a decision. New records get the next free DEC id; the create uses FAIL_IF_EXISTS so two
 * concurrent syncs can never write different decisions under the same id.
 */
export async function saveDecision(rec) {
  if (!rec.id) {
    let n = Number((await kvs.get(`${META}seq`)) || 0);
    for (let attempt = 0; ; attempt++) {
      n += 1;
      const id = `DEC-${n}`;
      try {
        await kvs.set(`${DECISION}${id}`, { ...rec, id }, { keyPolicy: 'FAIL_IF_EXISTS' });
        rec.id = id;
        break;
      } catch (e) {
        if (attempt > 50) throw e;
      }
    }
    await kvs.set(`${META}seq`, n);
  } else {
    await kvs.set(`${DECISION}${rec.id}`, rec);
  }
  if (rec.sourceKey) await kvs.set(`${SOURCE}${hashKey(rec.sourceKey)}`, rec.id);
  invalidate();
  return rec;
}

export async function deleteDecision(rec) {
  await kvs.delete(`${DECISION}${rec.id}`);
  if (rec.sourceKey) await kvs.delete(`${SOURCE}${hashKey(rec.sourceKey)}`);
  invalidate();
}

const DEFAULT_SETTINGS = {
  autoCheck: true,
  cql: '',
  watchedSpaces: [],
  sample: null,
};

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...((await kvs.get(SETTINGS)) || {}) };
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await kvs.set(SETTINGS, next);
  return next;
}

export async function getMeta(name) {
  return kvs.get(`${META}${name}`);
}

export async function setMeta(name, value) {
  if (value === null || value === undefined) return kvs.delete(`${META}${name}`);
  return kvs.set(`${META}${name}`, value);
}

// Per-issue acknowledgements: { [decisionId]: { kind: 'exception' | 'not-relevant', reason, by, at } }.
// An acknowledged conflict no longer counts as open (the workflow validator lets the item move on).
export async function getDismissals(issueKey) {
  return (await kvs.get(`dismiss:${issueKey}`)) || {};
}

export async function setDismissal(issueKey, decisionId, accountId, on = true, { kind = 'not-relevant', reason = '' } = {}) {
  const cur = await getDismissals(issueKey);
  if (on) cur[decisionId] = { kind, reason: String(reason || '').slice(0, 500), by: accountId || null, at: new Date().toISOString() };
  else delete cur[decisionId];
  if (Object.keys(cur).length) await kvs.set(`dismiss:${issueKey}`, cur);
  else await kvs.delete(`dismiss:${issueKey}`);
  return cur;
}

// Agent receipts: every agent check of a work item (Rovo or MCP), newest first, capped.
export async function addReceipt(issueKey, receipt) {
  const list = (await kvs.get(`receipts:${issueKey}`)) || [];
  list.unshift({ at: new Date().toISOString(), ...receipt });
  await kvs.set(`receipts:${issueKey}`, list.slice(0, 20));
  return list;
}

export async function getReceipts(issueKey) {
  return (await kvs.get(`receipts:${issueKey}`)) || [];
}

// Change-control history per work item: status transitions and review-gate blocks (capped).
async function pushCapped(key, entry, cap = 50) {
  const list = (await kvs.get(key)) || [];
  list.unshift({ at: new Date().toISOString(), ...entry });
  await kvs.set(key, list.slice(0, cap));
}
export const addTransition = (issueKey, entry) => pushCapped(`history:${issueKey}`, entry);
export const getTransitions = async (issueKey) => (await kvs.get(`history:${issueKey}`)) || [];
export const addBlock = (issueKey, entry) => pushCapped(`blocks:${issueKey}`, entry);
export const getBlocks = async (issueKey) => (await kvs.get(`blocks:${issueKey}`)) || [];

// The last brief posted for an agent handoff: { signature, at, commentId }.
export async function getBriefState(issueKey) {
  return kvs.get(`brief:${issueKey}`);
}

export async function setBriefState(issueKey, state) {
  return kvs.set(`brief:${issueKey}`, state);
}

// Activity feed for the overview page (most recent first, capped).
export async function logActivity(entry) {
  const list = (await kvs.get('activity')) || [];
  list.unshift({ at: new Date().toISOString(), ...entry });
  await kvs.set('activity', list.slice(0, 50));
}

export async function getActivity() {
  return (await kvs.get('activity')) || [];
}
