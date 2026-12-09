// Odd Confluence and Jira content: empty, huge, tables, macros, other languages, deleted work items,
// decisions with no rule. Every case must be contained (no crash, no unhandled rejection), and none may
// turn a conflict into "aligned". Runs against the fake site: see test/mocks.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { site, resetSite } from '@forge/api';
import { store as kv } from '@forge/kvs';
import { adf, adfToText, extractDecisionItems, parseAdr } from '../src/engine/adf.js';
import { deriveGuard, describeGuard } from '../src/engine/extract.js';
import { evaluate, nearest, search, suggestAlias } from '../src/engine/match.js';
import { decisionsFromPage, decisionsFromJiraComment, toRecord } from '../src/engine/records.js';
import { tryOwn } from '../src/lib/tryit.js';
import * as storeMod from '../src/lib/store.js';
import * as service from '../src/lib/service.js';
import * as sync from '../src/lib/sync.js';
import * as seed from '../src/lib/seed.js';
import * as actions from '../src/actions.js';
import * as confluenceMod from '../src/lib/confluence.js';
import * as jiraMod from '../src/lib/jira.js';
import { onIssueEvent, onCommentEvent, reviewGate, sweep } from '../src/triggers.js';

beforeEach(() => {
  resetSite();
  kv.clear();
  storeMod.invalidate();
});

const today = '2026-12-07';
const D = (id, statement) => ({ id, statement, status: 'active', guard: deriveGuard(statement, { refDate: today }) });
const CARD = D('DEC-1', 'Never log cardholder data (card numbers, CVV, or full card payloads).');
const REDIS = D('DEC-2', 'We will not add new Redis clusters; use Postgres advisory locks.');
const verdictFor = (item, decisions = [CARD, REDIS], id = 'DEC-1') =>
  evaluate(item, decisions, { today }).verdicts.find((v) => v.decisionId === id)?.verdict || 'none';
const ms = (fn) => {
  const t = performance.now();
  const r = fn();
  return [r, performance.now() - t];
};

// ---------------------------------------------------------------- malformed and empty ADF

const ODD_DOCS = [
  null,
  undefined,
  '',
  '   ',
  'not json {',
  '{}',
  '[]',
  'null',
  '42',
  { type: 'doc' },
  { type: 'doc', content: null },
  { type: 'doc', content: [] },
  { type: 'doc', content: [null, {}, { type: 'paragraph' }, { type: 'paragraph', content: [{ type: 'text' }] }] },
  { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 } }, { type: 'decisionList', content: [{ type: 'decisionItem', attrs: {} }] }] },
  { type: 'doc', content: [{ type: 'decisionList', content: [{ type: 'decisionItem', attrs: { state: 'DECIDED' }, content: [{ type: 'text', text: '   ' }] }] }] },
  { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: {} }, { type: 'date', attrs: { timestamp: 'soon' } }, { type: 'emoji' }, { type: 'inlineCard' }, { type: 'status' }] }] },
  { type: 'doc', content: 'a string where an array belongs' },
];

test('malformed or empty ADF never throws', () => {
  for (const doc of ODD_DOCS) {
    const label = JSON.stringify(doc) ?? String(doc);
    assert.doesNotThrow(() => adfToText(doc), label);
    assert.doesNotThrow(() => extractDecisionItems(doc), label);
    assert.doesNotThrow(() => parseAdr(doc, 'ADR-001: something'), label);
    const page = { id: '1', title: 'ADR-009: Empty', body: { atlas_doc_format: { value: typeof doc === 'string' ? doc : JSON.stringify(doc ?? null) } } };
    assert.doesNotThrow(() => decisionsFromPage(page, {}), label);
    assert.deepEqual(extractDecisionItems(doc).filter((d) => !d.text), [], `no empty decisions from ${label}`);
  }
});

test('a page with no body, no title or no id is skipped, not a crash', () => {
  for (const page of [{ id: '1' }, { id: '2', body: null }, { id: '3', body: {} }, { id: '4', title: null, body: { atlas_doc_format: { value: null } } }]) {
    assert.deepEqual(decisionsFromPage(page, {}), []);
  }
});

test('Jira comments with odd bodies never throw', () => {
  const issue = { key: 'PAY-1', id: '1', fields: { project: { key: 'PAY' } } };
  for (const body of [null, '', 'Decision:', 'Decision:    ', { type: 'doc' }, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Decision:' }] }] }, ...ODD_DOCS]) {
    assert.doesNotThrow(() => decisionsFromJiraComment(issue, { id: '9', body, author: null }, {}), JSON.stringify(body) ?? String(body));
  }
});

// ---------------------------------------------------------------- tables and macros

test('a decision inside a table cell or a macro body is found; macros without a body are ignored', () => {
  const cell = (t) => ({ type: 'tableCell', content: [adf.decisions([t])] });
  const doc = {
    type: 'doc',
    content: [
      { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [adf.p('Topic')] }, { type: 'tableHeader', content: [adf.p('Decision')] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [adf.p('Card data')] }, cell('Never log cardholder data.')] }] },
      { type: 'extension', attrs: { extensionType: 'com.atlassian.confluence.macro.core', extensionKey: 'jira', parameters: { macroParams: { jqlQuery: { value: 'project = PAY' } } } } },
      { type: 'bodiedExtension', attrs: { extensionKey: 'expand' }, content: [adf.decisions(['We will not add new Redis clusters.'])] },
      { type: 'paragraph', content: [{ type: 'inlineExtension', attrs: { extensionKey: 'status' } }, { type: 'text', text: 'after a macro' }] },
      { type: 'expand', attrs: { title: 'Older' }, content: [{ type: 'nestedExpand', content: [adf.p('Nested text')] }] },
      { type: 'layoutSection', content: [{ type: 'layoutColumn', content: [adf.decisions(['Use SQS for async jobs.'])] }] },
      { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x', type: 'file' } }] },
      { type: 'codeBlock', attrs: { language: 'sql' }, content: [{ type: 'text', text: 'SELECT pan FROM cards;' }] },
    ],
  };
  const texts = extractDecisionItems(doc).map((d) => d.text);
  assert.ok(texts.includes('Never log cardholder data.'));
  assert.ok(texts.includes('We will not add new Redis clusters.'));
  assert.ok(texts.includes('Use SQS for async jobs.'));
  assert.ok(!texts.includes('Card data'), 'a plain cell is not a decision');
  assert.match(adfToText(doc), /after a macro/);
});

test('a work item whose description is a table still conflicts', () => {
  const description = {
    type: 'doc',
    content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [adf.p('Step')] }, { type: 'tableCell', content: [adf.p('Log the full card payload at INFO on gateway timeouts')] }] }] }],
  };
  assert.equal(verdictFor({ summary: 'Gateway timeout debugging', description: adfToText(description) }), 'conflict');
});

// ---------------------------------------------------------------- huge pages and work items

test('a huge Confluence page is parsed in reasonable time', () => {
  const content = [];
  for (let i = 0; i < 4000; i++) content.push(adf.p(`Paragraph ${i}: the payments team discussed retries, settlement windows and the ledger for merchant ${i}.`));
  for (let i = 0; i < 300; i++) content.push(adf.decisions([`Decision ${i}: settlement batch ${i} runs at 02:00 UTC and never on weekends.`]));
  const doc = { type: 'doc', content };
  const [items, t] = ms(() => extractDecisionItems(doc));
  assert.equal(items.length, 300);
  assert.ok(t < 2000, `extract took ${Math.round(t)} ms`);
  const [raws, t2] = ms(() => decisionsFromPage({ id: '7', title: 'Payments meeting notes', body: { atlas_doc_format: { value: JSON.stringify(doc) } } }, {}));
  assert.equal(raws.length, 300);
  assert.ok(t2 < 3000, `page took ${Math.round(t2)} ms`);
});

test('an ADR whose Decision section is enormous is derived without runaway regexes', () => {
  const long = Array.from({ length: 600 }, (_, i) => `We will not use tool${i} for service${i}, and teams must use Postgres for store${i} unless the CAB approves an exception.`).join(' ');
  const [g, t] = ms(() => deriveGuard(long, { refDate: today }));
  assert.ok(g, 'a guard object');
  assert.ok(t < 5000, `deriveGuard took ${Math.round(t)} ms on ${long.length} chars`);
  assert.doesNotThrow(() => describeGuard(g));
  const [, t2] = ms(() => toRecord({ sourceKey: 'x', statement: long }));
  assert.ok(t2 < 5000, `toRecord took ${Math.round(t2)} ms`);
});

test('pathological strings do not stall the extractor (backtracking probes)', () => {
  const probes = [
    'a'.repeat(50000),
    'never '.repeat(5000),
    'no '.repeat(5000) + 'x',
    'except for '.repeat(3000),
    '-'.repeat(20000),
    'eu-'.repeat(5000) + 'west',
    `${'(card '.repeat(3000)}`,
    'Exception: '.repeat(2000),
    'use X instead of Y, '.repeat(2000),
    `${'data stays in eu-west-1 '.repeat(1000)}no copies outside`,
  ];
  for (const p of probes) {
    const [, t] = ms(() => deriveGuard(p, { refDate: today }));
    assert.ok(t < 3000, `deriveGuard took ${Math.round(t)} ms on "${p.slice(0, 30)}…" (${p.length} chars)`);
    const [, t2] = ms(() => evaluate({ summary: p.slice(0, 255), description: p }, [CARD, REDIS], { today }));
    assert.ok(t2 < 5000, `evaluate took ${Math.round(t2)} ms on "${p.slice(0, 30)}…"`);
  }
});

test('200 KB clauses with sentence shapes repeated thousands of times are read in under a second (crash sweep)', () => {
  const big = (unit) => unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000);
  for (const p of [
    `PHI must never be written to logs ${big('unless it is ')}`,
    `Redis ${big('is x ')}only maybe`,
    `Redis ${big('is x ')}, not only`,
    `No Redis clusters ${big('except other than apart from ')}`,
    `Except for ${big('a, ')}`,
    `Except for x, ${big('no Redis, ')}`,
    big('except a, '),
  ]) {
    const [, t] = ms(() => deriveGuard(p, { refDate: today }));
    assert.ok(t < 1000, `deriveGuard took ${Math.round(t)} ms on "${p.slice(0, 40)}…"`);
  }
  // The rule at the start of a long clause is still read.
  assert.equal(verdictFor({ summary: 'Write the patient name to the logs' }, [D('DEC-1', `PHI must never be written to logs ${big('unless it is ')}`)]), 'conflict');
});

test('a 200 KB pasted plan, one long sentence repeating a decision\'s words, is checked in under a second (crash sweep, mock judge 7)', () => {
  const big = (unit) => unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000);
  const prefer = D('DEC-1', 'We prefer to keep customer data in the EU.');
  for (const unit of ['prefer to keep ', 'move keep take get ', 'migrate from x ']) {
    const decisions = [D('DEC-9', big(unit)), prefer];
    const [, t] = ms(() => evaluate({ summary: 'Share data', description: big(unit) }, decisions, { today }));
    assert.ok(t < 1000, `evaluate took ${Math.round(t)} ms on "${unit}"`);
  }
  // A real sentence still reads as moving away.
  assert.equal(verdictFor({ summary: 'Move the PIN out of application.properties into Vault' }, [D('DEC-2', 'Never keep the PIN in application.properties.')], 'DEC-2'), 'aligned');
});

test('a 200 KB decision keeps a small rule and can be recorded, checked and gated (crash sweep)', async () => {
  const big = (unit) => unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000);
  const repeated = big('No PHI in logs, except hashed MRNs. ');
  const oneWord = `No Redis, except ${big('x')}`;
  const distinct = Array.from({ length: 20000 }, (_, i) => `No lib${i}.`).join(' ').slice(0, 200_000);
  for (const s of [repeated, oneWord, distinct]) {
    const g = deriveGuard(s, { refDate: today });
    assert.ok(JSON.stringify(g).length < 20_000, `rule of ${Math.round(JSON.stringify(g).length / 1024)} KB for "${s.slice(0, 30)}…"`);
  }
  // The same exception said again is one exception.
  assert.equal(deriveGuard(repeated).exceptions.length, 1);
  // A taught word still finds room in a rule that is full.
  assert.ok(deriveGuard(distinct, { explicit: { avoid: ['thumb drive'], taught: ['thumb drive'] } }).avoid.some((t) => t.label === 'thumb drive'));
  await seedAll();
  for (const statement of [repeated, oneWord, distinct]) {
    await assert.doesNotReject(() => service.recordDecision({ statement }, { accountId: site.me }), statement.slice(0, 30));
  }
  const key = (await jiraMod.createIssue({ projectKey: 'KPAY', issueTypeId: '10001', summary: 'Write the patient name to the logs', description: adf.doc([adf.p('')]), labels: [] }, 'user')).key;
  const ev = await service.evaluateIssue(key);
  assert.ok(ev.verdicts.some((v) => v.verdict === 'conflict'));
  const gate = await reviewGate({ issue: { key }, transition: { to: { id: '10002' } }, user: { accountId: site.me } });
  assert.equal(gate.result, false, 'the open conflict holds the move');
});

test('a taught word Tenet cannot match is refused with a reason, not silently kept (crash sweep)', async () => {
  await seedAll();
  for (const phrase of ['🔥🔥', '(((', 'the of and']) {
    await assert.rejects(() => service.addAlias('DEC-1', phrase, { accountId: site.me }), /cannot match/, phrase);
  }
  // Punctuation and emoji around a word are fine.
  for (const phrase of ['thumb-drive!!!', 'ID 🪪 photos']) await assert.doesNotReject(() => service.addAlias('DEC-1', phrase, { accountId: site.me }), phrase);
  // A guardrail with no real words is refused too, and says which item (mock judge 7).
  await assert.rejects(() => service.updateGuardrail('DEC-1', { avoid: 'Redis, +)+)+)' }, { accountId: site.me }), /cannot match “\+\)\+\)\+\)”/);
  await assert.rejects(() => service.recordDecision({ statement: 'We will not add new message brokers.', avoid: 'a+)+)+)' }, { accountId: site.me }), /cannot match/);
  await assert.doesNotReject(() => service.updateGuardrail('DEC-1', { avoid: 'Redis, Valkey' }, { accountId: site.me }));
  // Try your own drops it from the rule and says why.
  const r = tryOwn({ decisions: 'We never store passport scans on shared drives.', work: 'Upload 🔥🔥 to the shared drive', aliases: { 'T-1': ['🔥🔥', 'ID photos'] } });
  assert.deepEqual(r.interpreted[0].aliases, ['ID photos']);
  assert.match(r.interpreted[0].aliasProblems[0], /cannot match “🔥🔥”/);
});

test('a 300 KB work item description is checked in reasonable time and still conflicts', () => {
  const filler = 'The gateway retries the authorisation and records the latency histogram for the merchant dashboard. ';
  const description = `${filler.repeat(1500)}Log the full card payload at INFO so on-call can replay it. ${filler.repeat(1500)}`;
  const [v, t] = ms(() => verdictFor({ summary: 'Gateway timeouts', description }));
  assert.equal(v, 'conflict');
  assert.ok(t < 8000, `evaluate took ${Math.round(t)} ms on ${description.length} chars`);
  const [, t2] = ms(() => nearest({ summary: 'Gateway timeouts', description }, [CARD, REDIS], { today }));
  assert.ok(t2 < 8000, `nearest took ${Math.round(t2)} ms`);
  assert.doesNotThrow(() => suggestAlias({ summary: 'Gateway timeouts', description }, CARD));
});

// ---------------------------------------------------------------- other languages and odd characters

test('non-English decisions and work items never crash, and never read as aligned', () => {
  const decisions = [
    CARD,
    REDIS,
    D('DEC-3', 'Kartendaten (PAN, CVV) dürfen niemals protokolliert werden.'),
    D('DEC-4', '禁止在日志中记录完整的卡号或CVV。'),
    D('DEC-5', 'カード番号をログに出力しないこと。'),
    D('DEC-6', 'يجب عدم تسجيل بيانات حامل البطاقة.'),
    D('DEC-7', 'Ne jamais journaliser les données de carte (PAN, CVV). 🚫💳'),
  ];
  const items = [
    { summary: 'Protokolliere die vollständige Kartennummer bei Timeouts', description: 'Für das Debugging.' },
    { summary: '在网关超时时记录完整的卡号', description: '方便排查问题。' },
    { summary: 'タイムアウト時にカード番号をログに出す' },
    { summary: 'سجل رقم البطاقة الكامل عند انتهاء المهلة' },
    { summary: 'Journaliser le PAN complet 💳 lors des timeouts' },
    { summary: 'Log full card payload 💳 on gateway timeouts', description: 'Für das Debugging. 用于调试。' },
    { summary: 'Log​full card payload\u0000on timeouts', description: '😀‮ reversed ‬ text' },
    { summary: 'é combining marks: café caché', description: '﻿BOM at start' },
  ];
  for (const item of items) {
    let r;
    assert.doesNotThrow(() => {
      r = evaluate(item, decisions, { today });
    }, item.summary);
    // None of these work items follows a card-data decision, so none may read as aligned with one.
    for (const v of r.verdicts) assert.notEqual(v.verdict, 'aligned', `${item.summary} → ${v.decisionId} aligned`);
    assert.doesNotThrow(() => nearest(item, decisions, { today }));
    for (const d of decisions) assert.doesNotThrow(() => suggestAlias(item, d));
  }
  assert.doesNotThrow(() => search('Kartendaten 卡号 💳', decisions));
  // English rule, English words inside a mixed-language ticket: still a conflict.
  assert.equal(verdictFor(items[5], decisions), 'conflict');
});

test('odd work item fields: missing summary, null description, bad due dates, odd labels', () => {
  const freeze = D('DEC-9', 'Change freeze from Dec 18 to Jan 5: no production deploys.');
  const odd = [
    {},
    { summary: null, description: null },
    { summary: '', description: '' },
    { summary: 'Release checkout', dueDate: 'not-a-date' },
    { summary: 'Release checkout', dueDate: '2026-02-30' },
    { summary: 'Release checkout', dueDate: '' },
    { summary: 'Release checkout', labels: null, components: null },
    { summary: 'Release checkout', labels: [null, 42, 'agent-ready'] },
  ];
  for (const item of odd) assert.doesNotThrow(() => evaluate(item, [CARD, REDIS, freeze], { today }), JSON.stringify(item));
});

// ---------------------------------------------------------------- decisions with no rule

test('a decision with no rule is never aligned (or in conflict) with anything', () => {
  const vague = [
    D('DEC-11', 'We value craftsmanship and ownership.'),
    D('DEC-12', 'Discussed the roadmap; nothing decided yet.'),
    D('DEC-13', ''),
    D('DEC-14', '◇'),
    D('DEC-15', '   '),
    { id: 'DEC-16', statement: 'No guard at all', status: 'active' },
    { id: 'DEC-17', statement: 'Guard is null', status: 'active', guard: null },
  ];
  const items = [{ summary: 'Log full card payload on gateway timeouts' }, { summary: 'We value craftsmanship: refactor the ledger' }, { summary: 'Ownership of the roadmap' }];
  for (const item of items) {
    let r;
    assert.doesNotThrow(() => {
      r = evaluate(item, [...vague, CARD], { today });
    }, item.summary);
    for (const v of r.verdicts.filter((x) => vague.some((d) => d.id === x.decisionId))) {
      assert.ok(!['aligned', 'conflict'].includes(v.verdict), `${item.summary} → ${v.decisionId} ${v.verdict}`);
    }
  }
  assert.equal(verdictFor({ summary: 'Log full card payload on gateway timeouts' }, [...vague, CARD]), 'conflict', 'vague neighbours do not hide a real conflict');
});

test('Try your own with empty, huge or odd input answers with a message, not a crash', async () => {
  const cases = [
    { decisions: '', work: '' },
    { decisions: '\n\n\n', work: 'Log the full card payload' },
    { decisions: 'Never log cardholder data.', work: '' },
    { decisions: '◇ ◇ ◇', work: '💳💳💳' },
    { decisions: 'Kartendaten niemals protokollieren.', work: 'Kartennummer protokollieren' },
    { decisions: `${'Never log cardholder data.\n'.repeat(500)}`, work: 'Log the full card payload'.repeat(2000) },
    { decisions: null, work: null },
    { decisions: 'Never log cardholder data.', work: 'Log the card payload', dueDate: 'tomorrow', aliases: { 1: ['payload'], x: null } },
  ];
  for (const c of cases) {
    await assert.doesNotReject(async () => tryOwn(c), JSON.stringify(c).slice(0, 80));
  }
});

// ---------------------------------------------------------------- the fake site: sync, deleted work items

async function seedAll() {
  await seed.stepDecisions();
  await seed.stepWorkItems({ accountId: site.me });
  await seed.stepIndex();
}

function addPage(spaceId, title, value, labels = ['decision']) {
  const id = String(++site.seq.page);
  site.pages.set(id, { id, title, spaceId, version: { number: 1 }, body: value === undefined ? undefined : { atlas_doc_format: { value } }, labels, _links: { webui: `/spaces/X/pages/${id}` } });
  return id;
}

test('Confluence sync survives empty, huge, macro-only and broken pages, and keeps the good ones', async () => {
  const space = await confluenceMod.createSpace({ key: 'ODD', name: 'Odd pages' });
  await storeMod.saveSettings({ watchedSpaces: ['ODD'] });
  addPage(space.id, 'Empty page', '{"type":"doc","version":1,"content":[]}');
  addPage(space.id, 'No body', undefined);
  addPage(space.id, 'Broken ADF', '{"type":"doc","content":[{"type":"paragraph"');
  addPage(space.id, 'ADR-099: Macro only', JSON.stringify({ type: 'doc', content: [{ type: 'extension', attrs: { extensionKey: 'toc' } }] }));
  const huge = { type: 'doc', content: [...Array.from({ length: 3000 }, (_, i) => adf.p(`Line ${i} of the payments handbook.`)), adf.decisions(['Never log cardholder data (card numbers, CVV).'])] };
  addPage(space.id, 'Payments handbook', JSON.stringify(huge));
  addPage(space.id, 'Mixed languages', JSON.stringify({ type: 'doc', content: [adf.decisions(['Kartendaten dürfen niemals protokolliert werden.', '我们不再新增 Redis 集群。', 'We will not add new Redis clusters.'])] }));
  let res;
  await assert.doesNotReject(async () => {
    res = await sync.syncConfluence({ full: true });
  });
  assert.equal(res.available, true);
  const all = await storeMod.listDecisions({ fresh: true });
  assert.ok(all.some((d) => /Never log cardholder data/.test(d.statement)), 'the decision at the end of the huge page');
  assert.ok(all.some((d) => /Redis clusters/.test(d.statement)));
  assert.ok(all.some((d) => /Kartendaten/.test(d.statement)), 'non-English decisions are kept (they show as "no rule yet")');
});

test('a deleted work item: actions answer with an error, triggers and the gate stay contained', async () => {
  await seedAll();
  const key = 'KPAY-1';
  site.issues.delete(key);
  const ctx = { context: { accountId: site.me } };
  for (const [name, call] of [
    ['check-work-item', () => actions.checkWorkItem({ issueKey: key, ...ctx })],
    ['get-work-brief', () => actions.getWorkBrief({ issueKey: key, ...ctx })],
    ['check-plan', () => actions.checkPlan({ plan: 'Log the card payload', issueKey: key, ...ctx })],
    ['add-alias', () => actions.addAlias({ decisionId: 'DEC-1', phrase: 'payload dump', issueKey: key, ...ctx })],
    ['record-decision', () => actions.recordDecision({ statement: 'We will retry at most twice.', issueKey: key, ...ctx })],
  ]) {
    let out;
    await assert.doesNotReject(async () => {
      out = await call();
    }, name);
    assert.ok(out && typeof out === 'object', `${name} answers`);
  }
  await assert.doesNotReject(() => onIssueEvent({ issue: { key } }));
  await assert.doesNotReject(() => onIssueEvent({ issue: { key }, changelog: { items: [{ field: 'status', fromString: 'To Do', toString: 'Done' }] } }));
  await assert.doesNotReject(() => onCommentEvent({ issue: { key }, comment: { id: '1', body: adf.doc([adf.p('Decision: never use MongoDB.')]) } }));
  let gate;
  await assert.doesNotReject(async () => {
    gate = await reviewGate({ issue: { key }, transition: { to: { id: '10002' } }, user: { accountId: site.me } });
  });
  assert.equal(gate.result, true, 'Tenet never locks a team out on its own errors');
  await assert.doesNotReject(() => service.collectEvidence({ projectKey: 'KPAY', accountId: site.me }));
});

test('the sweep goes on when a work item disappears or cannot be checked mid-run', async () => {
  await seedAll();
  // Decisions changed, so the sweep re-checks open work; one work item vanishes after the search.
  await storeMod.setMeta('decisionsChangedAt', new Date(Date.now() + 1000).toISOString());
  const gone = site.issues.get('KPAY-3');
  gone.fields.description = { type: 'doc', content: 'broken: not an array' };
  site.issues.get('KPAY-4').fields.summary = null;
  site.issues.get('KPAY-5').fields.components = [null, { name: 'checkout' }];
  site.issues.get('KPAY-6').fields.labels = 'not-a-list';
  for (const i of site.issues.values()) i.properties = {};
  await assert.doesNotReject(() => sweep());
  assert.ok(await storeMod.getMeta('lastSweepAt'), 'the sweep finished and recorded itself');
  assert.equal(site.issues.get('KPAY-14').properties.tenet?.conflictCount, 1, 'work items after the odd ones were re-checked');
  assert.equal(site.issues.get('KPAY-5').properties.tenet?.conflictCount, 1, 'the odd one still gets its verdict');
});

test('a work item with an odd description is checked, and its conflicts are not lost', async () => {
  await seedAll();
  const i = site.issues.get('KPAY-1');
  i.fields.description = {
    type: 'doc',
    content: [
      { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [adf.p('Log the full card payload at INFO.')] }] }] },
      { type: 'extension', attrs: { extensionKey: 'jira-chart' } },
      { type: 'paragraph', content: [{ type: 'text' }, null, { type: 'emoji', attrs: { shortName: ':card:' } }] },
    ],
  };
  let ev;
  await assert.doesNotReject(async () => {
    ev = await service.evaluateIssue('KPAY-1');
  });
  assert.equal(ev.counts.conflict, 1);
});
