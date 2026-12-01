// In-memory stand-in for @forge/kvs (tests only).
export const store = new Map();

export const WhereConditions = {
  beginsWith: (prefix) => ({ op: 'beginsWith', prefix }),
};

function query() {
  const state = { where: null, limit: 100, cursor: 0 };
  const q = {
    where(_field, cond) {
      state.where = cond;
      return q;
    },
    limit(n) {
      state.limit = n;
      return q;
    },
    cursor(c) {
      state.cursor = Number(c) || 0;
      return q;
    },
    async getMany() {
      const keys = [...store.keys()].filter((k) => !state.where || k.startsWith(state.where.prefix)).sort();
      const slice = keys.slice(state.cursor, state.cursor + state.limit);
      const next = state.cursor + state.limit < keys.length ? String(state.cursor + state.limit) : undefined;
      return { results: slice.map((key) => ({ key, value: structuredClone(store.get(key)) })), nextCursor: next };
    },
  };
  return q;
}

export const kvs = {
  async get(key) {
    return store.has(key) ? structuredClone(store.get(key)) : undefined;
  },
  async set(key, value, options = {}) {
    if (!/^(?!\s+$)[a-zA-Z0-9:._\s\-#]+$/.test(key)) throw new Error(`invalid key ${key}`);
    if (value === null || value === undefined) throw new Error(`null value for ${key}`);
    if (options.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw new Error(`key exists: ${key}`);
    if (JSON.stringify(value).length > 240 * 1024) throw new Error(`value too large for ${key}`);
    store.set(key, structuredClone(value));
  },
  async delete(key) {
    store.delete(key);
  },
  query,
};

export default kvs;
