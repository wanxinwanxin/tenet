// Forge KVS persistence for decisions, settings and per-issue state.
// Decisions themselves live in Confluence and Jira; this store is the index Precedent
// rebuilds from them (plus decisions recorded through Precedent).

import { kvs, WhereConditions } from '@forge/kvs';
import { memo, forget } from './memo.js';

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
  const key = String(id).toUpperCase().trim();
  const direct = await kvs.get(`${DECISION}${key}`);
  if (direct) return direct;
  // Allow lookups by alias (ADR-001) or by number only.
  const all = await listDecisions();
  return all.find((d) => d.alias === key || d.id === `DEC-${key.replace(/\D/g, '')}`) || null;
}

export async function idForSource(sourceKey) {
  return kvs.get(`${SOURCE}${hashKey(sourceKey)}`);
}

async function nextId() {
  let n = Number((await kvs.get(`${META}seq`)) || 0);
  // Guard against concurrent writers: skip ids that already exist.
  for (;;) {
    n += 1;
    const exists = await kvs.get(`${DECISION}DEC-${n}`);
    if (!exists) break;
  }
  await kvs.set(`${META}seq`, n);
  return `DEC-${n}`;
}

export async function saveDecision(rec) {
  if (!rec.id) rec.id = await nextId();
  await kvs.set(`${DECISION}${rec.id}`, rec);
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
  return kvs.set(`${META}${name}`, value);
}

// Per-issue "not relevant" dismissals: { [decisionId]: { by, at } }
export async function getDismissals(issueKey) {
  return (await kvs.get(`dismiss:${issueKey}`)) || {};
}

export async function setDismissal(issueKey, decisionId, accountId, on = true) {
  const cur = await getDismissals(issueKey);
  if (on) cur[decisionId] = { by: accountId || null, at: new Date().toISOString() };
  else delete cur[decisionId];
  await kvs.set(`dismiss:${issueKey}`, cur);
  return cur;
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
