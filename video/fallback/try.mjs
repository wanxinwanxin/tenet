// "Try your own" from the command line, for the no-login fallback cut: the same tryOwn() the Tenet page's
// Try your own section calls (src/lib/tryit.js), on pasted decisions and a pasted ticket. Pure: no Forge,
// no network, nothing stored.
//   node video/fallback/try.mjs <decisions.txt> "<ticket>" [--teach T-1 "<words>"]
// --teach adds the words to that pasted decision, as clicking This should conflict on it does.
import fs from 'node:fs';
import { tryOwn } from '../../src/lib/tryit.js';

const args = process.argv.slice(2);
const t = args.indexOf('--teach');
const teach = t >= 0 ? { decisionId: args[t + 1], phrase: args[t + 2] } : null;
const [file, work] = t >= 0 ? args.slice(0, t) : args;
if (!file || !work) {
  console.error('usage: node video/fallback/try.mjs <decisions.txt> "<ticket>" [--teach T-1 "<words>"]');
  process.exit(2);
}
const r = tryOwn({
  decisions: fs.readFileSync(file, 'utf8'),
  work,
  aliases: teach ? { [teach.decisionId]: [teach.phrase] } : {},
  taughtNow: teach,
});
const out = (s = '') => process.stdout.write(`${s}\n`);
const LABEL = { conflict: 'CONFLICT', check: 'CHECK', aligned: 'ALIGNED' };

if (teach) out(`Taught ${teach.decisionId}: “${teach.phrase}”`);
out(`Rules read from ${r.checkedCount} decisions:`);
for (const d of r.interpreted) out(`  ${d.id}  ${d.guardrail}`);
out();
const flagged = r.verdicts.filter((v) => LABEL[v.verdict]);
out(flagged.length ? 'Verdicts:' : `Verdicts: ${r.notFlaggedNote || 'Not flagged.'}`);
for (const v of flagged) {
  out(`  ${LABEL[v.verdict].padEnd(9)}${v.decisionId}  ${v.statement}`);
  out(`${' '.repeat(15)}${v.reasons[0]}`);
  if (v.evidence[0]) out(`${' '.repeat(15)}quoted: “${v.evidence[0]}”`);
}
if (r.taughtNote) out(r.taughtNote);
const sharing = r.nearest.filter((n) => n.matched?.length);
if (sharing.length) {
  out('Closest decisions, not flagged:');
  for (const n of sharing) {
    out(`  ${n.decisionId}  ${n.statement}`);
    out(`${' '.repeat(6)}shared words: ${(n.matched || []).join(', ') || '(none)'}`);
    if (n.suggest?.length) out(`${' '.repeat(6)}This should conflict suggests: ${n.suggest.join(' · ')}`);
  }
  const rest = r.nearest.length - sharing.length;
  if (rest) out(`  (${rest} more, sharing no words)`);
}
