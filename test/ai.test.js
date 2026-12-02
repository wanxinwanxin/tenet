// AI reading (design, off): only where the engine is silent, validated, capped and cached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveGuard } from '../src/engine/extract.js';
import { aiReading, aiEnabled, buildMessages, candidatesFor, parseReply } from '../src/lib/ai.js';

const D = (id, statement) => ({ id, statement, status: 'active', guard: deriveGuard(statement, { refDate: '2027-02-01' }) });
const decisions = [
  D('D-1', 'Card-adjacent data goes in Postgres; MongoDB is not to be used inside the cardholder data environment.'),
  D('D-2', 'Long-running workflows are built on Temporal. No new cron jobs polling a status table.'),
  D('D-3', 'Never log cardholder data (PAN, CVV, or full card payloads).'),
];
const today = '2027-02-01';
const ON = { TENET_AI_READING: 'on' };
const memKv = () => {
  const m = new Map();
  return { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v), m };
};
const reply = (verdicts) => async () => ({ text: JSON.stringify({ verdicts }), usage: { input_tokens: 400, output_tokens: 60 } });

test('off unless the environment switch is on', async () => {
  assert.equal(aiEnabled({}), false);
  let called = 0;
  const llm = async () => {
    called += 1;
    return { text: '{}' };
  };
  const item = { key: 'K-1', summary: 'Add a scheduled job that sweeps the disputes table every 5 minutes' };
  assert.deepEqual(await aiReading(item, decisions, { llm, kv: memKv(), env: {}, today }), []);
  assert.equal(called, 0);
});

// A larger register (more than 5 decisions apply): only the closest decisions are sent.
const big = [
  ...decisions,
  D('D-4', 'Feature flags live in LaunchDarkly.'),
  D('D-5', 'Use SQS for async jobs.'),
  D('D-6', 'Every schema migration must be backwards compatible.'),
  D('D-7', 'No deploys on Fridays.'),
];

test('only called where the engine is silent; a larger register sends only close decisions', () => {
  assert.equal(candidatesFor({ summary: 'Print the PAN to stdout when auth fails' }, big, { today }).length, 0, 'engine already flags it');
  assert.equal(candidatesFor({ summary: 'Fix typo on the onboarding page' }, big, { today }).length, 0, 'nothing close');
  const c = candidatesFor({ summary: 'Add a scheduled job that sweeps the disputes table every 5 min and advances stuck cases' }, big, { today });
  assert.ok(c.some((d) => d.id === 'D-2'));
  assert.ok(c.length <= 3);
});

test('a small register or Try your own sends every decision that applies, still in one call', () => {
  // "Log the full card number" shares no word with "no raw PANs": the closeness filter would skip it.
  const small = [D('S-1', 'Avoid storing raw PANs outside the vault. Tokenize at the edge.')];
  const item = { summary: 'Add the customer reference to the checkout debug log' };
  assert.deepEqual(candidatesFor(item, small, { today }).map((d) => d.id), ['S-1']);
  assert.equal(candidatesFor({ summary: 'Fix typo on the onboarding page' }, decisions, { today }).length, 3, 'small register: all three');
  assert.equal(candidatesFor({ summary: 'Print the PAN to stdout when auth fails' }, decisions, { today }).length, 0, 'not when the rules already flag it');
  assert.equal(candidatesFor({ summary: 'Fix typo on the onboarding page' }, big, { today, every: true }).length, 7, 'Try your own: every pasted decision');
});

test('a verdict is kept only for a candidate, with words quoted from the ticket', () => {
  const item = { summary: 'Add a scheduled job that sweeps the disputes table every 5 min' };
  const cands = [decisions[1]];
  const kept = parseReply(JSON.stringify({ verdicts: [{ decisionId: 'D-2', verdict: 'conflict', quote: 'scheduled job that sweeps the disputes table', why: 'A polling job.' }] }), item, cands);
  assert.equal(kept.length, 1);
  assert.equal(parseReply(JSON.stringify({ verdicts: [{ decisionId: 'D-2', verdict: 'conflict', quote: 'cron job polling status', why: 'x' }] }), item, cands).length, 0, 'invented quote');
  assert.equal(parseReply(JSON.stringify({ verdicts: [{ decisionId: 'D-9', verdict: 'conflict', quote: 'scheduled job', why: 'x' }] }), item, cands).length, 0, 'not a candidate');
  assert.equal(parseReply('not json', item, cands).length, 0);
  assert.match(buildMessages(item, cands)[1].content, /D-2: Long-running workflows/);
});

test('labelled, cached and capped per site', async () => {
  const kv = memKv();
  let calls = 0;
  const base = reply([{ decisionId: 'D-2', verdict: 'conflict', quote: 'scheduled job', why: 'A polling job instead of Temporal.' }]);
  const llm = async (...a) => {
    calls += 1;
    return base(...a);
  };
  const item = { key: 'K-2', summary: 'Add a scheduled job that sweeps the disputes table every 5 min' };
  const caps = { perSiteDaily: 2, perSiteTotal: 10, maxCandidates: 3, maxOutputTokens: 300 };
  const v = await aiReading(item, decisions, { llm, kv, env: ON, today, caps });
  assert.equal(v[0].verdict, 'conflict');
  assert.equal(v[0].label, 'AI reading');
  assert.match(v[0].reasons[0], /^AI reading: /);
  await aiReading(item, decisions, { llm, kv, env: ON, today, caps });
  assert.equal(calls, 1, 'cached');
  await aiReading({ ...item, key: 'K-3', summary: `${item.summary} (copy)` }, decisions, { llm, kv, env: ON, today, caps });
  assert.equal(calls, 2);
  const capped = await aiReading({ ...item, key: 'K-4', summary: `${item.summary} again` }, decisions, { llm, kv, env: ON, today, caps });
  assert.deepEqual(capped, []);
  assert.equal(calls, 2, 'daily cap');
  assert.equal(kv.m.get('ai:usage').inputTokens, 800);
  await aiReading({ ...item, key: 'K-5', summary: `${item.summary} tomorrow` }, decisions, { llm, kv, env: ON, today: '2027-02-02', caps });
  assert.equal(calls, 3, 'the daily count resets');
});
