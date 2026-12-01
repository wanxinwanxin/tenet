// "Load the sample team": creates a Confluence space with decisions (ADR pages and meeting
// notes with native ◇ decisions) and a Jira project whose work items exercise every verdict.
// Split into three steps so each call stays well inside the function time limit.

import * as store from './store.js';
import * as jira from './jira.js';
import * as confluence from './confluence.js';
import * as sync from './sync.js';
import * as service from './service.js';
import { SAMPLE_PROJECT, SAMPLE_SPACE, samplePages, sampleIssues, sampleLocalPages } from './sample.js';
import { decisionsFromPage, decisionsFromJiraComment } from '../engine/records.js';
import { adf } from '../engine/adf.js';
import { hasTime } from './memo.js';

export async function status() {
  const settings = await store.getSettings();
  const s = settings.sample || {};
  return {
    confluence: await confluence.isAvailable(),
    steps: s.steps || {},
    projectKey: s.projectKey || null,
    spaceKey: s.spaceKey || null,
    issueKeys: s.issueKeys || [],
    seededAt: s.seededAt || null,
    logPageId: settings.logPageId || null,
  };
}

async function saveSample(patch) {
  const settings = await store.getSettings();
  const sample = { ...(settings.sample || {}), ...patch, steps: { ...(settings.sample?.steps || {}), ...(patch.steps || {}) } };
  await store.saveSettings({ sample });
  return sample;
}

/** Step 1: decisions. Confluence pages if Confluence is there, otherwise stored directly. */
export async function stepDecisions({ as = 'user' } = {}) {
  const day = service.today();
  if (!(await confluence.isAvailable())) {
    const raws = sampleLocalPages(day).flatMap((p) => decisionsFromPage(p)).map((r) => ({ ...r, source: { ...r.source, type: 'sample', url: null } }));
    await sync.upsertRaw(raws);
    await saveSample({ steps: { decisions: 'local' } });
    return { mode: 'local', done: true, decisions: raws.length };
  }

  let space = await confluence.findSpaceByKey(SAMPLE_SPACE.key);
  if (!space) {
    try {
      space = await confluence.createSpace(
        {
          key: SAMPLE_SPACE.key,
          name: SAMPLE_SPACE.name,
          description: 'Sample decisions for Tenet: ADR pages and meeting notes with ◇ decisions.',
        },
        as
      );
    } catch (e) {
      // No permission to create spaces: keep going with the decisions stored in Tenet.
      console.log(`create space failed, using local sample decisions: ${e.message}`);
      const raws = sampleLocalPages(day).flatMap((p) => decisionsFromPage(p)).map((r) => ({ ...r, source: { ...r.source, type: 'sample', url: null } }));
      await sync.upsertRaw(raws);
      await saveSample({ steps: { decisions: 'local' }, note: `Could not create a Confluence space (${e.message.slice(0, 120)}).` });
      return { mode: 'local', done: true, decisions: raws.length };
    }
  }
  const spaceId = String(space.id);
  const homepageId = space.homepageId ? String(space.homepageId) : null;
  const base = await confluence.wikiBase();
  const existing = { ...((await store.getSettings()).sample?.pages || {}) };
  const pages = { ...existing };
  const reread = new Set(Object.keys(existing).filter((k) => existing[k]?.reread));
  let createdNow = 0;
  for (const p of samplePages(day)) {
    let created = pages[p.key];
    if (!created && createdNow > 0 && !hasTime()) {
      // Out of time: save progress; the page calls this step again to continue.
      await saveSample({ spaceKey: SAMPLE_SPACE.key, spaceId, pages });
      return { mode: 'confluence', done: false, created: Object.keys(pages).length };
    }
    if (!created) {
      // A previous install may have left the page behind: reuse it (and read it back) instead of
      // failing on the duplicate title.
      const found = await confluence.findPageByTitle(spaceId, p.title, as).catch(() => null);
      if (found) {
        created = { id: String(found.id), webui: found._links?.webui || null, title: p.title, reread: true };
        reread.add(p.key);
      } else {
        const res = await confluence.createPage({ spaceId, title: p.title, adfDoc: p.body, parentId: homepageId }, as);
        created = { id: String(res.id), webui: res._links?.webui || null, title: p.title };
        try {
          await confluence.addLabels(created.id, p.labels, as);
        } catch (e) {
          console.log(`labels for ${p.title}: ${e.message}`);
        }
      }
      pages[p.key] = created;
      createdNow += 1;
      await saveSample({ spaceKey: SAMPLE_SPACE.key, spaceId, pages });
    }
  }
  // Index from the content we wrote (no waiting for search indexing); pages found from an
  // earlier install are read back, since someone may have edited them.
  const raws = [];
  for (const p of samplePages(day)) {
    const created = pages[p.key];
    let page = { id: created.id, title: p.title, createdAt: `${day}T09:00:00.000Z`, _links: { webui: created.webui }, body: { atlas_doc_format: { value: JSON.stringify(p.body) } } };
    if (reread.has(p.key)) {
      try {
        page = await confluence.getPage(created.id);
      } catch (e) {
        console.log(`re-read ${p.title}: ${e.message}`);
      }
    }
    raws.push(...decisionsFromPage(page, { baseUrl: base, spaceKey: SAMPLE_SPACE.key }));
  }
  await sync.upsertRaw(raws);
  await store.saveSettings({ logPageId: pages.log?.id || null, watchedSpaces: [SAMPLE_SPACE.key] });
  await saveSample({ spaceKey: SAMPLE_SPACE.key, spaceId, pages, steps: { decisions: 'confluence' } });
  return { mode: 'confluence', done: true, decisions: raws.length, spaceKey: SAMPLE_SPACE.key, url: pages.log?.webui ? `${base}${pages.log.webui}` : null };
}

/** Step 2: the Jira project and work items. */
export async function stepWorkItems({ accountId, projectKey = null, as = 'user' }) {
  let key = projectKey;
  if (!key) {
    const existing = await jira.getProject(SAMPLE_PROJECT.key);
    if (!existing) {
      await jira.createProject({ key: SAMPLE_PROJECT.key, name: SAMPLE_PROJECT.name, leadAccountId: accountId, description: 'Sample work items for Tenet.' }, as);
    }
    key = SAMPLE_PROJECT.key;
  }
  const type = await jira.pickIssueType(key);
  if (!type) throw new Error(`No usable work type in project ${key}.`);
  const prev = (await store.getSettings()).sample || {};
  const keys = prev.projectKey === key && prev.issueKeys?.length ? [...prev.issueKeys] : [];
  const items = sampleIssues(service.today());
  for (let i = keys.length; i < items.length; i++) {
    if (!hasTime()) return { projectKey: key, issueKeys: keys, done: false };
    const it = items[i];
    const created = await jira.createIssue(
      { projectKey: key, issueTypeId: type.id, summary: it.summary, description: it.description, labels: it.labels, dueDate: it.dueDate },
      as
    );
    keys.push(created.key);
    if (it.comment) await jira.addComment(created.key, adf.doc([adf.p(it.comment)]), as);
    await saveSample({ projectKey: key, issueKeys: keys });
  }
  await saveSample({ projectKey: key, issueKeys: keys, steps: { workItems: 'done' } });
  return { projectKey: key, issueKeys: keys, done: true };
}

/** Step 3: harvest the Jira comment decision and check every sample work item. */
export async function stepIndex() {
  const s = (await store.getSettings()).sample || {};
  const keys = s.issueKeys || [];
  const checked = s.checked || [];
  // Decisions written as comments on sample work items ("Decision: …"). Done once, then saved.
  if (!s.harvested) {
    const items = sampleIssues(service.today());
    const base = await jira.baseUrl();
    for (let i = 0; i < Math.min(items.length, keys.length); i++) {
      if (!items[i].comment) continue;
      const issue = await jira.getIssue(keys[i]);
      const comments = await jira.getComments(keys[i]);
      await sync.upsertRaw(comments.flatMap((c) => decisionsFromJiraComment(issue, c, { baseUrl: base })));
    }
    await saveSample({ harvested: true });
  }
  const results = [...checked];
  let doneNow = 0;
  for (const k of keys) {
    if (results.some((r) => r.key === k)) continue;
    // Always make progress: at least one work item per call, then stop when time runs short.
    if (doneNow > 0 && !hasTime()) {
      await saveSample({ checked: results });
      return { results, done: false };
    }
    const ev = await service.evaluateIssue(k);
    if (ev.issue.agentHandoff) await service.ensureBrief(k, { ev });
    results.push({ key: k, summary: ev.issue.summary, counts: ev.counts, top: ev.verdicts.find((v) => !v.dismissed)?.verdict || 'clear' });
    doneNow += 1;
  }
  await store.setMeta('lastSyncAt', new Date().toISOString());
  await saveSample({ steps: { index: 'done' }, checked: [], harvested: false, seededAt: new Date().toISOString() });
  await store.logActivity({ type: 'seeded', title: `Sample team loaded: ${keys.length} work items checked` });
  return { results, done: true };
}
