// Thin Confluence REST client (v2 where possible, v1 for CQL search and labels).
// Tenet is a Jira app with optional Confluence compatibility: every call here must
// degrade gracefully on a site without Confluence.

import api, { route } from '@forge/api';
import { memo } from './memo.js';

function client(as) {
  return as === 'user' ? api.asUser() : api.asApp();
}

export class ConfluenceError extends Error {
  constructor(status, body, what) {
    super(`Confluence ${what} failed (${status}): ${String(body).slice(0, 300)}`);
    this.status = status;
  }
}

async function call(as, r, init = {}, what = 'request') {
  const res = await client(as).requestConfluence(r, {
    ...init,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) throw new ConfluenceError(res.status, text, what);
  return text ? JSON.parse(text) : null;
}

/** Is Confluence reachable for this installation? (memoised per invocation) */
export async function isAvailable() {
  return memo('confluence.available', async () => {
    try {
      await call('app', route`/wiki/api/v2/spaces?limit=1`, {}, 'probe');
      return true;
    } catch (e) {
      console.log(`Confluence not available: ${e.message}`);
      return false;
    }
  });
}

export async function findSpaceByKey(key, as = 'app') {
  const res = await call(as, route`/wiki/api/v2/spaces?keys=${key}&limit=1`, {}, 'find space');
  return res?.results?.[0] || null;
}

export async function createSpace({ key, name, description }, as = 'user') {
  const res = await call(
    as,
    route`/wiki/api/v2/spaces`,
    { method: 'POST', body: JSON.stringify({ key, name, description: { value: description, representation: 'plain' } }) },
    'create space'
  );
  return { id: String(res.id), key: res.key, name: res.name, homepageId: res.homepageId ? String(res.homepageId) : null };
}

export async function findPageByTitle(spaceId, title, as = 'app') {
  const res = await call(as, route`/wiki/api/v2/spaces/${spaceId}/pages?title=${title}&limit=5`, {}, 'find page');
  return (res?.results || []).find((p) => p.title === title) || null;
}

export async function createPage({ spaceId, title, adfDoc, parentId }, as = 'user') {
  const body = { spaceId: String(spaceId), status: 'current', title, body: { representation: 'atlas_doc_format', value: JSON.stringify(adfDoc) } };
  if (parentId) body.parentId = String(parentId);
  return call(as, route`/wiki/api/v2/pages`, { method: 'POST', body: JSON.stringify(body) }, 'create page');
}

export async function getPage(id, as = 'app') {
  return call(as, route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format&include-labels=true`, {}, 'get page');
}

export async function updatePage({ id, title, adfDoc, version, message }, as = 'app') {
  return call(
    as,
    route`/wiki/api/v2/pages/${id}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        id: String(id),
        status: 'current',
        title,
        body: { representation: 'atlas_doc_format', value: JSON.stringify(adfDoc) },
        version: { number: version, message: message || 'Updated by Tenet' },
      }),
    },
    'update page'
  );
}

export async function addLabels(pageId, labels, as = 'user') {
  if (!labels?.length) return null;
  return call(
    as,
    route`/wiki/rest/api/content/${pageId}/label`,
    { method: 'POST', body: JSON.stringify(labels.map((name) => ({ prefix: 'global', name }))) },
    'add labels'
  );
}

/** CQL search returning page ids, following pagination up to `max`. */
export async function searchPageIds(cql, { as = 'app', max = 200 } = {}) {
  const ids = [];
  let start = 0;
  for (;;) {
    const res = await call(as, route`/wiki/rest/api/search?cql=${cql}&limit=50&start=${start}`, {}, 'search');
    const results = res?.results || [];
    for (const r of results) {
      const id = r.content?.id || r.id;
      if (id && (r.content?.type || 'page') === 'page') ids.push(String(id));
    }
    start += results.length;
    if (!results.length || ids.length >= max || start >= (res?.totalSize ?? res?.size ?? 0)) break;
  }
  return [...new Set(ids)].slice(0, max);
}

/** Site base URL for building links to pages (…/wiki). */
export async function wikiBase() {
  return memo('confluence.base', async () => {
    try {
      const res = await call('app', route`/wiki/api/v2/spaces?limit=1`, {}, 'base');
      return res?._links?.base || '';
    } catch {
      return '';
    }
  });
}

export async function getSpace(id, as = 'app') {
  return call(as, route`/wiki/api/v2/spaces/${id}`, {}, 'get space');
}

const spaceKeys = new Map();
/** A space's key from its id (cached per invocation); null if it cannot be read. */
export async function spaceKeyOf(id) {
  if (!id) return null;
  if (!spaceKeys.has(String(id))) {
    try {
      spaceKeys.set(String(id), (await getSpace(id))?.key || null);
    } catch (e) {
      console.log(`space ${id}: ${e.message}`);
      return null;
    }
  }
  return spaceKeys.get(String(id));
}
