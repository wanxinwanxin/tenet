// Turns a decision written in plain English into a machine-checkable "guardrail".
//
//   "We will not add new Redis clusters; use Postgres advisory locks or an in-process cache."
//     → { kind: 'prohibition', avoid: [Redis clusters], prefer: [Postgres advisory locks, in-process cache] }
//
// The rules are deliberately simple and explainable. Anything they miss can be filled in
// explicitly (ADR "Guardrail" section, the register UI, or an AI agent calling
// tenet-update-guardrail), so the AI does the understanding once and Tenet enforces it.

import { contentTokens, sentences, uniq, verbKey } from './text.js';
import { findWindow, findDates } from './dates.js';
import { alternativesFor } from './families.js';

// Verbs that just mean "bring this thing in". A prohibition with one of these forbids the
// thing itself, wherever it is mentioned.
const ADOPT_VERBS = new Set(
  'use add introduce adopt create build run spin stand provision depend rely take bring pull install deploy start ship launch write choose pick implement integrate set be have roll support allow accept offer maintain keep enable buy'
    .split(' ')
    .map(verbKey)
);

// Heads that are too generic to identify a technology on their own.
const GENERIC = new Set(
  'cluster instance server service library dependency tool framework system layer component feature solution technology tech stack pattern approach code thing data store storage option way kind type version vendor provider product platform module package'.split(' ')
);

// Qualifiers that do not narrow a requirement's subject much ("database migrations" ≈ "migrations").
const SOFT_QUALIFIERS = new Set('database db new all any service app application code team schema'.split(' '));

// Adjectives that do not identify the thing itself ("raw card numbers" ≈ "card numbers").
const MODIFIERS = new Set('raw plain full entire whole complete actual real'.split(' '));

// Leading words dropped from an object phrase.
const LEADING = /^(?:a|an|the|any|new|more|additional|further|extra|our|another|other|separate|its|their|your|from|in|into|on|with|via|through|using)\s+/i;

// Words that end an object phrase.
const PHRASE_STOP =
  /\s+(?:for|because|since|unless|until|till|so|to|as|when|where|which|that|without|instead|rather|except|at|by|from|after|before|while|if|outside|inside|between|only)\b.*$/i;

const LIST_SPLIT = /\s*(?:,|\bor\b|\band\b|\bnor\b|\/)\s*/i;

// Clauses that make a prohibition conditional: "No new microservices without a platform review".
const CONDITION = /\s+(?:without|unless|except\s+(?:with|after|via)|absent)\s+(.+)$/i;

function cleanPhrase(raw) {
  let p = String(raw || '')
    .replace(/[“”"'`]/g, '')
    .replace(/[.;:!?]+$/g, '')
    .trim();
  p = p.replace(PHRASE_STOP, '').trim();
  let prev;
  do {
    prev = p;
    p = p.replace(LEADING, '').trim();
  } while (p !== prev);
  return p;
}

// Split "card numbers (PAN), CVV, or full card payloads" into separate phrases, keeping
// parenthesised alternatives as their own phrases.
function splitList(raw) {
  const parts = [];
  const paren = [];
  const withoutParens = String(raw || '').replace(/\(([^)]*)\)/g, (_, inner) => {
    paren.push(...inner.split(LIST_SPLIT));
    return '';
  });
  parts.push(...withoutParens.split(LIST_SPLIT), ...paren);
  return uniq(parts.map(cleanPhrase).filter((p) => p && p.split(/\s+/).length <= 5));
}

// The tokens that must appear for a phrase to count as mentioned. Generic heads are
// dropped ("Redis clusters" → ["redis"]) unless nothing specific is left.
export function anchorTokens(phrase) {
  const all = contentTokens(phrase).filter((t) => !/^[0-9.]+$/.test(t));
  const toks = all.filter((t) => !MODIFIERS.has(t)).length ? all.filter((t) => !MODIFIERS.has(t)) : all;
  const specific = toks.filter((t) => !GENERIC.has(t));
  return specific.length ? specific : toks;
}

function makeTerm(phrase, verbs = [], context = [], unless = null, unlessLabel = null) {
  const anchors = anchorTokens(phrase);
  if (!anchors.length) return null;
  const t = { label: phrase, anchors, verbs: uniq(verbs), context: uniq(context) };
  if (unless) {
    t.unless = unless;
    t.unlessLabel = unlessLabel || unless.join(' ');
  }
  return t;
}

// "PII in logs" → phrase "PII", context ["log"].
function splitContext(phrase) {
  const m = /^(.*?)\s+(?:in|into|inside|on)\s+(.+)$/i.exec(phrase);
  if (!m) return { phrase, context: [] };
  return { phrase: m[1], context: anchorTokens(m[2]) };
}

const IRREGULAR = { sent: 'send', built: 'build', ran: 'run', written: 'write', wrote: 'write', made: 'make', kept: 'keep', held: 'hold', put: 'put', shared: 'share', spun: 'spin', stood: 'stand', brought: 'bring', taken: 'take', chosen: 'choose', given: 'give' };

// "stored" → "store", "logged" → "log", "sent" → "send": a readable base form for messages.
function baseVerb(word) {
  const w = String(word || '').toLowerCase();
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (/([b-df-hj-np-tv-z])\1ed$/.test(w) && !/ssed$/.test(w)) return w.slice(0, -3);
  if (/ied$/.test(w)) return `${w.slice(0, -3)}y`;
  if (/ssed$/.test(w)) return w.slice(0, -2);
  if (/[aeiou][^aeiou]ed$/.test(w)) return w.slice(0, -1);
  if (/ed$/.test(w)) return w.slice(0, -2);
  return w;
}

function verbToken(v) {
  if (!v) return null;
  const w = String(v).toLowerCase();
  return verbKey(IRREGULAR[w] || w);
}

const MODAL_NOT =
  '(?:(?:will|shall|must|should|can|may)\\s+(?:not|never)|won[\'’]t|mustn[\'’]t|shouldn[\'’]t|cannot|can[\'’]t|are\\s+not\\s+to|is\\s+not\\s+to|(?:are|is|am)\\s+not\\s+going\\s+to|(?:agreed|decided|chose|choose|opted)\\s+not\\s+to|let[\'’]?s\\s+not|let\\s+us\\s+not)';

// Passive: "Customer emails must not be sent from personal Gmail accounts"
const PASSIVE = new RegExp(`^(.+?)\\s+${MODAL_NOT}\\s+be\\s+(\\w+)\\s*(.*)$`, 'i');
const PROHIBITIONS = [
  // we will not / we won't / must not / should not <verb> X
  new RegExp(`\\b(?:we\\s+)?${MODAL_NOT}\\s+(?:be\\s+)?(\\w+)(?:\\s+(?:up|in|on|out))?\\s+(.+)`, 'i'),
  // do not / don't / never / no longer <verb> X
  /\b(?:do\s+not|don['’]t|never|no\s+longer|stop|cease)\s+(\w+)(?:\s+(?:up|in|on|out))?\s+(.+)/i,
];
const NO_X = /\b(?:no|zero)\s+(?:new\s+|more\s+|additional\s+|further\s+|extra\s+)?(.+)/i;
const AVOID_X = /\b(?:avoid|ban|prohibit|forbid|disallow|reject)(?:s|ed)?\s+(?:using\s+|adding\s+|introducing\s+)?(.+)/i;
const X_IS_BANNED =
  /^(.+?)\s+(?:is|are)\s+(?:now\s+)?(?:deprecated|banned|forbidden|not\s+allowed|prohibited|off[- ]limits|not\s+permitted|disallowed|end[- ]of[- ]life|eol)\b/i;
// "GraphQL is allowed for the internal mobile BFF only"
const X_ONLY_FOR =
  /^(.+?)\s+(?:is|are)\s+(?:only\s+)?(?:allowed|permitted|ok|okay|acceptable|approved|fine)\s+(?:only\s+)?(?:for|in|on|within|inside)\s+(.+?)(?:\s+only)?$/i;
const ONLY_X_FOR = /^only\s+(?:use\s+)?(.+?)\s+(?:for|in|on|within)\s+(.+)$/i;

const PREFER_PATTERNS = [
  // use Y instead of / rather than / not X
  { re: /\b(?:use|choose|pick|adopt|go\s+with)\s+(.+?)\s+(?:instead\s+of|rather\s+than|in\s+place\s+of|over|not)\s+(.+)/i, prefer: 1, avoid: 2 },
  // prefer Y over / to X
  { re: /\bprefer\s+(.+?)\s+(?:over|to|instead\s+of|rather\s+than)\s+(.+)/i, prefer: 1, avoid: 2 },
  // replace X with Y
  { re: /\breplace\s+(.+?)\s+with\s+(.+)/i, prefer: 2, avoid: 1 },
  // migrate / move / switch from X to Y
  { re: /\b(?:migrat\w*|mov\w*|switch\w*|transition\w*)\s+(?:away\s+)?(?:from|off(?:\s+of)?)\s+(.+?)\s+(?:to|onto)\s+(.+)/i, prefer: 2, avoid: 1 },
  // "Kafka over RabbitMQ for event streaming" (short noun phrases only)
  { re: /^((?:\S+\s+){0,2}\S+)\s+over\s+((?:\S+\s+){0,3}\S+?)(?:\s+for\s+.+)?$/i, prefer: 1, avoid: 2 },
  // "Store secrets in Vault, not in environment variables"
  { re: /^\w+\s+.+?\s+(?:in|on|with|via|through|using)\s+(.+?),?\s+not\s+(?:in|on|with|via|through|using)?\s*(.+)$/i, prefer: 1, avoid: 2 },
];
const STANDARDIZE =
  /\b(?:standardi[sz]e[sd]?\s+on|(?:we\s+)?(?:will\s+)?(?:use|adopt|keep|stick\s+with|stay\s+on)|(?:chose|chosen|choose|picked|selected|settled\s+on|decided\s+on|went\s+with)|default\s+to|go\s+with|continue\s+(?:to\s+use|using)|(?:lives?|belongs?|go|goes|stays?|remains?)\s+(?:in|on|with)?|(?:is|are)\s+(?:kept|stored|managed|hosted)\s+(?:in|on|with))\s+(.+)/i;

// "All new public endpoints must use OAuth 2.1 with PKCE"
const REQUIREMENT =
  /\b(?:all|every|each|any)?\s*(?:new\s+)?(.+?)\s+(?:(?:must|shall|need\s+to|needs\s+to|have\s+to|has\s+to|are\s+required\s+to|is\s+required\s+to|should\s+always|must\s+always)\s+(?:use|have|include|go\s+through|be|support|pass|ship\s+with|run|require|get|undergo|stay|remain|emit|expose|follow|carry|contain|log|send|call|implement|meet|provide|record|link|reference|\w+)|needs?|requires?)\s+(.+)/i;
const DEPRECATE = /\b(?:will\s+|are\s+going\s+to\s+|plan\s+to\s+)?(?:deprecate|sunset|retire|remove|phase\s+out|decommission|drop|kill)\s+(.+)/i;

const FREEZE = /\b(?:change|code|deploy(?:ment)?|release|production|prod)\s+freeze\b|\bfreeze\s+(?:on|for)\s+(?:deploy|release|change)/i;
const NO_DEPLOYS = /\bno\s+(?:production\s+|prod\s+)?(?:deploy|deploys|deployments|releases|changes|launches|rollouts)\b/i;
const REVIEW = /\b(?:revisit|review|reconsider|re-?evaluate|reassess|sunset|expires?)\b/i;

const RELEASE_ACTIVITY = ['deploy', 'release', 'ship', 'launch', 'rollout', 'roll', 'golive', 'cutover'];

/**
 * Derive a guardrail from a decision statement.
 * @param {string} statement  the decision itself
 * @param {object} [opts]
 * @param {string} [opts.refDate] ISO date used to infer years in dates (usually the decision date)
 * @param {object} [opts.explicit] { avoid: string[], prefer: string[], requires: {when, must}, window }
 */
export function deriveGuard(statement, opts = {}) {
  const avoid = [];
  const prefer = [];
  let requires = null;
  let window = null;
  let reviewBy = null;
  let kind = 'note';
  const text = String(statement || '');

  const addAvoid = (raw, verb, extraContext = [], unlessRaw = null) => {
    let body = String(raw || '');
    let unlessLabel = unlessRaw ? cleanPhrase(unlessRaw) : null;
    const cond = CONDITION.exec(body);
    if (cond) {
      unlessLabel = cleanPhrase(cond[1]);
      body = body.slice(0, cond.index);
    }
    const unless = unlessLabel ? anchorTokens(unlessLabel) : null;
    for (const item of splitList(body)) {
      const { phrase, context } = splitContext(item);
      const vt = verbToken(verb);
      const v = vt && !ADOPT_VERBS.has(vt) ? [vt] : [];
      const term = makeTerm(phrase, v, [...context, ...extraContext], unless && unless.length ? unless : null, unlessLabel);
      if (term) {
        if (context.length) term.label = item; // "EU data in us-east-1", not just "EU data"
        if (v.length) term.verbWords = [baseVerb(verb)];
        avoid.push(term);
      }
    }
  };
  // Preferred things must be named in full ("platform flag service", not just "flag").
  const addPrefer = (raw) => {
    for (const item of splitList(raw)) {
      const toks = contentTokens(item).filter((t) => !/^[0-9.]+$/.test(t));
      if (toks.length) prefer.push({ label: item, anchors: uniq(toks), verbs: [], context: [] });
    }
  };

  // 1. Freeze windows.
  if (FREEZE.test(text) || NO_DEPLOYS.test(text)) {
    window = findWindow(text, opts.refDate);
    if (window) {
      kind = 'freeze';
      avoid.push({ label: 'production releases', anchors: RELEASE_ACTIVITY, verbs: [], context: [], any: true });
    }
  }

  // 2. Review dates ("revisit in Q2", "review by March 2027").
  const rv = REVIEW.exec(text);
  if (rv && kind !== 'freeze') {
    const after = findDates(text.slice(rv.index), opts.refDate);
    if (after.length) reviewBy = after[0].value;
  }

  // 3. Clause-level rules (review clauses such as "and revisit in Q2" are not part of the rule).
  for (const rawClause of sentences(text)) {
    let clause = rawClause
      .replace(
        /(?:,\s*|\s+and\s+|\s+but\s+|^)(?:we(?:'ll| will)\s+)?(?:revisit|review|reconsider|re-?evaluate|reassess)\s+(?:it\s+|this\s+)?(?:in|by|on|after|at|before|next|every|each|again|quarterly|annually)\b.*$/i,
        ''
      )
      .trim();
    if (!clause) continue;
    clause = clause.replace(/^(?:going\s+forward|from\s+now\s+on|effective\s+immediately|as\s+of\s+today|moving\s+forward|in\s+future|in\s+the\s+future|decision|decided|agreed)\s*[,:]?\s*/i, '');
    let matched = false;
    for (const p of PREFER_PATTERNS) {
      const m = p.re.exec(clause);
      if (m) {
        addPrefer(m[p.prefer]);
        addAvoid(m[p.avoid]);
        matched = true;
        break;
      }
    }
    if (matched) continue;

    if (kind !== 'freeze') {
      const only = X_ONLY_FOR.exec(clause) || ONLY_X_FOR.exec(clause);
      if (only) {
        // Allowed only in a context: mentioning it elsewhere needs a check.
        addAvoid(only[1], null, [], only[2]);
        continue;
      }
      const pas = PASSIVE.exec(clause);
      if (pas && /(?:ed|en|wn|t)$/i.test(pas[2]) && !/^(?:we|i|you|they|it|he|she|teams?)$/i.test(pas[1].trim())) {
        const { phrase, context } = splitContext(cleanPhrase(pas[1]));
        const where = cleanPhrase(pas[3]);
        const term = makeTerm(phrase, [verbToken(pas[2])].filter(Boolean), [...context, ...(where ? anchorTokens(where) : [])]);
        if (term) {
          term.verbWords = [baseVerb(pas[2])];
          avoid.push(term);
        }
        continue;
      }
      let pm = null;
      for (const re of PROHIBITIONS) {
        pm = re.exec(clause);
        if (pm) break;
      }
      if (pm) {
        addAvoid(pm[2], pm[1]);
        continue;
      }
      const banned = X_IS_BANNED.exec(clause);
      if (banned) {
        addAvoid(banned[1]);
        continue;
      }
      const av = AVOID_X.exec(clause);
      if (av) {
        addAvoid(av[1]);
        continue;
      }
      const dep = DEPRECATE.exec(clause);
      if (dep && !/\b(?:remove|drop)\s+(?:the\s+)?(?:need|requirement|restriction|limit)/i.test(clause)) {
        addAvoid(dep[1]);
        continue;
      }
      const no = NO_X.exec(clause);
      if (no && !/\bno\s+(?:longer|one|matter|need|later|earlier|more\s+than|less\s+than|exceptions?)\b/i.test(clause)) {
        addAvoid(no[1]);
        continue;
      }
    }

    const req = REQUIREMENT.exec(clause);
    if (req && !requires) {
      const whenAll = anchorTokens(cleanPhrase(req[1]));
      const hard = whenAll.filter((t) => !SOFT_QUALIFIERS.has(t));
      const when = hard.length ? hard : whenAll;
      const must = splitList(req[2]).flatMap((p) => anchorTokens(p));
      if (when.length && must.length) {
        requires = {
          when: uniq(when),
          must: uniq(must),
          whenLabel: cleanPhrase(req[1]),
          mustLabel: cleanPhrase(req[2]),
          label: `${cleanPhrase(req[1])} → ${cleanPhrase(req[2])}`,
        };
        continue;
      }
    }

    const std = STANDARDIZE.exec(clause);
    if (std) addPrefer(std[1]);
  }

  // 4. Explicit structure always wins over (and adds to) the heuristics. With `replace`, the
  //    explicit avoid/prefer lists replace the derived ones (used when someone corrects a wrong
  //    guess). Requirements, freeze windows and conditions ("only with platform review") are kept,
  //    as are derived terms whose label is still in the explicit list.
  const ex = opts.explicit || {};
  const norm = (x) => String(x || '').trim().toLowerCase();
  if (ex.replace) {
    const keepAvoid = new Set((ex.avoid || []).map(norm));
    const keepPrefer = new Set((ex.prefer || []).map(norm));
    const keptA = avoid.filter((t) => t.any || keepAvoid.has(norm(t.label)));
    const keptP = prefer.filter((t) => keepPrefer.has(norm(t.label)));
    avoid.length = 0;
    avoid.push(...keptA);
    prefer.length = 0;
    prefer.push(...keptP);
  }
  const haveAvoid = new Set(avoid.map((t) => norm(t.label)));
  const havePrefer = new Set(prefer.map((t) => norm(t.label)));
  for (const a of ex.avoid || []) if (!haveAvoid.has(norm(a))) addAvoid(a);
  for (const p of ex.prefer || []) if (!havePrefer.has(norm(p))) addPrefer(p);
  if (ex.requires && ex.requires.when && ex.requires.must) {
    requires = {
      when: uniq(splitList(ex.requires.when).flatMap(anchorTokens)),
      must: uniq(splitList(ex.requires.must).flatMap(anchorTokens)),
      whenLabel: ex.requires.when,
      mustLabel: ex.requires.must,
      label: `${ex.requires.when} → ${ex.requires.must}`,
    };
  }
  if (ex.window) {
    window = ex.window;
    if (!avoid.some((t) => t.any)) avoid.push({ label: 'production releases', anchors: RELEASE_ACTIVITY, verbs: [], context: [], any: true });
    kind = 'freeze';
  }
  if (ex.reviewBy) reviewBy = ex.reviewBy;

  if (kind !== 'freeze') {
    if (avoid.length) kind = 'prohibition';
    else if (requires) kind = 'requirement';
    else if (prefer.length) kind = 'standard';
  }

  const dedupe = (terms) => {
    const seen = new Set();
    return terms.filter((t) => {
      const k = t.anchors.join(' ') + '|' + t.verbs.join(' ') + '|' + t.context.join(' ');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };

  // Team standards cover the whole technology family: "standardise on Postgres" means not MongoDB.
  const preferKeys = new Set(prefer.map((t) => t.anchors.join(' ')));
  const avoidKeys = new Set(avoid.map((t) => t.anchors.join(' ')));
  const alternatives = [];
  for (const t of prefer) {
    if (t.anchors.length > 2) continue;
    for (const alt of alternativesFor(t.anchors)) {
      if (preferKeys.has(alt.member) || avoidKeys.has(alt.member) || alternatives.some((a) => a.member === alt.member)) continue;
      alternatives.push({ ...alt, preferred: t.label });
    }
  }

  return {
    kind,
    avoid: dedupe(avoid),
    prefer: dedupe(prefer),
    alternatives,
    requires,
    window,
    reviewBy,
    topics: uniq(contentTokens(text)).slice(0, 24),
  };
}

// One-line human summary of a guardrail, used in UI and agent responses.
export function describeGuard(g) {
  if (!g) return '';
  const parts = [];
  if (g.kind === 'freeze' && g.window) {
    parts.push(`Freeze ${g.window.from || '…'} → ${g.window.until || '…'}`);
  }
  if (g.avoid?.length && g.kind !== 'freeze') {
    parts.push(
      `Avoid: ${g.avoid
        .map((t) => (t.unless ? `${t.label} (only with ${t.unlessLabel || t.unless.join(' ')})` : t.label))
        .join(', ')}`
    );
  }
  if (g.prefer?.length) parts.push(`Prefer: ${g.prefer.map((t) => t.label).join(', ')}`);
  if (g.requires) parts.push(`Requires: ${g.requires.label}`);
  return parts.join(' · ');
}
