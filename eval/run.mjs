// Held-out evaluation: node eval/run.mjs [eval/heldout.json] > eval/results.md
// Scores every (work item, decision) pair of the same team. Gold labels come from the dataset;
// unlisted pairs are "none". Predicted "related" counts as "none".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveGuard } from '../src/engine/extract.js';
import { evaluate, nearest } from '../src/engine/match.js';
import { scopeContext } from '../src/engine/scope.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const teamArg = args.find((a) => a.startsWith('--team='))?.slice(7) || null;
const errorsArg = args.includes('--no-errors') ? false : true;
// --guardrails=eval/ai-guardrails.json: guardrails written by an agent from the decision text alone
// (the workflow where Rovo/Claude records a decision with what it rules out and prefers).
const guardFile = args.find((a) => a.startsWith('--guardrails='))?.slice(13) || null;
const guardById = new Map(guardFile ? JSON.parse(fs.readFileSync(guardFile, 'utf8')).map((g) => [g.id, g]) : []);
const file = args.find((a) => !a.startsWith('--')) || path.join(here, 'heldout.json');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
// --split=dev|test: a fixed half of the decisions (by a hash of the id), with the work items
// labelled against them; unlabelled items are split by their own id. Each half is scored only
// against its own decisions, so tuning on dev never sees a test decision or ticket.
const splitArg = args.find((a) => a.startsWith('--split='))?.slice(8) || null;
const fnv = (str) => {
  let h = 0x811c9dc5;
  for (const ch of String(str)) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return h;
};
const half = (id) => (fnv(`tenet-split:${id}`) % 2 === 0 ? 'dev' : 'test');
if (splitArg) {
  data.decisions = data.decisions.filter((d) => half(d.id) === splitArg);
  const keep = new Set(data.decisions.map((d) => d.id));
  data.workItems = data.workItems.filter((w) => (w.labels?.length ? w.labels.every((l) => keep.has(l.decision)) : half(w.id) === splitArg));
}
// --pool=a.json,b.json: add every decision from these files to every team's register (a large
// company's decisions). Their gold verdict on this set's work items is "none".
const poolArg = args.find((a) => a.startsWith('--pool='))?.slice(7) || null;
const pooled = [];
for (const f of poolArg ? poolArg.split(',') : []) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const d of Array.isArray(j) ? j : j.decisions) pooled.push({ ...d, id: `${path.basename(f, '.json')}:${d.id}` });
}
// --team=Meridian restricts to one team (dev/test split).
if (teamArg) {
  data.decisions = data.decisions.filter((d) => d.team.startsWith(teamArg));
  data.workItems = data.workItems.filter((w) => w.team.startsWith(teamArg));
}
const today = data.today || new Date().toISOString().slice(0, 10);
const V = ['conflict', 'check', 'aligned', 'none'];
// --scoped=linked|unlinked: every decision lives in its team's Confluence space and every work item
// in its team's Jira project (see src/engine/scope.js). "linked": each space is linked to its
// team's project (a link in Settings, or the same key). "unlinked": no links at all, so Tenet
// cannot tell which team a decision belongs to. Without --scoped, scoping is off (one register).
const scopedArg = args.find((a) => a.startsWith('--scoped='))?.slice(9) || null;
const keyOf = (team) => String(team || 'NONE').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10);
const allTeams = new Set([...data.decisions, ...pooled].map((d) => d.team).filter(Boolean));
// "own-linked": only this set's teams linked; "others-linked": only the pooled teams linked.
const ownTeams = new Set(data.decisions.map((d) => d.team));
const linkedTeams = { linked: [...allTeams], 'own-linked': [...ownTeams], 'others-linked': [...allTeams].filter((t) => !ownTeams.has(t)) }[scopedArg] || [];
const links = { spaceProjects: Object.fromEntries(linkedTeams.map((t) => [`${keyOf(t)}DEC`, [keyOf(t)]])) };

const decisionsByTeam = new Map();
const home = (d) => (scopedArg ? { source: { type: 'confluence', spaceKey: `${keyOf(d.team)}DEC` } } : {});
const toRec = (d) => ({ id: d.id, statement: d.statement, title: d.statement, status: 'active', guard: deriveGuard(d.statement, { refDate: today }), ...home(d) });
const pooledRecs = pooled.map(toRec);
for (const d of data.decisions) {
  const g = guardById.get(d.id);
  const explicit = g
    ? { avoid: g.avoid || [], prefer: g.prefer || [], requires: g.requiresWhen && g.requiresMust ? { when: g.requiresWhen, must: g.requiresMust } : null }
    : undefined;
  const guard = deriveGuard(d.statement, { refDate: today, explicit });
  if (g?.standard) guard.standard = true;
  const rec = { id: d.id, statement: d.statement, title: d.statement, status: 'active', guard, ...home(d) };
  if (!decisionsByTeam.has(d.team)) decisionsByTeam.set(d.team, [...pooledRecs]);
  decisionsByTeam.get(d.team).push(rec);
}

const confusion = Object.fromEntries(V.map((g) => [g, Object.fromEntries(V.map((p) => [p, 0]))]));
const errors = [];
// "Surfaced": a gold conflict is flagged (conflict or check), or shown among the 3 closest
// decisions Tenet did not give a verdict on. A gold conflict predicted "aligned" is NOT surfaced:
// the person sees a green verdict.
let goldConflicts = 0;
let surfaced = 0;
let surfacedByChance = 0; // expected if the 3 shown were picked at random from the unflagged decisions
const controls = { n: 0, flagged: 0 }; // work items with no gold conflict or check
const context = { goldShown: 0, otherTeams: 0, unsure: 0 }; // would-be verdicts shown as context
const scopings = new Map();
for (const w of data.workItems) {
  const decisions = decisionsByTeam.get(w.team) || [];
  if (!scopings.has(w.team)) scopings.set(w.team, scopeContext(decisions, links));
  const scoping = scopings.get(w.team);
  const item = { summary: w.summary, description: w.description || '', dueDate: w.dueDate || null, projectKey: scopedArg ? keyOf(w.team) : null };
  const res = evaluate(item, decisions, { today, relatedLimit: 0, scopedLimit: 100, scoping });
  const pred = new Map(res.verdicts.filter((v) => v.verdict !== 'related').map((v) => [v.decisionId, v]));
  const shownAsContext = new Map(res.verdicts.filter((v) => v.scoped).map((v) => [v.decisionId, v.scoped]));
  for (const sc of shownAsContext.values()) context[sc.state === 'out' ? 'otherTeams' : 'unsure'] += 1;
  const gold = new Map((w.labels || []).map((l) => [l.decision, l.verdict]));
  // As the app shows them: topped up with any decision sharing a word when nothing is flagged.
  const fill = ![...pred.values()].some((v) => v.verdict === 'conflict' || v.verdict === 'check');
  const near = new Set(nearest(item, decisions, { exclude: [...pred.keys()], limit: 3, today, scoping, fill }).map((n) => n.decisionId));
  if (![...gold.values()].some((g) => g === 'conflict' || g === 'check')) {
    controls.n += 1;
    if ([...pred.values()].some((v) => v.verdict === 'conflict' || v.verdict === 'check')) controls.flagged += 1;
  }
  for (const [id, g] of gold) {
    if (g !== 'conflict') continue;
    goldConflicts += 1;
    const flaggedIt = ['conflict', 'check'].includes(pred.get(id)?.verdict);
    if (['conflict', 'check'].includes(shownAsContext.get(id)?.wouldBe)) context.goldShown += 1;
    if (flaggedIt || near.has(id)) surfaced += 1;
    surfacedByChance += flaggedIt ? 1 : pred.has(id) ? 0 : Math.min(1, 3 / Math.max(1, decisions.length - pred.size));
  }
  for (const d of decisions) {
    const g = gold.get(d.id) || 'none';
    const pv = pred.get(d.id);
    const p = pv ? pv.verdict : 'none';
    confusion[g][p] += 1;
    if (g !== p) errors.push({ item: w, decision: d, gold: g, pred: p, reason: pv?.reasons?.[0] || '' });
  }
}

const pr = (isPos) => {
  let tp = 0, fp = 0, fn = 0;
  for (const g of V) for (const p of V) {
    const n = confusion[g][p];
    if (isPos(p) && isPos(g)) tp += n;
    else if (isPos(p) && !isPos(g)) fp += n;
    else if (!isPos(p) && isPos(g)) fn += n;
  }
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : 1;
  return { tp, fp, fn, precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
};
const pct = (x) => `${(x * 100).toFixed(0)}%`;
const row = (name, m) => `| ${name} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} | ${m.tp} | ${m.fp} | ${m.fn} |`;

const conflict = pr((v) => v === 'conflict');
const flagged = pr((v) => v === 'conflict' || v === 'check');
const aligned = pr((v) => v === 'aligned');
const pairs = V.reduce((n, g) => n + V.reduce((m, p) => m + confusion[g][p], 0), 0);

const out = [];
out.push(`# Held-out evaluation`, '');
out.push(`Dataset: \`${path.basename(file)}\`${teamArg ? ` (team: ${teamArg})` : ''}${splitArg ? ` (${splitArg} half)` : ''}${pooled.length ? ` + ${pooled.length} decisions from other teams in every register` : ''}${scopedArg ? `, scoped (${{ linked: "each team's space linked to its project", 'own-linked': "only this set's teams' spaces linked", 'others-linked': "only the other teams' spaces linked", unlinked: 'no space linked to any project' }[scopedArg]})` : ''}${guardFile ? ` with guardrails from \`${path.basename(guardFile)}\`` : ''} — ${data.decisions.length} decisions, ${data.workItems.length} work items, ${pairs} (work item, decision) pairs. ${data.description || ''}`, '');
out.push('| Verdict | Precision | Recall | F1 | TP | FP | FN |', '|---|---|---|---|---|---|---|');
out.push(row('Conflict', conflict), row('Flagged (conflict or check)', flagged), row('Aligned', aligned), '');
out.push(`Conflicts surfaced (flagged as conflict or check, or among the 3 closest decisions shown when not flagged; a conflict shown as aligned does not count): **${pct(surfaced / Math.max(1, goldConflicts))}** (${surfaced}/${goldConflicts}); picking the 3 at random would give ${pct(surfacedByChance / Math.max(1, goldConflicts))}.`, '');
out.push(`No-conflict work items (no gold conflict or check) flagged: **${controls.flagged} of ${controls.n}** (${pct(controls.flagged / Math.max(1, controls.n))}).`, '');
if (scopedArg) out.push(`Shown as context instead of a verdict: ${context.otherTeams} would-be verdicts from other teams' decisions, ${context.unsure} from decisions Tenet could not place; ${context.goldShown} of the ${goldConflicts} gold conflicts were among them.`, '');
out.push('Confusion matrix (rows: gold, columns: predicted):', '', `| gold \\ pred | ${V.join(' | ')} |`, `|---|${V.map(() => '---').join('|')}|`);
for (const g of V) out.push(`| ${g} | ${V.map((p) => confusion[g][p]).join(' | ')} |`);
if (errorsArg) out.push('', '## Errors (all)', '');
for (const e of errorsArg ? errors : []) {
  out.push(`- **${e.item.id}** “${e.item.summary}” × **${e.decision.id}** “${e.decision.statement}” — gold *${e.gold}*, predicted *${e.pred}*${e.reason ? ` (${e.reason})` : ''}`);
}
console.log(out.join('\n'));
