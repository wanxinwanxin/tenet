// Product events and the hourly sweep.

import * as service from './lib/service.js';
import * as sync from './lib/sync.js';
import * as store from './lib/store.js';

/** Work item created or edited: re-check it so the panel, lozenge and JQL stay current. */
export async function onIssueEvent(event) {
  const key = event?.issue?.key;
  if (!key) return;
  const settings = await store.getSettings();
  if (!settings.autoCheck) return;
  try {
    const ev = await service.evaluateIssue(key);
    console.log(`checked ${key}: ${JSON.stringify(ev.counts)}`);
    // Handed to an agent (assigned to an app account or labelled agent-ready): attach the brief.
    if (ev.issue.agentHandoff) {
      const b = await service.ensureBrief(key, { ev });
      console.log(`brief ${key}: ${JSON.stringify(b)}`);
    }
  } catch (e) {
    console.log(`check ${key} failed: ${e.message}`);
  }
}

/** New comment: it may record a decision ("Decision: …" or a ◇ decision element). */
export async function onCommentEvent(event) {
  const key = event?.issue?.key;
  if (!key) return;
  try {
    const changed = await sync.syncJiraIssueComments(key);
    if (changed.length) {
      await store.setMeta('decisionsChangedAt', new Date().toISOString());
      await store.logActivity({ type: 'harvested', title: `${changed.length} decision(s) from a comment on ${key}`, decisionId: changed[0].id });
      await service.evaluateIssue(key);
    }
  } catch (e) {
    console.log(`comment sync ${key} failed: ${e.message}`);
  }
}

/** Hourly: pull new decisions from Confluence and Jira, then re-check open work if anything changed. */
export async function sweep() {
  const started = new Date().toISOString();
  await sync.migrateIfNeeded();
  const [c, j] = await Promise.all([sync.syncConfluence().catch((e) => ({ error: e.message })), sync.syncJira().catch((e) => ({ error: e.message }))]);
  await store.setMeta('lastSyncAt', started);
  const lastSweep = await store.getMeta('lastSweepAt');
  const changedAt = await store.getMeta('decisionsChangedAt');
  const changed = (c.changed || 0) + (j.changed || 0) > 0 || (changedAt && (!lastSweep || changedAt > lastSweep));
  let recheck = null;
  if (changed) recheck = await service.recheckOpenWork({ max: 100 });
  await store.setMeta('lastSweepAt', started);
  console.log(`sweep: confluence=${JSON.stringify(c)} jira=${JSON.stringify(j)} recheck=${JSON.stringify(recheck)}`);
}
