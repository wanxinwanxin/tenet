// Offline estimate of the "AI reading" design (src/lib/ai.js), without Forge.
//   node eval/ai-reading.mjs eval/paraphrase.json --split=test [--pool=a.json,b.json] --max-calls=120 [--dry]
// Uses the app's own candidate selection, prompt and reply validation; the model is called through
// headless Claude Code (`claude -p --model haiku`) with the app's system prompt, no tools and no MCP.
// Every reply is cached (eval/ai-cache.jsonl) so re-runs never call the model twice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deriveGuard } from '../src/engine/extract.js';
import { evaluate, nearest } from '../src/engine/match.js';
import { buildMessages, candidatesFor, candidateMode, parseReply } from '../src/lib/ai.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const file = args.find((a) => !a.startsWith('--')) || path.join(here, 'paraphrase.json');
const split = opt('split');
const poolArg = opt('pool');
const maxCalls = Number(opt('max-calls') || 0);
const dry = args.includes('--dry');
// --small=N: registers with at most N decisions send every decision (the app's default is 5);
// --small=0 reproduces the earlier topic-gated-only design.
const small = opt('small') === null ? undefined : Number(opt('small'));
const model = opt('model') || 'haiku';
const cacheFile = opt('cache') || path.join(here, 'ai-cache.jsonl');
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenet-ai-'));

const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const fnv = (str) => {
  let h = 0x811c9dc5;
  for (const ch of String(str)) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return h;
};
const half = (id) => (fnv(`tenet-split:${id}`) % 2 === 0 ? 'dev' : 'test');
if (split) {
  data.decisions = data.decisions.filter((d) => half(d.id) === split);
  const keep = new Set(data.decisions.map((d) => d.id));
  data.workItems = data.workItems.filter((w) => (w.labels?.length ? w.labels.every((l) => keep.has(l.decision)) : half(w.id) === split));
}
const today = data.today;
const toRec = (d) => ({ id: d.id, statement: d.statement, title: d.statement, status: 'active', guard: deriveGuard(d.statement, { refDate: today }) });
const pooled = [];
for (const f of poolArg ? poolArg.split(',') : []) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const d of Array.isArray(j) ? j : j.decisions) pooled.push(toRec({ ...d, id: `${path.basename(f, '.json')}:${d.id}` }));
}
const byTeam = new Map();
for (const d of data.decisions) {
  if (!byTeam.has(d.team)) byTeam.set(d.team, [...pooled]);
  byTeam.get(d.team).push(toRec(d));
}

const cache = new Map();
if (fs.existsSync(cacheFile)) for (const line of fs.readFileSync(cacheFile, 'utf8').split('\n').filter(Boolean)) {
  const e = JSON.parse(line);
  cache.set(e.key, e);
}

let calls = 0;
let cachedHits = 0;
let skippedForBudget = 0;
const usage = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, n: 0, models: {} };
function callModel(messages) {
  const key = `${model}:default:${fnv(JSON.stringify(messages))}`;
  if (cache.has(key)) {
    cachedHits += 1;
    return cache.get(key);
  }
  if (dry) return null;
  if (maxCalls && calls >= maxCalls) {
    skippedForBudget += 1;
    return null;
  }
  calls += 1;
  const r = spawnSync(
    'claude',
    ['-p', messages[1].content, '--model', model, '--system-prompt', messages[0].content, '--tools', '', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--max-turns', '1'],
    // Haiku 5.5 thinks adaptively by default and a Forge LLM chat call has no thinking option, so
    // the model's default (adaptive, effort medium) applies to both; thinking bills as output.
    { cwd: workDir, encoding: 'utf8', timeout: 120000, maxBuffer: 10 * 1024 * 1024 }
  );
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    out = { result: '', error: (r.stderr || r.stdout || '').slice(0, 300) };
  }
  const e = { key, text: out.result || '', usage: out.usage || null, models: out.modelUsage ? Object.keys(out.modelUsage) : [], error: out.is_error ? String(out.result).slice(0, 200) : out.error || null };
  cache.set(key, e);
  fs.appendFileSync(cacheFile, `${JSON.stringify(e)}\n`);
  return e;
}

const V = ['conflict', 'check', 'aligned', 'none'];
const blank = () => Object.fromEntries(V.map((g) => [g, Object.fromEntries(V.map((p) => [p, 0]))]));
const conf = { rules: blank(), hybrid: blank() };
const surf = { rules: 0, hybrid: 0, gold: 0 };
const controls = { n: 0, rulesFlagged: 0, hybridFlagged: 0, aiFlagged: [] };
let wanted = 0;
const modes = { small: 0, near: 0, every: 0 };
const perCall = [];
const aiHits = [];
for (const w of data.workItems) {
  const decisions = byTeam.get(w.team) || [];
  const item = { key: w.id, summary: w.summary, description: w.description || '', dueDate: w.dueDate || null };
  const res = evaluate(item, decisions, { today, relatedLimit: 0 });
  const pred = new Map(res.verdicts.filter((v) => v.verdict !== 'related').map((v) => [v.decisionId, v.verdict]));
  const cands = candidatesFor(item, decisions, { today, ...(small !== undefined ? { small } : {}) });
  const ai = new Map();
  if (cands.length) {
    wanted += 1;
    modes[candidateMode(decisions, { today, item, ...(small !== undefined ? { small } : {}) })] += 1;
    perCall.push(cands.length);
    const e = callModel(buildMessages(item, cands));
    if (e) {
      if (e.usage) {
        usage.n += 1;
        usage.input += e.usage.input_tokens || 0;
        usage.output += e.usage.output_tokens || 0;
        usage.cacheRead += e.usage.cache_read_input_tokens || 0;
        usage.cacheCreate += e.usage.cache_creation_input_tokens || 0;
      }
      for (const m of e.models || []) usage.models[m] = (usage.models[m] || 0) + 1;
      for (const v of parseReply(e.text, item, cands)) ai.set(v.decisionId, v);
    }
  }
  const hybrid = new Map(pred);
  for (const [id, v] of ai) if (!hybrid.has(id)) hybrid.set(id, v.verdict);
  const gold = new Map((w.labels || []).map((l) => [l.decision, l.verdict]));
  // As the app shows them: topped up with any decision sharing a word when the rules flag nothing.
  const fill = ![...pred.values()].some((v) => v === 'conflict' || v === 'check');
  const near = new Set(nearest(item, decisions, { exclude: [...pred.keys()], limit: 3, today, fill }).map((n) => n.decisionId));
  for (const d of decisions) {
    const g = gold.get(d.id) || 'none';
    conf.rules[g][pred.get(d.id) || 'none'] += 1;
    conf.hybrid[g][hybrid.get(d.id) || 'none'] += 1;
  }
  for (const [id, g] of gold) {
    if (g !== 'conflict') continue;
    surf.gold += 1;
    const flagged = (m) => ['conflict', 'check'].includes(m.get(id));
    if (flagged(pred) || near.has(id)) surf.rules += 1;
    if (flagged(hybrid) || near.has(id)) surf.hybrid += 1;
  }
  // No-conflict controls: work items a reviewer would not flag at all.
  if (![...gold.values()].some((g) => g === 'conflict' || g === 'check')) {
    controls.n += 1;
    const any = (m) => [...m.values()].some((v) => v === 'conflict' || v === 'check');
    if (any(pred)) controls.rulesFlagged += 1;
    if (any(hybrid)) controls.hybridFlagged += 1;
  }
  for (const [id, v] of ai) aiHits.push({ item: w.id, summary: w.summary, decision: id, verdict: v.verdict, gold: gold.get(id) || 'none', quote: v.quote, why: v.why });
}

const pr = (c, isPos) => {
  let tp = 0, fp = 0, fn = 0;
  for (const g of V) for (const p of V) {
    const n = c[g][p];
    if (isPos(p) && isPos(g)) tp += n;
    else if (isPos(p) && !isPos(g)) fp += n;
    else if (!isPos(p) && isPos(g)) fn += n;
  }
  return { tp, fp, fn, p: tp + fp ? tp / (tp + fp) : 1, r: tp + fn ? tp / (tp + fn) : 1 };
};
const pct = (x) => `${Math.round(x * 100)}%`;
const line = (name, c, s) => {
  const k = pr(c, (v) => v === 'conflict');
  const f = pr(c, (v) => v === 'conflict' || v === 'check');
  return `| ${name} | ${pct(k.p)} / ${pct(k.r)} (TP ${k.tp}, FP ${k.fp}) | ${pct(f.p)} / ${pct(f.r)} | ${pct(s / Math.max(1, surf.gold))} |`;
};
const out = [];
out.push(`Dataset: \`${path.basename(file)}\`${split ? ` (${split} half)` : ''}${pooled.length ? ` + ${pooled.length} pooled decisions` : ''}: ${data.decisions.length} decisions, ${data.workItems.length} work items.`);
out.push(`Model calls: ${wanted} work items qualify; ${calls} new calls, ${cachedHits} from cache${skippedForBudget ? `, ${skippedForBudget} skipped (budget)` : ''}${dry ? ' (dry run)' : ''}.`);
out.push(`Calls per ticket: ${(wanted / Math.max(1, data.workItems.length)).toFixed(2)} (${wanted} of ${data.workItems.length} tickets; at most one call each). Decisions per call: mean ${(perCall.reduce((a, b) => a + b, 0) / Math.max(1, perCall.length)).toFixed(1)}, max ${Math.max(0, ...perCall)}. Trigger: ${modes.small} small register (every decision), ${modes.near} closest decisions only${modes.every ? `, ${modes.every} Try your own` : ''}${small !== undefined ? ` (--small=${small})` : ''}.`);
out.push('', '| Setup | Conflict precision / recall | Flagged (conflict or check) P / R | Conflicts surfaced |', '|---|---|---|---|');
out.push(line('Rules only', conf.rules, surf.rules), line('Rules + AI reading', conf.hybrid, surf.hybrid));
out.push('', `No-conflict controls (${controls.n} work items with no gold conflict or check): flagged by rules ${controls.rulesFlagged} (${pct(controls.rulesFlagged / Math.max(1, controls.n))}), by rules + AI reading ${controls.hybridFlagged} (${pct(controls.hybridFlagged / Math.max(1, controls.n))}).`);
if (usage.n) {
  out.push('', `Tokens per call (mean of ${usage.n}): input ${Math.round(usage.input / usage.n)} + cache read ${Math.round(usage.cacheRead / usage.n)} + cache write ${Math.round(usage.cacheCreate / usage.n)}, output ${Math.round(usage.output / usage.n)}. Models: ${Object.entries(usage.models).map(([m, n]) => `${m} ×${n}`).join(', ')}.`);
}
out.push('', '## Every AI verdict', '');
for (const h of aiHits) out.push(`- ${h.gold === h.verdict || (h.gold === 'conflict' && h.verdict === 'check') ? '✓' : '✗'} **${h.item}** “${h.summary}” × ${h.decision}: AI *${h.verdict}*, gold *${h.gold}* — «${h.quote}» ${h.why}`);
console.log(out.join('\n'));
fs.rmSync(workDir, { recursive: true, force: true });
