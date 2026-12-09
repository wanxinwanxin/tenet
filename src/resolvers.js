// Backend for the Jira UI (issue context panel and the Tenet global page).

import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import * as service from './lib/service.js';
import * as sync from './lib/sync.js';
import * as seed from './lib/seed.js';
import * as store from './lib/store.js';
import * as jira from './lib/jira.js';
import { tryOwn } from './lib/tryit.js';
import { parseSpaceLinks } from './engine/scope.js';

const resolver = new Resolver();

// Every resolver returns { ok, data } or { ok: false, error } so the UI can show errors inline.
const define = (name, fn) =>
  resolver.define(name, async (req) => {
    try {
      return { ok: true, data: await fn(req.payload || {}, req.context || {}) };
    } catch (e) {
      console.error(`${name} failed`, e);
      return { ok: false, error: e.message || String(e) };
    }
  });

// Site-wide changes (settings, loading the sample team) are for Jira admins.
async function requireAdmin() {
  if (!(await jira.isAdmin())) throw new Error('Only Jira admins can do this.');
}

function appIdFrom(ctx) {
  const m = String(ctx.localId || '').match(/extension\/([0-9a-f-]{36})\//i);
  return m ? m[1] : null;
}

// mode: 'fast' (no sync: first paint), 'stale' (sync if the index is old), 'refresh' (sync now).
define('issue.evaluate', async ({ key, refresh, mode }, ctx) => {
  const issueKey = key || ctx.extension?.issue?.key;
  const m = refresh ? 'refresh' : mode || 'stale';
  let synced = null;
  if (m === 'refresh') {
    await store.setMeta('lastSyncAt', new Date().toISOString());
    const [c, j] = await Promise.all([sync.syncConfluence().catch((e) => ({ error: e.message })), sync.syncJira().catch((e) => ({ error: e.message }))]);
    synced = { confluence: c, jira: j };
  } else if (m === 'stale') {
    synced = await sync.syncIfStale().catch((e) => ({ error: e.message }));
  }
  const ev = await service.evaluateIssue(issueKey, { as: 'user', accountId: ctx.accountId });
  return panelView(ev, issueKey, synced);
});

// What the issue panel needs (not the raw issue).
async function panelView(ev, issueKey, synced = null) {
  const { item, ...rest } = ev;
  const { property, ...view } = rest;
  const [receipts, brief, gate] = await Promise.all([store.getReceipts(issueKey), store.getBriefState(issueKey), store.getBlocks(issueKey)]);
  return { ...view, receipts, brief: brief || null, gate: gate.slice(0, 4), synced: Boolean(synced) };
}

define('issue.brief', async ({ key }, ctx) => {
  const issueKey = key || ctx.extension?.issue?.key;
  await service.readIssueFor(issueKey, ctx.accountId); // the caller must be able to see it
  const res = await service.ensureBrief(issueKey, { force: true });
  const ev = await service.evaluateIssue(issueKey, { as: 'user', accountId: ctx.accountId });
  return { ...(await panelView(ev, issueKey)), briefResult: res };
});

define('issue.dismiss', async ({ key, decisionId, on, kind, reason }, ctx) => {
  const issueKey = key || ctx.extension?.issue?.key;
  const ev = await service.dismiss(issueKey, decisionId, ctx.accountId, on !== false, { kind: kind || 'not-relevant', reason: reason || '' });
  return panelView(ev, issueKey);
});

define('decision.record', async (input, ctx) =>
  service.recordDecision({ ...input, issueKey: input.issueKey || ctx.extension?.issue?.key || null }, { accountId: ctx.accountId, via: 'Jira' })
);

define('decision.detail', async ({ id }, ctx) => {
  const d = await service.decisionDetail(id, { accountId: ctx.accountId });
  if (d) d.canEdit = await service.canManage({ owner: d.owner }, ctx.accountId);
  return d;
});

define('decision.update', async ({ id, ...input }, ctx) => {
  const view = await service.updateGuardrail(id, input, { accountId: ctx.accountId, via: 'Jira' });
  await store.setMeta('decisionsChangedAt', new Date().toISOString());
  return view;
});

define('decisions.list', async ({ query, includeHistory }) =>
  query ? service.searchDecisionList(query, { includeHistory, limit: 50 }) : service.listAllDecisions()
);

define('overview', async (_p, ctx) => {
  await sync.syncIfStale().catch((e) => console.log(`lazy sync: ${e.message}`));
  const ov = await service.overview({ accountId: ctx.accountId });
  return { ...ov, isAdmin: await jira.isAdmin() };
});

define('conflicts', async ({ projectKey }, ctx) => service.conflicts({ projectKey: projectKey || null, accountId: ctx.accountId }));

define('sync.now', async () => {
  await store.setMeta('lastSyncAt', new Date().toISOString());
  const [c, j] = await Promise.all([sync.syncConfluence({ full: true }), sync.syncJira({ full: true })]);
  const recheck = await service.recheckOpenWork({ max: 60 });
  await store.logActivity({ type: 'sync', title: `Synced: ${c.pages || 0} pages, ${j.issues || 0} issues with decision comments; ${recheck.checked} work items re-checked` });
  return { confluence: c, jira: j, recheck };
});

define('packs.list', async () => {
  const { PACKS } = await import('./lib/packs.js');
  const out = [];
  for (const p of PACKS) out.push({ key: p.key, title: p.title, intro: p.intro, count: p.items.length, installed: (await store.getMeta(`pack:${p.key}`)) || null });
  return out;
});
define('packs.install', async ({ key, spaceKey }, ctx) => {
  await requireAdmin();
  return service.installPack(key, { spaceKey: spaceKey || null, accountId: ctx.accountId });
});

define('seed.status', async () => seed.status());
define('seed.decisions', async () => {
  await requireAdmin();
  return seed.stepDecisions();
});
define('seed.workItems', async ({ projectKey }, ctx) => {
  await requireAdmin();
  return seed.stepWorkItems({ accountId: ctx.accountId, projectKey });
});
define('seed.index', async () => {
  await requireAdmin();
  return seed.stepIndex();
});

// "Try your own": pure check of pasted decisions against a pasted ticket or plan. Writes nothing.
define('tryit', async ({ decisions, work, dueDate, useIndex, aliases, taughtNow }) =>
  tryOwn({ decisions, work, dueDate, aliases: aliases || {}, taughtNow: taughtNow || null, index: useIndex ? await store.listDecisions() : [] })
);

// "This should conflict": save the work item's wording as a team alias on a stored decision.
define('decision.alias', async ({ decisionId, phrase, issueKey }, ctx) => {
  const view = await service.addAlias(decisionId, phrase, { accountId: ctx.accountId, via: issueKey ? 'Jira' : 'Try your own', issueKey: issueKey || null });
  if (!issueKey) return { decision: view };
  const ev = await service.evaluateIssue(issueKey, { as: 'user', accountId: ctx.accountId });
  return { decision: view, panel: await panelView(ev, issueKey), note: await service.aliasNote(ev.item, decisionId, phrase) };
});

define('evidence.generate', async ({ projectKey, from, to, spaceKey }, ctx) =>
  service.generateEvidence({ projectKey, from: from || null, to: to || null, spaceKey: spaceKey || null, accountId: ctx.accountId, via: 'Jira' })
);

define('projects.list', async () => jira.listProjects('user'));

define('settings.save', async (patch) => {
  await requireAdmin();
  const allowed = {};
  if (patch.autoCheck !== undefined) allowed.autoCheck = Boolean(patch.autoCheck);
  if (patch.watchedSpaces !== undefined) allowed.watchedSpaces = String(patch.watchedSpaces).split(/[\s,]+/).filter(Boolean);
  if (patch.cql !== undefined) allowed.cql = String(patch.cql);
  if (patch.spaceProjects !== undefined) allowed.spaceProjects = typeof patch.spaceProjects === 'string' ? parseSpaceLinks(patch.spaceProjects) : patch.spaceProjects || {};
  if (patch.companySpaces !== undefined) allowed.companySpaces = String(patch.companySpaces).split(/[\s,]+/).map((k) => k.toUpperCase()).filter(Boolean);
  return store.saveSettings(allowed);
});

define('app.info', async (_p, ctx) => {
  const appId = appIdFrom(ctx);
  let siteUrl = null;
  try {
    siteUrl = await jira.baseUrl();
  } catch {
    /* ignore */
  }
  return { appId, mcpUrl: appId ? `https://mcp.atlassian.com/forge/${appId}` : null, siteUrl, accountId: ctx.accountId };
});

export const handler = resolver.getDefinitions();

/** dynamicProperties for the issue context panel: a lozenge with the verdict count. */
export async function issueContextProps(payload) {
  const key = payload?.extension?.issue?.key || payload?.context?.extension?.issue?.key;
  if (!key) return {};
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/properties/tenet`);
    let p = res.ok ? (await res.json()).value : null;
    if (!p) {
      const ev = await service.evaluateIssue(key);
      p = { conflictCount: ev.counts.conflict, checkCount: ev.counts.check, alignedCount: ev.counts.aligned };
    }
    if (p.conflictCount > 0) return { status: { type: 'lozenge', value: { label: `${p.conflictCount} conflict${p.conflictCount > 1 ? 's' : ''}`, type: 'removed' } } };
    if (p.checkCount > 0) return { status: { type: 'lozenge', value: { label: `${p.checkCount} to check`, type: 'moved' } } };
    if (p.alignedCount > 0) return { status: { type: 'lozenge', value: { label: 'Aligned', type: 'success' } } };
    return { status: { type: 'lozenge', value: { label: 'Clear', type: 'default' } } };
  } catch (e) {
    console.log(`issueContextProps ${key}: ${e.message}`);
    return {};
  }
}
