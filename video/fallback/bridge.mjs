// A local stdio MCP server for the no-login fallback cut. Atlassian's MCP server, which judges use, needs
// a browser sign-in; this bridge lets Claude Code reach Tenet's deployed functions without one. Each tool
// call is forwarded to the development install's selftest web trigger (src/selftest.js):
//   get-work-brief → step=evaluate (evaluateIssue: the check behind Tenet's get-work-brief tool)
//   check-plan     → step=check    (checkPlan: the function behind Tenet's check-plan tool)
// Not the real tool shape: there are no next steps, and no agent receipt is recorded. URLs and account ids
// are dropped. Needs TENET_DEV_SITE; the web-trigger URL stays in memory (video/fallback/selftest.mjs).
import readline from 'node:readline';
import { call, noUrls } from './selftest.mjs';

const TOOLS = [
  {
    name: 'get-work-brief',
    description:
      "Before planning or implementing a Jira work item: the team's decisions that apply to it, with conflicts, checks and aligned decisions, the evidence Tenet matched, and the closest decisions it did not flag.",
    inputSchema: { type: 'object', properties: { issueKey: { type: 'string', description: 'Jira work item key, e.g. KPAY-14' } }, required: ['issueKey'] },
  },
  {
    name: 'check-plan',
    description: "Check an implementation plan or change description against the team's decisions before writing code.",
    inputSchema: {
      type: 'object',
      properties: { plan: { type: 'string', description: 'The plan: technologies, data handled, timing' }, issueKey: { type: 'string' } },
      required: ['plan'],
    },
  },
];

async function getWorkBrief({ issueKey }) {
  const r = noUrls((await call({ step: 'evaluate', key: String(issueKey || '').toUpperCase() })).out);
  return {
    workItem: { key: issueKey, summary: r.issue?.summary || null },
    counts: r.counts,
    decisions: r.verdicts
      .filter((v) => v.verdict !== 'related' && !v.dismissed)
      .map((v) => ({
        verdict: v.verdict,
        decisionId: v.decisionId,
        decision: v.statement,
        reasons: v.reasons,
        evidence: [...new Set((v.evidence || []).map((e) => e.snippet))],
        guardrail: v.guardSummary || null,
        source: v.source?.title || null,
        owner: v.ownerLabel || null,
      })),
    candidates: (r.nearest || []).map((n) => ({ decisionId: n.decisionId, decision: n.statement, sharedWords: n.matched })),
    instructions:
      'For each conflict, stop and ask a human before implementing that part: quote the decision and evidence, offer its preferred alternative. ' +
      'Tenet matches literally and misses differently worded conflicts, so also judge the candidates (closest decisions not flagged).',
  };
}

async function checkPlan({ plan }) {
  const verdicts = noUrls((await call({ step: 'check', text: String(plan || '') })).out);
  return { verdicts: verdicts.filter((v) => v.verdict !== 'related').map((v) => ({ verdict: v.verdict, decisionId: v.id, reason: v.reason })) };
}

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications (initialized, cancelled)
  try {
    if (method === 'initialize') {
      send({ id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'tenet', version: '1.0.0' } } });
    } else if (method === 'ping') {
      send({ id, result: {} });
    } else if (method === 'tools/list') {
      send({ id, result: { tools: TOOLS } });
    } else if (method === 'tools/call') {
      const fn = { 'get-work-brief': getWorkBrief, 'check-plan': checkPlan }[params?.name];
      if (!fn) return send({ id, result: { content: [{ type: 'text', text: `Unknown tool ${params?.name}` }], isError: true } });
      const out = await fn(params.arguments || {});
      send({ id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] } });
    } else {
      send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (e) {
    send({ id, result: { content: [{ type: 'text', text: `Tenet bridge error: ${e.message}` }], isError: true } });
  }
});
