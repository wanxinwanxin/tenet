import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleLocalPages, sampleIssues } from '../src/lib/sample.js';
import { decisionsFromPage, decisionsFromJiraComment, toRecord, linkSupersession } from '../src/engine/records.js';
import { evaluate } from '../src/engine/match.js';
import { adfToText, adf } from '../src/engine/adf.js';

const today = '2026-12-01';

function buildSample() {
  const raws = sampleLocalPages(today).flatMap((p) => decisionsFromPage(p));
  const records = raws.map((r, i) => ({ ...toRecord(r), id: `DEC-${i + 1}` }));
  linkSupersession(records);
  return records;
}

test('sample pages yield the expected decisions', () => {
  const recs = buildSample();
  const statements = recs.map((r) => r.statement);
  assert.ok(statements.includes('We will not add new Redis clusters; use Postgres advisory locks or an in-process cache.'));
  assert.ok(statements.some((s) => s.startsWith('Change freeze from')));
  assert.equal(recs.length, 12);
  const adr2 = recs.find((r) => r.alias === 'ADR-002');
  const adr4 = recs.find((r) => r.alias === 'ADR-004');
  assert.equal(adr2.status, 'superseded');
  assert.equal(adr2.supersededBy, adr4.id);
  const adr1 = recs.find((r) => r.alias === 'ADR-001');
  assert.ok(adr1.guard.avoid.some((t) => t.anchors.includes('memcached')));
  assert.ok(adr1.reviewBy);
});

test('every sample issue gets the intended verdict', () => {
  const recs = buildSample();
  const expected = ['conflict', 'conflict', 'conflict', 'conflict', 'conflict', 'check', 'check', 'conflict', 'check', 'aligned', 'aligned', 'aligned', null, 'conflict'];
  const issues = sampleIssues(today);
  issues.forEach((iss, i) => {
    const r = evaluate({ summary: iss.summary, description: adfToText(iss.description), labels: iss.labels, dueDate: iss.dueDate }, recs, { today });
    const top = r.verdicts[0]?.verdict || null;
    const want = expected[i];
    if (want === null) assert.ok(!top || top === 'related', `${iss.summary}: got ${top}`);
    else assert.equal(top, want, `${iss.summary}: ${JSON.stringify(r.verdicts.map((v) => [v.verdict, v.decisionId, v.reasons]))}`);
  });
});

test('decision comments in Jira are harvested', () => {
  const issue = { key: 'KPAY-13', fields: { summary: 'Retry policy' } };
  const comment = { id: '100', created: '2026-11-20T10:00:00.000Z', author: { accountId: 'abc' }, body: adf.doc([adf.p('Decision: Payment retries use exponential backoff with jitter, at most 5 attempts.')]) };
  const out = decisionsFromJiraComment(issue, comment, { baseUrl: 'https://x.atlassian.net' });
  assert.equal(out.length, 1);
  assert.match(out[0].statement, /^Payment retries use exponential backoff/);
});
