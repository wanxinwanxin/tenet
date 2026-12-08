// What Tenet writes where people read it, as plain text: the Confluence pages (evidence, decision log)
// and the Jira comments and description blocks, after a judge's steps (exception, gate block, agent
// check, recorded decision, brief, evidence pack).
//   node --import ./scripts/ui-text/register.mjs scripts/ui-text/writes.mjs [pages [--sample]|comments|all]
import { site, resetSite } from '@forge/api';
import { store as kv } from '@forge/kvs';
const seed = await import('../../src/lib/seed.js');
const service = await import('../../src/lib/service.js');
const storeMod = await import('../../src/lib/store.js');
const actions = await import('../../src/actions.js');
const { reviewGate, onIssueEvent } = await import('../../src/triggers.js');
export function md(node, ind = '') {
  if (!node) return '';
  const kids = (n, sep = '') => (n.content || []).map((c) => md(c, ind)).join(sep);
  switch (node.type) {
    case 'doc': return kids(node, '\n');
    case 'text': return node.text;
    case 'hardBreak': return '\n';
    case 'paragraph': return ind + kids(node);
    case 'heading': return '#'.repeat(node.attrs?.level || 2) + ' ' + kids(node);
    case 'bulletList': case 'orderedList': return (node.content || []).map((li) => ind + '- ' + (li.content || []).map((c) => md(c, '')).join(' ')).join('\n');
    case 'decisionList': return (node.content || []).map((li) => ind + '◇ ' + kids(li)).join('\n');
    case 'taskList': return (node.content || []).map((li) => ind + '☐ ' + kids(li)).join('\n');
    case 'table': return (node.content || []).map((row) => '| ' + (row.content || []).map((cell) => (cell.content || []).map((c) => md(c, '')).join(' ').replace(/\n/g, ' ')).join(' | ') + ' |').join('\n');
    case 'panel': return '┌[' + (node.attrs?.panelType || 'panel') + ']\n' + (node.content || []).map((c) => '│ ' + md(c, '')).join('\n') + '\n└';
    case 'expand': return '▸ ' + (node.attrs?.title || '') + '\n' + kids(node, '\n');
    case 'rule': return '---';
    case 'status': return '[' + (node.attrs?.text || '') + ']';
    case 'mention': return '@' + (node.attrs?.text || node.attrs?.id || '');
    case 'inlineCard': case 'blockCard': return '<' + (node.attrs?.url || '') + '>';
    case 'date': return new Date(Number(node.attrs?.timestamp)).toISOString().slice(0, 10);
    case 'codeBlock': return '```\n' + kids(node) + '\n```';
    case 'emoji': return node.attrs?.text || node.attrs?.shortName || '';
    default: return kids(node, node.content?.[0]?.type === 'text' ? '' : '\n');
  }
}
const body = (p) => { const v = p.body?.atlas_doc_format?.value; return v ? md(JSON.parse(v)) : JSON.stringify(p.body).slice(0, 300); };
const what = process.argv[2] || 'all';
resetSite(); kv.clear(); storeMod.invalidate();
await seed.stepDecisions(); await seed.stepWorkItems({ accountId: site.me }); await seed.stepIndex();
const seededPages = new Set(site.pages.keys());
const ctx = { context: { accountId: site.me } };
// The judge's steps: exception, gate block, agent check, recorded decision, brief, evidence.
const id = (await service.evaluateIssue('KPAY-1')).verdicts.find((v) => v.verdict === 'conflict').decisionId;
await actions.checkPlan({ plan: 'Log the full card payload at INFO on gateway timeouts.', issueKey: 'KPAY-1', agent: 'Claude Code', ...ctx });
await reviewGate({ issue: { key: 'KPAY-2' }, transition: { to: { id: '10002' } }, user: { accountId: site.me } });
await service.dismiss('KPAY-1', id, site.me, true, { kind: 'exception', reason: 'Security approved a 24h debug window; logs redacted at ingest.' });
site.issues.get('KPAY-1').fields.status = { name: 'Done', statusCategory: { key: 'done' } };
await onIssueEvent({ issue: { key: 'KPAY-1' }, atlassianId: site.me, changelog: { items: [{ field: 'status', fromString: 'In Progress', toString: 'Done' }] } });
await actions.recordDecision({ statement: 'We will use SQS for async jobs and stop adding Kafka topics.', issueKey: 'KPAY-9', context: { accountId: site.me, jira: { issueKey: 'KPAY-9' } } });
try { await service.ensureBrief('KPAY-14', { force: true }); } catch (e) { console.log('brief:', e.message); }
await service.generateEvidence({ projectKey: 'KPAY', accountId: site.me });
if (what === 'all' || what === 'pages') {
  for (const p of site.pages.values()) {
    const tag = seededPages.has(p.id) ? 'SAMPLE PAGE' : 'WRITTEN BY TENET';
    if (what === 'pages' && tag === 'SAMPLE PAGE' && !process.argv.includes('--sample')) continue;
    console.log('\n==================== ' + tag + ': ' + p.title + ' ====================');
    console.log(body(p));
  }
}
if (what === 'all' || what === 'comments') {
  for (const [k, i] of site.issues) {
    for (const c of i.comments || []) { console.log('\n---- comment on ' + k + ' ----'); console.log(md(c.body)); }
    const d = i.fields.description; const t = d ? md(d) : '';
    if (/Tenet/.test(t)) { console.log('\n---- description of ' + k + ' ----'); console.log(t); }
  }
}
