// Atlassian Document Format (ADF) helpers: read decisions out of Confluence pages and
// Jira fields, and build ADF for the seed data and write-backs. Pure functions.

// ---------- Reading -------------------------------------------------------------------

/** A node's children. Tolerates hand-edited or truncated ADF (null entries, non-array content). */
const kids = (node) => (Array.isArray(node?.content) ? node.content.filter((c) => c && typeof c === 'object') : []);

function inlineText(node) {
  if (!node) return '';
  switch (node.type) {
    case 'text':
      return node.text || '';
    case 'mention':
      return node.attrs?.text || '@someone';
    case 'emoji':
      return node.attrs?.text || node.attrs?.shortName || '';
    case 'date': {
      const ts = Number(node.attrs?.timestamp);
      return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : '';
    }
    case 'status':
      return node.attrs?.text || '';
    case 'inlineCard':
      return node.attrs?.url || '';
    case 'hardBreak':
      return '\n';
    default:
      return kids(node).map(inlineText).join('');
  }
}

const BLOCKS = new Set([
  'paragraph', 'heading', 'listItem', 'taskItem', 'decisionItem', 'blockquote', 'codeBlock', 'panel', 'tableCell',
  'tableHeader', 'expand', 'nestedExpand', 'bulletList', 'orderedList', 'taskList', 'decisionList', 'table', 'tableRow',
  'mediaSingle', 'rule', 'layoutSection', 'layoutColumn', 'bodiedExtension',
]);

/** Plain text of an ADF document (blocks separated by newlines). Accepts a string too. */
export function adfToText(doc) {
  if (!doc) return '';
  if (typeof doc === 'string') {
    try {
      return adfToText(JSON.parse(doc));
    } catch {
      return doc;
    }
  }
  const out = [];
  const walk = (node) => {
    if (!node) return;
    if (['paragraph', 'heading', 'taskItem', 'decisionItem', 'codeBlock'].includes(node.type)) {
      const t = inlineText(node).trim();
      if (t) out.push(t);
      return;
    }
    if (node.type === 'text') {
      if (node.text) out.push(node.text);
      return;
    }
    for (const c of kids(node)) walk(c);
  };
  walk(doc);
  return out.join('\n');
}

function parseDoc(doc) {
  if (!doc) return null;
  if (typeof doc === 'string') {
    try {
      return JSON.parse(doc);
    } catch {
      return null;
    }
  }
  return doc;
}

/**
 * Find native Confluence/Jira decision items (the ◇ "Decision" element).
 * Returns [{ localId, text, mentions: [{id, text}], dates: [iso], heading }] for DECIDED items.
 */
export function extractDecisionItems(docIn) {
  const doc = parseDoc(docIn);
  if (!doc) return [];
  const out = [];
  let heading = '';
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'heading') heading = inlineText(node).trim();
    if (node.type === 'decisionItem') {
      const state = node.attrs?.state || 'DECIDED';
      const text = inlineText(node).replace(/\s+/g, ' ').trim();
      if (state === 'DECIDED' && text) {
        const mentions = [];
        const dates = [];
        const scan = (n) => {
          if (n.type === 'mention' && n.attrs?.id) mentions.push({ id: n.attrs.id, text: n.attrs.text || '' });
          if (n.type === 'date' && n.attrs?.timestamp) {
            const ts = Number(n.attrs.timestamp);
            if (Number.isFinite(ts)) dates.push(new Date(ts).toISOString().slice(0, 10));
          }
          kids(n).forEach(scan);
        };
        scan(node);
        out.push({ localId: node.attrs?.localId || null, text, mentions, dates, heading });
      }
      return;
    }
    for (const c of kids(node)) walk(c);
  };
  walk(doc);
  return out;
}

// Section headings recognised on ADR (architecture decision record) pages.
const SECTION_ALIASES = {
  status: 'status',
  context: 'context',
  background: 'context',
  problem: 'context',
  'problem statement': 'context',
  decision: 'decision',
  'decision outcome': 'decision',
  outcome: 'decision',
  consequences: 'consequences',
  implications: 'consequences',
  guardrail: 'guardrail',
  guardrails: 'guardrail',
  'tenet guardrail': 'guardrail',
  'applies to': 'guardrail',
  enforcement: 'guardrail',
};

/**
 * Parse an ADR-style page into sections. Returns null when the page is not an ADR.
 * { status, statement, rationale, consequences, guardrail: {avoid, prefer, appliesTo, reviewBy, supersedes} }
 */
export function parseAdr(docIn, title = '') {
  const doc = parseDoc(docIn);
  if (!doc) return null;
  const sections = {};
  let current = null;
  for (const block of kids(doc)) {
    if (block.type === 'heading') {
      const h = inlineText(block).trim().toLowerCase().replace(/[:.]$/, '');
      current = SECTION_ALIASES[h] || null;
      if (current && !sections[current]) sections[current] = [];
      continue;
    }
    if (current) {
      const t = adfToText(block).trim();
      if (t) sections[current].push(t);
    }
  }
  const titleLooksAdr = /^\s*(?:ADR|RFC|DR)[-\s#]?\d+/i.test(title);
  if (!sections.decision || !(titleLooksAdr || sections.context || sections.status)) return null;

  const statusText = (sections.status || []).join(' ').trim();
  let status = 'active';
  let supersededByRef = null;
  if (/supersed|replaced/i.test(statusText)) {
    status = 'superseded';
    const m = statusText.match(/\b((?:ADR|DEC|RFC|DR)[-\s#]?\d+)/i);
    if (m) supersededByRef = normaliseRef(m[1]);
  } else if (/deprecat|rejected|withdrawn|revoked|retired/i.test(statusText)) status = 'retired';
  else if (/propos|draft|review|discussion/i.test(statusText)) status = 'proposed';

  const guardrail = parseGuardrailLines(sections.guardrail || []);
  // "Decision" sections often begin with "We will…" — the first paragraph is the statement.
  const statement = (sections.decision || []).join(' ').replace(/\s+/g, ' ').trim();
  return {
    status,
    supersededByRef,
    statement,
    rationale: (sections.context || []).join('\n').trim(),
    consequences: (sections.consequences || []).join('\n').trim(),
    guardrail,
    alias: (title.match(/\b((?:ADR|RFC|DR)[-\s#]?\d+)/i) || [])[1] ? normaliseRef(title.match(/\b((?:ADR|RFC|DR)[-\s#]?\d+)/i)[1]) : null,
  };
}

// "adr 4" → "ADR-004" (ADR numbers are conventionally padded); "DEC-002" → "DEC-2" (Tenet ids are not).
export function normaliseRef(ref) {
  const raw = String(ref || '').trim().toUpperCase();
  const m = raw.match(/^(ADR|DEC|RFC|DR)[-\s#]?0*(\d+)$/);
  if (!m) return raw;
  return m[1] === 'DEC' ? `DEC-${Number(m[2])}` : `${m[1]}-${m[2].padStart(3, '0')}`;
}

/** Lines such as "Avoid: Redis, Memcached" / "Prefer: Postgres" / "Applies to: PAY, checkout". */
export function parseGuardrailLines(lines) {
  const g = { avoid: [], prefer: [], appliesTo: [], reviewBy: null, supersedes: [], requiresWhen: null, requiresMust: null, owner: null };
  const list = (s) =>
    s
      .split(/\s*(?:,|;|\bor\b)\s*/i)
      .map((x) => x.trim())
      .filter(Boolean);
  for (const raw of lines.flatMap((l) => l.split('\n'))) {
    const m = raw.match(/^\s*[-•*]?\s*([A-Za-z ]+?)\s*:\s*(.+)$/);
    if (!m) continue;
    const key = m[1].toLowerCase().trim();
    const val = m[2].trim();
    if (/^(avoid|forbid|forbids|forbidden|do not use|don't use|banned|no)$/.test(key)) g.avoid.push(...list(val));
    else if (/^(prefer|prefers|use|use instead|standard)$/.test(key)) g.prefer.push(...list(val));
    else if (/^(applies to|scope|projects?|components?)$/.test(key)) g.appliesTo.push(...list(val));
    else if (/^(review by|revisit by|review|expires|valid until)$/.test(key)) g.reviewBy = val;
    else if (/^(supersedes|replaces)$/.test(key)) g.supersedes.push(...list(val).map(normaliseRef));
    else if (/^(requires when|when)$/.test(key)) g.requiresWhen = val;
    else if (/^(requires|must)$/.test(key)) g.requiresMust = val;
    else if (/^(owner|owned by|decision owner|approver)$/.test(key)) g.owner = val;
  }
  return g;
}

// ---------- The Tenet brief block in Jira descriptions ------------------------------------

export const TENET_BLOCK_TITLE = 'Tenet · rules for this work item';

function isTenetBlock(node) {
  if (!node || node.type !== 'panel') return false;
  const first = (node.content || [])[0];
  return Boolean(first) && inlineText(first).trim().startsWith(TENET_BLOCK_TITLE);
}

/** The description without Tenet's own brief block (so Tenet never checks its own text). */
export function stripTenetBlock(docIn) {
  const doc = parseDoc(docIn);
  if (!doc || !Array.isArray(doc.content)) return doc;
  return { ...doc, content: doc.content.filter((n) => !isTenetBlock(n)) };
}

/** Put `panel` at the top of the description, replacing an earlier Tenet block. */
export function withTenetBlock(docIn, panel) {
  const doc = stripTenetBlock(docIn) || { type: 'doc', version: 1, content: [] };
  return { type: 'doc', version: 1, content: [panel, ...(doc.content || [])] };
}

// ---------- Building (seed data and write-backs) ----------------------------------------

let idCounter = 0;
function localId(prefix = 'p') {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export const adf = {
  doc: (content) => ({ type: 'doc', version: 1, content: content.filter(Boolean) }),
  text: (text, marks) => (marks ? { type: 'text', text, marks } : { type: 'text', text }),
  strong: (text) => ({ type: 'text', text, marks: [{ type: 'strong' }] }),
  link: (text, href) => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }),
  // Empty strings are dropped: ADF text nodes must not be empty.
  p: (...parts) => ({
    type: 'paragraph',
    content: parts
      .flat()
      .filter((x) => x !== null && x !== undefined && x !== '' && x !== false)
      .map((x) => (typeof x === 'string' ? { type: 'text', text: x } : x)),
  }),
  h: (level, text) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] }),
  bullets: (items) => ({
    type: 'bulletList',
    content: items.map((t) => ({ type: 'listItem', content: [adf.p(t)] })),
  }),
  // `idPrefix` gives stable local ids (sample data); otherwise ids are unique.
  decisions: (items, idPrefix = null) => ({
    type: 'decisionList',
    attrs: { localId: idPrefix ? `${idPrefix}-list` : localId('dl') },
    content: items.map((t, i) => ({
      type: 'decisionItem',
      attrs: { localId: idPrefix ? `${idPrefix}-${i + 1}` : localId('di'), state: 'DECIDED' },
      content: (Array.isArray(t) ? t : [t]).map((x) => (typeof x === 'string' ? { type: 'text', text: x } : x)),
    })),
  }),
  mention: (id, text) => ({ type: 'mention', attrs: { id, text: text ? `@${text}` : '' } }),
  date: (iso) => ({ type: 'date', attrs: { timestamp: String(Date.parse(`${iso}T00:00:00Z`)) } }),
  panel: (panelType, content) => ({ type: 'panel', attrs: { panelType }, content }),
  rule: () => ({ type: 'rule' }),
};
