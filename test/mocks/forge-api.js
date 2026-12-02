// In-memory stand-in for @forge/api: a tiny fake Jira + Confluence site (tests only).

export function route(strings, ...values) {
  return strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), '');
}

let invocation = 0;
export function newInvocation() {
  invocation += 1;
}
export function getAppContext() {
  return { invocationId: `inv-${invocation}`, invocationRemainingTimeInMillis: () => site.budget.remaining() };
}

export const site = {
  baseUrl: 'https://example.atlassian.net',
  me: 'acc-judge',
  confluence: true,
  denyUser: false, // simulate an external MCP client without user consent
  userIsAdmin: true,
  hidden: new Set(), // issue keys the user cannot browse
  unassignable: new Set(), // account ids Jira refuses as assignee
  projects: new Map(),
  issues: new Map(),
  spaces: new Map(),
  pages: new Map(),
  seq: { issue: 0, comment: 100, page: 1000, space: 1 },
  calls: [],
  failGet: null, // RegExp: GET requests to matching Jira paths return 500 (simulated outage)
  // Simulated time budget: each REST call costs `perCall` ms out of `start`.
  budget: { start: Infinity, perCall: 0, used: 0, remaining() { return this.start - this.used; } },
};

export function resetSite() {
  newInvocation();
  site.projects.clear();
  site.issues.clear();
  site.spaces.clear();
  site.pages.clear();
  site.seq = { issue: 0, comment: 100, page: 1000, space: 1 };
  site.calls = [];
  site.failGet = null;
  site.confluence = true;
  site.denyUser = false;
  site.userIsAdmin = true;
  site.hidden = new Set();
  site.unassignable = new Set();
  site.budget.start = Infinity;
  site.budget.perCall = 0;
  site.budget.used = 0;
}

const json = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  async text() {
    return body === undefined ? '' : JSON.stringify(body);
  },
  async json() {
    return body;
  },
});

function issueView(i, fields) {
  const f = { ...i.fields };
  return { id: i.id, key: i.key, fields: fields ? Object.fromEntries(Object.entries(f).filter(([k]) => fields.includes(k))) : f, properties: { ...i.properties } };
}

function matchJql(jql, i) {
  const p = i.properties.tenet || {};
  let ok = true;
  const proj = jql.match(/project = "([^"]+)"/);
  if (proj) ok = ok && i.fields.project.key === proj[1];
  if (/statusCategory != Done/.test(jql)) ok = ok && i.fields.status.statusCategory.key !== 'done';
  if (/\(issue\.property\[tenet\]\.conflictCount > 0 OR issue\.property\[tenet\]\.checkCount > 0\)/.test(jql)) ok = ok && ((p.conflictCount || 0) > 0 || (p.checkCount || 0) > 0);
  else if (/issue\.property\[tenet\]\.conflictCount > 0/.test(jql)) ok = ok && (p.conflictCount || 0) > 0;
  const dec = jql.match(/decisionIds = "([^"]+)"/);
  if (dec) ok = ok && (p.decisionIds || []).includes(dec[1]);
  if (/comment ~ "decision"/.test(jql)) ok = ok && i.comments.some((c) => JSON.stringify(c.body).toLowerCase().includes('decision'));
  return ok;
}

function jira(method, path, body, as) {
  const url = new URL(path, site.baseUrl);
  const p = url.pathname;
  let m;
  if (as === 'user' && site.denyUser) return json(401, { message: 'no consent' });
  if (p === '/rest/api/3/serverInfo') return json(200, { baseUrl: site.baseUrl });
  if (p === '/rest/api/3/myself') return json(200, { accountId: as === 'app' ? 'app-user' : site.me });
  if (p === '/rest/api/3/mypermissions') return json(200, { permissions: { ADMINISTER: { havePermission: as === 'user' && site.userIsAdmin } } });
  if (p === '/rest/api/3/search/jql' && method === 'POST') {
    const all = [...site.issues.values()].filter((i) => matchJql(body.jql, i) && !(as === 'user' && site.hidden.has(i.key))).reverse();
    return json(200, { issues: all.slice(0, body.maxResults || 50).map((i) => issueView(i)), isLast: true });
  }
  if (p === '/rest/api/3/permissions/check') {
    const ids = body.projectPermissions[0].issues;
    const visible = ids.filter((id) => body.accountId === site.me && ![...site.hidden].some((k) => site.issues.get(k)?.id === String(id)));
    return json(200, { projectPermissions: [{ permission: 'BROWSE_PROJECTS', issues: visible }] });
  }
  if ((m = p.match(/^\/rest\/api\/3\/status\/([^/]+)$/))) return json(200, { id: m[1], name: m[1] === '10002' ? 'Done' : 'In Review' });
  if ((m = p.match(/^\/rest\/api\/3\/project\/search$/))) return json(200, { values: [...site.projects.values()] });
  if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)$/))) {
    const pr = site.projects.get(decodeURIComponent(m[1]));
    return pr ? json(200, pr) : json(404, { errorMessages: ['No project'] });
  }
  if (p === '/rest/api/3/project' && method === 'POST') {
    if (!body.leadAccountId) return json(400, { errors: { lead: 'required' } });
    site.projects.set(body.key, { id: String(10000 + site.projects.size), key: body.key, name: body.name });
    return json(201, { id: 1, key: body.key });
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes$/))) return json(200, { issueTypes: [{ id: '10001', name: 'Task', subtask: false }] });
  if (p === '/rest/api/3/issue' && method === 'POST') {
    const pk = body.fields.project.key;
    const n = [...site.issues.values()].filter((i) => i.fields.project.key === pk).length + 1;
    const key = `${pk}-${n}`;
    const issue = {
      id: String(20000 + ++site.seq.issue),
      key,
      fields: { ...body.fields, project: { key: pk }, duedate: body.fields.duedate || null, components: [], status: { name: 'To Do', statusCategory: { key: 'new' } } },
      properties: {},
      comments: [],
    };
    site.issues.set(key, issue);
    return json(201, { id: issue.id, key });
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/properties\/tenet$/))) {
    const i = site.issues.get(decodeURIComponent(m[1]));
    if (!i) return json(404, {});
    if (method === 'PUT') {
      i.properties.tenet = body;
      return json(200, {});
    }
    return i.properties.tenet ? json(200, { key: 'tenet', value: i.properties.tenet }) : json(404, {});
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/assignee$/)) && method === 'PUT') {
    const i = site.issues.get(decodeURIComponent(m[1]));
    if (!i) return json(404, {});
    if (body.accountId && site.unassignable.has(body.accountId)) return json(400, { errorMessages: ['User cannot be assigned'] });
    i.fields.assignee = body.accountId ? { accountId: body.accountId, displayName: body.accountId, accountType: body.accountId === 'app-user' ? 'app' : 'atlassian' } : null;
    return json(204);
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment\/([^/]+)$/))) {
    const i = site.issues.get(decodeURIComponent(m[1]));
    return json(200, i.comments.find((c) => c.id === m[2]));
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/))) {
    const i = site.issues.get(decodeURIComponent(m[1]));
    if (!i || (as === 'user' && site.hidden.has(i.key))) return json(404, {});
    if (method === 'POST') {
      const c = { id: String(++site.seq.comment), body: body.body, created: new Date().toISOString(), author: { accountId: as === 'app' ? 'app-user' : site.me } };
      i.comments.push(c);
      return json(201, c);
    }
    const startAt = Number(url.searchParams.get('startAt') || 0);
    const max = Number(url.searchParams.get('maxResults') || 50);
    const all = url.searchParams.get('orderBy') === '-created' ? [...i.comments].reverse() : [...i.comments];
    return json(200, { comments: all.slice(startAt, startAt + max), total: all.length, startAt, maxResults: max });
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)$/))) {
    const i = site.issues.get(decodeURIComponent(m[1]));
    if (!i || (as === 'user' && site.hidden.has(i.key))) return json(404, { errorMessages: ['Issue does not exist'] });
    if (method === 'PUT') {
      Object.assign(i.fields, body.fields);
      return json(204);
    }
    return json(200, issueView(i));
  }
  return json(404, { errorMessages: [`fake jira: no route ${method} ${p}`] });
}

function hasEmptyText(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'text' && !node.text) return true;
  return (node.content || []).some(hasEmptyText);
}

function confluence(method, path, body) {
  if (!site.confluence) return json(404, { message: 'Confluence not installed' });
  const url = new URL(path, site.baseUrl);
  const p = url.pathname;
  let m;
  if (p === '/wiki/api/v2/spaces' && method === 'GET') {
    const keys = url.searchParams.get('keys');
    const list = [...site.spaces.values()].filter((s) => !keys || s.key === keys);
    return json(200, { results: list, _links: { base: `${site.baseUrl}/wiki` } });
  }
  if (p === '/wiki/api/v2/spaces' && method === 'POST') {
    const id = String(++site.seq.space);
    const homeId = String(++site.seq.page);
    site.pages.set(homeId, { id: homeId, title: `${body.name} Home`, spaceId: id, version: { number: 1 }, body: { atlas_doc_format: { value: '{"type":"doc","version":1,"content":[]}' } }, labels: [] });
    const s = { id, key: body.key, name: body.name, homepageId: homeId };
    site.spaces.set(id, s);
    return json(200, s);
  }
  if ((m = p.match(/^\/wiki\/api\/v2\/spaces\/([^/]+)$/)) && method === 'GET') {
    const sp = site.spaces.get(m[1]);
    return sp ? json(200, sp) : json(404, { message: 'no space' });
  }
  if ((m = p.match(/^\/wiki\/api\/v2\/spaces\/([^/]+)\/pages$/))) {
    const title = url.searchParams.get('title');
    const list = [...site.pages.values()].filter((pg) => pg.spaceId === m[1] && (!title || pg.title === title));
    return json(200, { results: list.map((pg) => ({ id: pg.id, title: pg.title, _links: pg._links })) });
  }
  if (body?.body?.value && hasEmptyText(JSON.parse(body.body.value))) return json(400, { message: 'INVALID_ADF: empty text node' });
  if (p === '/wiki/api/v2/pages' && method === 'POST') {
    if ([...site.pages.values()].some((pg) => pg.spaceId === body.spaceId && pg.title === body.title)) return json(400, { message: 'A page with this title already exists' });
    const id = String(++site.seq.page);
    const page = { id, title: body.title, spaceId: body.spaceId, parentId: body.parentId, version: { number: 1 }, createdAt: new Date().toISOString(), body: { atlas_doc_format: { value: body.body.value } }, labels: [], _links: { webui: `/spaces/X/pages/${id}` } };
    site.pages.set(id, page);
    return json(200, { id, title: body.title, _links: page._links });
  }
  if ((m = p.match(/^\/wiki\/api\/v2\/pages\/([^/]+)$/))) {
    const page = site.pages.get(m[1]);
    if (!page) return json(404, {});
    if (method === 'PUT') {
      if (body.version.number !== page.version.number + 1) return json(409, { message: 'version conflict' });
      page.version = { number: body.version.number };
      page.body = { atlas_doc_format: { value: body.body.value } };
      return json(200, page);
    }
    return json(200, page);
  }
  if ((m = p.match(/^\/wiki\/rest\/api\/content\/([^/]+)\/label$/))) {
    site.pages.get(m[1]).labels.push(...body.map((l) => l.name));
    return json(200, {});
  }
  if (p === '/wiki/rest/api/search') {
    const results = [...site.pages.values()].filter((pg) => pg.labels.some((l) => ['decision', 'adr', 'decision-log', 'meeting-notes'].includes(l)) || /ADR/.test(pg.title));
    return json(200, { results: results.map((pg) => ({ content: { id: pg.id, type: 'page' } })), totalSize: results.length, size: results.length });
  }
  return json(404, { message: `fake confluence: no route ${method} ${p}` });
}

function client(as) {
  return {
    async requestJira(path, init = {}) {
      const body = init.body ? JSON.parse(init.body) : undefined;
      site.calls.push(['jira', as, init.method || 'GET', path]);
      site.budget.used += site.budget.perCall;
      if (site.failGet && (init.method || 'GET') === 'GET' && site.failGet.test(path)) return json(500, { message: 'fake jira: simulated outage' });
      return jira(init.method || 'GET', path, body, as);
    },
    async requestConfluence(path, init = {}) {
      const body = init.body ? JSON.parse(init.body) : undefined;
      site.calls.push(['confluence', as, init.method || 'GET', path]);
      site.budget.used += site.budget.perCall;
      return confluence(init.method || 'GET', path, body, as);
    },
  };
}

const api = { asUser: () => client('user'), asApp: () => client('app') };
export default api;
