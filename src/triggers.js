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
    // Status changes go into the change-control history, with the conflicts open at the time.
    const st = (event?.changelog?.items || []).find((i) => i.field === 'status');
    if (st) {
      await store.addTransition(key, {
        from: st.fromString || null,
        to: st.toString || null,
        toCategory: ev.item?.done ? 'done' : null,
        by: event?.atlassianId || null,
        openConflicts: ev.counts.conflict,
      });
    }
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

/**
 * Review gate (jira:workflowValidator): blocks a transition while the work item has an open
 * conflict, and records each block for the change-control evidence. A work item Tenet has never
 * checked (e.g. created before install) is checked on the spot. If Tenet itself fails, the
 * transition is allowed (Tenet never locks a team out), but not silently: a "not checked" entry
 * goes into the evidence and a note is posted on the work item.
 */
export async function reviewGate(payload) {
  const key = payload?.issue?.key;
  const to = payload?.transition?.to?.id || null;
  const by = payload?.user?.accountId || null;
  let p;
  try {
    p = await service.readGateState(key);
  } catch (e) {
    await notChecked(key, { to, by, error: e.message });
    return { result: true };
  }
  if (!p.openConflictCount) return { result: true };
  let toName = null;
  try {
    toName = await service.statusName(to);
  } catch {
    /* name is cosmetic */
  }
  try {
    await store.addBlock(key, { kind: 'blocked', to, toName, by, conflictIds: p.conflictIds || [] });
  } catch (e) {
    console.log(`review gate ${key}: could not record the block (${e.message})`);
  }
  let names = (p.conflictIds || []).join(', ');
  try {
    const all = await store.listDecisions();
    names = (p.conflictIds || [])
      .map((id) => all.find((d) => d.id === id))
      .filter(Boolean)
      .map((d) => (d.alias && d.title.startsWith(d.alias) ? d.title : `${d.alias || d.id}: ${d.title}`))
      .join('; ');
  } catch {
    /* ids are enough */
  }
  return {
    result: false,
    errorMessage: `Tenet: ${key} conflicts with ${names || 'a team decision'}. Change the work, or acknowledge the conflict with a reason in the Tenet panel, then try again.`,
  };
}

/** Record, as visibly as Tenet can, that a transition went through unchecked. Never throws. */
async function notChecked(key, { to, by, error }) {
  console.log(`review gate ${key}: not checked (${error}); allowing`);
  if (!key) return;
  let toName = null;
  try {
    toName = await service.statusName(to);
  } catch {
    /* cosmetic */
  }
  const reason = String(error || 'unknown error').slice(0, 200);
  try {
    await store.addBlock(key, { kind: 'not-checked', to, toName, by, error: reason });
  } catch (e) {
    console.log(`review gate ${key}: could not record "not checked" (${e.message})`);
  }
  try {
    await service.noteNotChecked(key, { toName, reason });
  } catch (e) {
    console.log(`review gate ${key}: could not post the note (${e.message})`);
  }
}
