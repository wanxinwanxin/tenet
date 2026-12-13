// Turns a decision written in plain English into a machine-checkable "guardrail".
//
//   "We will not add new Redis clusters; use Postgres advisory locks or an in-process cache."
//     → { kind: 'prohibition', avoid: [Redis clusters], prefer: [Postgres advisory locks, in-process cache] }
//
// The rules are deliberately simple and explainable. Anything they miss can be filled in
// explicitly (ADR "Guardrail" section, the register UI, or an AI agent calling
// tenet-update-guardrail), so the AI does the understanding once and Tenet enforces it.

import { contentTokens, sentences, uniq, verbKey, verbStem, isNotEnglish, isForeignSentence } from './text.js';
import { findWindow, findDates } from './dates.js';
import { alternativesFor } from './families.js';
import { classFor, classWithin, membersFor, expandWithin } from './classes.js';
import { findPlaces } from './geo.js';
import { tokenizeWithOffsets } from './text.js';

// Verbs that just mean "bring this thing in". A prohibition with one of these forbids the
// thing itself, wherever it is mentioned.
const ADOPT_VERBS = new Set(
  'use add introduce adopt create build run spin stand provision depend rely take bring pull install deploy start ship launch write choose pick implement integrate set be have roll support allow accept offer maintain keep enable buy put include place insert embed'
    .split(' ')
    .map(verbStem)
);

// Heads that are too generic to identify a technology on their own.
const GENERIC = new Set(
  'cluster instance server service library dependency tool framework system layer component feature solution technology tech stack pattern approach code thing data store storage option way kind type version vendor provider product platform module package work integration change update fix rename drop stuff item'.split(' ')
);

// Who or what uses a thing ("no new consumers", "no new jobs"): on its own, not a thing to rule out.
const ROLE_NOUNS = new Set('consumer caller client user job rule integration customer merchant project team endpoint dependency use usage'.split(' '));

// Qualifiers that do not narrow a requirement's subject much ("database migrations" ≈ "migrations").
const SOFT_QUALIFIERS = new Set('database db new all any service app application code team schema'.split(' '));

// Adjectives that do not identify the thing itself ("raw card numbers" ≈ "card numbers"), and
// vendor prefixes ("AWS Lambda" ≈ "Lambda") when something more specific is left.
const MODIFIERS = new Set('individual single specific dedicated raw plain full entire whole complete actual real unmasked unencrypted cleartext plaintext unredacted untokenised untokenized aws amazon google gcp azure microsoft apache'.split(' '));

// Context that only states the decision's scope ("in new frontend code", "for all services"):
// tickets rarely repeat it, so it is not required for a match.
const BROAD_CONTEXT = new Set('code codebase frontend backend service app application project product system repo repository web stack platform team production prod new existing'.split(' '));

// Leading words dropped from an object phrase.
const LEADING = /^(?:a|an|the|any|more|additional|further|extra|our|another|other|second|third|separate|its|their|your|from|in|into|on|with|via|through|using|even|not\s+even|no|not)\s+/i;

// List items that are not things ("…, or otherwise", "port what's left to Datadog").
const STOP_OBJECTS = new Set('it them this that these those straight directly anything everything nothing otherwise etc others anywhere all any one ones'.split(' '));
const VERB_START = /^(?:port|use|move|migrate|keep|add|make|go|put|send|run|switch|replace|page|apply|applies|ask|tell|see|get|let)\b/i;
// "without superseding this ADR" is not a condition: the decision simply applies.
const ESCAPE_HATCH = /\b(?:supersed\w*|amend\w*|chang\w*|replac\w*)\s+(?:this|the)\s+(?:adr|decision|rule|policy)\b/i;

const uniqBy = (xs, key) => [...new Map(xs.map((x) => [key(x), x])).values()];

// The longest clause read (the longest in the eval sets, sample team and starter pack is 249 characters).
const MAX_CLAUSE = 2000;
// Bounds on one rule, so a pasted 200 KB decision still stores (Forge storage holds 240 KB a value):
// a thing's name up to 200 characters (longest real one: 104), at most 20 exceptions (real: 1), and
// at most 50 terms read from the sentences (real: 9), leaving room for Guardrail items and taught words.
const MAX_PHRASE = 200;
const MAX_EXCEPTIONS = 20;
const MAX_PARSED_TERMS = 50;
const MAX_TERMS = 150;

// Words that end an object phrase.
const PHRASE_STOP =
  /\s+(?:for|because|since|unless|until|till|so|to|as|when|where|which|that|without|instead|rather|except|at|by|from|after|before|while|if|outside|inside|between|only|during|whose|goes|go)\b.*$/i;

const LIST_SPLIT = /\s*(?:,|\bor\b|\band\b|\bnor\b|\/)\s*/i;

// Clauses that make a prohibition conditional: "No new microservices without a platform review".
const CONDITION = /\s+(?:without|unless|except\s+(?:with|after|via)|absent)\s+(.+)$/i;
// A stated exception ("Exception: CI test databases may use the default key", "The only exception is
// …"): it narrows the rule; it is never the rule. ("No exceptions for pilots" is not one.)
const EXCEPTION_CLAUSE =
  /^(?:(?:the\s+)?(?:only|one|an?)\s+)?(?:exceptions?|carve-?outs?)\s*(?::|[-–—]\s|\s+(?:is|are|will\s+be|need|needs|require|requires|must)\b)\s*|^(?:except(?:ion)?\s+(?:for|when|where|if)|with\s+the\s+exception\s+of)\s+/i;
// Words that open an exception after the rule: "…, except for X", "… other than X", "… apart from X".
// ("except with/after/via" is a condition, "allowed only with": see CONDITION.)
// ("other than what is required …" is a limit: see LIMIT.)
const EXCEPT_WORDS = String.raw`except(?:ion)?\s+(?:for|when|where|if)|with\s+the\s+exception\s+of|except(?!\s+(?:with|after|via)\b)|other\s+than(?!\s+(?:what\s+)?(?:is\s+|are\s+)?(?:strictly\s+|reasonably\s+)?(?:required|needed|necessary|essential|mandated)\b)|apart\s+from|aside\s+from`;
// The words may end the clause ("…, with the exception of."): an empty exception, cut all the same.
const EXCEPT_TAIL = new RegExp(String.raw`(?:\s*[,;–—]|\s+-)?\s+(?=(?:${EXCEPT_WORDS})(?:\s|[.!?,;:]*$))`, 'i');
const EXCEPT_LEAD = new RegExp(String.raw`^(?:${EXCEPT_WORDS})(?:\s+|[.!?,;:]*$)`, 'i');
// Another exception word inside the exception starts another one ("hashed MRNs, other than the audit log").
const EXCEPT_SPLIT = new RegExp(String.raw`[,;–—]?\s*\b(?:${EXCEPT_WORDS})\b`, 'gi');
// A limit, not a ban: "beyond what is required on the waybill", "more personal data than is needed to
// deliver the parcel", "other than what is needed for delivery". The thing is allowed within it.
const LIMIT =
  /\s+(?:(?:more|longer|further|other)\s+)?(?:than|beyond|over\s+and\s+above|in\s+excess\s+of)\s+(?:what\s+|that\s+which\s+)?(?:is\s+|are\s+|was\s+|were\s+)?(?:strictly\s+|reasonably\s+|legally\s+|absolutely\s+|actually\s+)?(required|needed|necessary|essential|mandated)\b(.*)$/i;

const FILLER =
  /\b(?:anywhere(?:\s+else)?|at\s+all|ever|whatsoever|in\s+any\s+(?:form|way|shape(?:\s+or\s+form)?)|of\s+any\s+kind|under\s+any\s+circumstances?|for\s+any\s+reason|in\s+any\s+case|whatever)\b/gi;

function cleanPhrase(raw, stop = PHRASE_STOP) {
  let p = String(raw || '')
    .replace(/[“”"'`]/g, '')
    .replace(/[.;:!?]+$/g, '')
    .trim();
  // Cutting at "except …" or "for …" can leave the comma before it: "localStorage, except for".
  p = p.replace(stop, '').replace(/[\s,;:–—-]+$/g, '').trim();
  // Emphasis is not part of the thing: "raw PANs anywhere", "CVVs at all", "card data of any kind".
  p = p.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  let prev;
  do {
    prev = p;
    p = p.replace(LEADING, '').trim();
    // "new" is dropped only as an adjective ("new services"), not in names ("New Relic").
    if (/^new\s+/.test(p) || /^New\s+[a-z]/.test(p)) p = p.slice(4).trim();
  } while (p !== prev);
  return p;
}

// The raw text of each cleaned list item, so "another APM" is remembered as a different one.
const rawLabelFor = new Map();

// Split "card numbers (PAN), CVV, or full card payloads" into separate phrases, keeping
// parenthesised alternatives as their own phrases. A qualifier on the first item carries over to
// bare nouns after it: "Datadog agents, monitors, dashboards" → Datadog monitors, Datadog dashboards.
function splitList(raw) {
  const parts = [];
  const paren = [];
  const withoutParens = String(raw || '').replace(/\(([^)]*)\)/g, (_, inner) => {
    paren.push(...inner.split(LIST_SPLIT));
    return '';
  });
  const main = withoutParens.split(LIST_SPLIT);
  const first = cleanPhrase(main[0] || '').split(/\s+/);
  const qualifier = first.length >= 2 && /^[A-Z0-9]/.test(first[0]) && !GENERIC.has(first[0].toLowerCase()) ? first[0] : null;
  const carried = main.map((p, i) => {
    const c = cleanPhrase(p);
    if (i === 0 || !qualifier || !c || c.split(/\s+/).length !== 1 || /^[A-Z]/.test(c)) return p;
    return `${qualifier} ${c}`;
  });
  parts.push(...carried, ...paren);
  const out = [];
  for (const p of parts) {
    const c = cleanPhrase(p);
    if (!c || c.length > MAX_PHRASE || c.split(/\s+/).length > 8 || STOP_OBJECTS.has(c.toLowerCase()) || VERB_START.test(c)) continue;
    rawLabelFor.set(c, String(p).trim());
    out.push(c);
  }
  return uniq(out);
}

// An exception runs to the end of its clause: "de-identified extracts approved by the privacy board"
// keeps who approves them. A list of short names ("Go and Kotlin") is one exception each.
const EXCEPT_STOP = new RegExp(PHRASE_STOP.source.replace('|by|', '|'), 'i');
// Brackets are not part of it ("(other than (apart from hashed MRNs))"), and a negated one ("except not
// the MRN") allows nothing.
function exceptionItems(raw) {
  const out = [];
  for (const piece of String(raw || '').replace(/[()[\]{}]/g, ' ').split(EXCEPT_SPLIT)) {
    if (/^\s*(?:not|no|never|none|nothing)\b/i.test(piece)) continue;
    const whole = cleanPhrase(piece.trim().replace(/\.$/, ''), EXCEPT_STOP);
    if (!whole) continue;
    const parts = whole.split(LIST_SPLIT).map((p) => cleanPhrase(p, EXCEPT_STOP)).filter(Boolean);
    const names = parts.length > 1 && parts.every((p) => p.split(/\s+/).length <= 2);
    out.push(...(names ? parts : [whole]));
  }
  return out
    .filter((label) => label.length <= MAX_PHRASE)
    .map((label) => ({ label, anchors: anchorTokens(label).filter((t) => !GENERIC.has(t)) }))
    .filter((e) => e.anchors.length);
}

// The tokens that must appear for a phrase to count as mentioned. Generic heads are
// dropped ("Redis clusters" → ["redis"]) unless nothing specific is left.
// "cron-scheduled scripts", "cookie-based sessions": the thing is the root of the modifier, and a
// generic head ("scripts", "jobs") adds nothing a ticket would repeat.
const ROOT_MODIFIER = /^([a-z0-9]{3,})-(?:scheduled|based|driven|triggered|managed|powered|backed|run|launched|started)$/;
const SOFT_HEADS = new Set('script job task process approach solution setup tooling tool workflow'.split(' '));
const NOT_ROOTS = new Set('self non pre co re multi cross long short high low well user customer team vendor event'.split(' '));

export function anchorTokens(phrase) {
  const raw = contentTokens(phrase).filter((t) => !/^[0-9.]+$/.test(t));
  const rootAt = raw.findIndex((t) => ROOT_MODIFIER.test(t) && !NOT_ROOTS.has(ROOT_MODIFIER.exec(t)[1]));
  const all = rootAt >= 0 && raw.length === rootAt + 2 && SOFT_HEADS.has(raw[rootAt + 1]) ? [...raw.slice(0, rootAt), ROOT_MODIFIER.exec(raw[rootAt])[1]] : raw;
  const toks = all.filter((t) => !MODIFIERS.has(t)).length ? all.filter((t) => !MODIFIERS.has(t)) : all;
  const specific = toks.filter((t) => !GENERIC.has(t));
  return specific.length ? specific : toks;
}

// A thing to rule out has a real word in it: two letters or digits with a letter ("X11", "k8s"), or a
// one-letter name as written ("C++", "F#"). "a+)+)+)" or "\d+" is not a rule.
const ONE_LETTER_NAME = /(?:^|[^\p{L}\p{N}])[A-Z](?:\+\+|#)(?![\p{L}\p{N}])/u;
const realWord = (a) => /\p{L}/u.test(a) && (a.match(/[\p{L}\p{N}]/gu) || []).length >= 2;

function makeTerm(phrase, verbs = [], context = [], unless = null, unlessLabel = null) {
  const anchors = anchorTokens(phrase);
  if (!anchors.length) return null;
  if (!anchors.some(realWord) && !ONE_LETTER_NAME.test(String(phrase))) return null;
  // A bare generic word ("renames", "work") is not a rule unless a verb or context narrows it.
  if (anchors.every((a) => GENERIC.has(a)) && !verbs.length && !context.length) return null;
  // A term's own words are not its context ("screens in Flutter … Android screens").
  const ctx = uniq(context).filter((c) => !anchors.includes(c));
  const t = { label: phrase, anchors, verbs: uniq(verbs), context: ctx.length && ctx.every((c) => BROAD_CONTEXT.has(c)) ? [] : ctx };
  // "another APM", "other gateways": a different one than the team's choice.
  if (/^(?:an|any|a)?\s*(?:other|second|third|additional)\b|^another\b|^different\b|^alternative\b/i.test(String(rawLabelFor.get(phrase) || ''))) t.other = true;
  // Abstract classes match their concrete members: "PHI" ↔ "date of birth", "MRN", …
  // A class named with a generic word ("personal data", "customer data") is found by the whole phrase.
  const full = contentTokens(phrase).filter((x) => !/^[0-9.]+$/.test(x));
  const named = membersFor(anchors).length ? anchors : membersFor(full).length ? full : anchors;
  const alts = membersFor(named);
  if (alts.length) {
    t.alts = alts;
    t.className = classFor(named).name;
  } else {
    // "Kafka brokers", "CVV2 after authorisation": a class inside a longer name.
    const within = expandWithin(anchors);
    if (within?.alts.length) {
      t.alts = within.alts;
      t.className = within.className;
    }
  }
  if (unless) {
    t.unless = unless;
    t.unlessLabel = unlessLabel || unless.join(' ');
  }
  return t;
}

/** Context words for "X in Y": Y's anchors, plus the members of Y if Y names a class. */
function contextAnchors(raw) {
  const out = [];
  for (const item of splitList(raw)) {
    const a = anchorTokens(item);
    out.push(...a);
    for (const m of membersFor(a)) out.push(...m);
    // A class named with a generic word ("source code"): its members count too.
    const full = contentTokens(item).filter((t) => !/^[0-9.]+$/.test(t));
    if (full.join(' ') !== a.join(' ')) for (const m of membersFor(full)) out.push(...m);
    // A class named inside a longer phrase ("third-party analytics SDKs"): its one-word members,
    // since context is matched word by word.
    if (!membersFor(a).length && !membersFor(full).length) for (const m of classWithin(a)?.members || []) if (m.length === 1) out.push(...m);
  }
  const kept = uniq(out.filter((t) => !GENERIC.has(t)));
  // "in US regions": the place is the context, not the word "regions" (an EU region is not one).
  const specific = kept.filter((t) => !PLACE_WORDS.has(t));
  return specific.length ? specific : kept;
}
const PLACE_WORDS = new Set('region regions location locations country countries zone zones area areas site sites'.split(' '));

// "C++ (or Rust) in the app" → ["C++ (or Rust)", "the app"]: the first "in/on/to/with" that is not
// inside parentheses ("Redis (or Memcached in prod) in the app" splits at the second "in").
function scopeSplit(text) {
  const re = /\s+(?:in|into|inside|on|to|with)\s+/gi;
  let m;
  while ((m = re.exec(text))) {
    const head = text.slice(0, m.index);
    if (!/\S$/.test(head) || (head.match(/\(/g) || []).length !== (head.match(/\)/g) || []).length) continue;
    const rest = text.slice(m.index + m[0].length);
    if (rest) return [null, head, rest];
  }
  return null;
}

// "…into the research cluster unless they have been de-identified": the place, and the condition
// kept apart (its words are never required context).
function placeAndCondition(rest) {
  const text = String(rest || '');
  const c = CONDITION.exec(text);
  const place = c ? text.slice(0, c.index) : text;
  const where = /^\s*(?:to|into|in|on|from|with|via|inside|within)\s+(.+)$/i.exec(place);
  const cond = c && !ESCAPE_HATCH.test(c[1]) ? c[1] : null;
  return { ctx: where ? contextAnchors(where[1]) : [], cond, kind: cond ? condKindOf(cond) : 'process' };
}

// "unless they have been de-identified" → "de-identified": the pronoun and its auxiliary say nothing.
// Such a condition is a state of the thing itself ("unless it is masked"): work that names the
// thing without the state is outside it. Other conditions are steps ("unless security approves").
const STATE_COND = /^(?:it|they|this|that|these|those)\s+(?:is|are|was|were|has|have|had)\s+(?:been\s+)?/i;
function condLabel(raw) {
  return cleanPhrase(raw).replace(STATE_COND, '');
}
const condKindOf = (raw) => (STATE_COND.test(cleanPhrase(raw)) ? 'state' : 'process');

// The reason for a rule is never its place: "… rather than air freight to cut emissions", "… in order
// to lower costs", "… so that rates stay predictable". A bare "to" is a purpose only before a verb of
// aim (a destination is a place: "to staging"), and not after a verb it completes ("prefer to keep").
const GOAL_VERBS = String.raw`cut|reduce|lower|lessen|decrease|minimi[sz]e|limit|curb|avoid|prevent|keep|stay|save|meet|comply|protect|ensure|improve|simplify|speed|free|help|maintain|preserve|satisfy|increase|maximi[sz]e|boost|shorten|contain`;
const PURPOSE = new RegExp(
  String.raw`(?:,\s*|\s+)(?:in\s+order\s+(?:not\s+)?(?:to|that)|so\s+as\s+(?:not\s+)?to|so\s+that|with\s+the\s+(?:aim|goal|intent(?:ion)?)\s+of|with\s+a\s+view\s+to)\s.*$|(?<!\b(?:prefer\w*|want\w*|need\w*|ha(?:ve|s|d)|decid\w*|agree\w*|cho(?:o)?se\w*|chosen|plan\w*|continu\w*|going|used|tend\w*|aim\w*|try|tries|tried|able|allowed|permitted|required|expected|meant|supposed|is|are|was|were|be|been|not|never|always|only|also|ought|wish\w*|like\w*|refus\w*|declin\w*))(?:,\s*|\s+)to\s+(?:${GOAL_VERBS})\b.*$`,
  'i'
);

// The limit in a clause: its label, and the words work must name to stay within it (the limit word
// itself when it names nothing: "beyond what is strictly necessary").
function limitOf(text) {
  const m = LIMIT.exec(text);
  if (!m) return null;
  const rest = m[2].replace(/[.;:!?]+$/, '').trim();
  const words = anchorTokens(rest).filter((t) => !GENERIC.has(t));
  return { index: m.index, label: `what is ${m[1].toLowerCase()}${rest ? ` ${rest}` : ''}`, anchors: words.length ? words : anchorTokens(m[1]) };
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
// "We decided against Snowflake", "voted against …", "ruled out X", "rejected the proposal to use X":
// what was turned down is ruled out. Group 1 is the word before a proposal's act ("to store …").
const DECIDED_AGAINST =
  /\b(?:(?:decided|decides?|voted?|opted|opts?|chose|argued|came\s+down|went|recommend(?:s|ed)?|advised?)\s+against|rul(?:e|es|ed)\s+out|(?:rejected|declined|turned\s+down|vetoed)\s+(?:the\s+|a\s+|an\s+|our\s+|their\s+)?(?:proposals?|ideas?|options?|plans?|requests?|suggestions?|rfcs?|pitch(?:es)?|motions?)\s+(to|of|for))\s*:?\s+(.+)$/i;
// Past tense only: "Posts without a key are rejected" is what a system does, not a decision.
const X_REJECTED = /^(.+?)\s+(?:was|were|has\s+been|have\s+been)\s+(?:rejected|ruled\s+out|turned\s+down|voted\s+down)\b/i;
// "… and went with BigQuery", "… in favour of BigQuery": what was picked instead.
const PICKED_INSTEAD =
  /\s*,?\s+(?:in\s+favou?r\s+of|and\s+(?:instead\s+)?(?:will\s+)?(?:went|go|chose|choose|picked|pick|use|used|adopted|adopt|stay(?:ed)?|stick|stuck|kept|keep|buy|bought|build|built)\s+(?:with\s+|on\s+)?)(.+)$/i;
const NO_X = /\b(?:no|zero)\s+(?:new\s+|more\s+|additional\s+|further\s+|extra\s+)?(.+)/i;
// "The full key is displayed once and is never stored, logged, or emailed."
const NEVER_PASSIVE = /^(.+?)\s+(?:is|are)\s+never\s+((?:\w+(?:ed|en)|sent|kept|written|put|shared)(?:\s*(?:,\s*(?:or\s+|and\s+)?|\s+or\s+|\s+and\s+)(?:\w+(?:ed|en)|sent|kept|written|put|shared))*)\b/i;
// "We're not running Kafka", "We are not adopting GraphQL", "We're done with Lodash".
const WE_RE_NOT = /\b(?:we['’]re|we\s+are)\s+(?:not|no\s+longer)\s+(\w+ing)\s+(.+)/i;
const DONE_WITH = /\b(?:we['’]re|we\s+are|i['’]m)\s+(?:done|finished|through)\s+with\s+(.+)/i;
const AVOID_X = /\b(?:avoid|ban|prohibit|forbid|disallow|reject)(?:s|ed)?\s+(?:using\s+|adding\s+|introducing\s+)?(.+)/i;
// "Avoid storing raw card numbers …": the act and the thing.
const AVOID_DOING = /\b(?:avoid|prohibit|forbid|disallow)(?:s|ed)?\s+(\w+ing)\s+(.+)/i;
// "Raw PAN never leaves vault-svc": allowed only there. "PANs never enter Tidewater systems": nowhere.
const NEVER_LEAVES = /^(.+?)\s+(?:never|must\s+not|may\s+not|does\s+not|do\s+not|cannot|can['’]t|shall\s+not|should\s+not|will\s+not|won['’]t)\s+(?:leaves?|exits?|go(?:es)?\s+(?:beyond|outside(?:\s+of)?))\s+(.+)$/i;
const NEVER_ENTERS = /^(.+?)\s+(?:never|must\s+not|may\s+not|does\s+not|do\s+not|cannot|can['’]t|shall\s+not|should\s+not|will\s+not|won['’]t)\s+(?:enters?|touch(?:es)?|reach(?:es)?|lands?\s+in|hits?)\s+(.+)$/i;
// "Under no circumstances should card numbers be written to disk."
const NO_CIRCUMSTANCES = /^(?:under\s+no\s+circumstances?|in\s+no\s+case|at\s+no\s+time)\s*,?\s*(?:should|must|may|can|will|shall|are|is|do|does)\s+(.+?)\s+(?:be\s+)?(\w+(?:ed|en|t))\b\s*(.*)$/i;
const X_IS_BANNED =
  /^(.+?)\s+(?:is|are)\s+(?:now\s+)?(?:deprecated|banned|forbidden|not\s+allowed|prohibited|off[- ]limits|not\s+permitted|disallowed|end[- ]of[- ]life|eol|frozen|in\s+maintenance\s+mode|being\s+(?:retired|removed|replaced|decommissioned|sunset))\b(.*)$/i;
const X_GOES_AWAY =
  /^(.+?)\s+(?:goes\s+away|is\s+going\s+away|will\s+be\s+(?:removed|retired|decommissioned|switched\s+off|turned\s+off|sunset)|gets?\s+(?:switched|turned)\s+off)\b/i;
// "Datadog is the observability standard", "Twilio Video is our video platform going forward"
const STANDARD_DECL = /^(.+?)\s+(?:is|are)\s+(?:the|our)\s+(?:[\w-]+\s+){0,3}?(?:standard|platform|default|choice|provider|stack|bus|backbone|broker|system\s+of\s+record|source\s+of\s+truth|gateway|acquirer|processor|registry|pipeline|scheduler|orchestrator)\b/i;
// "We will only share PHI with a vendor when a BAA is on file"
const ONLY_WHEN = /\b(?:we\s+)?(?:will\s+|can\s+|may\s+)?only\s+(\w+)\s+(.+?)\s+(?:when|if|after|once|while)\s+(.+)$/i;
// "GraphQL is allowed for the internal mobile BFF only"
const X_ONLY_FOR =
  /^(.+?)\s+(?:is|are)\s+(?:only\s+)?(?:allowed|permitted|ok|okay|acceptable|approved|fine)\s+(?:only\s+)?(?:for|in|on|within|inside|where|when|if)\s+(.+?)(?:\s+only)?$/i;
// "Webhook deliveries are allowed only with an HMAC signature": a condition to meet, not a scope.
const X_ONLY_WITH =
  /^(.+?)\s+(?:is|are)\s+(?:only\s+)?(?:allowed|permitted|ok|okay|acceptable|approved|fine)\s+(?:only\s+)?(?:with|after|once|behind|via)\s+(.+?)(?:\s+only)?$/i;
const ONLY_X_FOR = /^only\s+(?:use\s+)?(.+?)\s+(?:for|in|on|within)\s+(.+)$/i;
// "Settlement files are only sent over SFTP", "Card data may only be transferred via the vault API".
const ONLY_VIA =
  /^(.+?)\s+(?:(?:is|are|must\s+be|may\s+be|can\s+be|will\s+be|should\s+be)\s+only|(?:may|can|must)\s+only\s+be|only\s+(?:go|goes|travel|travels|move|moves))\s+(\w+)?\s*(?:over|via|through|using|by|with)\s+(.+)$/i;

const ONLY_LIST = /^(.+?)\s+(?:is|are)\s+(?!only\b|not\b|allowed\b|permitted\b|for\b)(.+?)\s+only[.!]?$/i;
const GO_THROUGH = /^(?:all|every|each|any)\s+(.+?)\s+(?:go|goes|must\s+go|run|runs|are\s+routed|is\s+routed)\s+(?:only\s+)?(?:through|via)\s+(.+?)(?:\s+only)?[.!]?$|^(.+?)\s+(?:go|goes|run|runs|are\s+routed|is\s+routed)\s+(?:only\s+)?(?:through|via)\s+(.+?)\s+only[.!]?$/i;
// "REST is only for the public edge", "GraphQL is for the partner portal only": allowed only there.
const X_JUST_FOR = /^(.+?)\s+(?:is|are|stays?|remains?)\s+(?:only|just|strictly|reserved)\s+(?:for|in|on|within|at)\s+(.+)$|^(.+?)\s+(?:is|are|stays?|remains?)\s+(?:for|in|on|within|at)\s+(.+?)\s+only[.!]?$/i;

const PREFER_PATTERNS = [
  // use Y instead of / rather than / not X
  { re: /\b(?:use|choose|pick|adopt|go\s+with)\s+(.+?)\s+(?:instead\s+of|rather\s+than|in\s+place\s+of|over|not)\s+(.+)/i, prefer: 1, avoid: 2 },
  // prefer Y over / to X (not "prefer keys on every POST to the ledger service": see DESTINATION_TO)
  { re: /\bprefer\s+(.+?)\s+(over|to|instead\s+of|rather\s+than)\s+(.+)/i, prefer: 1, avoid: 3, sep: 2 },
  // replace X with Y
  { re: /\breplace\s+(.+?)\s+with\s+(.+)/i, prefer: 2, avoid: 1 },
  // migrate / move / switch from X to Y
  { re: /\b(?:migrat\w*|mov\w*|switch\w*|transition\w*)\s+(?:away\s+)?(?:from|off(?:\s+of)?)\s+(.+?)\s+(?:to|onto)\s+(.+)/i, prefer: 2, avoid: 1 },
  // "Migrate visits off Vonage (OpenTok)" / "move away from X" (optionally "to Y")
  { re: /\b(?:migrat\w*|mov\w*|port\w*|switch\w*|transition\w*)\s+(?:.+?\s+)?(?:off(?:\s+of)?|away\s+from)\s+(.+?)(?:\s+(?:to|onto|into)\s+(.+))?$/i, prefer: 2, avoid: 1 },
  // "Kafka over RabbitMQ for event streaming" (short noun phrases only)
  { re: /^((?:\S+\s+){0,2}\S+)\s+over\s+((?:\S+\s+){0,3}\S+?)(?:\s+for\s+.+)?$/i, prefer: 1, avoid: 2 },
  // "Store secrets in Vault, not in environment variables"
  // (a contrast "not", not "… with their keys) are not permitted in …")
  { re: /^\w+\s+.+?\s+(?:in|on|with|via|through|using)\s+(.+?)(?<!\b(?:is|are|was|were|be|been|do|does|did|must|should|can|could|will|would|may|might|shall|has|have|had)),?\s+not\s+(?:in|on|with|via|through|using)?\s*(.+)$/i, prefer: 1, avoid: 2 },
];
// "prefer idempotency keys on every POST to the ledger service": the "to" names where requests
// go, so the ledger service is the scope of the preference, not a thing preferred against.
const DESTINATION_TO =
  /\b(?:post|put|patch|get|delete|calls?|requests?|writes?|traffic|access|connections?|sends?|sent|uploads?|publish\w*|deliver\w*|push\w*|rout\w*|forward\w*|redirect\w*|migrat\w*|mov\w*|ship\w*|deploy\w*|retr\w*|go(?:es)?)$|\b(?:on|in|at|across|within|for)\s+(?:every|each|all|any)\b/i;
// "We prefer Postgres", "We prefer to use Postgres" (not "prefer not to …").
const PREFER_PLAIN = /\bprefer(?:s|red)?\s+(?!not\b|to\s+not\b|that\b|if\b|when\b)(?:to\s+(?:use|adopt|run|keep|stick\s+with|go\s+with|stay\s+on)\s+)?(.+)/i;
// A preference's scope ("idempotency keys on every POST", "Kafka in all new services") is not part
// of the thing preferred.
const PREFER_SCOPE = /\s+(?:on|in|at|across|within|for)\s+(?:every|each|all|any)\b.*$/i;

const STANDARDIZE =
  /\b(?:standardi[sz]e[sd]?\s+on|(?:we\s+)?(?:will\s+)?(?:use|adopt|keep|stick\s+with|stay\s+on)|(?:chose|chosen|choose|picked|selected|settled\s+on|decided\s+on|went\s+with)|default\s+to|go\s+with|continue\s+(?:to\s+use|using)|(?:lives?|belongs?|go|goes|stays?|remains?)\s+(?:in|on|with)?|(?:is|are)\s+(?:kept|stored|managed|hosted|built|run)\s+(?:in|on|with))\s+(.+)/i;

// "All new public endpoints must use OAuth 2.1 with PKCE"
const REQUIREMENT =
  /\b(?:all|every|each|any)?\s*(?:new\s+)?(.+?)\s+(?:(?:must|shall|need\s+to|needs\s+to|have\s+to|has\s+to|are\s+required\s+to|is\s+required\s+to|should\s+always|must\s+always)\s+(go\s+through|ship\s+with|\w+)|(needs?|requires?))\s+(.+)/i;
const DEPRECATE = /\b(?:will\s+|are\s+going\s+to\s+|plan\s+to\s+)?(?:deprecate|sunset|retire|remove|phase\s+out|decommission|drop|kill)\s+(.+)/i;

const FREEZE = /\b(?:change|code|deploy(?:ment)?|release|production|prod|launch|merge|feature|holiday|peak|year[- ]end)\s+freeze\b|\bfreeze\s+(?:on|for)\s+(?:deploy|release|change)/i;
// Other freezes and locks by name ("content lock", "string freeze", "lockdown"): a freeze only with a
// date range; "schema freeze until February 15: no DDL on …" stays a rule that expires.
const LOCK_FREEZE = /\blockdown\b|\b(?:content|asset|art|string|text|scope|design|schema|api|ui|gameplay|locali[sz]ation)\s+(?:freeze|lock)\b/i;
// The kind a freeze or lock names: "content lock", "feature freeze", "string freeze".
const LOCK_NAME = /\b(content|code|feature|asset|art|string|text|scope|design|schema|api|ui|gameplay|locali[sz]ation)\s+(?:freeze|lock(?:down)?)\b/i;
// A freeze on releases: its own words name deploys, releases or production.
const RELEASE_WORDS = /\b(?:deploy\w*|releas\w*|rollouts?|roll-?outs?|launch\w*|ship\w*|prod|production|go-?lives?|cutovers?)\b/i;
const CHANGE_WORDS = new Set('change changes edit edits modification modifications tweak tweaks update updates'.split(' '));
const NO_DEPLOYS = /\b(?:no|zero)\s+(?:production\s+|prod\s+)?(?:deploy|deploys|deployments|releases|changes|launches|rollouts)\b/i;
// "no web app releases from March 8 through March 12": qualified releases in a bounded window.
const NO_RELEASES_QUALIFIED = /\b(?:no|zero|don['’]t|do\s+not|never)\s+(?:[\w-]+\s+){1,3}?(?:deploys|deployments|releases|launches|rollouts)\b/i;
// Recurring windows: "no deploys on Fridays", "…or on the business day before a US bank holiday".
// "Never deploy payments on Fridays". It cannot cross a period, so it is read period by period, each
// up to MAX_CLAUSE characters: on one 200 KB run with no period it is quadratic.
const NO_RELEASE_ON_DAYS = /\b(?:no|never|don['’]t|do\s+not)\b[^.]*\b(?:deploy|release|ship)\w*\b[^.]*\bon\s+(?:(?:sun|mon|tues|wednes|thurs|fri|satur)days?|weekends?)\b/i;
const noReleaseOnDays = (text) =>
  /(?:sun|mon|tues|wednes|thurs|fri|satur)days?|weekends?/i.test(text) && text.split('.').some((p) => NO_RELEASE_ON_DAYS.test(p.slice(0, MAX_CLAUSE)));
const WEEKDAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
const ON_DAYS = /\b(?:on|over)\s+(?:a\s+|the\s+)?((?:(?:sun|mon|tues|wednes|thurs|fri|satur)days?|weekends?)(?:\s*(?:,|or|and|\/)\s*(?:(?:sun|mon|tues|wednes|thurs|fri|satur)days?|weekends?))*)/i;
const BEFORE_HOLIDAY = /\b(?:business\s+|working\s+)?day\s+before\s+(?:a\s+|any\s+|the\s+)?(?:us\s+|u\.s\.\s+|federal\s+|bank\s+|public\s+)*(?:bank\s+)?holidays?\b/i;
// Data residency: "EU cardholder data stays in eu-west-1", "Customer PII must not leave the EU".
const RESIDE =
  /^(.+?)\s+(?:stays?|remains?|lives?|resides?|(?:is|are|must\s+be|will\s+be|should\s+be|gets?)\s+(?:stored|kept|hosted|processed|held)|must\s+(?:stay|remain|live|reside|be\s+kept))\s+(?:only\s+|exclusively\s+|solely\s+)?(?:in|within|inside)\s+(.+)$/i;
const OUTSIDE =
  /^(.+?)\s+(?:is|are|must\s+not\s+be|may\s+not\s+be|is\s+not\s+to\s+be)\s+(?:prohibited\s+from\s+being\s+|not\s+(?:allowed|permitted)\s+to\s+be\s+)?(?:\w+ed|sent|kept)\s+(?:to|in|into)\s+(?:any\s+)?(?:region|location|country|data\s+cent(?:er|re))s?\s+outside(?:\s+of)?\s+(?:the\s+)?(.+)$/i;
// "No copies outside EU regions", "no replicas outside the EU".
const NO_OUTSIDE = /^()(?:no|never\s+any)\s+(?:\w+\s+)?(?:cop(?:y|ies)|replicas?|replication|backups?|snapshots?|exports?|transfers?|data)\s+(?:outside|beyond)(?:\s+of)?\s+(?:the\s+)?(.+)$/i;
const NO_LEAVE =
  /^(.+?)\s+(?:must\s+not|may\s+not|cannot|can['’]t|should\s+not|will\s+not|won['’]t|does\s+not|do\s+not|must\s+never|never)\s+(?:leave|exit|go\s+outside(?:\s+of)?|be\s+(?:transferred|moved|copied|replicated|sent|stored)\s+(?:out\s+of|outside(?:\s+of)?))\s+(?:the\s+)?(.+)$/i;
const REVIEW = /\b(?:revisit|review|reconsider|re-?evaluate|reassess|sunset|expires?)\b/i;

const RELEASE_ACTIVITY = ['deploy', 'release', 'ship', 'launch', 'rollout', 'roll', 'golive', 'cutover'];

/**
 * Build a requirement from "SUBJECT must VERB OBJECT".
 *  - "any PR that changes the schema of a PHI table (patients, visits)" → subject "PHI table",
 *    with the listed tables as alternatives
 *  - "Every read or write of a patient record" → "patient record" (a PHI class name: its members count)
 *  - "must be registered in the Kong gateway with OAuth2 scopes" → must "Kong gateway"
 */
function requirementFrom(subjectRaw, verb, objectRaw) {
  let subj = String(subjectRaw || '');
  const rel = /^(.*?)\s+(?:that|which|who)\s+\w+\s+(.+)$/i.exec(subj);
  if (rel) subj = rel[2];
  // "the schema of a PHI table": what it is about ("schema") must show up with the table.
  const whenAlso = [];
  const of = /^(.*?)\bof\s+(.+)$/i.exec(subj);
  if (of) {
    const about = anchorTokens(cleanPhrase(of[1]));
    whenAlso.push(...about, ...membersFor(about).flat());
    subj = of[2];
  }
  const whenAlts = [];
  subj = subj.replace(/\(([^)]*)\)/g, (_, inner) => {
    for (const x of inner.split(LIST_SPLIT)) {
      const a = anchorTokens(cleanPhrase(x));
      if (a.length) whenAlts.push(a);
    }
    return ' ';
  });
  // "schema migrations on the events and metrics tables": the scope must show up too.
  const sc = /^(.*?\S)\s+(?:on|in|for|to|of)\s+(?:the\s+|our\s+)?(.+)$/i.exec(subj);
  if (sc && !of) {
    const head = anchorTokens(cleanPhrase(sc[1])).filter((t) => !GENERIC.has(t) && !SOFT_QUALIFIERS.has(t));
    const scope = anchorTokens(cleanPhrase(sc[2].replace(/\(([^)]*)\)/g, ' ')));
    if (head.length && scope.length) {
      whenAlso.push(...scope, ...membersFor(scope).flat());
      subj = sc[1];
    } else if (!head.length && scope.length) subj = sc[2];
  }
  const whenAll = anchorTokens(cleanPhrase(subj));
  const hard = whenAll.filter((t) => !SOFT_QUALIFIERS.has(t));
  const when = hard.length ? hard : whenAll;
  // A class subject ("database migrations") is touched by its members ("add a column").
  for (const m of membersFor(when)) whenAlts.push(m);
  let obj = String(objectRaw || '');
  // "be registered in the Kong gateway…" → the thing is after the preposition.
  if (/^be$/i.test(verb) || /^(?:be\s+)?\w+ed\s+(?:in|with|through|via|by|to)\s+/i.test(obj)) {
    const pm = /^(?:be\s+)?\w+ed\s+(?:in|with|through|via|by|to)\s+(.+)$/i.exec(obj);
    if (pm) obj = pm[1];
  }
  // Keep short qualifiers ("OAuth 2.1 with PKCE"); drop long trailing ones ("…with the app version
  // currently in production"), which would make any work item look compliant.
  obj = obj.replace(/\s*(?:,\s*(?:and|but|while|so|or)\s+|;\s*|\.\s+).*$/i, '');
  let mustPhrase = cleanPhrase(obj);
  const qual = /\s+(?:with|in|for|on|at|from|before|after)\s+(.+)$/i.exec(mustPhrase);
  // "a second approver (four-eyes) in the ops console": where it happens is not what is required.
  const head = qual ? mustPhrase.slice(0, qual.index) : '';
  if (qual && (qual[1].split(/\s+/).length > 3 || (!/^\s+with\b/i.test(qual[0]) && anchorTokens(cleanPhrase(head)).length))) mustPhrase = head;
  const must = uniq([...splitList(mustPhrase).flatMap((p) => anchorTokens(p))]);
  if (!when.length || !must.length) return null;
  return {
    when: uniq(when),
    whenAlts,
    whenAlso: uniq(whenAlso),
    must,
    whenLabel: cleanPhrase(subj),
    mustLabel: mustPhrase,
    label: `${cleanPhrase(subj)} → ${mustPhrase}`,
  };
}

/**
 * Derive a guardrail from a decision statement.
 * @param {string} statement  the decision itself
 * @param {object} [opts]
 * @param {string} [opts.refDate] ISO date used to infer years in dates (usually the decision date)
 * @param {object} [opts.explicit] { avoid: string[], prefer: string[], requires: {when, must}, window, taught: string[] }
 */
export function deriveGuard(statement, opts = {}) {
  // depth: a clause read again to find where a leading exception ends (see below).
  const depth = opts.depth || 0;
  // The rules read English: a decision in another language gets no rule from its wording ("No
  // usamos …" is not "no X"). An explicit Guardrail section or a rule from Rovo's reading still applies.
  if (isNotEnglish(statement)) return { ...deriveGuard('', opts), language: 'other' };
  const avoid = [];
  const prefer = [];
  let requires = null;
  let window = null;
  let reviewBy = null;
  let kind = 'note';
  const text = String(statement || '');

  // mode 'sentence': "PHI in SMS, push notifications or email bodies: no visit reasons, …" — the
  // context ("in …") and a colon list apply to the whole phrase. mode 'item': one explicit item.
  // The current clause's limit ("beyond what is required on the waybill"): every thing it rules out
  // is allowed within it.
  let clauseLimit = null;
  const addAvoid = (raw, verb, extraContext = [], unlessRaw = null, unlessKind = 'scope', mode = 'sentence') => {
    if (avoid.length >= MAX_TERMS) return;
    let body = String(raw || '').replace(/\s+[-–—]\s+.*$/, '');
    // A date is never the thing or the place: "no new assets … from 2027-01-15 to 2027-02-05".
    const dated = findDates(body, opts.refDate)[0];
    if (dated) {
      const pre = /\s+(?:from|between|starting|on|by|until|till|through|before|after|during|in|to|as\s+of)\s+(?:the\s+)?$/i.exec(body.slice(0, dated.index));
      body = body.slice(0, pre ? pre.index : dated.index).trim();
    }
    let unlessLabel = unlessRaw ? condLabel(unlessRaw.replace(/\([^)]*\)/g, ' ')) : null;
    let condKind = unlessRaw ? unlessKind : null;
    const cond = CONDITION.exec(body);
    if (cond) {
      body = body.slice(0, cond.index);
      if (!ESCAPE_HATCH.test(cond[1])) {
        unlessLabel = condLabel(cond[1]);
        condKind = condKindOf(cond[1]);
      }
    }
    if (!unlessLabel && clauseLimit) {
      unlessLabel = clauseLimit.label;
      condKind = 'limit';
    }
    let tail = null;
    let tailCtx = [];
    const colon = body.indexOf(':');
    if (colon > 0 && mode === 'sentence') {
      tail = body.slice(colon + 1).replace(/^\s*(?:no|not|never)\s+/i, '');
      body = body.slice(0, colon);
      // "…: no card numbers (PAN), CVV or full card payloads in logs, traces or error reports"
      const tm = /^(.*?\S)\s+(?:in|into|inside|on|to|with)\s+(.+)$/i.exec(tail.trim());
      if (tm && (tm[1].match(/\(/g) || []).length === (tm[1].match(/\)/g) || []).length) {
        tail = tm[1];
        tailCtx = contextAnchors(tm[2]);
      }
    }
    let head = body;
    let ctx = [];
    let ctxLabel = '';
    const cm = scopeSplit(body.trim());
    if (cm && mode === 'sentence') {
      head = cm[1];
      ctx = contextAnchors(cm[2]);
      ctxLabel = cleanPhrase(cm[2]);
    }
    const unless = condKind === 'limit' ? clauseLimit.anchors : unlessLabel ? anchorTokens(unlessLabel) : null;
    const vt = verbToken(verb);
    const v = vt && !ADOPT_VERBS.has(verbStem(IRREGULAR[String(verb).toLowerCase()] || verb)) ? [vt] : [];
    const items = [...splitList(head), ...(tail ? splitList(tail) : [])];
    for (const item of items) {
      const { phrase, context } = mode === 'item' ? splitContext(item) : { phrase: item, context: [] };
      // "no Redis as a queue": the role narrows the thing (Redis as a cache is fine).
      const asRole = /\bas\s+(?:(?:a|an|the|our)\s+)?([\w-]+)/i.exec(rawLabelFor.get(item) || '');
      const roleCtx = asRole ? anchorTokens(asRole[1]) : [];
      const allCtx = [...ctx, ...tailCtx, ...context, ...extraContext, ...roleCtx];
      const term = makeTerm(phrase, v, allCtx, unless && unless.length ? unless : null, unlessLabel);
      if (!term) continue;
      if (context.length) term.label = item;
      else if (ctx.length && ctxLabel) term.label = `${phrase} in ${ctxLabel}`;
      if (v.length) term.verbWords = [baseVerb(verb)];
      if (term.unless) term.unlessKind = condKind || 'scope';
      avoid.push(term);
    }
  };
  // Preferred things must be named in full ("platform flag service", not just "flag").
  const addPrefer = (raw) => {
    if (prefer.length >= MAX_TERMS) return;
    // "Postgres for every datastore and cache in the CDE": the qualifier is not a second preference.
    const body = String(raw || '').replace(PHRASE_STOP, '').replace(PREFER_SCOPE, '');
    for (const item of splitList(body)) {
      // "…stay in Aircall and are deleted after 90 days": a passive verb is not a thing to prefer.
      if (/^(?:is|are|was|were|be|been|being|gets?|got)\s+\w+(?:ed|en)\b/i.test(item)) continue;
      const toks = contentTokens(item).filter((t) => !/^[0-9.]+$/.test(t));
      if (toks.length && (toks.some(realWord) || ONE_LETTER_NAME.test(item))) prefer.push({ label: item, anchors: uniq(toks), verbs: [], context: [] });
    }
  };

  // 1. Freeze windows, one-off ("from March 8 through March 12") or recurring ("on Fridays").
  let recurring = null;
  const qualified = NO_RELEASES_QUALIFIED.test(text) && !FREEZE.test(text) && !NO_DEPLOYS.test(text);
  const lockRange = !FREEZE.test(text) && !NO_DEPLOYS.test(text) && !qualified && LOCK_FREEZE.test(text) && (() => {
    const w = findWindow(text, opts.refDate);
    return !!(w?.from && w?.until);
  })();
  if (FREEZE.test(text) || NO_DEPLOYS.test(text) || qualified || lockRange || noReleaseOnDays(text)) {
    window = findWindow(text, opts.refDate);
    // A qualified ban with only an end date ("no app-store releases until March 31") is a
    // temporary prohibition, not a freeze on all releases.
    if (qualified && window && !window.from) window = null;
    const days = ON_DAYS.exec(text);
    const beforeHoliday = BEFORE_HOLIDAY.test(text);
    if (window) {
      kind = 'freeze';
      avoid.push({ label: 'production releases', anchors: RELEASE_ACTIVITY, verbs: [], context: [], any: true });
      // "no changes to Zendesk triggers, routing or SLA policies from … to …": the freeze covers that
      // scope, so work touching it is frozen whatever its verb, and other releases are not.
      const tg = /\b(?:no|zero)\s+(?:new\s+)?(?:changes?|edits?|updates?|modifications?)\s+(?:to|of|for|on|in)\s+(?!(?:the\s+)?(?:prod|production)\b)(.+?)(?=\s+(?:from|between|during|until|through|starting|after|before|over)\b|[.;:]|$)/i.exec(text);
      const scope = tg ? splitList(tg[1]).map((a) => anchorTokens(a).filter((t) => !GENERIC.has(t))).filter((a) => a.length) : [];
      if (scope.length) window = { ...window, scope, scopeLabel: cleanPhrase(tg[1]) };
      else {
        // Otherwise the freeze's own words set what it covers, unless they name releases: "no new
        // assets or gameplay changes" covers adding things, changing things, and work that names an
        // asset or gameplay; "Feature freeze from … to …" covers adding and changing.
        const nl = /\b(?:no|zero)\s+((?:new|more|further|additional)\s+)?(.+?)(?=\s+(?:from|between|during|until|through|starting|after|before|over|in|on)\s+[^.;:]*\d|[.;:]|$)/i.exec(text);
        const name = LOCK_NAME.exec(text);
        if (nl && !RELEASE_WORDS.test(nl[2])) {
          const acts = new Set(nl[1] ? ['add'] : []);
          const nouns = [];
          for (const it of splitList(nl[2])) {
            if (contentTokens(it).some((t) => CHANGE_WORDS.has(t))) acts.add('change');
            if (/^(?:new|more|additional)\b/i.test(it)) acts.add('add');
            const a = anchorTokens(it).filter((t) => !GENERIC.has(t) && !CHANGE_WORDS.has(t));
            if (a.length) nouns.push(a);
          }
          if (nouns.length || acts.size) window = { ...window, scope: nouns, acts: [...acts], scopeLabel: `${nl[1] || ''}${nl[2]}`.replace(/[“”"]/g, '').trim(), name: name ? name[0].toLowerCase() : null };
        } else if (!nl && name) {
          const a = anchorTokens(name[1]).filter((t) => !GENERIC.has(t));
          window = { ...window, scope: a.length ? [a] : [], acts: ['add', 'change'], name: name[0].toLowerCase() };
        }
      }
    } else if (days || beforeHoliday) {
      kind = 'freeze';
      const names = days ? days[1].toLowerCase().match(/(?:sun|mon|tues|wednes|thurs|fri|satur)day|weekend/g) || [] : [];
      const dayNums = uniq(names.flatMap((n) => (n === 'weekend' ? [0, 6] : [WEEKDAYS[n]])));
      // "no deploys to payout services (ACH push, push-to-card, wires)": only that scope.
      const target = /\b(?:deploy\w*|releas\w*|changes?|ship\w*)\s+(?:to|of|for|on)\s+(?!(?:sun|mon|tues|wednes|thurs|fri|satur)day|weekend|the\s+(?:business|working)\s+day)(.+?)(?=\s+on\s+|\s+or\s+on\b|[.;]|$)/i.exec(text);
      // Scope as phrases: work must name one of them in full ("ACH push", "push-to-card", "wires").
      let scope = [];
      if (target && !/^(?:prod|production)\b/i.test(target[1].trim())) {
        const seen = new Set();
        for (const ph of splitList(target[1])) {
          const a = anchorTokens(ph).filter((t) => !GENERIC.has(t));
          if (a.length && !seen.has(a.join(' '))) {
            seen.add(a.join(' '));
            scope.push(a);
          }
        }
      }
      recurring = { days: dayNums, beforeUsHoliday: beforeHoliday, scope, dayNames: uniq(names) };
      avoid.push({ label: 'production releases', anchors: RELEASE_ACTIVITY, verbs: [], context: [], any: true });
    }
  }
  let residency = null;
  const altSubject = [];

  // 2. Review dates ("revisit in Q2", "review by March 2027").
  const rv = REVIEW.exec(text);
  if (rv && kind !== 'freeze') {
    const after = findDates(text.slice(rv.index), opts.refDate);
    if (after.length) reviewBy = after[0].value;
  }

  // 3. Clause-level rules (review clauses such as "and revisit in Q2" are not part of the rule).
  let standard = false;
  let expires = null;
  const exceptions = [];
  let otherLanguage = 0;
  for (const rawClause of sentences(text)) {
    // A sentence in another language inside an English decision is not read ("No usaremos Redis para
    // nada" is not "no usaremos Redis"); it is counted, so the reading can say so.
    if (isForeignSentence(rawClause)) {
      otherLanguage += 1;
      continue;
    }
    // A clause is read up to MAX_CLAUSE characters: the sentence-shape patterns ("X is A, not B") are
    // quadratic on a pasted 200 KB "sentence", and real decision sentences are a few hundred characters.
    let clause = rawClause
      .slice(0, MAX_CLAUSE)
      .replace(
        /(?:,\s*|\s+and\s+|\s+but\s+|^)(?:we(?:'ll| will)\s+)?(?:revisit|review|reconsider|re-?evaluate|reassess)\s+(?:it\s+|this\s+)?(?:in|by|on|after|at|before|next|every|each|again|quarterly|annually)\b.*$/i,
        ''
      )
      .trim();
    if (!clause) continue;
    // "…in localStorage, except for the user's language preference": the rule before, the
    // exception after, kept apart as if it were its own sentence.
    // "… other than the audit stream", "… apart from Go and Kotlin": the same.
    const mid = EXCEPT_TAIL.exec(clause);
    if (mid && mid.index > 0) {
      const tail = clause.slice(mid.index + mid[0].length);
      const e = EXCEPT_LEAD.exec(tail);
      if (e) {
        exceptions.push(...exceptionItems(tail.slice(e[0].length)));
        clause = clause.slice(0, mid.index).trim();
      }
    }
    // "Except for the session store, no new Redis clusters": the exception first, then the rule. The
    // rule starts after the last comma that still leaves one ("…, no new Redis, Memcached or Hazelcast").
    // Such an exception is short: only the first 8 commas in the first 300 characters are tried.
    const lead = depth < 2 ? EXCEPT_LEAD.exec(clause) : null;
    if (lead) {
      const commas = [...clause.matchAll(/,\s*/g)].filter((m) => m.index <= 300).slice(0, 8).reverse();
      const at = commas.find((m) => deriveGuard(clause.slice(m.index + m[0].length), { refDate: opts.refDate, depth: depth + 1 }).kind !== 'note');
      if (at) {
        exceptions.push(...exceptionItems(clause.slice(lead[0].length, at.index)));
        clause = clause.slice(at.index + at[0].length);
      }
    }
    const exc = EXCEPTION_CLAUSE.exec(clause);
    if (exc) {
      exceptions.push(...exceptionItems(clause.slice(exc[0].length)));
      continue;
    }
    const purpose = PURPOSE.exec(clause);
    if (purpose && purpose.index > 0) clause = clause.slice(0, purpose.index).trim();
    clauseLimit = limitOf(clause);
    if (clauseLimit) clause = clause.slice(0, clauseLimit.index).trim();
    clause = clause.replace(/^(?:going\s+forward|from\s+now\s+on|effective\s+immediately|as\s+of\s+today|moving\s+forward|in\s+future|in\s+the\s+future|decision|decided(?!\s+(?:against|not)\b)|agreed)\s*[,:]?\s*/i, '');
    // A short label before a colon ("Per security review:", "Expand/contract only:") is not the rule.
    const pre = /^([^:]{1,40}):\s+(?=\S)/.exec(clause);
    // A rule before the colon ("Never log cardholder data: no card numbers, CVV …") is kept.
    if (pre && pre[1].trim().split(/\s+/).length <= 6 && !/^(?:avoid|prefer|requires?|applies)\b/i.test(pre[1]) && !/\b(?:never|no|not|don['’]t|avoid|ban|must|only|stop|against|rejected|ruled\s+out)\b/i.test(pre[1]) && !X_IS_BANNED.test(pre[1]) && !X_GOES_AWAY.test(pre[1]) && !STANDARD_DECL.test(pre[1])) clause = clause.slice(pre[0].length);
    // "until April 15, 2027, no new third-party scripts…": the rule expires.
    const until = /\buntil\s+([^,;]+)/i.exec(clause);
    if (until && kind !== 'freeze') {
      const d = findDates(until[1], opts.refDate)[0];
      if (d) {
        expires = d.value;
        clause = clause.replace(until[0], '').replace(/^\s*,\s*/, '').trim();
      }
    }
    if (/\bstandardi[sz]e/i.test(clause)) standard = true;

    // Data residency: the subject stays in named regions or a jurisdiction.
    const rs = OUTSIDE.exec(clause) || RESIDE.exec(clause) || NO_LEAVE.exec(clause) || (residency ? NO_OUTSIDE.exec(clause) : null);
    if (rs) {
      const places = findPlaces(tokenizeWithOffsets(rs[2].replace(/,\s*(?:including|incl\.?|except|but)\b.*$/i, '')));
      if (places.length) {
        // The whole subject ("Data for cards issued under the UK EMI licence"), not just its head.
        const subjectLabel = rs[1].replace(/^.*?:\s*/, '').replace(/^(?:the|all|any|our)\s+/i, '').replace(/[“”"'`]/g, '').trim();
        const subjToks = tokenizeWithOffsets(subjectLabel);
        const subjGeos = findPlaces(subjToks).filter((p) => p.kind === 'geo').map((p) => p.phrase);
        // Subject phrases: each word, the whole name, and members of a class it names ("PII").
        const subjWords = anchorTokens(subjectLabel.replace(/\(([^)]*)\)/g, ' ')).filter((t) => !GENERIC.has(t) && !subjGeos.includes(t));
        const subject = [...subjWords.map((t) => [t]), ...membersFor(subjWords), ...subjWords.flatMap((t) => membersFor([t]))];
        residency = {
          ...(residency || {}),
          allowedRegions: uniq([...(residency?.allowedRegions || []), ...places.filter((p) => p.kind === 'region').map((p) => p.phrase)]),
          allowedGeos: uniq([...(residency?.allowedGeos || []), ...places.filter((p) => p.kind === 'geo').map((p) => p.geo)]),
          regionGeos: uniq([...(residency?.regionGeos || []), ...places.filter((p) => p.kind === 'region').map((p) => p.geo)]),
          // The jurisdiction named in the subject ("EU tenants") must appear; else its other words.
          subjectGeos: uniq([...(residency?.subjectGeos || []), ...subjGeos]),
          subject: [...(residency?.subject || []), ...subject],
          subjectLabel: residency?.subjectLabel || subjectLabel,
          label: residency?.label || cleanPhrase(rs[2].replace(/\(([^)]*)\)/g, '')).replace(/,.*$/, ''),
        };
        continue;
      }
    }

    // "All card authorisations go through Adyen", "Refunds go through Worldpay only": Y is the standard.
    const through = GO_THROUGH.exec(clause);
    // Only when Tenet knows the target's rivals (payment gateways, brokers, …): otherwise every
    // mention of an internal gateway would read as following the decision.
    const throughTarget = through && splitList(String(through[2] || through[4]).replace(PHRASE_STOP, ''));
    if (through && !/\b(?:not|never|no)\b/i.test(through[1] || through[3]) && throughTarget.some((x) => alternativesFor(contentTokens(x)).length)) {
      const before = prefer.length;
      addPrefer(through[2] || through[4]);
      for (const t of prefer.slice(before)) t.rivalsOnly = true;
      standard = true;
      continue;
    }
    // "Any change to shared components goes through the design system crit before it is published":
    // a gate before something, as "must go through" is.
    const gate = /^(?:(?:all|every|each|any)\s+)?(.+?)\s+(?:go|goes|must\s+go|ha(?:ve|s)\s+to\s+go)\s+through\s+(.+?)\s+before\s+\S.*$/i.exec(clause);
    // Only a gate on changes ("any change to X", "schema PRs"), not on an entity's life ("every new
    // merchant goes through KYB review before going live" is not about tickets that name merchants).
    if (gate && !requires && !/\b(?:not|never|no)\b/i.test(gate[1]) && /\b(?:changes?|updates?|edits?|modifications?|releases?|deploy\w*|PRs?|pull\s+requests?|migrations?|merges?)\b/i.test(gate[1])) {
      const r = requirementFrom(gate[1], 'go through', gate[2]);
      if (r) {
        requires = r;
        continue;
      }
    }
    // "Payout rails are ACH, RTP, SEPA and push-to-card only": a closed list of known options.
    const ol = ONLY_LIST.exec(clause);
    const olItems = ol ? splitList(ol[2]) : [];
    if (ol && olItems.length > 1 && olItems.some((x) => alternativesFor(contentTokens(x)).length) && !/\b(?:not|never|no)\b/i.test(ol[1])) {
      const before = prefer.length;
      addPrefer(ol[2]);
      for (const t of prefer.slice(before)) t.rivalsOnly = true;
      standard = true;
      continue;
    }

    // "We decided against Snowflake and went with BigQuery": Snowflake ruled out, BigQuery preferred.
    const against = kind !== 'freeze' ? DECIDED_AGAINST.exec(clause) : null;
    const rejected = kind !== 'freeze' && !against ? X_REJECTED.exec(clause) : null;
    if (against || rejected) {
      let rest = against ? against[2] : rejected[1];
      const instead = PICKED_INSTEAD.exec(rest);
      if (instead) {
        addPrefer(instead[1]);
        rest = rest.slice(0, instead.index);
      }
      // The act turned down: "the proposal to store passport scans …", "against using X".
      const act = against?.[1] === 'to' ? /^(\w+)\s+(.+)$/.exec(rest) : /^(\w+ing)\s+(.+)$/i.exec(rest);
      if (act) addAvoid(act[2], act[1]);
      else addAvoid(rest);
      continue;
    }
    // "X is only sent over Y": Y is the standard for X; other channels conflict when X is named.
    const via = ONLY_VIA.exec(clause);
    if (via) {
      addPrefer(via[3]);
      standard = true;
      altSubject.push(...splitList(via[1]).map(anchorTokens).filter((a) => a.length));
      continue;
    }

    // "Usability testing for onboarding is moderated (Zoom + Lookback), not unmoderated": A, not B,
    // for that subject (work that names the subject and B conflicts).
    const isNot = kind !== 'freeze' && /^(.+?)\s+(?:is|are)\s+(?:always\s+)?(.+?),?\s+(?:and\s+|but\s+)?not\s+(?!only\b|just\b|yet\b|allowed\b|permitted\b|required\b|needed\b|optional\b|a\b|an\b|the\b)(.+?)[.!]?$/i.exec(clause);
    // The subject's scope ("for onboarding") is what work must name; else the subject itself.
    const isNotScope = isNot && /^.+?\s+(?:for|in|on|within|across)\s+(.+)$/i.exec(isNot[1]);
    const isNotCtx = isNot ? contextAnchors(isNotScope ? isNotScope[1] : isNot[1]) : [];
    if (isNot && !/\b(?:not|never|no|this|that|it)\b/i.test(isNot[1]) && isNotCtx.length) {
      addPrefer(isNot[2]);
      addAvoid(isNot[3], null, isNotCtx);
      continue;
    }
    let matched = false;
    for (const p of PREFER_PATTERNS) {
      const m = p.re.exec(clause);
      if (m && p.sep && /^to$/i.test(m[p.sep]) && DESTINATION_TO.test(m[p.prefer])) continue;
      // A side that cuts a parenthesis in half ("…their keys, HSM credentials and tokens)") is a misreading.
      const unbalanced = (x) => (String(x || '').match(/\(/g) || []).length !== (String(x || '').match(/\)/g) || []).length;
      if (m && (unbalanced(m[p.prefer]) || unbalanced(m[p.avoid]))) continue;
      if (m) {
        addPrefer(m[p.prefer]);
        addAvoid(m[p.avoid]);
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const pl = PREFER_PLAIN.exec(clause);
    if (pl) {
      addPrefer(pl[1]);
      continue;
    }

    const decl = STANDARD_DECL.exec(clause);
    if (decl) {
      addPrefer(decl[1].split(',')[0]);
      standard = true;
      continue;
    }

    if (kind !== 'freeze') {
      const justFor = X_JUST_FOR.exec(clause);
      if (justFor && !/\b(?:not|never|no)\b/i.test(justFor[1] || justFor[3])) {
        addAvoid((justFor[1] || justFor[3]).split(',')[0], null, [], justFor[2] || justFor[4], 'scope');
        continue;
      }
      const onlyWith = X_ONLY_WITH.exec(clause);
      if (onlyWith) {
        addAvoid(onlyWith[1].split(',')[0], null, [], onlyWith[2], 'process');
        continue;
      }
      const only = X_ONLY_FOR.exec(clause) || ONLY_X_FOR.exec(clause);
      if (only) {
        // Allowed only in a scope: using it outside that scope is a conflict.
        addAvoid(only[1].split(',')[0], null, [], only[2], 'scope');
        continue;
      }
      const ow = ONLY_WHEN.exec(clause);
      if (ow) {
        // Allowed only once something is done (a BAA, a review): a check until it is.
        addAvoid(ow[2], ow[1], [], ow[3], 'process');
        continue;
      }
      const lv = NEVER_LEAVES.exec(clause);
      if (lv) {
        addAvoid(lv[1], null, [], lv[2], 'scope');
        continue;
      }
      const en = NEVER_ENTERS.exec(clause);
      if (en) {
        addAvoid(en[1]);
        continue;
      }
      const nc = NO_CIRCUMSTANCES.exec(clause);
      if (nc) {
        const pc = placeAndCondition(nc[3]);
        addAvoid(nc[1], baseVerb(nc[2]), pc.ctx, pc.cond, pc.kind);
        continue;
      }
      const pas = PASSIVE.exec(clause);
      if (pas && /(?:ed|en|wn|t)$/i.test(pas[2]) && !/^(?:we|i|you|they|it|he|she|teams?)$/i.test(pas[1].trim())) {
        const pc = placeAndCondition(pas[3]);
        addAvoid(pas[1], baseVerb(pas[2]), pc.ctx, pc.cond, pc.kind);
        continue;
      }
      // "The full key … is never stored, logged, or emailed": any of those acts.
      const nev = NEVER_PASSIVE.exec(clause);
      if (nev) {
        const verbs = nev[2].split(/\s*(?:,|\bor\b|\band\b)\s*/).filter(Boolean);
        const before = avoid.length;
        addAvoid(nev[1].replace(/\s+(?:is|are)\b.*$/i, ''), verbs[0], []);
        const keys = uniq(verbs.map((v) => verbToken(v)).filter((v) => v && !ADOPT_VERBS.has(verbStem(IRREGULAR[v.toLowerCase()] || v))));
        for (const t of avoid.slice(before)) if (keys.length) t.verbs = keys;
        continue;
      }
      const wre = WE_RE_NOT.exec(clause);
      if (wre) {
        addAvoid(wre[2], wre[1]);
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
      const away = X_GOES_AWAY.exec(clause);
      if (away) {
        addAvoid(away[1].split(',')[0]);
        continue;
      }
      const banned = X_IS_BANNED.exec(clause);
      if (banned) {
        // "Calypso, the legacy scheduler, is frozen: bug fixes and security patches only"
        const scope = /:\s*(.+?)\s+only\b/i.exec(banned[2] || '');
        // "Secrets (passwords, API keys, …) are not permitted in source code repositories, …"
        // ("… is deprecated in favour of OpenTelemetry" names the replacement, not a place.)
        const where = /^\s*(?:in\s+favou?r\s+of|in\s+place\s+of|for\s+now|for\s+the\s+time\s+being)\b/i.test(banned[2] || '') ? null : /^\s*(?:in|into|inside|within|on|for)\s+(.+)$/i.exec(banned[2] || '');
        const subject = /\(/.test(banned[1]) ? banned[1] : banned[1].split(',')[0];
        // "… is prohibited from being replicated to …": that act, in that place.
        const being = /^\s*from\s+being\s+(\w+)\s*(?:(?:to|in|into|on|with)\s+(.+))?$/i.exec(banned[2] || '');
        if (being) {
          addAvoid(subject, being[1], being[2] ? contextAnchors(being[2]) : []);
          continue;
        }
        addAvoid(subject, null, where && !scope ? contextAnchors(where[1]) : [], scope ? scope[1] : null, 'scope');
        continue;
      }
      const done = DONE_WITH.exec(clause);
      if (done) {
        addAvoid(done[1]);
        continue;
      }
      const ad = AVOID_DOING.exec(clause);
      if (ad && !/^(?:using|adding|introducing)$/i.test(ad[1])) {
        addAvoid(ad[2], ad[1]);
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
        // Slogans ("No BAA, no integration") are emphasis, not a list of banned things.
        const bare = anchorTokens(cleanPhrase(no[1].replace(PHRASE_STOP, ''))).every((t) => ROLE_NOUNS.has(t) || GENERIC.has(t));
        if (!/,\s*no\s+/i.test(no[1]) && !(bare && avoid.length)) addAvoid(no[1]);
        continue;
      }
    }

    const req = REQUIREMENT.exec(clause);
    if (req && !requires) {
      const r = requirementFrom(req[1], req[2] || req[3] || '', req[4]);
      if (r) {
        requires = r;
        continue;
      }
    }

    const std = STANDARDIZE.exec(clause);
    // "it doesn't go in Redis" is not a preference for Redis.
    if (std && !/\b(?:doesn['’]t|does\s+not|don['’]t|do\s+not|never|not|isn['’]t|aren['’]t)\s+$/i.test(clause.slice(0, std.index + 1).replace(/\S+$/, ''))) addPrefer(std[1]);
  }

  clauseLimit = null;
  // 4. Explicit structure always wins over (and adds to) the heuristics. With `replace`, the
  //    explicit avoid/prefer lists replace the derived ones (used when someone corrects a wrong
  //    guess). Requirements, freeze windows and conditions ("only with platform review") are kept,
  //    as are derived terms whose label is still in the explicit list.
  avoid.splice(MAX_PARSED_TERMS);
  prefer.splice(MAX_PARSED_TERMS);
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
  // Explicit items (from an ADR's Guardrail section, a person, or an agent recording the decision)
  // supply the vocabulary; the parsed sentence supplies the structure. An item with no context of
  // its own inherits the context and verb of the parsed rule it expands ("patient name" under
  // "PHI must never be sent to logs or analytics" only counts in logs or analytics).
  const parsedCtx = uniq(avoid.filter((t) => !t.any).flatMap((t) => t.context || []));
  const parsedVerbs = uniq(avoid.filter((t) => !t.any).flatMap((t) => t.verbs || []));
  const parsedUnless = avoid.find((t) => t.unless);
  // Words a team taught ("This should conflict") came from a ticket that conflicts in its own words:
  // they keep the decision's place but not its verb ("store" taught "ID photos"; "upload ID photos").
  const taught = new Set((ex.taught || []).map(norm));
  for (const a of ex.avoid || []) {
    if (haveAvoid.has(norm(a))) continue;
    const before = avoid.length;
    addAvoid(a, null, [], null, 'scope', 'item');
    for (const t of avoid.slice(before)) {
      // Marked here, from the word as taught: its label may be cleaned ("the X!!!" → "X").
      if (taught.has(norm(a))) t.taught = true;
      if (!t.context.length && parsedCtx.length) t.context = parsedCtx;
      if (!t.verbs.length && parsedVerbs.length && !taught.has(norm(a))) {
        t.verbs = parsedVerbs;
        t.verbWords = avoid.find((x) => x.verbWords)?.verbWords;
      }
      if (!t.unless && parsedUnless) {
        t.unless = parsedUnless.unless;
        t.unlessLabel = parsedUnless.unlessLabel;
        t.unlessKind = parsedUnless.unlessKind;
      }
    }
  }
  // Taught words are marked, so a taught word never flags work that also follows the decision
  // (see match.js).
  if (taught.size) for (const t of avoid) if (taught.has(norm(t.label))) t.taught = true;
  for (const p of ex.prefer || []) if (!havePrefer.has(norm(p))) addPrefer(p);
  if (ex.requires && ex.requires.when && ex.requires.must) {
    // "settlement, ledger, payments" means any of them; `also` ("production") must show up too.
    const whenItems = splitList(ex.requires.when).map(anchorTokens).filter((a) => a.length);
    requires = {
      when: whenItems.length > 1 ? whenItems[0] : uniq(whenItems.flat()),
      whenAlts: whenItems.length > 1 ? whenItems.slice(1) : [],
      whenAlso: ex.requires.also ? uniq(splitList(ex.requires.also).flatMap(anchorTokens)) : [],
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

  // "Use Stripe for all card payments; do not integrate other gateways": a standard, so another
  // member of the family (Adyen) is a conflict, not just a different preference.
  if (prefer.length && (/\b(?:no|not|never|don['’]t|do\s+not|won['’]t)\b[^.;]*\b(?:other|another|alternative|different)\s+\w+/i.test(text) || /\buse\s+.+?\s+for\s+(?:all|every|any)\b/i.test(text))) standard = true;

  if (kind !== 'freeze') {
    if (avoid.length) kind = 'prohibition';
    else if (residency) kind = 'residency';
    else if (requires) kind = 'requirement';
    else if (prefer.length) kind = 'standard';
  }

  // Class members the decision itself prefers are never ruled out by its abstract bans.
  const preferredKeys = prefer.map((t) => t.anchors.join(' '));
  for (const t of avoid) if (t.alts?.length && preferredKeys.length) t.preferred = preferredKeys;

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
      // "SEPA" is not a rival when "SEPA Credit Transfer" is on the list.
      if (prefer.some((p) => alt.anchors.every((x) => p.anchors.includes(x)))) continue;
      alternatives.push({ ...alt, preferred: t.label });
    }
  }

  return {
    kind,
    standard,
    expires,
    avoid: dedupe(avoid),
    prefer: dedupe(prefer),
    alternatives,
    requires,
    window,
    recurring,
    residency,
    altSubject: altSubject.length ? altSubject : undefined,
    otherLanguage: otherLanguage || undefined,
    // The same exception said twice is one.
    exceptions: exceptions.length ? uniqBy(exceptions, (e) => e.label.toLowerCase()).slice(0, MAX_EXCEPTIONS) : undefined,
    reviewBy,
    // Words, not a pasted 200 KB run of letters.
    topics: uniq(contentTokens(text).filter((t) => t.length <= 40)).slice(0, 24),
  };
}

// One-line human summary of a guardrail, used in UI and agent responses.
/**
 * Why a word taught to a decision ("This should conflict") could never match, or null when it can:
 * "🔥🔥", "(((", "the of and" have no word Tenet matches on.
 */
export function aliasProblem(phrase) {
  const p = String(phrase || '').trim();
  if (deriveGuard('', { explicit: { avoid: [p], taught: [p] } }).avoid.length) return null;
  return `Tenet cannot match “${p}”: an alias needs a specific word from the work item, such as “thumb drive” or “ID photos”.`;
}

/**
 * Why an item of a guardrail someone sets ("Avoid: …", "Prefer: …", in Tenet or through an agent)
 * could never match, or null when it can: "+)+)+)" has no word in it.
 */
export function guardrailProblem(phrase, side = 'avoid') {
  const p = String(phrase || '').trim();
  const g = deriveGuard('', { explicit: side === 'prefer' ? { prefer: [p] } : { avoid: [p] } });
  if ((side === 'prefer' ? g.prefer : g.avoid).length) return null;
  return `Tenet cannot match “${p}”: each ${side === 'prefer' ? 'preferred' : 'ruled-out'} item needs a specific word, such as a product, a kind of data or a place (“Redis”, “card numbers”, “shared drives”).`;
}

// How a condition reads: allowed only for a scope, only when in a state, only with a step.
export const CONDITION_WORD = { scope: 'for', state: 'when', process: 'with', limit: 'within' };

export function describeGuard(g) {
  if (!g) return '';
  const parts = [];
  if (g.kind === 'freeze' && g.window) {
    const covers = g.window.scopeLabel ? `on ${g.window.scopeLabel}` : g.window.acts ? 'on adding or changing things' : '';
    parts.push(`${g.window.name ? `${g.window.name[0].toUpperCase()}${g.window.name.slice(1)}` : 'Freeze'} ${g.window.from || '…'} → ${g.window.until || '…'}${covers ? ` (${covers})` : ''}${g.window.reversed ? ' (the dates were written end first: check them)' : ''}`);
  }
  if (g.kind === 'freeze' && g.recurring) {
    const when = [g.recurring.dayNames?.length ? `on ${g.recurring.dayNames.map((n) => `${n[0].toUpperCase()}${n.slice(1)}s`).join(' or ')}` : null, g.recurring.beforeUsHoliday ? 'the business day before a US bank holiday' : null].filter(Boolean);
    parts.push(`No releases ${when.join(' or ')}${g.recurring.scope?.length ? ` (${g.recurring.scope.map((a) => a.join(' ')).join(', ')})` : ''}`);
  }
  if (g.residency) parts.push(`Stays in: ${g.residency.label}${g.residency.subjectLabel ? ` (${g.residency.subjectLabel})` : ''}`);
  if (g.avoid?.length && g.kind !== 'freeze') {
    parts.push(
      `Avoid: ${g.avoid
        .map((t) => (t.unless ? `${t.label} (only ${CONDITION_WORD[t.unlessKind] || 'with'} ${t.unlessLabel || t.unless.join(' ')})` : t.label))
        .join(', ')}`
    );
  }
  if (g.prefer?.length) parts.push(`Prefer: ${g.prefer.map((t) => t.label).join(', ')}`);
  if (g.requires) parts.push(`Requires: ${g.requires.label}`);
  // An exception is shown with the rule it narrows; on its own it is not a rule.
  if (parts.length && g.exceptions?.length) parts.push(`Exception: ${g.exceptions.map((e) => e.label).join('; ')}`);
  return parts.join(' · ');
}
