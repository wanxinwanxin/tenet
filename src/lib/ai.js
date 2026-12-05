// AI reading (design, OFF): a second, model-based check that runs only where the deterministic
// engine is silent. It is not wired to any LLM in this version of Tenet, and nothing in the app
// imports this file: it lives here so that eval/ai-reading.mjs (the offline measurement, results in
// eval/README.md) and test/ai.test.js run exactly the selection, prompt and validation the app would
// run. Whether to turn it on is the app owner's decision, because Forge LLM calls are billed.
//
//   1. The engine runs first. Only a work item it gives no conflict or check to is sent. Which
//      decisions go with it:
//        - a small register (at most 5 decisions apply to the work): all of them, because a short
//          list costs one call and the closeness filter misses conflicts that share no word with the
//          ticket ("log the full card number" vs "no raw PANs");
//        - Try your own (`every: true`): every pasted decision, at most 10;
//        - a larger register: only the decisions that pass the closeness filter (nearest()), at most 3.
//      Still one call per work item.
//   2. One model call returns, per decision, a verdict, the exact ticket words it relies on, and
//      the decision id. A verdict is kept only if the decision was one of the candidates and the
//      quoted words appear verbatim in the ticket; everything else is dropped.
//   3. Kept verdicts are labelled "AI reading" everywhere they appear.
//   4. Costs are capped per site: calls per day and calls in total, counted in the site's storage
//      before each call. (Forge storage is per installation, so a cap across all sites cannot live
//      in storage; the cross-site bound is the per-site cap times the number of installations, and
//      the TENET_AI_READING environment variable is the global switch.)
//   5. Readings are cached by the ticket text and the candidate decisions, so re-checks and panel
//      reloads never call the model twice for the same thing. It is called from the issue triggers
//      (create/update) and an explicit panel re-check only, never from the hourly sweep.
//
// Turning it on needs, in this order: the app owner's decision to pay for it (Forge LLM is billed to
// the developer, with no free allowance), the `llm` manifest module and `@forge/llm` (a major version that every
// installed site's admin must approve), a client passed as `llm` below, and
// `forge variables set TENET_AI_READING on` plus a redeploy. Without all of these it does nothing.

import { evaluate, nearest, isActive } from '../engine/match.js';
import { appliesTo } from '../engine/scope.js';

export const AI_MODEL = 'claude-haiku-5-5';
export const AI_LABEL = 'AI reading';
// Measured offline (eval/ai-reading.mjs, 104 calls): the app's prompt is about 1,400 characters
// (~350-450 tokens); replies average 354 output tokens, of which ~195 are thinking (Haiku 5.5
// thinks adaptively by default, and a Forge chat call cannot turn it off), p90 539, max 1,204.
// The output cap must leave room for thinking, or replies are cut off mid-JSON.
export const DEFAULT_CAPS = { perSiteDaily: 100, perSiteTotal: 500, maxCandidates: 3, smallRegister: 5, maxEvery: 10, maxOutputTokens: 1536 };

/** The global switch: an environment variable, set per Forge environment, read at call time. */
export function aiEnabled(env = process.env) {
  return String(env?.TENET_AI_READING || '').toLowerCase() === 'on';
}

const SYSTEM = [
  'You check Jira work items against an engineering team\'s recorded decisions.',
  'For each decision listed, decide whether doing the work as written would break it.',
  'Answer "conflict" only if the work, as written, does something the decision rules out or ships where or when the decision forbids.',
  'Answer "check" only if the decision requires something (a review, approval, mechanism) and the work is squarely in its area without saying it has it.',
  'Answer "none" otherwise, including when the work removes, fixes, forbids or only mentions the thing, or when you are unsure.',
  'For conflict or check, quote the exact words from the work item that show it, copied character for character (at most 12 words).',
  'Reply with JSON only: {"verdicts":[{"decisionId":"...","verdict":"conflict|check|none","quote":"...","why":"one short sentence"}]}',
].join('\n');

function ticketText(item) {
  return [item.summary, item.description].filter(Boolean).join('\n');
}

/** The exact messages the app sends (system + one user message). */
export function buildMessages(item, candidates) {
  const lines = [
    'Work item:',
    `Summary: ${item.summary || ''}`,
    item.description ? `Description: ${item.description}` : null,
    item.dueDate ? `Due: ${item.dueDate}` : null,
    '',
    'Decisions:',
    ...candidates.map((d) => `- ${d.id}: ${String(d.statement || '').replace(/\s+/g, ' ').trim()}`),
  ].filter((l) => l !== null);
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: lines.join('\n') },
  ];
}

/** JSON schema of the reply (used for structured output where the client supports it). */
export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          decisionId: { type: 'string' },
          verdict: { type: 'string', enum: ['conflict', 'check', 'none'] },
          quote: { type: 'string' },
          why: { type: 'string' },
        },
        required: ['decisionId', 'verdict'],
      },
    },
  },
  required: ['verdicts'],
};

const norm = (s) => String(s || '').toLowerCase().replace(/[“”"'`’]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Validate a model reply. Keeps only conflict/check verdicts on candidate decisions whose quote
 * appears verbatim (case and spacing aside) in the ticket.
 */
export function parseReply(text, item, candidates) {
  let data = null;
  if (text && typeof text === 'object') data = text;
  else {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    try {
      data = m ? JSON.parse(m[0]) : null;
    } catch {
      data = null;
    }
  }
  const ids = new Set(candidates.map((d) => d.id));
  const hay = norm(ticketText(item));
  const out = [];
  for (const v of data?.verdicts || []) {
    if (!ids.has(v?.decisionId) || !['conflict', 'check'].includes(v?.verdict)) continue;
    const q = norm(v.quote);
    if (q.length < 3 || !hay.includes(q)) continue;
    out.push({ decisionId: v.decisionId, verdict: v.verdict, quote: String(v.quote).trim(), why: String(v.why || '').slice(0, 200) });
  }
  return out;
}

/**
 * The decisions to ask about, or [] when the model should not be called at all.
 * @param {object} [opts] { today, scoping, every (Try your own: every decision), caps }
 */
export function candidatesFor(item, decisions, { today, scoping, every = false, max = DEFAULT_CAPS.maxCandidates, small = DEFAULT_CAPS.smallRegister, maxEvery = DEFAULT_CAPS.maxEvery } = {}) {
  const res = evaluate(item, decisions, { today, relatedLimit: 0, scoping });
  const shown = res.verdicts.filter((v) => v.verdict !== 'related');
  if (shown.some((v) => v.verdict === 'conflict' || v.verdict === 'check')) return [];
  const done = new Set(shown.map((v) => v.decisionId));
  // Decisions that apply to this work (active, in scope for its project).
  const applying = decisions.filter((d) => isActive(d, today) && appliesTo(d, item.projectKey, scoping) === 'in');
  const open = applying.filter((d) => !done.has(d.id));
  if (every) return open.slice(0, maxEvery);
  if (applying.length <= small) return open;
  const near = nearest(item, decisions, { exclude: [...done], limit: max, today, scoping });
  const byId = new Map(decisions.map((d) => [d.id, d]));
  return near.map((n) => byId.get(n.decisionId)).filter(Boolean);
}

/** Why a work item gets these candidates (for counting calls): 'every' | 'small' | 'near' | null. */
export function candidateMode(decisions, { today, scoping, item = {}, every = false, small = DEFAULT_CAPS.smallRegister } = {}) {
  if (every) return 'every';
  const n = decisions.filter((d) => isActive(d, today) && appliesTo(d, item.projectKey, scoping) === 'in').length;
  return n <= small ? 'small' : 'near';
}

function fnv(str) {
  let h = 0x811c9dc5;
  for (const ch of String(str)) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(36);
}

/**
 * Run the AI reading for one work item. Returns verdicts labelled "AI reading", or [] when off,
 * capped, not needed, or the reply did not validate.
 * @param {object} deps { llm: (messages) => Promise<{text, usage}>, kv: { get, set }, env, today, caps, scoping, every }
 */
export async function aiReading(item, decisions, deps) {
  const { llm, kv, env = process.env, today, caps = DEFAULT_CAPS } = deps || {};
  if (!aiEnabled(env) || !llm || !kv) return [];
  const candidates = candidatesFor(item, decisions, { today, scoping: deps.scoping, every: deps.every, max: caps.maxCandidates, small: caps.smallRegister ?? DEFAULT_CAPS.smallRegister, maxEvery: caps.maxEvery ?? DEFAULT_CAPS.maxEvery });
  if (!candidates.length) return [];
  const cacheKey = `ai:${item.key || 'plan'}:${fnv([ticketText(item), item.dueDate || '', ...candidates.map((d) => `${d.id}@${d.updatedAt || ''}`)].join('|'))}`;
  const cached = await kv.get(cacheKey);
  if (cached) return cached.verdicts;
  const day = (today || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const usage = (await kv.get('ai:usage')) || { day, today: 0, total: 0, inputTokens: 0, outputTokens: 0 };
  if (usage.day !== day) Object.assign(usage, { day, today: 0 });
  if (usage.today >= caps.perSiteDaily || usage.total >= caps.perSiteTotal) return [];
  usage.today += 1;
  usage.total += 1;
  await kv.set('ai:usage', usage); // counted before the call, so a failure still counts
  let reply;
  try {
    reply = await llm(buildMessages(item, candidates), { model: AI_MODEL, maxOutputTokens: caps.maxOutputTokens });
  } catch (e) {
    console.log(`AI reading failed: ${e.message}`);
    return [];
  }
  usage.inputTokens += reply?.usage?.input_tokens || 0;
  usage.outputTokens += reply?.usage?.output_tokens || 0;
  await kv.set('ai:usage', usage);
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const verdicts = parseReply(reply?.text, item, candidates).map((v) => ({
    decisionId: v.decisionId,
    statement: byId.get(v.decisionId)?.statement || '',
    verdict: v.verdict,
    source: 'ai',
    label: AI_LABEL,
    reasons: [`${AI_LABEL}: ${v.why || `the work appears to break ${v.decisionId}`}`],
    evidence: [{ field: 'summary', snippet: `«${v.quote}»`, term: AI_LABEL }],
  }));
  await kv.set(cacheKey, { at: new Date().toISOString(), verdicts });
  return verdicts;
}
