// Checks a piece of work (a Jira work item, or an agent's plan) against the team's decisions.
//
// Verdicts, strongest first:
//   conflict — the work does something a decision rules out (or ships inside a freeze)
//   check    — the work touches something a decision constrains; confirm it complies
//   aligned  — the work explicitly follows a decision
//   related  — the decision is relevant background (text similarity only)
//
// Everything here is deterministic and explainable: each verdict carries the evidence
// snippet that triggered it. LLM agents (Rovo, Claude, Cursor) reason on top of this.

import { tokenizeWithOffsets, contentTokens, sentences, snippet, verbKey, uniq, isStopword, canonical } from './text.js';
import { inWindow, addDays, findDates } from './dates.js';
import { anchorTokens, describeGuard, CONDITION_WORD } from './extract.js';
import { sharedFamilies, alternativesFor } from './families.js';
import { findPlaces, isBusinessDayBeforeUsHoliday } from './geo.js';
import { appliesTo, scopeContext, scopeLabel } from './scope.js';

// Words that, shortly before a forbidden thing, mean the work is removing it.
const REMOVAL_BASES =
  'remove drop delete deprecate decommission sunset retire replace migrate eliminate strip mask redact scrub stop avoid prevent block disable ban kill purge rip phase unwire swap exclude forbid tokenise tokenize hash encrypt'.split(' ');
// Negations in the ticket itself: "make sure we never log card numbers", "don't store the CVV".
const REMOVAL_CUES = new Set(['off', 'away', 'without', 'no', 'never', 'not', 'longer', 'don', 'doesn', 'won', 'isn', 'aren', 'shouldn', 'mustn', 'cannot', 'nothing']);
// The same acts as nouns: "Logger redaction for student DOB", "PAN removal from the export".
for (const n of 'removal deletion redaction encryption tokenisation tokenization exclusion elimination'.split(' ')) REMOVAL_CUES.add(n);
for (const b of REMOVAL_BASES) {
  const stem = b.endsWith('e') ? b.slice(0, -1) : b;
  const last = b[b.length - 1];
  for (const f of [b, `${b}s`, `${b}es`, `${stem}ed`, `${stem}ing`, `${b}${last}ed`, `${b}${last}ing`]) REMOVAL_CUES.add(f);
}

const VERDICT_RANK = { conflict: 0, check: 1, aligned: 2, related: 3 };
const NEGATIONS = new Set(['never', 'not', 'don', 'doesn', 'won', 'isn', 'aren', 'shouldn', 'mustn', 'cannot']);

// Words for data at rest or in motion, for residency rules that name a jurisdiction.
const DATA_WORDS = 'data database replica table backup event transaction record bucket dataset warehouse snapshot dump export copy log'.split(' ');

// Flatten a work item into named text fields.
function fieldsOf(item) {
  const f = [];
  if (item.summary) f.push({ field: 'summary', text: item.summary });
  if (item.description) f.push({ field: 'description', text: item.description });
  if (item.labels?.length) f.push({ field: 'labels', text: item.labels.join(', ') });
  if (item.components?.length) f.push({ field: 'components', text: item.components.join(', ') });
  return f;
}

// Code and product spellings in tickets that name a concept without its usual word:
// "$.ajax" is jQuery, "_.groupBy" is Lodash, "console.log" logs, "parseFloat" is floating point.
const HINTS = [
  [/(?:^|[^\w$])\$\.(?:ajax|get|post|getJSON|each|extend|fn|when|Deferred)\b|(?:^|[^\w$])\$\(\s*['"#.\w]/g, ['jquery']],
  [/(?:^|[^\w])_\.[a-z]\w*/g, ['lodash']],
  [/\b(?:console\.(?:log|info|warn|error|debug)|System\.(?:out|err)\.print\w*|println|printf|print\(|logger\.\w+|log\.(?:info|debug|warn|error))/g, ['log']],
  [/\b(?:parseFloat|Float(?:32|64)?|float|double|REAL)\b/g, ['float']],
  [/\bmoment\(/g, ['moment']],
  [/\b(?:allUsers|allAuthenticatedUsers|world[- ]readable|public[- ]read|publicly (?:readable|accessible|available))\b/gi, ['public']],
  [/\b(?:Splunk|Datadog Logs|Sentry|CloudWatch|Kibana|Loki|Papertrail|Logstash|stdout|stderr)\b/g, ['log']],
  [/\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S+/g, ['api', 'endpoint']],
  [/\.(?:p12|pfx|pem|jks|keystore)\b/gi, ['private', 'key']],
];

function hintTokens(s) {
  const out = [];
  for (const [re, tokens] of HINTS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      for (const token of tokens) out.push({ token, start: m.index, end: m.index + m[0].length, hint: true });
      if (!re.global) break;
    }
  }
  return out;
}

// Pre-tokenise each sentence of each field once.
function analyse(item) {
  const out = [];
  for (const { field, text } of fieldsOf(item)) {
    let offset = 0;
    for (const s of sentences(text)) {
      const at = text.indexOf(s, offset);
      offset = at >= 0 ? at + s.length : offset;
      const toks = [...tokenizeWithOffsets(s), ...hintTokens(s)].sort((a, b) => a.start - b.start || (a.hint ? 1 : -1));
      out.push({ field, sentence: s, toks, set: new Set(toks.map((t) => t.token)), verbs: new Set(toks.map((t) => verbKey(t.token))) });
    }
  }
  return out;
}

// Closed compounds of a named tool: "crontab" and "cronjob" are cron, "kubectl" is kube,
// "Dockerfile" is Docker. Only for anchors of 4+ letters, so "log" never matches "login".
const COMPOUND_TAIL = /^(?:tab|tabs|job|jobs|file|files|ctl|d)$/;
const isTok = (tok, a) => tok === a || (a.length >= 4 && tok.length > a.length && tok.startsWith(a) && COMPOUND_TAIL.test(tok.slice(a.length)));
const hasTok = (sent, a) => sent.set.has(a) || (a.length >= 4 && [...sent.set].some((t) => isTok(t, a)));

// Is `term` mentioned in this sentence? Returns the index of the first anchor token or -1.
function mentionIndex(sent, term) {
  const anchors = term.anchors || [];
  if (!anchors.length) return -1;
  if (term.any) {
    const i = sent.toks.findIndex((t) => anchors.includes(t.token) || anchors.includes(verbKey(t.token)));
    return i;
  }
  // The named thing, or (for a class such as PHI) any concrete member of it.
  let hit = anchors.every((a) => hasTok(sent, a)) ? anchors : null;
  // A class member the decision itself prefers ("no second PSP" when Adyen is the one) is not ruled out.
  if (!hit && term.alts) hit = term.alts.find((alt) => alt.every((a) => sent.set.has(a)) && !(term.preferred || []).includes(alt.join(' '))) || null;
  if (!hit) return -1;
  if (term.verbs?.length && !term.verbs.some((v) => sent.verbs.has(v))) return -1;
  if (term.context?.length && !term.context.some((c) => sent.set.has(c) || sent.verbs.has(verbKey(c)))) return -1;
  return sent.toks.findIndex((t) => isTok(t.token, hit[0]));
}

// Words right after the thing that neutralise it: "PAN masked", "card numbers redacted".
const AFTER_CUES = new Set(
  'masked redacted removed dropped stripped scrubbed hashed encrypted tokenised tokenized omitted excluded filtered truncated obfuscated anonymised anonymized'.split(' ')
);

// The sentence-wide patterns below read this far around the hit: a pasted 200 KB plan is one
// "sentence", and on it they are quadratic. Real sentences fit well inside.
const AROUND = 400;

function isRemoval(sent, idx, prefer = [], term = null) {
  const from = Math.max(0, sent.toks[idx].start - AROUND);
  const near = sent.sentence.slice(from, sent.toks[idx].end + AROUND);
  // "Move the access token from localStorage to an httpOnly cookie": leaving the forbidden place.
  const mv = /\b(?:mov|migrat|switch|port|shift)\w*\b.*?\bfrom\b(.*?)\b(?:to|into|onto)\b/i.exec(near);
  if (mv) {
    const a = from + mv.index + mv[0].length - mv[1].length - 3;
    const b = a + mv[1].length + 3;
    const inSpan = (t) => t.start >= a && t.end <= b;
    const watch = new Set([...(term?.anchors || []), ...(term?.context || [])]);
    if (sent.toks.some((t) => inSpan(t) && watch.has(t.token))) return true;
  }
  // "Move the PIN out of application.properties into Vault", "get card numbers out of the logs".
  if (/\b(?:mov\w*|tak\w*|pull\w*|get\w*|keep\w*|rip\w*)\b[^.]*\bout\s+of\b/i.test(near)) return true;
  // "Do not delete audit logs": deleting them is the act ruled out, not a move away from them.
  const ownAct = (raw) => term?.verbs?.length > 0 && term.verbs.includes(verbKey(raw));
  for (let i = Math.max(0, idx - 6); i < idx; i++) {
    const raw = sent.sentence.slice(sent.toks[i].start, sent.toks[i].end).toLowerCase();
    if (NEGATIONS.has(raw)) return 'negation';
    if (REMOVAL_CUES.has(raw) && !ownAct(raw)) return true;
  }
  for (let i = idx + 1; i < Math.min(sent.toks.length, idx + 4); i++) {
    const raw = sent.sentence.slice(sent.toks[i].start, sent.toks[i].end).toLowerCase();
    if (AFTER_CUES.has(raw) && !ownAct(raw)) return true;
  }
  // "… to our events API instead of the Mixpanel approach", "rather than Redis": not X, whatever replaces it.
  const back = sent.toks.slice(Math.max(0, idx - 4), idx).map((t) => t.token);
  for (let i = 0; i + 1 < back.length; i++) if ((back[i] === 'instead' && back[i + 1] === 'of') || (back[i] === 'rather' && back[i + 1] === 'than')) return true;
  // "Port the build from Jenkins to GitHub Actions": leaving X for the preferred Y.
  const before = sent.toks.slice(Math.max(0, idx - 2), idx).map((t) => t.token);
  if (before.some((t) => ['from', 'instead', 'replacing', 'than', 'of'].includes(t))) {
    return prefer.some((p) => p.anchors.every((a) => sent.set.has(a)));
  }
  return false;
}

function hitEvidence(sent, idx, term) {
  const anchorTok = sent.toks[idx];
  // Extend the highlight across consecutive anchor tokens ("card number").
  let end = anchorTok.end;
  const words = new Set([...(term.anchors || []), ...(term.alts || []).flat()]);
  for (let j = idx + 1; j < sent.toks.length && words.has(sent.toks[j].token); j++) end = sent.toks[j].end;
  return { field: sent.field, snippet: snippet(sent.sentence, anchorTok.start, end), term: term.label };
}

// Words that say the work goes without something: "retries without an idempotency key", "skip the
// CAB approval for now", "no ADR needed". Used for what a decision requires (a key, an approval),
// never for what it rules out (that is isRemoval).
const LACK_CUES = new Set(
  'without no not never skip skips skipped skipping omit omits omitted omitting bypass bypasses bypassed bypassing missing lacks lacking lack sans minus disable disables disabled disabling drop drops dropped dropping remove removes removed removing ignore ignores ignored ignoring waive waives waived waiving forgo forgoing don doesn won cannot'.split(' ')
);
// Two-word cues: what follows is not done ("instead of waiting for review", "leaving out the time").
const LACK_PAIRS = new Set(['instead of', 'rather than', 'leave out', 'leaves out', 'leaving out', 'left out']);
// Plain negations only: "doesn't write any data" does not touch data; "drop the visits column" does.
const NOT_CUES = new Set('without no not never don doesn won cannot isn aren nothing'.split(' '));
// "…so the squad isn't blocked" is not enforcing anything.
const ENFORCE = /\b(?:reject\w*|(?<!(?:\bnot|n['’]t|\bnever|\bbe|\bbeing|\bget|\bgetting)\s+)block\w*|den(?:y|ies|ied)|refus\w*|return\w*\s+(?:an?\s+)?(?:4\d\d|error)|4\d\d|validat\w*|enforc\w*|alert\w*|detect\w*|warn\w*|lint\w*|guard\w*|fail\w*\s+(?:the\s+)?(?:request|post|call|build|deploy))\b/i;
const CLAUSE_WORDS = new Set('and but then so because since while with plus'.split(' '));

/**
 * Tokens the work mentions, split by whether it says it has them or goes without them.
 * A token counts as lacking where a lack cue comes at most 3 words before it in the same clause;
 * `touches` leaves out only plain negations ("no schema changes"), not removals ("drop the column").
 */
function presence(sents) {
  const has = new Set();
  const lacks = new Set();
  const touches = new Set();
  for (const s of sents) {
    // "Return 400 on journal posts with no Idempotency-Key": rejecting the lacking case follows the rule.
    const enforcing = ENFORCE.test(s.sentence);
    for (let i = 0; i < s.toks.length; i++) {
      const t = s.toks[i];
      if (t.hint) {
        has.add(t.token);
        touches.add(t.token);
        continue;
      }
      let lack = false;
      let deny = false;
      for (let j = i - 1, words = 0; j >= 0 && words < 5; j--) {
        // Stop at a clause break between this word and the next ("no retries, but keys", "and add keys").
        if (/[,;:()]/.test(s.sentence.slice(s.toks[j].end, s.toks[j + 1].start))) break;
        const raw = s.sentence.slice(s.toks[j].start, s.toks[j].end).toLowerCase();
        // The "t" of "doesn't" is not a word of its own.
        if (/^(?:t|s|d|ll|re|ve)$/.test(raw) && /['’]$/.test(s.sentence.slice(0, s.toks[j].start))) continue;
        words += 1;
        if (CLAUSE_WORDS.has(raw)) break;
        // "Publishing today instead of waiting for the Tuesday crit", "leaving out the next-update time".
        const prevRaw = j > 0 ? s.sentence.slice(s.toks[j - 1].start, s.toks[j - 1].end).toLowerCase() : '';
        if (LACK_PAIRS.has(`${prevRaw} ${raw}`)) {
          lack = !enforcing;
          break;
        }
        if (words <= 3 && LACK_CUES.has(raw)) {
          lack = !enforcing;
          deny = NOT_CUES.has(raw);
          break;
        }
      }
      for (const k of [t.token, verbKey(t.token)]) {
        (lack ? lacks : has).add(k);
        if (!deny) {
          // Mentioned, if only to remove it: still touches it.
          touches.add(k);
        }
      }
    }
  }
  return { has, lacks, touches };
}

// Acts a freeze on adding or changing things covers, read from the first word of the work's title.
const ADD_ACT = /^(?:add|adds|adding|create|creates|build|builds|introduce|introduces|implement|implements|new)$/;
const CHANGE_ACT = /^(?:change|changes|modify|modifies|update|updates|rework|reworks|redesign|redesigns|tweak|tweaks|rebalance|rebalances|adjust|adjusts|replace|replaces|rewrite|rewrites|refactor|refactors|rename|renames|swap|swaps|overhaul|overhauls|retune|retunes)$/;
// "Due 2027-01-22", "due by Jan 22", "deadline: …": the work's own date, written in its text.
const DUE_IN_TEXT = /\b(?:due|deadline|target\s+date|needed\s+by|ships?\s+(?:on|by))\b/i;
const MOVE_OR_COMPARE = /\b(?:from|instead\s+of|rather\s+than|replac\w*|migrat\w*|mov\w*|switch\w*|port\w*|swap\w*|off|away|over|vs\.?|versus|compar\w*|evaluat\w*|benchmark\w*|consolidat\w*)\b/i;

// Talking about a thing is not using it: "reword changelog entries that mention jQuery".
const NEUTRAL = /\b(?:mention(?:s|ed|ing)?|changelog|release notes|glossary|typo|spelling|wording|reword\w*|docs?|documentation|readme|runbook|wiki|post-?mortem|retro(?:spective)?|cheat\s*sheet)\b/i;
// A work item that is itself a document about something: no verdict, only context.
const DOC_TICKET = /^\s*(?:design\s+doc|docs?|documentation|runbook|post-?mortem|retro(?:spective)?|rfc|write-?up|cheat\s*sheet|faq|wiki|readme|adr\s+draft|draft\s+adr)\b/i;

// A store submission is how a mobile app is released ("Submit the iOS build to the App Store"). The
// store must be where the work goes, not where something was seen ("a crash in the App Store reviews").
const STORE = /\b(?:to|onto|into|through|via|on)\s+(?:the\s+)?(?:apple\s+)?(?:app\s?store|play\s?store|google\s+play|play\s+console)\b/i;
function storeMentions(sents) {
  const hits = [];
  for (const s of sents) {
    const m = STORE.exec(s.sentence);
    if (!m || NEUTRAL.test(s.sentence)) continue;
    const idx = s.toks.findIndex((t) => t.end > m.index);
    if (idx >= 0) hits.push({ sent: s, idx, removal: false });
  }
  return hits;
}

// The due date only when it is a real day: an invalid one counts as no due date, like an empty one.
export function dueDay(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? m[0] : null;
}

// With no due date, a date written where the work names its release ("… on 18 December 2026"):
// the earliest one from today on. Past dates say what happened, not when the work ships.
// The day the work's text plans it for: the first one still ahead, else the last one that has passed
// and is written as a plan ("deploy on 5 December", not done on the 9th; not "CAB approved 28 Jan").
const PLAN_BEFORE_DATE = /\b(?:on|by|for|before|until|till)\s+(?:the\s+)?$/i;
function plannedDay(hitSents, today) {
  const found = hitSents.flatMap((x) => findDates(x.sentence, today).map((d) => ({ ...d, planned: PLAN_BEFORE_DATE.test(x.sentence.slice(0, d.index)) })));
  const ahead = found.map((d) => d.value).filter((v) => v >= today).sort()[0];
  if (ahead) return { day: ahead, passed: false };
  const passed = found.filter((d) => d.planned).map((d) => d.value).sort();
  return passed.length ? { day: passed[passed.length - 1], passed: true } : null;
}

// "the old Airflow DAG stays untouched", "leave the Jenkins pipeline as is": named, not acted on.
const LEFT_ALONE = new Set('untouched unchanged unmodified intact alone'.split(' '));
function leftAlone(sent, idx) {
  for (let i = idx + 1; i < Math.min(sent.toks.length, idx + 7); i++) {
    // Only within the same clause: "…; the GitHub Actions workflow stays unchanged" is about that.
    if (/[,;:()]/.test(sent.sentence.slice(sent.toks[i - 1].end, sent.toks[i].start))) return false;
    const raw = sent.sentence.slice(sent.toks[i].start, sent.toks[i].end).toLowerCase();
    if (CLAUSE_WORDS.has(raw)) return false;
    if (LEFT_ALONE.has(raw)) return true;
    // "as is" / "as-is" at the end of a clause ("as is required by" is not one).
    if (raw === 'is' && /\bas[\s-]$/i.test(sent.sentence.slice(0, sent.toks[i].start))) {
      const next = sent.toks[i + 1];
      if (!next || /[,;:.()]/.test(sent.sentence.slice(sent.toks[i].end, next.start)) || CLAUSE_WORDS.has(sent.sentence.slice(next.start, next.end).toLowerCase())) return true;
    }
  }
  return false;
}

function findMentions(sents, term, prefer = []) {
  const hits = [];
  for (const s of sents) {
    const idx = mentionIndex(s, term);
    if (idx < 0 || NEUTRAL.test(s.sentence) || leftAlone(s, idx)) continue;
    // "another APM" is not broken by the team's own choice ("Datadog APM" when Datadog is it).
    if (term.other && prefer.some((p) => p.anchors.every((a) => s.set.has(a)))) continue;
    hits.push({ sent: s, idx, removal: isRemoval(s, idx, prefer, term) });
  }
  return hits;
}

// ---------- BM25 relevance -------------------------------------------------------------

function decisionDocTokens(d) {
  return [
    ...contentTokens(d.statement),
    ...contentTokens(d.statement),
    ...contentTokens(d.rationale || ''),
    ...contentTokens(d.title || ''),
    ...(d.guard?.avoid || []).flatMap((t) => t.anchors),
    ...(d.guard?.prefer || []).flatMap((t) => t.anchors),
    ...(d.tags || []).flatMap((t) => contentTokens(t)),
  ];
}

export function buildIndex(decisions) {
  const docs = decisions.map((d) => {
    const toks = decisionDocTokens(d);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    return { id: d.id, len: toks.length, tf };
  });
  const df = new Map();
  for (const doc of docs) for (const t of doc.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avgLen = docs.reduce((a, d) => a + d.len, 0) / Math.max(1, docs.length);
  return { docs, df, avgLen, n: docs.length };
}

export function bm25(index, queryTokens) {
  const k1 = 1.2;
  const b = 0.75;
  const q = uniq(queryTokens);
  const scores = new Map();
  for (const doc of index.docs) {
    let s = 0;
    const matched = [];
    for (const t of q) {
      const f = doc.tf.get(t);
      if (!f) continue;
      const n = index.df.get(t) || 0;
      const idf = Math.log(1 + (index.n - n + 0.5) / (n + 0.5));
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * doc.len) / (index.avgLen || 1))));
      matched.push(t);
    }
    scores.set(doc.id, { score: s, matched });
  }
  return scores;
}

// ---------- Applicability ---------------------------------------------------------------

export function isActive(d, today) {
  if (d.status && d.status !== 'active') return false;
  if (d.guard?.kind === 'freeze' && d.guard.window?.until && today && d.guard.window.until < today) return false;
  if (d.guard?.expires && today && d.guard.expires < today) return false;
  return true;
}

// Components narrow a decision within its projects (which projects: see scope.js).
function inComponents(d, item) {
  const sc = d.scope || {};
  if (sc.components?.length && item.components?.length) {
    const lc = item.components.map((c) => c.toLowerCase());
    if (!sc.components.some((c) => lc.includes(c.toLowerCase()))) return false;
  }
  return true;
}

function listJoin(items, conj = 'and') {
  const a = uniq(items);
  if (a.length <= 1) return a.join('');
  return `${a.slice(0, -1).join(', ')} ${conj} ${a[a.length - 1]}`;
}

// "log" → "logging", "stor" (verb key of "store") → "storing", "send" → "sending".
function gerund(v) {
  if (/[^aeiou]e$/.test(v) && v !== 'be') return `${v.slice(0, -1)}ing`;
  if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(v)) return `${v}${v[v.length - 1]}ing`;
  return `${v}ing`;
}

// Common words that should not make two texts "related" on their own.
const WEAK = new Set(
  'cut call add make live need show run set put get take work use team user page time day one two way add fix update change new item support data full before payment payments system service'.split(' ')
);

function fmtDay(iso) {
  if (!iso) return '…';
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// ---------- Main entry point ------------------------------------------------------------

/**
 * Evaluate a work item (or plan) against decisions.
 * @param {object} item { key?, summary, description, labels?, components?, projectKey?, dueDate?, done? }
 * @param {object[]} decisions decision records (see store)
 * @param {object} [opts] { today: ISO date, relatedLimit: number, index, scoping (scopeContext), links }
 * @returns {{ verdicts: object[], counts: object }}
 */
// ---------- Aligned only when nothing in the work contradicts it -------------------------
// The same slot with a different value: "Tier 1 agents" where the decision says "Tier 2 agents",
// "TLS 1.0" for "TLS 1.2", "v1" for "v2", or the preferred tool named only as where the work takes
// things from ("copy calls from Aircall to Google Drive"). Such work is a check, never aligned.

const MONTHS = new Set('january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec'.split(' '));
const NUM = /^\d+(?:\.\d+)*$/;
// Number words in a slot: "one approval", "a single approval", "a second approval" (two in all).
const WORD_NUM = { one: '1', single: '1', sole: '1', two: '2', second: '2', double: '2', dual: '2', three: '3', third: '3', triple: '3', four: '4', fourth: '4', five: '5', fifth: '5' };

// Numbers that go with a word: "Tier 2" (after), "5 attempts" (before), "v2", "tier-1", "9-hour".
function numberSlots(toks, text) {
  const out = [];
  const isWord = (t) => t && !t.hint && !/^\d/.test(t.token) && t.token.length > 1 && !isStopword(t.token) && !MONTHS.has(t.token);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.hint) continue;
    let m;
    const one = { numStart: t.start, start: t.start, end: t.end };
    if ((m = /^([a-z]{1,3})-?(\d+(?:\.\d+)*)$/.exec(t.token)) && !MONTHS.has(m[1])) out.push({ ...one, word: m[1], num: m[2], side: 'after' });
    else if ((m = /^([a-z]{2,})-(\d+(?:\.\d+)*)$/.exec(t.token))) out.push({ ...one, word: m[1], num: m[2], side: 'after' });
    else if ((m = /^(\d+(?:\.\d+)*)-([a-z]{2,})$/.exec(t.token))) out.push({ ...one, word: canonical(m[2]), num: m[1], side: 'before' });
    const prev = toks[i - 1];
    const next = toks[i + 1];
    const raw = text.slice(t.start, t.end).toLowerCase();
    // "30 second timeout": a unit after a number, not a number word.
    if (WORD_NUM[raw] && !(prev && NUM.test(prev.token))) {
      if (isWord(next) && !WORD_NUM[text.slice(next.start, next.end).toLowerCase()] && !text.slice(t.end, next.start).trim())
        out.push({ word: next.token, num: WORD_NUM[raw], side: 'before', numStart: t.start, start: t.start, end: next.end });
      continue;
    }
    // Years belong to dates, not to the word next to them.
    if (!NUM.test(t.token) || /^(?:19|20)\d\d$/.test(t.token)) continue;
    if (isWord(prev) && !text.slice(prev.end, t.start).trim()) out.push({ word: prev.token, num: t.token, side: 'after', numStart: t.start, start: prev.start, end: t.end });
    if (isWord(next) && !text.slice(t.end, next.start).trim()) out.push({ word: next.token, num: t.token, side: 'before', numStart: t.start, start: t.start, end: next.end });
  }
  return out.map((x) => ({ ...x, bound: boundOf(text, x) }));
}

// A number stated as a limit: "at most 5 attempts", "90 days or less" (upper); "TLS 1.2 or higher",
// "at least two reviewers" (lower). Any value inside the limit fits it.
function boundOf(text, x) {
  const before = text.slice(Math.max(0, x.numStart - 24), x.numStart);
  const after = text.slice(x.end, x.end + 24);
  if (/(?:at\s+most|up\s+to|no\s+more\s+than|not\s+more\s+than|max(?:imum)?(?:\s+of)?|under|within|less\s+than|fewer\s+than|below|<=?|≤)\s*$/i.test(before)) return 'upper';
  if (/(?:at\s+least|no\s+less\s+than|not\s+less\s+than|no\s+fewer\s+than|min(?:imum)?(?:\s+of)?|more\s+than|over|above|>=?|≥)\s*$/i.test(before)) return 'lower';
  if (/^\s*(?:[a-z]+\s+)?or\s+(?:less|fewer|lower|below|under|shorter|earlier|sooner)\b/i.test(after)) return 'upper';
  if (/^\s*(?:[a-z]+\s+)?or\s+(?:more|higher|above|greater|later|newer|longer|over)\b|^\+/i.test(after)) return 'lower';
  return null;
}

// Compare dotted numbers part by part ("1.10" > "1.2").
function cmpNum(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
const fitsSlot = (w, v) => (w.bound === 'upper' ? cmpNum(v, w.num) <= 0 : w.bound === 'lower' ? cmpNum(v, w.num) >= 0 : v === w.num);

// Verbs that carry something somewhere: with an object before "from X" ("copy the calls from X"),
// the work takes that thing out of X. "Students move from the list to submission" has no object.
const CARRY = /^(?:cop(?:y|ies|ied|ying)|mov(?:e|es|ed|ing)|export\w*|sync\w*|send\w*|sent|transfer\w*|upload\w*|download\w*|replicat\w*|mirror\w*|push\w*|pull\w*|forward\w*|migrat\w*|dump\w*|stream\w*|pip(?:e|es|ed|ing)|ship\w*|shar(?:e|es|ed|ing)|post\w*|archiv\w*|back(?:s|ed|ing)?|save\w*|stor(?:e|es|ed|ing)|put\w*|load\w*|ingest\w*|extract\w*)$/i;

const ALIGNED_REASON = /(?:, as \S+ (?:allows|requires|intends)|, which \S+ prefers)\.$|^Covers \S+ requirement/;

function contradiction(d, g, sents) {
  // A different number in the decision's own slot, unless the work also names the decision's value.
  const text = d.statement || '';
  // Only numbers that are part of the decision's rule ("Tier 2 agents"), not of its reasons ("~70 KB of our bundle").
  const terms = [...(g.avoid || []), ...(g.prefer || [])].flatMap((t) => [t.label, t.unlessLabel]);
  const labels = [...terms, g.requires?.whenLabel, g.requires?.mustLabel].filter(Boolean).map((l) => l.toLowerCase());
  const words = new Set([...(g.avoid || []), ...(g.prefer || [])].flatMap((t) => [...(t.anchors || []), ...(t.unless || [])]).concat(g.requires?.must || [], g.requires?.when || []));
  const want = numberSlots(tokenizeWithOffsets(text), text).filter((w) => words.has(w.word) || labels.some((l) => l.includes(text.slice(w.start, w.end).toLowerCase())));
  if (want.length) {
    const have = sents.flatMap((s) => numberSlots(s.toks, s.sentence).map((h) => ({ ...h, s })));
    for (const h of have) {
      const w = want.find((x) => x.word === h.word && x.side === h.side);
      if (!w || fitsSlot(w, h.num) || have.some((o) => o.word === w.word && o.side === w.side && fitsSlot(w, o.num))) continue;
      return {
        reason: `Names “${h.s.sentence.slice(h.start, h.end)}” where ${d.id} says “${text.slice(w.start, w.end)}”: confirm this work fits it.`,
        evidence: { field: h.s.field, snippet: snippet(h.s.sentence, h.start, h.end), term: text.slice(w.start, w.end) },
      };
    }
  }
  for (const term of (g.prefer || []).filter((t) => !t.rivalsOnly)) {
    for (const h of findMentions(sents, term)) {
      const toks = h.sent.toks.filter((t) => !t.hint);
      const k = toks.findIndex((t) => t.start === h.sent.toks[h.idx].start);
      // The preferred thing replaced: "replace X with Y", "move off X", "hits X …; use Y instead".
      const i = sents.indexOf(h.sent);
      // Only for a named thing (a tool, a product: "Postgres", "Aircall"), not a common word the rule
      // happens to contain ("replace the last real PANs" is not replacing "last four").
      const mention = h.sent.sentence.slice(toks[k].start, toks[k].end);
      const named = /[A-Z]/.test(mention) || alternativesFor(term.anchors).length > 0;
      const by = named && replacedBy(h.sent, toks, k, term, sents[i + 1]?.field === h.sent.field ? sents[i + 1] : null);
      if (by) {
        return {
          reason: `Replaces ${term.label} (“${by.text}”), but ${d.id} prefers ${term.label}: confirm this work fits it.`,
          evidence: { field: h.sent.field, snippet: snippet(h.sent.sentence, by.start, by.end), term: term.label },
        };
      }
      // The preferred thing only as the source: "from X to Y", "out of X into Y", "off X onto Y".
      const before = toks.slice(Math.max(0, k - 2), k).map((t) => t.token);
      const p = before.includes('from') ? k - before.length + before.indexOf('from') : before.includes('off') ? k - before.length + before.indexOf('off') : before[0] === 'out' && before[1] === 'of' ? k - 2 : -1;
      if (p < 0) continue;
      // The decision keeps things there ("stay in Aircall"), or the work carries something out of it.
      const esc = term.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const keeps = new RegExp(`\\b(?:stays?|stayed|kept|keeps?|remains?|lives?|stored|held|hosted|resides?)\\s+(?:only\\s+)?(?:in|on|inside|within)\\s+(?:the\\s+)?${esc}\\b`, 'i').test(d.statement || '');
      const raw = (t) => h.sent.sentence.slice(t.start, t.end);
      const carried = toks.slice(Math.max(0, p - 8), Math.max(0, p - 1)).some((t) => CARRY.test(raw(t)));
      if (!keeps && !carried) continue;
      const after = toks.slice(k + 1);
      const j = after.findIndex((t) => ['to', 'into', 'onto'].includes(t.token));
      if (j < 0) continue;
      const dest = [];
      for (const t of after.slice(j + 1)) {
        if (isStopword(t.token) && dest.length) break;
        if (!isStopword(t.token)) dest.push(t);
        if (dest.length === 3) break;
      }
      if (!dest.length || term.anchors.every((a) => dest.some((t) => t.token === a))) continue;
      const where = h.sent.sentence.slice(dest[0].start, dest[dest.length - 1].end);
      return {
        reason: `Takes it from ${term.label} to ${where}, but ${d.id} prefers ${term.label}: confirm this work fits it.`,
        evidence: { field: h.sent.field, snippet: snippet(h.sent.sentence, dest[0].start, dest[dest.length - 1].end), term: term.label },
      };
    }
  }
  return null;
}

// Where the work names a required thing, is it doing it or going without it?
//   covered: some mention with no negation in its clause ("run the HIL regression suite");
//   clear:   a mention with a negation right before it or right after it ("without the HIL regression
//            suite", "skip the CAB approval", "HIL regression suite not needed", "… is waived");
//   unclear: a negation elsewhere in the mention's clause ("we won't wait for the HIL suite run").
// A sentence that enforces the rule ("block releases without the HIL report") is doing it.
const NEG_AFTER = /^\s*(?:(?:is|are|was|were|be|been|isn['’]t|aren['’]t|wasn['’]t)\s+)?(?:(?:not|never)\s+(?:needed|required|necessary|run|done|applicable|happening)|no\s+longer\s+(?:needed|required)|un(?:needed|necessary)|skipped|waived|bypassed|exempt(?:ed)?|omitted|dropped|deferred|optional|n\/a|can\s+be\s+(?:skipped|waived|bypassed))\b/i;
const NEG_BEFORE = new Set('without no not never skip skips skipped skipping omit omits omitted omitting bypass bypasses bypassed bypassing waive waives waived waiving forgo forgoing exempt exempts exempted exempting drop drops dropped dropping ignore ignores ignored ignoring don doesn won cannot'.split(' '));
function requiredMentions(sents, must) {
  const keys = new Set(must.flatMap((m) => [m, verbKey(m)]));
  const out = { covered: false, clear: false, unclear: null };
  for (const s of sents) {
    const toks = s.toks.filter((t) => !t.hint);
    const raw = (t) => s.sentence.slice(t.start, t.end).toLowerCase();
    const enforcing = ENFORCE.test(s.sentence);
    for (let i = 0; i < toks.length; i++) {
      if (!keys.has(toks[i].token) && !keys.has(verbKey(toks[i].token))) continue;
      let j = i;
      while (j + 1 < toks.length && (keys.has(toks[j + 1].token) || keys.has(verbKey(toks[j + 1].token)))) j++;
      if (enforcing) {
        out.covered = true;
        i = j;
        continue;
      }
      // The clause around the mention: up to the nearest , ; : ( ) or "but" on each side.
      const breakAt = (a, b) => /[,;:()]|\bbut\b/i.test(s.sentence.slice(a, b));
      let lo = i;
      while (lo > 0 && !breakAt(toks[lo - 1].end, toks[lo].start)) lo--;
      let hi = j;
      while (hi + 1 < toks.length && !breakAt(toks[hi].end, toks[hi + 1].start)) hi++;
      const before = [];
      for (let k = i - 1; k >= lo && before.length < 3; k--) before.push(raw(toks[k]));
      const pairBefore = toks.slice(Math.max(lo, i - 6), i).map(raw).join(' ');
      const after = s.sentence.slice(toks[j].end, toks[hi].end);
      if (before.some((w) => NEG_BEFORE.has(w)) || /\b(?:instead\s+of|rather\s+than|leav(?:e|es|ing)\s+out|left\s+out)\b/.test(pairBefore) || NEG_AFTER.test(after)) out.clear = true;
      else {
        const clause = toks.slice(lo, hi + 1).map(raw);
        const neg = clause.find((w) => NEG_BEFORE.has(w));
        if (neg) out.unclear = out.unclear || s.sentence.slice(toks[lo].start, toks[hi].end);
        else out.covered = true;
      }
      i = j;
    }
  }
  return out;
}

// Is the thing at toks[k] being replaced? Returns the words that say so, or null.
const REPLACE = /^(?:replac\w*|remov\w*|drop\w*|retir\w*|deprecat\w*|decommission\w*|sunset\w*|ditch\w*|abandon\w*)$/i;
const LEAVE = /^(?:mov\w*|migrat\w*|switch\w*|port\w*)$/i;
function replacedBy(sent, toks, k, term, nextSent = null) {
  const raw = (t) => sent.sentence.slice(t.start, t.end);
  const span = (a, b) => ({ text: sent.sentence.slice(toks[a].start, toks[b].end), start: toks[a].start, end: toks[b].end });
  const back = toks.slice(Math.max(0, k - 3), k);
  const at = Math.max(0, k - 3);
  for (let i = 0; i + 1 < back.length; i++) {
    const pair = `${back[i].token} ${back[i + 1].token}`;
    if (pair === 'instead of' || pair === 'rather than') return span(at + i, k);
  }
  // "Replace X with Y" (X right after the verb), "move off X", "migrate away from X".
  for (let i = back.length - 1; i >= 0; i--) {
    const w = back[i].token;
    if (['with', 'to', 'into', 'onto', 'by', 'using', 'via', 'for'].includes(w)) break;
    if (REPLACE.test(raw(back[i]))) return span(at + i, k);
    // The work leaving it ("migrate off X"), not someone moving through it ("students move from the list").
    const v = back[i - 1]?.token === 'away' ? i - 2 : i - 1;
    const subject = toks[at + v - 1];
    if ((w === 'off' || w === 'from') && v >= 0 && LEAVE.test(raw(back[v])) && !(subject && !isStopword(subject.token))) return span(at + v, k);
  }
  // "Auth checks hit Postgres on every request; store sessions in Redis instead": a later clause (or
  // the next sentence) says what is used instead, without naming the preferred thing.
  const insteadOf = (clause) => /\binstead\b(?!\s+of)/i.test(clause) && !term.anchors.some((a) => new RegExp(`\\b${a}`, 'i').test(clause));
  const cuts = [...sent.sentence.matchAll(/[;,—–]|\bbut\b/g)].map((m) => m.index);
  const here = toks[k].start;
  for (const c of cuts.filter((c) => c > here)) {
    const next = cuts.find((x) => x > c) ?? sent.sentence.length;
    const clause = sent.sentence.slice(c + 1, next);
    if (insteadOf(clause)) {
      const lead = clause.length - clause.trimStart().length;
      return { text: clause.trim(), start: c + 1 + lead, end: next };
    }
  }
  if (nextSent && insteadOf(nextSent.sentence)) return { text: nextSent.sentence, start: toks[k].start, end: toks[k].end };
  return null;
}

// Does the work also do what the decision asks? Its preferred thing in full, its requirement, or
// (when neither was parsed) a move or switch to at least two of the decision's own words that are
// not part of what it rules out ("switch the deploy stage to OIDC federation").
function followsDecision(g, d, sents, affirms) {
  if ((g.prefer || []).some((p) => p.anchors.length && p.anchors.every(affirms))) return true;
  if (g.requires?.must?.some(affirms)) return true;
  if (g.prefer?.length || g.requires) return false;
  // The rule's own place ("on shared drives") is where it applies; naming it is not following it.
  // Nor is naming its exception ("except where the hold is released"): that is for the exception check.
  const ruled = new Set([...(g.avoid || []).flatMap((t) => [...t.anchors, ...(t.context || [])]), ...(g.exceptions || []).flatMap((e) => e.anchors)]);
  const own = contentTokens(d.statement || '').filter((t) => !ruled.has(t) && !WEAK.has(t));
  const moving = sents.some((x) => MOVE_OR_COMPARE.test(x.sentence) || /\b(?:to|via|using|through)\b/i.test(x.sentence));
  return moving && uniq(own.filter(affirms)).length >= 2;
}

export function evaluate(item, decisions, opts = {}) {
  const today = opts.today || new Date().toISOString().slice(0, 10);
  const scoping = opts.scoping || scopeContext(decisions, opts.links || {});
  const sents = analyse(item);
  const allTokens = new Set(sents.flatMap((s) => [...s.set]));
  // What the work says it has, and what it says it goes without ("without an idempotency key").
  const said = presence(sents);
  const affirms = (t) => said.has.has(t) || said.has.has(verbKey(t));
  const docOnly = DOC_TICKET.test(item.summary || '');
  const lacksOnly = (t) => !affirms(t) && (said.lacks.has(t) || said.lacks.has(verbKey(t)));
  const touches = (t) => said.touches.has(t) || said.touches.has(verbKey(t));
  const index = opts.index || buildIndex(decisions);
  const rel = bm25(index, contentTokens(fieldsOf(item).map((f) => f.text).join(' ')));
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const verdicts = [];

  for (const d of decisions) {
    const g = d.guard || {};
    const r = rel.get(d.id) || { score: 0, matched: [] };
    const base = {
      decisionId: d.id,
      statement: d.statement,
      status: d.status || 'active',
      source: d.source || null,
      owner: d.owner || null,
      decidedAt: d.decidedAt || null,
      guardSummary: describeGuard(g),
      score: Math.round(r.score * 100) / 100,
      reasons: [],
      evidence: [],
    };

    if (!isActive(d, today)) {
      // Superseded decisions matter only as history: show them when strongly related.
      if (r.score >= 3 && r.matched.length >= 2) {
        const by = d.supersededBy && byId.get(d.supersededBy);
        base.reasons.push(
          d.status === 'superseded'
            ? `Superseded${by ? ` by ${by.id}` : ''}; shown for history.`
            : `No longer active (${d.status || 'expired'}).`
        );
        verdicts.push({ ...base, verdict: 'related', historical: true });
      }
      continue;
    }
    if (!inComponents(d, item)) continue;
    // Another team's decision, or one Tenet cannot place, is never enforced here (see below).
    const where = appliesTo(d, item.projectKey, scoping);

    let verdict = null;

    // Recurring windows ("no deploys to payouts on Fridays"): release work in scope, due on such a
    // day or saying it ships on one.
    if (g.kind === 'freeze' && g.recurring && !item.done) {
      const rc = g.recurring;
      // A scope phrase counts by its head ("ACH push" → ACH work).
      const scopeOk = !rc.scope?.length || rc.scope.some((alt) => allTokens.has(alt[0]));
      const scopeSents = item.summary ? sents.filter((x) => x.field === 'summary' || x.field === 'labels') : sents;
      const prodTerm = { label: 'production', anchors: ['production'], verbs: [], context: [], any: true };
      const hits = [...findMentions(scopeSents, g.avoid?.[0] || prodTerm), ...findMentions(scopeSents, prodTerm)];
      if (scopeOk && hits.length) {
        const due = dueDay(item.dueDate);
        const dow = due ? new Date(`${due}T00:00:00Z`).getUTCDay() : null;
        const namedDay = (rc.dayNames || []).find((n) => sents.some((x) => new RegExp(`\\b${n}s?\\b`, 'i').test(x.sentence)));
        let why = null;
        if (due && rc.days?.includes(dow)) why = `Due ${fmtDay(due)}, a ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][dow]}: ${d.id} rules out releases that day.`;
        else if (due && rc.beforeUsHoliday && isBusinessDayBeforeUsHoliday(due)) why = `Due ${fmtDay(due)}, the business day before a US bank holiday: ${d.id} rules out releases then.`;
        else if (!due && namedDay) why = `Planned for a ${namedDay[0].toUpperCase()}${namedDay.slice(1)}: ${d.id} rules out releases that day.`;
        if (why) {
          verdict = 'conflict';
          base.reasons.push(why);
          base.evidence.push(hitEvidence(hits[0].sent, hits[0].idx, g.avoid?.[0] || prodTerm));
        }
      }
    }

    // Data residency: the decision's subject named together with a region outside the allowed ones.
    if (g.residency) {
      const rs = g.residency;
      // The jurisdiction in the subject ("EU users") and what the data is ("identity data").
      const geoOk = !rs.subjectGeos?.length || sents.some((x) => findPlaces(x.toks).some((p) => rs.subjectGeos.includes(p.phrase)));
      const whatOk = !rs.subject?.length || rs.subject.some((alt) => alt.every((t) => allTokens.has(t)));
      // With the jurisdiction named ("EU card transactions"), any data store or copy will do.
      const dataOk = rs.subjectGeos?.length > 0 && DATA_WORDS.some((t) => allTokens.has(t));
      const subjectOk = geoOk && (whatOk || dataOk);
      if (subjectOk) {
        const okGeos = new Set([...(rs.allowedGeos || []), ...(rs.regionGeos || [])]);
        for (const x of sents) {
          const out = findPlaces(x.toks).find((p) => {
            const allowed = p.kind === 'region' ? rs.allowedRegions.includes(p.phrase) || (rs.allowedGeos || []).includes(p.geo) : okGeos.has(p.geo);
            if (allowed) return false;
            const prev = x.toks[p.index - 1]?.token;
            return !(prev === 'from' || isRemoval(x, p.index));
          });
          if (out) {
            verdict = 'conflict';
            const where = x.sentence.slice(x.toks[out.index].start, x.toks[out.index + out.length - 1].end);
            base.reasons.push(`${d.id} keeps ${rs.subjectLabel || 'this data'} in ${rs.label}; this work names ${where}.`);
            base.evidence.push({ field: x.field, snippet: snippet(x.sentence, x.toks[out.index].start, x.toks[out.index + out.length - 1].end), term: rs.label });
            break;
          }
        }
      }
    }

    // Freeze windows: release work due inside the window.
    if (g.kind === 'freeze' && g.window) {
      const releaseTerm = g.avoid?.[0];
      // Releases are named in the title or labels; descriptions mention "shipping logs" etc.
      const scope = item.summary ? sents.filter((x) => x.field === 'summary' || x.field === 'labels') : sents;
      // Production work counts too ("apply the Terraform module in prod"); staging/QA work does not.
      const prodTerm = { label: 'production', anchors: ['production'], verbs: [], context: [], any: true };
      let hits = [];
      let releaseWork = false;
      if (g.window.scope?.length || g.window.acts?.length) {
        // A freeze on named things ("no changes to Zendesk triggers…"): work that names one of them.
        for (const x of sents) {
          const alt = (g.window.scope || []).find((a) => a.every((t) => x.set.has(t)));
          if (alt && !NEUTRAL.test(x.sentence)) hits.push({ sent: x, idx: x.toks.findIndex((t) => alt.includes(t.token)), removal: false });
        }
        // A freeze on adding or changing things ("no new assets or gameplay changes", "feature
        // freeze"): work whose title adds or changes something. Fixes are not frozen.
        if (!hits.length && g.window.acts?.length) {
          for (const x of item.summary ? sents.filter((y) => y.field === 'summary').slice(0, 1) : sents.slice(0, 1)) {
            const first = x.toks.find((t) => !t.hint);
            const w = first ? x.sentence.slice(first.start, first.end).toLowerCase() : '';
            if ((g.window.acts.includes('add') && ADD_ACT.test(w)) || (g.window.acts.includes('change') && CHANGE_ACT.test(w))) hits.push({ sent: x, idx: x.toks.indexOf(first), removal: false });
          }
        }
        releaseWork = hits.length > 0;
      } else {
        hits = releaseTerm ? findMentions(scope, releaseTerm) : [];
        if (!hits.length) hits = storeMentions(scope);
        releaseWork = hits.length > 0;
        if (!hits.length) hits = findMentions(scope, prodTerm);
        // Work aimed at staging/QA ("restore a prod snapshot to staging") is not a production change.
        const scopeTokens = new Set(scope.flatMap((x) => [...x.set]));
        const NON_PROD = ['staging', 'qa', 'dev', 'uat', 'sandbox', 'preprod', 'non-production', 'load-test'];
        if (NON_PROD.some((t) => scopeTokens.has(t))) hits = [];
      }
      if (hits.length && !item.done) {
        const field = dueDay(item.dueDate);
        // No due date: a date written in the work's release sentences, or in any sentence that names
        // the release, production or a store.
        // A due date written in the work ("Due 2027-01-22.") counts as well.
        const dueSents = sents.filter((x) => DUE_IN_TEXT.test(x.sentence)).map((x) => ({ sent: x }));
        const named = field ? [] : g.window.scope?.length || g.window.acts?.length ? [...hits, ...dueSents] : [...hits, ...(releaseTerm ? findMentions(sents, releaseTerm) : []), ...storeMentions(sents), ...findMentions(sents, prodTerm), ...dueSents];
        const evTerm = g.window.scope?.length ? { label: g.window.scopeLabel, anchors: g.window.scope.flat() } : releaseTerm;
        const planned = field ? null : plannedDay(uniq(named.map((h) => h.sent)), today);
        const due = field || planned?.day || null;
        const near = (!g.window.until || g.window.until >= today) && (!g.window.from || addDays(g.window.from, -21) <= today);
        if (due && inWindow(due, g.window)) {
          verdict = 'conflict';
          base.reasons.push(`${field ? 'Due' : 'Planned for'} ${fmtDay(due)}${field ? '' : ' (in its text)'}, inside the ${g.window.name || 'freeze'}${g.window.scopeLabel ? ` on ${g.window.scopeLabel}` : ''} (${fmtDay(g.window.from)} – ${fmtDay(g.window.until)}).`);
          base.evidence.push(hitEvidence(hits[0].sent, hits[0].idx, evTerm));
        } else if (planned?.passed && releaseWork && near) {
          // "Deploy on 5 December", not done on the 9th: it will ship later, perhaps inside the freeze.
          verdict = 'check';
          base.reasons.push(`Planned for ${fmtDay(due)} (in its text), a date that has passed, while ${g.window.name ? `the ${g.window.name}` : 'a freeze'} is near (${fmtDay(g.window.from)} – ${fmtDay(g.window.until)}). Set a new date outside it.`);
          base.evidence.push(hitEvidence(hits[0].sent, hits[0].idx, evTerm));
        } else if (!due && releaseWork && near) {
          verdict = 'check';
          base.reasons.push(`${g.window.scopeLabel ? `Work on ${g.window.scopeLabel}` : g.window.acts ? 'Work' : 'Release work'} with no due date while ${g.window.name ? `the ${g.window.name}` : 'a freeze'} is near (${fmtDay(g.window.from)} – ${fmtDay(g.window.until)}). Set a date outside it.`);
          base.evidence.push(hitEvidence(hits[0].sent, hits[0].idx, evTerm));
        }
      }
    }

    // Prohibitions.
    const removed = [];
    let negatedOnly = true;
    const ruledOut = [];
    const taughtButFollows = [];
    if (g.kind !== 'freeze') {
      for (const term of g.avoid || []) {
        const h = findMentions(sents, term, g.prefer || [])[0];
        if (!h) continue;
        // A word the team taught counts only when the work does not also follow the decision:
        // "move the GitHub Actions deploy to OIDC federation" is not a conflict because "GitHub" was taught.
        if (term.taught && !h.removal && followsDecision(g, d, sents, affirms)) {
          taughtButFollows.push(term.label);
          continue;
        }
        if (h.removal) {
          if (h.removal !== 'negation') negatedOnly = false;
          removed.push(term.label);
          base.evidence.push(hitEvidence(h.sent, h.idx, term));
        } else if (term.unless?.length) {
          // Conditional: allowed only with/for something. Check whether the work says so.
          const need = Math.min(2, Math.ceil(term.unless.length / 2));
          const have = term.unless.filter(affirms).length;
          if (have >= need && term.unlessKind === 'limit') {
            // Naming the limit ("for the waybill") does not show the work stays within it: a check, never Aligned.
            if (!verdict || VERDICT_RANK.check < VERDICT_RANK[verdict]) verdict = 'check';
            base.reasons.push(`${d.id} allows ${term.label} only within ${term.unlessLabel}. This work names it: confirm it stays within ${term.unlessLabel}.`);
          } else if (have >= need) {
            if (!verdict) verdict = 'aligned';
            base.reasons.push(`Uses ${term.label} with ${term.unlessLabel || term.unless.join(' ')}, as ${d.id} allows.`);
          } else if (term.unless.some(lacksOnly)) {
            // "Retries without an idempotency key": the work says it goes without what is required.
            verdict = 'conflict';
            base.reasons.push(`${d.id} allows ${term.label} only ${CONDITION_WORD[term.unlessKind] || 'with'} ${term.unlessLabel || term.unless.join(' ')}; this work says it goes without.`);
          } else if (term.unlessKind === 'scope') {
            // Allowed only for something else: outside that scope it is ruled out.
            verdict = 'conflict';
            base.reasons.push(`${d.id} allows ${term.label} only for ${term.unlessLabel || term.unless.join(' ')}.`);
          } else if (term.unlessKind === 'limit') {
            // Allowed up to a limit ("beyond what is required on the waybill"): unsure, so a check.
            if (!verdict || VERDICT_RANK.check < VERDICT_RANK[verdict]) verdict = 'check';
            base.reasons.push(`${d.id} allows ${term.label} only within ${term.unlessLabel}. Confirm this work stays within it.`);
          } else if (term.unlessKind === 'state') {
            // Allowed only in a state ("unless it is masked"): named without it, it is the plain thing.
            verdict = 'conflict';
            base.reasons.push(`${d.id} allows ${term.label} only when ${term.unlessLabel || term.unless.join(' ')}; this work does not say so.`);
          } else {
            if (!verdict || VERDICT_RANK.check < VERDICT_RANK[verdict]) verdict = 'check';
            base.reasons.push(`${d.id} allows ${term.label} only with ${term.unlessLabel || term.unless.join(' ')}. Not mentioned yet.`);
          }
          base.evidence.push(hitEvidence(h.sent, h.idx, term));
        } else {
          verdict = 'conflict';
          ruledOut.push(term.verbs?.length ? `${gerund(term.verbWords?.[0] || term.verbs[0])} ${term.label}` : term.label);
          base.evidence.push(hitEvidence(h.sent, h.idx, term));
        }
      }
    }
    if (ruledOut.length) {
      const pref = (g.prefer || []).map((p) => p.label);
      base.reasons.unshift(`${d.id} rules out ${listJoin(ruledOut)}.` + (pref.length ? ` Preferred: ${listJoin(pref, 'or')}.` : ''));
    }
    if (taughtButFollows.length && !verdict) {
      verdict = 'related';
      base.reasons.push(`Names ${listJoin(taughtButFollows)}, a word taught to ${d.id}, but also follows ${d.id}: not counted as a conflict.`);
    }
    if (removed.length) {
      if (!verdict) verdict = 'aligned';
      base.reasons.push(negatedOnly ? `Keeps ${listJoin(removed)} out, as ${d.id} requires.` : `Moves away from ${listJoin(removed)}, as ${d.id} intends.`);
    }

    // Alternatives to a team standard ("standardise on Postgres" vs "store events in MongoDB").
    // "Settlement files are only sent over SFTP": other channels count only when the subject is named.
    const altScoped = !g.altSubject?.length || g.altSubject.some((a) => a.every((t) => allTokens.has(t)));
    if (g.kind !== 'freeze' && altScoped) {
      for (const alt of g.alternatives || []) {
        const term = { label: alt.member, anchors: alt.anchors, verbs: [], context: [] };
        const h = findMentions(sents, term, g.prefer || [])[0];
        if (!h || h.removal) continue;
        // Moving to or comparing with the preferred thing ("move from MongoDB to Postgres", "MongoDB vs
        // Postgres") is not a violation; adding a rival next to it ("Stripe as a fallback when Adyen
        // fails") is.
        if ((g.prefer || []).some((p) => p.anchors.every((a) => h.sent.set.has(a))) && MOVE_OR_COMPARE.test(h.sent.sentence)) continue;
        const label = sents.length ? h.sent.sentence.slice(h.sent.toks[h.idx].start, h.sent.toks[h.idx].end) : alt.member;
        const strong = g.kind === 'standard' || g.standard;
        if (strong) verdict = 'conflict';
        else if (!verdict || VERDICT_RANK.check < VERDICT_RANK[verdict]) verdict = 'check';
        base.reasons.push(`Uses ${label}, but ${d.id} ${strong ? 'standardised on' : 'prefers'} ${alt.preferred} for ${alt.family}.`);
        base.evidence.push(hitEvidence(h.sent, h.idx, term));
      }
    }

    // Preferences followed (only worth saying when the work is not in conflict).
    if (verdict !== 'conflict') {
      for (const term of (g.prefer || []).filter((t) => !t.rivalsOnly)) {
        // "skip the idempotency keys", "no Postgres": naming a preferred thing to go without it is not following it.
        const hits = findMentions(sents, term).filter((h) => !lacksOnly(h.sent.toks[h.idx].token));
        if (hits.length) {
          if (!verdict) verdict = 'aligned';
          base.reasons.push(`Uses ${term.label}, which ${d.id} prefers.`);
          base.evidence.push(hitEvidence(hits[0].sent, hits[0].idx, term));
        }
      }
    }

    // Requirements: the work touches the subject; does it mention compliance?
    // Work that says it does not touch the subject ("doesn't write any data") is not in scope.
    const whenHit =
      g.requires &&
      (g.requires.when.every(touches) || (g.requires.whenAlts || []).some((alt) => alt.every(touches))) &&
      (!g.requires.whenAlso?.length || g.requires.whenAlso.some(touches));
    if (whenHit) {
      // Each place the work names the required thing: "without the HIL regression suite" and "HIL
      // suite not needed" go without it; only a mention with no negation covers it.
      const said = requiredMentions(sents, g.requires.must);
      const satisfied = said.covered;
      // "Push the settlement fix without CAB approval": says it goes without what is required.
      const skipped = !satisfied && (said.clear || g.requires.must.some(lacksOnly));
      const unsure = !satisfied && !skipped && said.unclear;
      const whenTerm = { label: g.requires.when.join(' '), anchors: g.requires.when, alts: g.requires.whenAlts || [], verbs: [], context: [] };
      const hit = findMentions(sents, whenTerm)[0];
      // A different member of the required thing's family ("hashed with bcrypt" when Argon2 is required).
      const rival = satisfied ? null : g.requires.must.flatMap((m) => alternativesFor([m])).find((a) => a.anchors.every((t) => allTokens.has(t)));
      if (satisfied) {
        if (!verdict) verdict = 'aligned';
        base.reasons.push(`Covers ${d.id}'s requirement: ${g.requires.label}.`);
      } else if (skipped) {
        verdict = 'conflict';
        base.reasons.push(`Touches ${g.requires.whenLabel || g.requires.when.join(' ')} and says it goes without ${g.requires.mustLabel || g.requires.must.join(', ')}, which ${d.id} requires.`);
      } else if (rival) {
        verdict = 'conflict';
        base.reasons.push(`Uses ${rival.member}, but ${d.id} requires ${g.requires.mustLabel || g.requires.must.join(' ')} (${rival.family}).`);
      } else if (unsure) {
        if (!verdict || verdict === 'aligned' || verdict === 'related') verdict = 'check';
        base.reasons.push(`Names ${g.requires.mustLabel || g.requires.must.join(', ')}, but next to a negation (“${said.unclear}”): confirm this work meets ${d.id}'s requirement.`);
      } else if (!verdict || verdict === 'aligned' || verdict === 'related') {
        verdict = 'check';
        base.reasons.push(`Touches ${g.requires.whenLabel || g.requires.when.join(' ')}: ${d.id} requires ${g.requires.mustLabel || g.requires.must.join(', ')}. Not mentioned yet.`);
      }
      if (hit) base.evidence.push(hitEvidence(hit.sent, hit.idx, whenTerm));
    }

    // Aligned only when nothing in the work contradicts the decision (see contradiction()).
    if (verdict === 'aligned') {
      const c = contradiction(d, g, sents);
      if (c) {
        verdict = 'check';
        base.reasons = [c.reason, ...base.reasons.filter((r) => !ALIGNED_REASON.test(r))];
        base.evidence.unshift(c.evidence);
      }
    }

    // A stated exception: work that names everything in it (none of it said to be missing) is
    // covered, not a conflict. Work that says it does not hold ("the hold is not released") stays a
    // conflict. Work that names part of it, or says it both ways, is a check ("confirm it is covered").
    if (verdict === 'conflict' && g.exceptions?.length) {
      const lacks = (t) => said.lacks.has(t) || said.lacks.has(verbKey(t));
      const named = (e) => e.anchors.filter((t) => allTokens.has(t)).length >= Math.min(2, e.anchors.length);
      const covered = g.exceptions.find((e) => e.anchors.every((t) => affirms(t) && !lacks(t)));
      const denied = !covered && g.exceptions.find((e) => named(e) && e.anchors.some(lacksOnly));
      const ex = covered || g.exceptions.find(named);
      if (covered) {
        verdict = 'aligned';
        base.reasons = [`Inside ${d.id}'s exception (“${covered.label}”): ${d.id} allows it.`];
      } else if (denied) {
        base.reasons.push(`${d.id}'s exception (“${denied.label}”) does not apply: this work says it does not hold.`);
      } else if (ex) {
        verdict = 'check';
        base.reasons.push(`${d.id} states an exception (“${ex.label}”). Confirm this work is covered by it.`);
      }
    }

    if (docOnly && verdict && verdict !== 'related') {
      verdict = null;
      base.reasons.length = 0;
      base.evidence.length = 0;
    }

    // Plain relevance.
    const strong = r.matched.filter((t) => !WEAK.has(t));
    if (!verdict && r.score >= 3 && strong.length >= 2) {
      verdict = 'related';
      base.reasons.push(`Shares context: ${strong.slice(0, 4).join(', ')}.`);
    }

    if (verdict && where !== 'in') {
      // Shown as context, never as a conflict: the safe reading when the decision may belong to
      // another team. Plain word overlap with another team's decision is not shown at all.
      if (verdict === 'related' && where === 'out') continue;
      if (verdict !== 'related') {
        const label = scopeLabel(d, scoping);
        base.scoped = { state: where, wouldBe: verdict, appliesTo: label.text, how: label.how };
        base.reasons.unshift(
          where === 'out'
            ? `Applies to ${label.text}, not ${item.projectKey}: shown as context, not enforced here.`
            : `${label.space && !label.space.startsWith('#') ? `Space ${label.space}` : 'Its space'} is not linked to a project, and ${item.projectKey} has its own: shown as context, not enforced here. Link the space to ${item.projectKey} or mark it company-wide in Tenet's settings, or add an "Applies to:" line.`
        );
        verdict = 'related';
      }
    }
    if (verdict) verdicts.push({ ...base, verdict, reasons: uniq(base.reasons) });
  }

  // Would-be conflicts from other teams rank after this team's verdicts, before plain context.
  const rank = (v) => (v.scoped ? 2.5 : VERDICT_RANK[v.verdict]);
  verdicts.sort((a, b) => rank(a) - rank(b) || b.score - a.score);
  // Keep every conflict/check/aligned; cap the context shown (scoped and plain related, separately).
  const limit = opts.relatedLimit ?? 3;
  const scopedLimit = opts.scopedLimit ?? 3;
  let related = 0;
  let scopedN = 0;
  const kept = verdicts.filter((v) => v.verdict !== 'related' || (v.scoped ? scopedN++ < scopedLimit : related++ < limit));
  const counts = { conflict: 0, check: 0, aligned: 0, related: 0 };
  for (const v of kept) counts[v.verdict]++;
  return { verdicts: kept, counts };
}

/** Rank decisions for a free-text query (search box, agents). */
export function search(query, decisions, opts = {}) {
  const q = String(query || '').trim();
  if (!q) return decisions.slice(0, opts.limit || 20).map((d) => ({ decision: d, score: 0, matched: [] }));
  const idMatch = q.toUpperCase().match(/\b(DEC-\d+|ADR-\d+)\b/);
  const index = opts.index || buildIndex(decisions);
  const scores = bm25(index, contentTokens(q));
  const out = decisions
    .map((d) => {
      const s = scores.get(d.id) || { score: 0, matched: [] };
      let score = s.score;
      if (idMatch && (d.id === idMatch[1] || d.alias === idMatch[1])) score += 100;
      if (!opts.includeInactive && d.status && d.status !== 'active') score *= 0.5;
      return { decision: d, score: Math.round(score * 100) / 100, matched: s.matched };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  return out.slice(0, opts.limit || 10);
}

// ---------- No dead ends ----------------------------------------------------------------

/**
 * The decisions closest to a work item that were NOT flagged, with the words they share, so a
 * miss is never a blank screen: the person can see what Tenet considered and teach it.
 * Close ones come first: the same kind of thing, two shared words that are not filler, or a shared
 * word the decision is about. With `fill` (the UI, when nothing was flagged), the list is topped up
 * with any decision that shares a word that is not filler ("localStorage"), ranked by overlap, so
 * "nothing shares a word" is only said when it is true. Without it (the AI reading's filter), only
 * close ones.
 * @returns {{ decisionId, statement, score, matched: string[], close: boolean }[]}
 */
export function nearest(item, decisions, { exclude = [], limit = 3, today = null, scoping = null, links = {}, fill = false } = {}) {
  const skip = new Set(exclude);
  const sc = scoping || scopeContext(decisions, links);
  // Another team's decisions are not offered as the closest ones (unsure ones still are).
  const active = decisions.filter(
    (d) => !skip.has(d.id) && isActive(d, today || new Date().toISOString().slice(0, 10)) && appliesTo(d, item.projectKey, sc) !== 'out'
  );
  if (!active.length) return [];
  const text = fieldsOf(item).map((f) => f.text).join(' ');
  const workTokens = new Set(tokenizeWithOffsets(text).map((t) => t.token));
  const index = buildIndex(active);
  const scores = bm25(index, contentTokens(text));
  const ranked = active.map((d) => {
    const s = scores.get(d.id) || { score: 0, matched: [] };
    // Same kind of thing counts as close: "Valkey" ~ "Redis" (caches), "DOB" ~ "PHI".
    const anchors = new Set([
      ...[...(d.guard?.avoid || []), ...(d.guard?.prefer || [])].flatMap((t) => t.anchors || []),
      ...(d.guard?.requires?.when || []),
      ...(d.guard?.requires?.whenAlso || []),
    ]);
    const decTokens = new Set([...contentTokens(d.statement), ...anchors]);
    const fam = sharedFamilies(decTokens, workTokens);
    const cls = (d.guard?.avoid || []).filter((t) => t.alts?.some((alt) => alt.every((a) => workTokens.has(a)))).map((t) => t.className || t.label);
    // Close enough to show: the same kind of thing, two shared words that are not filler, or one
    // shared word that is what the decision is about (a term it rules out or prefers).
    const strong = s.matched.filter((t) => !WEAK.has(t));
    const close = fam.length > 0 || cls.length > 0 || strong.length >= 2 || strong.some((t) => anchors.has(t));
    return {
      d,
      close,
      shares: strong.length > 0,
      score: s.score + 1.5 * fam.length + 1.5 * cls.length,
      matched: uniq([...s.matched, ...fam.map((f) => `${f.b} ≈ ${f.a} (${f.family})`), ...cls.map((c) => `${c}`)]),
    };
  });
  ranked.sort((a, b) => b.score - a.score);
  // Only decisions that share something real with the work: an unrelated ticket ("Fix typo")
  // shows none, and the person still has Rovo's second opinion.
  const picked = ranked.filter((r) => r.close);
  if (fill) picked.push(...ranked.filter((r) => !r.close && r.shares));
  // A register no bigger than the list (Try your own with a few decisions, a new site): with nothing
  // flagged, every decision is shown, last, so a miss worded with other words ("doubles in the timer
  // ISR" against "no floating-point math in interrupt routines") can still be taught or sent to Rovo.
  if (fill && active.length <= limit) picked.push(...ranked.filter((r) => !r.close && !r.shares));
  return picked
    .slice(0, limit)
    .map(({ d, score, matched, close }) => ({
      decisionId: d.id,
      statement: d.statement,
      alias: d.alias || null,
      score: Math.round(score * 100) / 100,
      matched,
      close,
    }));
}

/**
 * "This should conflict" taught `phrase` to `decision`: when the decision still does not flag the work
 * (no Conflict or Check), why, in words; null when it does. A taught word is never silently useless.
 */
export function taughtButQuiet(item, decision, phrase, { today = null, scoping = null } = {}) {
  const day = today || new Date().toISOString().slice(0, 10);
  const v = evaluate(item, [decision], { today: day, relatedLimit: 1, scopedLimit: 1, scoping }).verdicts.find((x) => x.decisionId === decision.id);
  if (v && (v.verdict === 'conflict' || v.verdict === 'check') && !v.scoped) return null;
  const not = `${decision.id} still does not flag this work`;
  if (v?.scoped) return `${not}: ${v.reasons[0]}`;
  if (v && v.verdict === 'aligned') return `${not}, it reads as following it: ${v.reasons[0]}`;
  const follows = v?.reasons.find((r) => /also follows/.test(r));
  if (follows) return `${not}: ${follows}`;
  if (DOC_TICKET.test(item.summary || '')) return `${not}: the work item reads as a document about decisions (its title starts with “${(item.summary || '').trim().split(/\s+/)[0]}”), and documents get no verdict.`;
  const want = anchorTokens(String(phrase || '')).join(' ');
  const term = (decision.guard?.avoid || []).find((t) => t.taught && t.anchors.join(' ') === want) || (decision.guard?.avoid || []).find((t) => t.taught && t.anchors.every((a) => want.split(' ').includes(a)));
  if (!term) return `${not}: Tenet could not read “${phrase}” as a word to match.`;
  const sents = analyse(item);
  if (!term.anchors.every((a) => sents.some((x) => hasTok(x, a)))) {
    return `${not}: the work item does not contain “${phrase}” as written. Tenet matches whole words: teach the words exactly as the work item writes them.`;
  }
  if (term.context?.length && !term.context.some((c) => sents.some((x) => x.set.has(c) || x.verbs.has(verbKey(c))))) {
    return `${not}: its rule counts “${term.label}” only together with ${listJoin(term.context.map((c) => `“${c}”`), 'or')} (where the decision applies), and the work item names none of them.`;
  }
  return `${not}: the work item names “${term.label}”, but not in a way its rule counts (${v ? v.reasons[0] : 'no rule fired'}).`;
}

// "INV-221": an issue key is never a word to teach.
const ISSUE_KEY = /^[A-Z][A-Z0-9]{1,9}-\d+$/;
// A product or vendor name as written: "GitHub", "Snowflake", "Valkey" (not an acronym like "IAM").
const PRODUCT_NAME = /^[A-Z][a-z0-9]*[A-Z]?[a-z][A-Za-z0-9]*$/;

/**
 * Words or short phrases from the work item that could become a team alias on a decision ("this
 * should conflict"), best first. Never an issue key. A bare product name ("GitHub") is offered only
 * when the decision itself rules out or picks named products ("no new Redis clusters", "standardise
 * on Postgres"): then a new name is likely a rival. Otherwise the name is usually where the work
 * happens, and teaching it would flag work that complies; a phrase ("access key") is offered instead.
 */
export function suggestAlias(item, decision, limit = 3) {
  const g = decision?.guard || {};
  const statement = String(decision?.statement || '');
  const own = new Set(contentTokens(`${statement} ${(g.avoid || []).map((t) => t.label).join(' ')}`));
  // Only for a decision the work has something to do with (a shared word, the same kind of thing, a
  // member of a class it names): for one shown only because the register is small, a word from the
  // work would be a guess unrelated to the decision. The person types the word instead.
  const workTokens = new Set(contentTokens(fieldsOf(item).map((f) => f.text).join(' ')));
  const related =
    [...own].some((t) => workTokens.has(t) && !WEAK.has(t)) ||
    sharedFamilies(new Set([...own, ...[...(g.avoid || []), ...(g.prefer || [])].flatMap((t) => t.anchors || [])]), workTokens).length > 0 ||
    (g.avoid || []).some((t) => t.alts?.some((alt) => alt.every((a) => workTokens.has(a))));
  if (!related) return [];
  const ruleText = [...(g.avoid || []), ...(g.prefer || [])].map((t) => t.label).join(' ');
  const firstWord = statement.split(/\s+/)[0];
  const aboutProducts = Boolean(g.alternatives?.length) || (ruleText.match(/[A-Za-z][A-Za-z0-9.+#-]*/g) || []).some((w) => PRODUCT_NAME.test(w) && w !== firstWord);
  const src = String(item.summary || item.description || '').replace(/^\s*[A-Z][A-Z0-9]{1,9}-\d+\b\s*[:\-–—]?\s*/, '');
  const lead = src.split(/\s+/)[0];
  const isWord = (w) => w && !ISSUE_KEY.test(w) && w.length >= 2 && contentTokens(w).length > 0;
  const isNew = (w) => contentTokens(w).some((t) => !own.has(t) && !WEAK.has(t));
  const product = (w) => PRODUCT_NAME.test(w) && w !== lead;
  const out = new Map();
  const offer = (word, score) => {
    const k = word.toLowerCase();
    if (!out.has(k) || out.get(k).score < score) out.set(k, { word, score });
  };
  // Phrases do not run across punctuation ("logs, then" is not a phrase).
  for (const chunk of src.split(/[,;:()]|\.\s|\s[-–—]\s/)) {
    const words = chunk.match(/[A-Za-z][A-Za-z0-9.+#_-]*[A-Za-z0-9+#]|[A-Za-z]/g) || [];
    words.forEach((w, i) => {
      if (!isWord(w)) return;
      const tech = /[0-9._+#-]/.test(w) && !/^[a-z]+-[a-z]+$/.test(w);
      const acronym = /^[A-Z][A-Z0-9]{1,4}$/.test(w);
      if (isNew(w) && !(product(w) && !aboutProducts) && w.length >= 3) {
        offer(w, (product(w) ? 3 : tech ? 2.2 : acronym ? 2 : 1) + Math.min(w.length, 10) / 10);
      }
      // Two adjacent words, neither a bare product name unless products are the topic.
      const n = words[i + 1];
      if (!isWord(n) || (!aboutProducts && (product(w) || product(n)))) return;
      const pair = `${w} ${n}`;
      const toks = contentTokens(pair);
      if (toks.length < 2 || toks.every((t) => WEAK.has(t))) return;
      const fresh = toks.filter((t) => !own.has(t)).length;
      // A shorter form of what the decision rules out ("access key" for "long-lived IAM access keys").
      const shorter = !fresh && (g.avoid || []).some((t) => toks.every((x) => t.anchors.includes(x)) && t.anchors.length > toks.length);
      if (shorter) offer(pair, 3.5);
      else if (fresh === 1) offer(pair, 2.5);
      else if (fresh === 2) offer(pair, 1.5);
    });
  }
  return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.word);
}
