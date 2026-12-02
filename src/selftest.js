// Development-only diagnostics, reachable through a web trigger URL. Returns 404 in any
// environment other than development. Not in manifest.yml (the production manifest): only
// scripts/deploy-dev.sh adds its web trigger, for development deploys.
import api, { getAppContext, route } from '@forge/api';
import * as confluence from './lib/confluence.js';
import * as jira from './lib/jira.js';
import * as store from './lib/store.js';
import * as seed from './lib/seed.js';
import * as service from './lib/service.js';
import * as sync from './lib/sync.js';
import { reviewGate, onIssueEvent } from './triggers.js';
import { adf, adfToText } from './engine/adf.js';
import { samplePages } from './lib/sample.js';

const json = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(body, null, 1) });

export async function selftest(request) {
  const ctx = getAppContext();
  if (String(ctx?.environmentType || '').toUpperCase() !== 'DEVELOPMENT') return { statusCode: 404, body: '' };
  const q = Object.fromEntries(Object.entries(request?.queryParameters || {}).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const t0 = Date.now();
  try {
    let out;
    switch (q.step) {
      case 'probe': {
        await store.setMeta('selftest', { at: new Date().toISOString() });
        out = {
          env: ctx.environmentType,
          installation: String(ctx.installationAri || ''),
          confluence: await confluence.isAvailable(),
          jiraBase: await jira.baseUrl(),
          wikiBase: await confluence.wikiBase(),
          kvs: await store.getMeta('selftest'),
          projects: (await jira.searchIssues('created >= -365d order by created DESC', { max: 3, fields: ['summary'] })).map((i) => i.key),
          decisions: (await store.listDecisions({ fresh: true })).length,
          settings: await store.getSettings(),
        };
        break;
      }
      case 'seed-decisions':
        out = await seed.stepDecisions({ as: q.as || 'app' });
        break;
      case 'seed-work':
        out = await seed.stepWorkItems({ accountId: q.account, projectKey: q.project || null, as: q.as || 'app' });
        break;
      case 'seed-index':
        out = await seed.stepIndex();
        break;
      case 'evaluate':
        out = await service.evaluateIssue(q.key);
        delete out.item;
        break;
      case 'jql':
        out = (await jira.searchIssues(q.jql, { max: 50, fields: ['summary'] })).map((i) => ({ key: i.key, summary: i.fields.summary, tenet: i.properties?.tenet }));
        break;
      case 'decisions':
        out = (await store.listDecisions({ fresh: true })).map((d) => ({ id: d.id, alias: d.alias, status: d.status, kind: d.guard?.kind, statement: d.statement, source: d.source?.url }));
        break;
      case 'sync':
        out = { confluence: await sync.syncConfluence({ full: true }), jira: await sync.syncJira({ full: true }) };
        break;
      case 'issue': {
        const i = await jira.getIssue(q.key);
        const comments = await jira.getComments(q.key);
        out = {
          key: i.key,
          descriptionFirst: JSON.stringify(i.fields.description?.content?.[0] || null).slice(0, 600),
          comments: comments.map((c) => JSON.stringify(c.body).slice(0, 160)),
          property: i.properties?.tenet,
        };
        break;
      }
      case 'migrate':
        await store.setMeta('engineVersion', 0);
        out = { rederived: await sync.migrateIfNeeded() };
        break;
      case 'evidence':
        out = await service.generateEvidence({ projectKey: q.project || 'KPAY', from: q.from || null, to: q.to || null, accountId: q.account || null, as: 'app', via: 'selftest' });
        break;
      case 'gate': {
        out = await reviewGate({ issue: { key: q.key }, transition: { to: { id: q.to || '10002' } }, user: { accountId: q.account || null } });
        break;
      }
      case 'refresh-sample': {
        // Rewrite one sample page's body with the current sample text (keeps its title).
        const settings = await store.getSettings();
        const ref = settings.sample?.pages?.[q.key];
        const body = samplePages(service.today()).find((p) => p.key === q.key)?.body;
        if (!ref || !body) throw new Error(`No sample page ${q.key}`);
        const page = await confluence.getPage(ref.id);
        await confluence.updatePage({ id: page.id, title: page.title, adfDoc: body, version: page.version.number + 1, message: 'Tenet sample refresh' });
        out = { updated: page.title, sync: await sync.syncConfluence({ full: true }) };
        break;
      }
      case 'pack':
        out = await service.installPack(q.key || 'payments-change-control', { spaceKey: q.space || null, accountId: q.account || null, as: 'app' });
        break;
      case 'unpack': {
        // Take the starter pack off the demo site again: trash its page; the sync retires its decisions.
        const meta = await store.getMeta(`pack:${q.key || 'payments-change-control'}`);
        if (meta?.pageId) {
          // Empty the page (the app has write, not delete, scope); its decisions are then retired.
          const page = await confluence.getPage(meta.pageId);
          await confluence.updatePage({ id: page.id, title: page.title, adfDoc: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Starter guardrails removed from this demo site.' }] }] }, version: page.version.number + 1, message: 'Tenet demo cleanup' });
        }
        await store.setMeta(`pack:${q.key || 'payments-change-control'}`, null);
        let retired = 0;
        for (const d of await store.listDecisions({ fresh: true })) {
          if (meta?.pageId && d.source?.pageId === String(meta.pageId) && d.status !== 'retired') {
            d.status = 'retired';
            d.retiredReason = 'Starter guardrails removed from the demo site';
            await store.saveDecision(d);
            retired += 1;
          }
        }
        await store.setMeta('decisionsChangedAt', new Date().toISOString());
        out = { trashed: meta?.pageId || null, retired, recheck: await service.recheckOpenWork({ max: 100 }) };
        break;
      }
      case 'check':
        out = (await service.checkPlan(q.text || '', { projectKey: q.project || null })).verdicts
          .filter((v) => v.verdict !== 'related' || v.scoped)
          .map((v) => ({ id: v.decisionId, verdict: v.verdict, scoped: v.scoped || null, reason: v.reasons[0], appliesTo: v.decision?.appliesTo?.text }));
        break;
      case 'brief':
        out = await service.ensureBrief?.(q.key, { force: true });
        break;
      case 'assignees': {
        // Who Jira offers as assignees in a project (agent accounts included?), and their account types.
        const res = await api.asApp().requestJira(route`/rest/api/3/user/assignable/search?project=${q.project || 'KPAY'}&maxResults=100`, { headers: { Accept: 'application/json' } });
        const r = await res.json();
        out = Array.isArray(r) ? r.map((u) => ({ name: u.displayName, type: u.accountType, active: u.active })) : { status: res.status, r };
        break;
      }
      case 'assign-review': {
        // "Assign to Tenet" against real Jira, on a throwaway work item that is deleted afterwards
        // (keep=1 keeps it). An assignment made by the app itself is filtered out of its own
        // product events (ignoreSelf), so the trigger handler is called directly with the event a
        // person's assignment would produce.
        const pk = q.project || 'KPAY';
        const self = await service.appAccountId();
        const created = await jira.createIssue({
          projectKey: pk,
          issueTypeId: (await jira.pickIssueType(pk))?.id,
          summary: q.summary || 'Tenet selftest: store the full card number in the refund audit log',
          description: adf.doc([adf.p('Throwaway work item for the assign-to-Tenet selftest.')]),
          labels: ['tenet-selftest'],
        });
        const key = created.key;
        let assigned = null;
        try {
          await jira.assign(key, self, 'app');
          assigned = (await jira.getIssue(key)).fields.assignee?.displayName || null;
        } catch (e) {
          assigned = `refused: ${e.message}`;
        }
        await onIssueEvent({ issue: { key }, atlassianId: null, changelog: { items: [{ field: 'assignee', fieldId: 'assignee', from: null, to: self }] } });
        const after = await jira.getIssue(key);
        const last = (await jira.getComments(key))[0]; // newest first
        out = { key, tenetAssignable: assigned, assigneeAfter: after.fields.assignee?.displayName || null, reply: adfToText(last?.body).slice(0, 600), receipts: await store.getReceipts(key) };
        if (q.keep !== '1') {
          const del = await api.asApp().requestJira(route`/rest/api/3/issue/${key}`, { method: 'DELETE' });
          out.deleted = del.status;
        }
        break;
      }
      default:
        out = { steps: ['probe', 'seed-decisions', 'seed-work&account=', 'seed-index', 'evaluate&key=', 'jql&jql=', 'decisions', 'sync'] };
    }
    return json(200, { ok: true, ms: Date.now() - t0, out });
  } catch (e) {
    return json(200, { ok: false, ms: Date.now() - t0, error: e.message, stack: String(e.stack || '').split('\n').slice(0, 6) });
  }
}
