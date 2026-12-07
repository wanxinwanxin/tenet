// Thin Jira REST client. `as` selects the auth context: 'user' (respects the caller's
// permissions; UI resolvers and Rovo actions) or 'app' (triggers, scheduled jobs).

import api, { route } from '@forge/api';
import { adfToText, stripTenetBlock } from '../engine/adf.js';
import { memo } from './memo.js';

export const PROPERTY_KEY = 'tenet';
const ISSUE_FIELDS = ['summary', 'description', 'labels', 'components', 'duedate', 'status', 'project', 'issuetype', 'assignee', 'updated'];

function client(as) {
  return as === 'user' ? api.asUser() : api.asApp();
}

export class JiraError extends Error {
  constructor(status, body, what) {
    super(`Jira ${what} failed (${status}): ${String(body).slice(0, 300)}`);
    this.status = status;
  }
}

async function call(as, r, init = {}, what = 'request') {
  const res = await client(as).requestJira(r, {
    ...init,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) throw new JiraError(res.status, text, what);
  return text ? JSON.parse(text) : null;
}

/** Jira issue → the shape the matcher evaluates. */
export function toWorkItem(issue) {
  const f = issue.fields || {};
  return {
    key: issue.key,
    id: issue.id,
    summary: f.summary || '',
    description: adfToText(stripTenetBlock(f.description)),
    descriptionAdf: f.description || null,
    labels: Array.isArray(f.labels) ? f.labels.filter((l) => typeof l === 'string') : [],
    components: (Array.isArray(f.components) ? f.components : []).map((c) => c?.name).filter(Boolean),
    projectKey: f.project?.key || null,
    dueDate: f.duedate || null,
    done: f.status?.statusCategory?.key === 'done',
    status: f.status?.name || null,
    assignee: f.assignee ? { accountId: f.assignee.accountId, displayName: f.assignee.displayName, accountType: f.assignee.accountType || null } : null,
    issueType: f.issuetype?.name || null,
    property: issue.properties?.[PROPERTY_KEY] || null,
  };
}

export async function getIssue(key, as = 'app') {
  return call(as, route`/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS.join(',')}&properties=${PROPERTY_KEY}`, {}, `get issue ${key}`);
}

/** JQL search (enhanced search endpoint), following nextPageToken up to `max` issues. */
export async function searchIssues(jql, { as = 'app', max = 100, fields = ISSUE_FIELDS } = {}) {
  const issues = [];
  let nextPageToken;
  do {
    const body = { jql, fields, properties: [PROPERTY_KEY], maxResults: Math.min(100, max - issues.length) };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    const res = await call(as, route`/rest/api/3/search/jql`, { method: 'POST', body: JSON.stringify(body) }, 'search');
    issues.push(...(res.issues || []));
    nextPageToken = res.isLast === false || res.nextPageToken ? res.nextPageToken : null;
  } while (nextPageToken && issues.length < max);
  return issues;
}

export async function updateDescription(key, doc, as = 'app') {
  return call(as, route`/rest/api/3/issue/${key}`, { method: 'PUT', body: JSON.stringify({ fields: { description: doc } }) }, 'update description');
}

export async function setIssueProperty(key, value, as = 'app') {
  return call(as, route`/rest/api/3/issue/${key}/properties/${PROPERTY_KEY}`, { method: 'PUT', body: JSON.stringify(value) }, 'set property');
}

export async function getComments(key, as = 'app') {
  const res = await call(as, route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=50`, {}, 'get comments');
  return res?.comments || [];
}

/** Every comment (paged), up to `max`. `complete` is false if the work item has more. */
export async function getAllComments(key, { as = 'app', max = 500 } = {}) {
  const comments = [];
  let startAt = 0;
  let total = 0;
  for (;;) {
    const res = await call(as, route`/rest/api/3/issue/${key}/comment?startAt=${startAt}&maxResults=100`, {}, 'get comments');
    const page = res?.comments || [];
    comments.push(...page);
    total = res?.total ?? comments.length;
    startAt += page.length;
    if (!page.length || startAt >= total || comments.length >= max) break;
  }
  return { comments, complete: comments.length >= total };
}

/** Jira global admin? Checked as the user (UI and Rovo); false when there is no user context. */
export async function isAdmin() {
  try {
    const res = await call('user', route`/rest/api/3/mypermissions?permissions=ADMINISTER`, {}, 'my permissions');
    return Boolean(res?.permissions?.ADMINISTER?.havePermission);
  } catch {
    return false;
  }
}

/** Of these issue ids, the ones `accountId` can browse (one bulk permission check, as the app). */
export async function filterBrowsable(accountId, issueIds) {
  if (!accountId || !issueIds.length) return new Set();
  try {
    const res = await call(
      'app',
      route`/rest/api/3/permissions/check`,
      { method: 'POST', body: JSON.stringify({ accountId, projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], issues: issueIds.map(Number) }] }) },
      'permission check'
    );
    return new Set((res?.projectPermissions?.[0]?.issues || []).map(String));
  } catch {
    return new Set();
  }
}

export async function getComment(key, id, as = 'app') {
  return call(as, route`/rest/api/3/issue/${key}/comment/${id}`, {}, 'get comment');
}

export async function addComment(key, body, as = 'app') {
  return call(as, route`/rest/api/3/issue/${key}/comment`, { method: 'POST', body: JSON.stringify({ body }) }, 'add comment');
}

/** Set the assignee (null unassigns). */
export async function assign(key, accountId, as = 'app') {
  return call(as, route`/rest/api/3/issue/${key}/assignee`, { method: 'PUT', body: JSON.stringify({ accountId: accountId || null }) }, 'assign');
}

export async function myself(as = 'user') {
  return call(as, route`/rest/api/3/myself`, {}, 'myself');
}

export async function baseUrl() {
  return memo('jira.base', async () => (await call('app', route`/rest/api/3/serverInfo`, {}, 'serverInfo'))?.baseUrl || '');
}

export async function getProject(key, as = 'app') {
  try {
    return await call(as, route`/rest/api/3/project/${key}`, {}, 'get project');
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export async function listProjects(as = 'user') {
  const res = await call(as, route`/rest/api/3/project/search?maxResults=50&orderBy=name`, {}, 'list projects');
  return (res?.values || []).map((p) => ({ key: p.key, name: p.name, id: p.id, style: p.style }));
}

/** Create a software project, trying team-managed then company-managed Kanban templates. */
export async function createProject({ key, name, leadAccountId, description }, as = 'user') {
  const templates = ['com.pyxis.greenhopper.jira:gh-simplified-agility-kanban', 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic'];
  let lastErr;
  for (const projectTemplateKey of templates) {
    try {
      return await call(
        as,
        route`/rest/api/3/project`,
        {
          method: 'POST',
          body: JSON.stringify({ key, name, description, leadAccountId, projectTypeKey: 'software', projectTemplateKey, assigneeType: 'UNASSIGNED' }),
        },
        'create project'
      );
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

/** Pick the first standard issue type usable in a project (Task, Story, then anything not a sub-task). */
export async function pickIssueType(projectKey, as = 'app') {
  const res = await call(as, route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=50`, {}, 'issue types');
  const types = res?.issueTypes || res?.values || [];
  const usable = types.filter((t) => !t.subtask);
  return usable.find((t) => t.name === 'Task') || usable.find((t) => t.name === 'Story') || usable[0] || null;
}

export async function createIssue({ projectKey, issueTypeId, summary, description, labels, dueDate }, as = 'app') {
  const fields = { project: { key: projectKey }, issuetype: { id: issueTypeId }, summary, description, labels };
  if (dueDate) fields.duedate = dueDate;
  try {
    return await call(as, route`/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields }) }, 'create issue');
  } catch (e) {
    // Some projects hide the due date field on the create screen; retry without it.
    if (dueDate && e.status === 400) {
      delete fields.duedate;
      const created = await call(as, route`/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields }) }, 'create issue');
      try {
        await call(as, route`/rest/api/3/issue/${created.key}`, { method: 'PUT', body: JSON.stringify({ fields: { duedate: dueDate } }) }, 'set due date');
      } catch {
        /* due date not settable in this project */
      }
      return created;
    }
    throw e;
  }
}

/**
 * Can this user see the issue? Used when an action must run as the app (external MCP
 * clients without a user consent) so we never leak issues the caller cannot browse.
 */
export async function userCanBrowse(accountId, issueId) {
  if (!accountId) return false;
  try {
    const res = await call(
      'app',
      route`/rest/api/3/permissions/check`,
      { method: 'POST', body: JSON.stringify({ accountId, projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], issues: [Number(issueId)] }] }) },
      'permission check'
    );
    const granted = res?.projectPermissions?.[0]?.issues || [];
    return granted.map(Number).includes(Number(issueId));
  } catch {
    return false;
  }
}

export async function statusName(id) {
  const res = await call('app', route`/rest/api/3/status/${id}`, {}, 'status');
  return res?.name || null;
}
