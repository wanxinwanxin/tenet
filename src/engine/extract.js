// Turns a decision written in plain English into a machine-checkable "guardrail".
//
//   "We will not add new Redis clusters; use Postgres advisory locks or an in-process cache."
//     → { kind: 'prohibition', avoid: [Redis clusters], prefer: [Postgres advisory locks, in-process cache] }
//
// The rules are deliberately simple and explainable. Anything they miss can be filled in
// explicitly (ADR "Guardrail" section, the register UI, or an AI agent calling
// tenet-update-guardrail), so the AI does the understanding once and Tenet enforces it.

import { contentTokens, sentences, uniq, verbKey, verbStem } from './text.js';
import { findWindow, findDates } from './dates.js';
import { alternativesFor } from './families.js';
import { classFor, membersFor, expandWithin } from './classes.js';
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

// Qualifiers that do not narrow a requirement's subject much ("database migrations" ≈ "migrations").
const SOFT_QUALIFIERS = new Set('database db new all any service app application code team schema'.split(' '));

// Adjectives that do not identify the thing itself ("raw card numbers" ≈ "card numbers"), and
// vendor prefixes ("AWS Lambda" ≈ "Lambda") when something more specific is left.
const MODIFIERS = new Set('raw plain full entire whole complete actual real aws amazon google gcp azure microsoft apache'.split(' '));

// Context that only states the decision's scope ("in new frontend code", "for all services"):
// tickets rarely repeat it, so it is not required for a match.
const BROAD_CONTEXT = new Set('code codebase frontend backend service app application project product system repo repository web stack platform team production prod new existing'.split(' '));

// Leading words dropped from an object phrase.
const LEADING = /^(?:a|an|the|any|more|additional|further|extra|our|another|other|separate|its|their|your|from|in|into|on|with|via|through|using|even|not\s+even|no|not)\s+/i;

// List items that are not things ("…, or otherwise", "port what's left to Datadog").
const STOP_OBJECTS = new Set('it them this that these those straight directly anything everything nothing otherwise etc others anywhere all any one ones'.split(' '));
const VERB_START = /^(?:port|use|move|migrate|keep|add|make|go|put|send|run|switch|replace|page|apply|applies|ask|tell|see|get|let)\b/i;
// "without superseding this ADR" is not a condition: the decision simply applies.
const ESCAPE_HATCH = /\b(?:supersed\w*|amend\w*|chang\w*|replac\w*)\s+(?:this|the)\s+(?:adr|decision|rule|policy)\b/i;

// Words that end an object phrase.
const PHRASE_STOP =
  /\s+(?:for|because|since|unless|until|till|so|to|as|when|where|which|that|without|instead|rather|except|at|by|from|after|before|while|if|outside|inside|between|only|during|whose|goes|go)\b.*$/i;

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
    if (!c || c.split(/\s+/).length > 8 || STOP_OBJECTS.has(c.toLowerCase()) || VERB_START.test(c)) continue;
    rawLabelFor.set(c, String(p).trim());
    out.push(c);
  }
  return uniq(out);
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
  // A bare generic word ("renames", "work") is not a rule unless a verb or context narrows it.
  if (anchors.every((a) => GENERIC.has(a)) && !verbs.length && !context.length) return null;
  // A term's own words are not its context ("screens in Flutter … Android screens").
  const ctx = uniq(context).filter((c) => !anchors.includes(c));
  const t = { label: phrase, anchors, verbs: uniq(verbs), context: ctx.length && ctx.every((c) => BROAD_CONTEXT.has(c)) ? [] : ctx };
  // "another APM", "other gateways": a different one than the team's choice.
  if (/^(?:an|any)?\s*other\b|^another\b|^different\b|^alternative\b/i.test(String(rawLabelFor.get(phrase) || ''))) t.other = true;
  // Abstract classes match their concrete members: "PHI" ↔ "date of birth", "MRN", …
  const alts = membersFor(anchors);
  if (alts.length) {
    t.alts = alts;
    t.className = classFor(anchors).name;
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
  }
  return uniq(out.filter((t) => !GENERIC.has(t)));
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
// "The full key is displayed once and is never stored, logged, or emailed."
const NEVER_PASSIVE = /^(.+?)\s+(?:is|are)\s+never\s+((?:\w+(?:ed|en)|sent|kept|written|put|shared)(?:\s*(?:,\s*(?:or\s+|and\s+)?|\s+or\s+|\s+and\s+)(?:\w+(?:ed|en)|sent|kept|written|put|shared))*)\b/i;
// "We're not running Kafka", "We are not adopting GraphQL", "We're done with Lodash".
const WE_RE_NOT = /\b(?:we['’]re|we\s+are)\s+(?:not|no\s+longer)\s+(\w+ing)\s+(.+)/i;
const DONE_WITH = /\b(?:we['’]re|we\s+are|i['’]m)\s+(?:done|finished|through)\s+with\s+(.+)/i;
const AVOID_X = /\b(?:avoid|ban|prohibit|forbid|disallow|reject)(?:s|ed)?\s+(?:using\s+|adding\s+|introducing\s+)?(.+)/i;
const X_IS_BANNED =
  /^(.+?)\s+(?:is|are)\s+(?:now\s+)?(?:deprecated|banned|forbidden|not\s+allowed|prohibited|off[- ]limits|not\s+permitted|disallowed|end[- ]of[- ]life|eol|frozen|in\s+maintenance\s+mode|being\s+(?:retired|removed|replaced|decommissioned|sunset))\b(.*)$/i;
const X_GOES_AWAY =
  /^(.+?)\s+(?:goes\s+away|is\s+going\s+away|will\s+be\s+(?:removed|retired|decommissioned|switched\s+off|turned\s+off|sunset)|gets?\s+(?:switched|turned)\s+off)\b/i;
// "Datadog is the observability standard", "Twilio Video is our video platform going forward"
const STANDARD_DECL = /^(.+?)\s+(?:is|are)\s+(?:the|our)\s+(?:[\w-]+\s+){0,3}?(?:standard|platform|default|choice|provider|stack)\b/i;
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
const NO_DEPLOYS = /\b(?:no|zero)\s+(?:production\s+|prod\s+)?(?:deploy|deploys|deployments|releases|changes|launches|rollouts)\b/i;
// "no web app releases from March 8 through March 12": qualified releases in a bounded window.
const NO_RELEASES_QUALIFIED = /\b(?:no|zero|don['’]t|do\s+not|never)\s+(?:[\w-]+\s+){1,3}?(?:deploys|deployments|releases|launches|rollouts)\b/i;
// Recurring windows: "no deploys on Fridays", "…or on the business day before a US bank holiday".
const WEEKDAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
const ON_DAYS = /\b(?:on|over)\s+(?:a\s+|the\s+)?((?:(?:sun|mon|tues|wednes|thurs|fri|satur)days?|weekends?)(?:\s*(?:,|or|and|\/)\s*(?:(?:sun|mon|tues|wednes|thurs|fri|satur)days?|weekends?))*)/i;
const BEFORE_HOLIDAY = /\b(?:business\s+|working\s+)?day\s+before\s+(?:a\s+|any\s+|the\s+)?(?:us\s+|u\.s\.\s+|federal\s+|bank\s+|public\s+)*(?:bank\s+)?holidays?\b/i;
// Data residency: "EU cardholder data stays in eu-west-1", "Customer PII must not leave the EU".
const RESIDE =
  /^(.+?)\s+(?:stays?|remains?|lives?|resides?|(?:is|are|must\s+be|will\s+be|should\s+be|gets?)\s+(?:stored|kept|hosted|processed|held)|must\s+(?:stay|remain|live|reside|be\s+kept))\s+(?:only\s+|exclusively\s+|solely\s+)?(?:in|within|inside)\s+(.+)$/i;
const OUTSIDE =
  /^(.+?)\s+(?:is|are|must\s+not\s+be|may\s+not\s+be|is\s+not\s+to\s+be)\s+(?:prohibited\s+from\s+being\s+|not\s+(?:allowed|permitted)\s+to\s+be\s+)?(?:\w+ed|sent|kept)\s+(?:to|in|into)\s+(?:any\s+)?(?:region|location|country|data\s+cent(?:er|re))s?\s+outside(?:\s+of)?\s+(?:the\s+)?(.+)$/i;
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
  let mustPhrase = cleanPhrase(obj);
  const qual = /\s+(?:with|in|for|on|from|before|after)\s+(.+)$/i.exec(mustPhrase);
  if (qual && qual[1].split(/\s+/).length > 3) mustPhrase = mustPhrase.slice(0, qual.index);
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

  // mode 'sentence': "PHI in SMS, push notifications or email bodies: no visit reasons, …" — the
  // context ("in …") and a colon list apply to the whole phrase. mode 'item': one explicit item.
  const addAvoid = (raw, verb, extraContext = [], unlessRaw = null, unlessKind = 'scope', mode = 'sentence') => {
    let body = String(raw || '');
    let unlessLabel = unlessRaw ? cleanPhrase(unlessRaw.replace(/\([^)]*\)/g, ' ')) : null;
    let condKind = unlessRaw ? unlessKind : null;
    const cond = CONDITION.exec(body);
    if (cond) {
      body = body.slice(0, cond.index);
      if (!ESCAPE_HATCH.test(cond[1])) {
        unlessLabel = cleanPhrase(cond[1]);
        condKind = 'process';
      }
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
    const cm = /^(.*?\S)\s+(?:in|into|inside|on|to|with)\s+(.+)$/i.exec(body.trim());
    if (cm && mode === 'sentence' && !/\(/.test(cm[1])) {
      head = cm[1];
      ctx = contextAnchors(cm[2]);
      ctxLabel = cleanPhrase(cm[2]);
    }
    const unless = unlessLabel ? anchorTokens(unlessLabel) : null;
    const vt = verbToken(verb);
    const v = vt && !ADOPT_VERBS.has(verbStem(IRREGULAR[String(verb).toLowerCase()] || verb)) ? [vt] : [];
    const items = [...splitList(head), ...(tail ? splitList(tail) : [])];
    for (const item of items) {
      const { phrase, context } = mode === 'item' ? splitContext(item) : { phrase: item, context: [] };
      // "no Redis as a queue": the role narrows the thing (Redis as a cache is fine).
      const asRole = /\bas\s+(?:a|an|the|our)?\s*([\w-]+)/i.exec(rawLabelFor.get(item) || '');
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
    // "Postgres for every datastore and cache in the CDE": the qualifier is not a second preference.
    const body = String(raw || '').replace(PHRASE_STOP, '').replace(PREFER_SCOPE, '');
    for (const item of splitList(body)) {
      const toks = contentTokens(item).filter((t) => !/^[0-9.]+$/.test(t));
      if (toks.length) prefer.push({ label: item, anchors: uniq(toks), verbs: [], context: [] });
    }
  };

  // 1. Freeze windows, one-off ("from March 8 through March 12") or recurring ("on Fridays").
  let recurring = null;
  const qualified = NO_RELEASES_QUALIFIED.test(text) && !FREEZE.test(text) && !NO_DEPLOYS.test(text);
  if (FREEZE.test(text) || NO_DEPLOYS.test(text) || qualified || /\b(?:no|never|don['’]t|do\s+not)\b[^.]*\b(?:deploy|release|ship)\w*\b[^.]*\bon\s+(?:(?:sun|mon|tues|wednes|thurs|fri|satur)days?|weekends?)\b/i.test(text)) {
    window = findWindow(text, opts.refDate);
    // A qualified ban with only an end date ("no app-store releases until March 31") is a
    // temporary prohibition, not a freeze on all releases.
    if (qualified && window && !window.from) window = null;
    const days = ON_DAYS.exec(text);
    const beforeHoliday = BEFORE_HOLIDAY.test(text);
    if (window) {
      kind = 'freeze';
      avoid.push({ label: 'production releases', anchors: RELEASE_ACTIVITY, verbs: [], context: [], any: true });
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
  for (const rawClause of sentences(text)) {
    let clause = rawClause
      .replace(
        /(?:,\s*|\s+and\s+|\s+but\s+|^)(?:we(?:'ll| will)\s+)?(?:revisit|review|reconsider|re-?evaluate|reassess)\s+(?:it\s+|this\s+)?(?:in|by|on|after|at|before|next|every|each|again|quarterly|annually)\b.*$/i,
        ''
      )
      .trim();
    if (!clause) continue;
    clause = clause.replace(/^(?:going\s+forward|from\s+now\s+on|effective\s+immediately|as\s+of\s+today|moving\s+forward|in\s+future|in\s+the\s+future|decision|decided|agreed)\s*[,:]?\s*/i, '');
    // A short label before a colon ("Per security review:", "Expand/contract only:") is not the rule.
    const pre = /^([^:]{1,40}):\s+(?=\S)/.exec(clause);
    // A rule before the colon ("Never log cardholder data: no card numbers, CVV …") is kept.
    if (pre && pre[1].trim().split(/\s+/).length <= 6 && !/^(?:avoid|prefer|requires?|applies)\b/i.test(pre[1]) && !/\b(?:never|no|not|don['’]t|avoid|ban|must|only|stop)\b/i.test(pre[1])) clause = clause.slice(pre[0].length);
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
    const rs = OUTSIDE.exec(clause) || RESIDE.exec(clause) || NO_LEAVE.exec(clause);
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

    // "X is only sent over Y": Y is the standard for X; other channels conflict when X is named.
    const via = ONLY_VIA.exec(clause);
    if (via) {
      addPrefer(via[3]);
      standard = true;
      altSubject.push(...splitList(via[1]).map(anchorTokens).filter((a) => a.length));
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
      const pas = PASSIVE.exec(clause);
      if (pas && /(?:ed|en|wn|t)$/i.test(pas[2]) && !/^(?:we|i|you|they|it|he|she|teams?)$/i.test(pas[1].trim())) {
        const where = /^\s*(?:to|into|in|on|from|with|via|inside|within)\s+(.+)$/i.exec(pas[3]);
        addAvoid(pas[1], baseVerb(pas[2]), where ? contextAnchors(where[1]) : []);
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
        if (!/,\s*no\s+/i.test(no[1])) addAvoid(no[1]);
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
  // Explicit items (from an ADR's Guardrail section, a person, or an agent recording the decision)
  // supply the vocabulary; the parsed sentence supplies the structure. An item with no context of
  // its own inherits the context and verb of the parsed rule it expands ("patient name" under
  // "PHI must never be sent to logs or analytics" only counts in logs or analytics).
  const parsedCtx = uniq(avoid.filter((t) => !t.any).flatMap((t) => t.context || []));
  const parsedVerbs = uniq(avoid.filter((t) => !t.any).flatMap((t) => t.verbs || []));
  const parsedUnless = avoid.find((t) => t.unless);
  for (const a of ex.avoid || []) {
    if (haveAvoid.has(norm(a))) continue;
    const before = avoid.length;
    addAvoid(a, null, [], null, 'scope', 'item');
    for (const t of avoid.slice(before)) {
      if (!t.context.length && parsedCtx.length) t.context = parsedCtx;
      if (!t.verbs.length && parsedVerbs.length) {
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
  if (g.kind === 'freeze' && g.recurring) {
    const when = [g.recurring.dayNames?.length ? `on ${g.recurring.dayNames.map((n) => `${n[0].toUpperCase()}${n.slice(1)}s`).join(' or ')}` : null, g.recurring.beforeUsHoliday ? 'the business day before a US bank holiday' : null].filter(Boolean);
    parts.push(`No releases ${when.join(' or ')}${g.recurring.scope?.length ? ` (${g.recurring.scope.map((a) => a.join(' ')).join(', ')})` : ''}`);
  }
  if (g.residency) parts.push(`Stays in: ${g.residency.label}${g.residency.subjectLabel ? ` (${g.residency.subjectLabel})` : ''}`);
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
