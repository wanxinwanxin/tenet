// Change-control evidence pack: a dated record, per project and period, of which team decisions
// each change was checked against, what Tenet found, and how people resolved it. Tenet collects
// evidence for change-control reviews; it does not make anyone compliant.

import { adf } from '../engine/adf.js';

const cell = (content, header = false) => ({
  type: header ? 'tableHeader' : 'tableCell',
  content: [typeof content === 'string' || Array.isArray(content) ? adf.p(...[].concat(content)) : content],
});
const table = (head, rows) => ({
  type: 'table',
  attrs: { isNumberColumnEnabled: false, layout: 'default' },
  content: [{ type: 'tableRow', content: head.map((h) => cell(h, true)) }, ...rows.map((r) => ({ type: 'tableRow', content: r.map((c) => cell(c || '—')) }))],
});
const day = (iso) => (iso ? String(iso).slice(0, 16).replace('T', ' ') : '—');
const who = (acc) => (acc ? [adf.mention(acc)] : ['—']);

/** Totals shown at the top of the page and returned to agents. */
export function evidenceTotals(model) {
  const t = { workItems: model.items.length, withConflicts: 0, exceptions: 0, notRelevant: 0, openConflicts: 0, reachedDoneWithOpenConflicts: 0, gateBlocks: 0, notChecked: 0, agentChecks: 0, agentBriefs: 0 };
  for (const i of model.items) {
    if (i.conflicts.length || i.acknowledgements.some((a) => a.verdict === 'conflict')) t.withConflicts += 1;
    t.exceptions += i.acknowledgements.filter((a) => a.kind === 'exception').length;
    t.notRelevant += i.acknowledgements.filter((a) => a.kind === 'not-relevant').length;
    t.openConflicts += i.openConflicts;
    t.reachedDoneWithOpenConflicts += i.transitions.filter((h) => h.toCategory === 'done' && h.openConflicts > 0).length;
    t.gateBlocks += i.blocks.filter((b) => b.kind !== 'not-checked').length;
    t.notChecked += i.blocks.filter((b) => b.kind === 'not-checked').length;
    t.agentChecks += i.receipts.length;
    if (i.brief) t.agentBriefs += 1;
  }
  return t;
}

/** The Confluence page (ADF) for an evidence model built by service.collectEvidence. */
export function evidenceDoc(model) {
  const t = evidenceTotals(model);
  const byId = new Map(model.decisions.map((d) => [d.id, d]));
  const decLabel = (id) => (byId.get(id)?.alias ? `${id} (${byId.get(id).alias})` : id);
  const content = [
    adf.panel('info', [
      adf.p(adf.strong('Change-control evidence collected by Tenet'), ` for ${model.project}, ${model.from} to ${model.to}.`),
      adf.p(`Generated ${day(model.generatedAt)} UTC by `, ...who(model.generatedBy), '. Each work item below was checked against the team decisions recorded in Confluence and Jira; the record shows what was found, who resolved it, how and when.'),
      adf.p('This page supports a change-control review. It is a record of checks and decisions, not an attestation that anything is compliant.'),
    ]),
    adf.h(2, 'Summary'),
    table(
      ['Work items checked', 'With conflicts', 'Exceptions logged', 'Marked not relevant', 'Conflicts still open', 'Reached Done with open conflicts', 'Review-gate blocks', 'Transitions not checked', 'Agent checks', 'Agent briefs'],
      [[String(t.workItems), String(t.withConflicts), String(t.exceptions), String(t.notRelevant), String(t.openConflicts), String(t.reachedDoneWithOpenConflicts), String(t.gateBlocks), String(t.notChecked), String(t.agentChecks), String(t.agentBriefs)]]
    ),
    adf.h(2, 'Work items'),
    table(
      ['Work item', 'Status', 'Decisions checked', 'Conflicts', 'Resolution', 'Agent checks'],
      model.items.map((i) => [
        [adf.link(i.key, i.url), ` ${i.summary}`],
        i.status || '—',
        i.decisions.map((d) => `${decLabel(d.id)}: ${d.verdict}`).join('; ') || '—',
        i.conflicts.map(decLabel).join(', ') || '—',
        i.acknowledgements.length
          ? i.acknowledgements.map((a) => `${a.kind === 'exception' ? 'Exception' : 'Not relevant'} (${decLabel(a.decisionId)}): ${a.reason || 'no reason'}`).join('; ')
          : i.openConflicts
            ? 'Open'
            : i.conflicts.length
              ? 'Open'
              : i.checks?.length
                ? `No conflict; to confirm: ${i.checks.map(decLabel).join(', ')}`
                : 'No conflict',
        i.receipts.length ? i.receipts.map((r) => `${r.agent || r.via} ${r.tool}${r.version ? ` v${r.version}` : ''}: ${r.counts?.conflict ? `${r.counts.conflict} conflict` : 'passed'}`).join('; ') : '—',
      ])
    ),
  ];

  const acks = model.items.flatMap((i) => i.acknowledgements.map((a) => ({ ...a, key: i.key, url: i.url })));
  content.push(adf.h(2, 'Exceptions and acknowledgements'));
  content.push(
    acks.length
      ? table(['When', 'Work item', 'Decision', 'Kind', 'Reason', 'By'], acks.map((a) => [day(a.at), [adf.link(a.key, a.url)], decLabel(a.decisionId), a.kind === 'exception' ? 'Exception' : 'Not relevant', a.reason || '—', who(a.by)]))
      : adf.p('None in this period.')
  );

  const gates = model.items.flatMap((i) => [
    ...i.blocks.map((b) =>
      b.kind === 'not-checked'
        ? { at: b.at, key: i.key, url: i.url, what: `Not checked: move to ${b.toName || b.to || 'review/done'} allowed`, detail: `Tenet could not check it: ${b.error || 'unknown error'}`, by: b.by }
        : { at: b.at, key: i.key, url: i.url, what: `Blocked move to ${b.toName || b.to || 'review/done'}`, detail: (b.conflictIds || []).map(decLabel).join(', '), by: b.by }
    ),
    ...i.transitions.map((h) => ({ at: h.at, key: i.key, url: i.url, what: `${h.from || '?'} → ${h.to || '?'}`, detail: h.openConflicts ? `${h.openConflicts} open conflict(s) at the time` : 'no open conflicts', by: h.by })),
  ]);
  gates.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  content.push(adf.h(2, 'Review gate and status changes'));
  content.push(gates.length ? table(['When', 'Work item', 'Event', 'Detail', 'By'], gates.map((g) => [day(g.at), [adf.link(g.key, g.url)], g.what, g.detail || '—', who(g.by)])) : adf.p('None recorded in this period.'));

  const receipts = model.items.flatMap((i) => i.receipts.map((r) => ({ ...r, key: i.key, url: i.url })));
  content.push(adf.h(2, 'Agent checks'));
  content.push(
    receipts.length
      ? table(['When', 'Work item', 'Agent', 'Tool', 'Result', 'Decisions in conflict'], receipts.map((r) => [day(r.at), [adf.link(r.key, r.url)], r.agent || r.via || 'Agent', `${r.tool}${r.version ? ` v${r.version}` : ''}`, r.counts?.conflict ? `${r.counts.conflict} conflict(s)` : 'passed', (r.conflictIds || []).map(decLabel).join(', ') || '—']))
      : adf.p('No agent checks in this period.')
  );

  content.push(adf.h(2, 'Decisions in force'));
  content.push(
    table(
      ['Decision', 'Statement', 'Owner', 'Status', 'Source'],
      model.decisions.map((d) => [decLabel(d.id), d.statement, d.ownerLabel || (d.owner?.accountId ? who(d.owner.accountId) : '—'), d.status, d.source?.url ? [adf.link(d.source.title || 'source', d.source.url)] : '—'])
    )
  );
  content.push(adf.h(2, 'How this record was produced'));
  content.push(
    adf.bullets([
      'Decisions are read from Confluence (ADR pages and ◇ decision elements) and Jira (“Decision:” comments), or recorded through Tenet.',
      'Each work item is checked when it is created or edited, and again when decisions change. Every verdict quotes the text that triggered it.',
      'Acknowledgements, exceptions, review-gate blocks, status changes and agent checks are recorded by Tenet as they happen. If Tenet itself fails during a transition, the transition is allowed and listed here as “not checked”.',
      'Checks are deterministic and literal: they can miss conflicts phrased in words a decision does not use. Treat this record as evidence of the checks performed, not as proof that no conflict exists.',
    ])
  );
  return adf.doc(content);
}
