// The Tenet page in Jira (Apps → Tenet): overview, decision register, work at risk,
// agent connections and settings.
import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  CodeBlock,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Label,
  Link,
  List,
  ListItem,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  ProgressTracker,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  Toggle,
  User,
  useProductContext,
} from '@forge/react';
import { rovo } from '@forge/bridge';
import { call, Card, Evidence, NearMisses, Row, StatusLozenge, VerdictLozenge, fmtDate, tileStyle, AGENT, RULE_FROM, readWithRovoPrompt, appliesToText } from './shared.jsx';

// ---------------------------------------------------------------- Overview

function Tile({ label, value, tone, hint }) {
  return (
    <Box xcss={tileStyle}>
      <Stack space="space.050">
        <Text size="small" color="color.text.subtle">
          {label}
        </Text>
        <Inline space="space.100" alignBlock="center">
          <Heading size="large">{value === null || value === undefined ? '–' : String(value)}</Heading>
          {tone ? <Lozenge appearance={tone.appearance}>{tone.label}</Lozenge> : null}
        </Inline>
        {hint ? (
          <Text size="small" color="color.text.subtlest">
            {hint}
          </Text>
        ) : null}
      </Stack>
    </Box>
  );
}

const SEED_STEPS = [
  { id: 'decisions', label: 'Decisions in Confluence', fn: 'seed.decisions' },
  { id: 'workItems', label: 'Jira work items', fn: 'seed.workItems' },
  { id: 'index', label: 'Check every work item', fn: 'seed.index' },
];

function SampleLoader({ onDone }) {
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState(-1);
  const [error, setError] = useState(null);
  const [results, setResults] = useState(null);
  const [projects, setProjects] = useState(null);

  const run = async (projectKey = null) => {
    setRunning(true);
    setError(null);
    try {
      for (let i = 0; i < SEED_STEPS.length; i++) {
        setStage(i);
        // Each step works in batches that fit the function time limit; repeat until done.
        let out = { done: false };
        let attempts = 0;
        while (out.done === false && attempts < 8) {
          attempts += 1;
          try {
            out = await call(SEED_STEPS[i].fn, { projectKey });
          } catch (e) {
            if (attempts >= 3 || /admin/i.test(e.message)) throw e;
            out = { done: false };
          }
        }
        if (out.done === false) throw new Error(`“${SEED_STEPS[i].label}” did not finish. Click Load again to continue where it stopped.`);
        if (SEED_STEPS[i].id === 'index') setResults(out.results);
      }
      setStage(SEED_STEPS.length);
      onDone();
    } catch (e) {
      setError(e.message);
      if (stage <= 1 || /project/i.test(e.message)) {
        try {
          setProjects(await call('projects.list'));
        } catch {
          /* ignore */
        }
      }
    } finally {
      setRunning(false);
    }
  };

  const items = SEED_STEPS.map((s, i) => ({
    id: s.id,
    label: s.label,
    percentageComplete: stage > i ? 100 : stage === i ? 50 : 0,
    status: stage > i ? 'visited' : stage === i ? 'current' : 'unvisited',
  }));

  return (
    <Card>
      <Stack space="space.150">
        <Heading size="small">See Tenet work in two minutes</Heading>
        <Text>
          Load <Strong>Kestrel Payments</Strong>, a sample team: a Confluence space with ADR pages and meeting notes that contain ◇ decisions, and a
          Jira project (KPAY) with 14 work items. Some of them break a decision. Tenet finds which.
        </Text>
        {stage >= 0 ? <ProgressTracker items={items} /> : null}
        {error ? (
          <SectionMessage appearance="warning" title="One step did not finish">
            <Text>{error}</Text>
            {projects?.length ? <Text>Pick an existing project for the sample work items instead:</Text> : null}
            {projects?.length ? (
              <Inline space="space.100" shouldWrap>
                {projects.slice(0, 8).map((p) => (
                  <Button key={p.key} spacing="compact" onClick={() => run(p.key)}>
                    {p.key}
                  </Button>
                ))}
              </Inline>
            ) : null}
          </SectionMessage>
        ) : null}
        {results ? (
          <Stack space="space.050">
            {results.map((r) => (
              <Row key={r.key}>
                <VerdictLozenge verdict={r.top === 'clear' ? 'related' : r.top} />
                <Text>
                  <Strong>{r.key}</Strong> {r.summary}
                </Text>
              </Row>
            ))}
          </Stack>
        ) : null}
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={running} onClick={() => run(null)}>
            {running ? 'Loading…' : stage >= SEED_STEPS.length ? 'Load again' : 'Load the sample team'}
          </Button>
        </Inline>
      </Stack>
    </Card>
  );
}

// Starter guardrails for regulated payments teams, installed as ordinary decisions to adapt.
function StarterPacks({ onDone }) {
  const [packs, setPacks] = useState(null);
  const [spaceKey, setSpaceKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const load = () => call('packs.list').then(setPacks).catch(() => setPacks([]));
  useEffect(() => {
    load();
  }, []);
  if (!packs?.length) return null;
  const install = async (key) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await call('packs.install', { key, spaceKey: spaceKey.trim() || null });
      setMsg({ ok: true, text: `Added ${r.decisions} starter guardrails${r.page ? ' on a Confluence page' : ''}. Review them on the Decisions tab and assign owners.`, url: r.page?.url });
      load();
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack space="space.100">
      <Heading size="small">Starter guardrails</Heading>
      {packs.map((p) => (
        <Box key={p.key} xcss={tileStyle}>
          <Stack space="space.075">
            <Row>
              <Text weight="bold">{p.title}</Text>
              <Lozenge>{`${p.count} decisions`}</Lozenge>
              {p.installed ? <Lozenge appearance="success">Added</Lozenge> : null}
            </Row>
            <Text size="small">{p.intro}</Text>
            <Inline space="space.100" alignBlock="end">
              <Stack space="space.050">
                <Label labelFor={`pack-space-${p.key}`}>Confluence space key (optional)</Label>
                <Textfield id={`pack-space-${p.key}`} value={spaceKey} placeholder="the sample space" onChange={(e) => setSpaceKey(e.target.value)} />
              </Stack>
              <Button isDisabled={busy} onClick={() => install(p.key)}>
                {busy ? 'Adding…' : p.installed ? 'Add again (keeps your edits)' : 'Add to this site'}
              </Button>
            </Inline>
          </Stack>
        </Box>
      ))}
      {msg ? (
        <SectionMessage appearance={msg.ok ? 'success' : 'error'}>
          <Text>{msg.text}</Text>
          {msg.url ? (
            <Link href={msg.url} openNewTab>
              Open the page
            </Link>
          ) : null}
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

function Overview({ ov, reload, info, goTo }) {
  const [syncing, setSyncing] = useState(false);
  const [msg, setMsg] = useState(null);
  const syncNow = async () => {
    setSyncing(true);
    try {
      const r = await call('sync.now');
      setMsg(`Synced ${r.confluence.pages || 0} Confluence pages and ${r.jira.issues || 0} Jira work items with decision comments. Re-checked ${r.recheck.checked} open work items.`);
      reload();
    } catch (e) {
      setMsg(e.message);
    } finally {
      setSyncing(false);
    }
  };
  const d = ov.decisions;
  const w = ov.workItems;
  const seeded = Boolean(ov.settings?.sample?.seededAt);
  return (
    <Stack space="space.200">
      <Text>
        Tenet reads the decisions your team writes down (ADR pages, ◇ decisions in Confluence, “Decision:” comments in Jira) and checks
        every work item, Rovo conversation and coding-agent plan against them.
      </Text>
      <Inline space="space.150" shouldWrap>
        <Tile label="Active decisions" value={d.active} hint={`${d.bySource.confluence} Confluence · ${d.bySource.jira} Jira · ${d.bySource.recorded} recorded`} />
        <Tile label="Work items in conflict" value={w.conflicts} tone={w.conflicts ? { label: 'Act', appearance: 'removed' } : null} hint="open, breaking a decision" />
        <Tile label="Work items to check" value={w.checks} tone={w.checks ? { label: 'Review', appearance: 'moved' } : null} hint="touch a constrained area" />
        <Tile label="Due for review" value={d.stale} hint={`${d.superseded} superseded kept as history`} />
      </Inline>
      {ov.upcomingFreezes?.length ? (
        <SectionMessage appearance="information" title="Change freeze">
          {ov.upcomingFreezes.map((f) => (
            <Text key={f.id}>{`${f.id}: ${fmtDate(f.window.from)} – ${fmtDate(f.window.until)}. Tenet flags release work due inside it.`}</Text>
          ))}
        </SectionMessage>
      ) : null}
      {!seeded && d.total === 0 && ov.isAdmin ? <SampleLoader onDone={reload} /> : null}
      {!seeded && d.total === 0 && !ov.isAdmin ? (
        <SectionMessage appearance="information" title="No decisions yet">
          <Text>Ask a Jira admin to load the sample team, or add ◇ decisions or ADR pages in Confluence and click Sync decisions now.</Text>
        </SectionMessage>
      ) : null}
      {seeded || d.total > 0 ? (
        <Inline space="space.100" shouldWrap>
          <Button appearance="primary" onClick={() => goTo(3)}>
            Review work at risk
          </Button>
          <Button onClick={() => rovo.open({ ...AGENT, prompt: 'Which open work items conflict with our team decisions?' })}>Ask Tenet in Rovo</Button>
          <Button iconBefore="refresh" isDisabled={syncing} onClick={syncNow}>
            {syncing ? 'Syncing…' : 'Sync decisions now'}
          </Button>
          {info?.siteUrl ? (
            <Link href={`${info.siteUrl}/issues/?jql=${encodeURIComponent('tenetConflicts > 0 ORDER BY updated DESC')}`} openNewTab>
              JQL: tenetConflicts &gt; 0
            </Link>
          ) : null}
        </Inline>
      ) : null}
      {msg ? (
        <SectionMessage appearance="information">
          <Text>{msg}</Text>
        </SectionMessage>
      ) : null}
      {seeded && ov.isAdmin ? <SampleLoader onDone={reload} /> : null}
      {ov.isAdmin ? <StarterPacks onDone={reload} /> : null}
      <Stack space="space.100">
        <Heading size="small">Recent activity</Heading>
        {ov.activity?.length ? (
          ov.activity.map((a, i) => (
            <Row key={i}>
              <Text size="small" color="color.text.subtle">
                {fmtDate(a.at)}
              </Text>
              <Text size="small">{a.decisionId ? `${a.decisionId}: ${a.title}${a.via ? ` (via ${a.via})` : ''}` : a.title}</Text>
            </Row>
          ))
        ) : (
          <Text color="color.text.subtle">Nothing yet.</Text>
        )}
      </Stack>
      <Text size="small" color="color.text.subtlest">{`Last sync ${ov.lastSync ? fmtDate(ov.lastSync) : 'never'} · Confluence ${ov.confluence ? 'connected' : 'not available on this site'}`}</Text>
    </Stack>
  );
}

// ---------------------------------------------------------------- Decisions

function DecisionModal({ id, onClose, onChanged, siteUrl }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const [edit, setEdit] = useState(null);
  const [orig, setOrig] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    call('decision.detail', { id })
      .then((x) => {
        setD(x);
        const e = { avoid: x.avoid.join(', '), prefer: x.prefer.join(', '), appliesTo: [...(x.scope?.projects || []), ...(x.scope?.components || [])].join(', ') };
        setEdit(e);
        setOrig(e);
      })
      .catch((e) => setError(e.message));
  }, [id]);
  const save = async () => {
    setSaving(true);
    try {
      // Send only what changed; "replace" only applies to the avoid/prefer lists.
      const patch = { id };
      if (edit.avoid !== orig.avoid) patch.avoid = edit.avoid;
      if (edit.prefer !== orig.prefer) patch.prefer = edit.prefer;
      if (edit.appliesTo !== orig.appliesTo) patch.appliesTo = edit.appliesTo;
      if (patch.avoid !== undefined || patch.prefer !== undefined) {
        patch.replace = true;
        if (patch.avoid === undefined) patch.avoid = edit.avoid;
        if (patch.prefer === undefined) patch.prefer = edit.prefer;
      }
      if (Object.keys(patch).length === 1) {
        onClose();
        return;
      }
      await call('decision.update', patch);
      onChanged();
      onClose();
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  };
  return (
    <Modal onClose={onClose} width="large">
      <ModalHeader>
        <ModalTitle>{d ? `${d.id}${d.alias ? ` · ${d.alias}` : ''}` : id}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        {!d && !error ? <Spinner /> : null}
        {error ? (
          <SectionMessage appearance="error">
            <Text>{error}</Text>
          </SectionMessage>
        ) : null}
        {d ? (
          <Stack space="space.200">
            <Row>
              <StatusLozenge status={d.status} />
              <Lozenge appearance="information">{d.kind}</Lozenge>
              {d.stale ? <Lozenge appearance="moved">Review due</Lozenge> : null}
            </Row>
            <Heading size="small">{d.statement}</Heading>
            {d.rationale ? <Text>{d.rationale}</Text> : null}
            <Inline space="space.100" alignBlock="center" shouldWrap>
              {d.owner?.accountId ? <User accountId={d.owner.accountId} /> : null}
              <Text size="small" color="color.text.subtle">{`Decided ${fmtDate(d.decidedAt)}${d.reviewBy ? ` · review by ${fmtDate(d.reviewBy)}` : ''}`}</Text>
              {d.source?.url ? (
                <Link href={d.source.url} openNewTab>
                  {d.source.title || 'Source'}
                </Link>
              ) : null}
            </Inline>
            <Text size="small">{appliesToText(d.appliesTo)}</Text>
            {d.supersededBy ? <Text>{`Superseded by ${d.supersededBy.id}: ${d.supersededBy.title || ''}`}</Text> : null}
            {d.supersedes?.length ? <Text>{`Supersedes ${d.supersedes.map((s) => `${s.id} (${s.title || ''})`).join(', ')}`}</Text> : null}
            <Stack space="space.100">
              <Heading size="xsmall">Guardrail</Heading>
              {d.guardrail ? (
                <Stack space="space.025">
                  <Text>{d.guardrail}</Text>
                  <Text size="small" color="color.text.subtle">
                    {RULE_FROM[d.ruleFrom] || ''}
                  </Text>
                </Stack>
              ) : (
                <SectionMessage appearance="warning" title="Tenet could not read a rule from this wording">
                  <Text>Tenet will not flag work against it until it has one. Ask Rovo to read it (you confirm before anything is saved), or add what it rules out or prefers below.</Text>
                </SectionMessage>
              )}
              <Inline space="space.100">
                <Button spacing="compact" onClick={() => rovo.open({ ...AGENT, prompt: readWithRovoPrompt(d.id) })}>
                  {d.guardrail ? 'Ask Rovo to widen this rule' : 'Ask Rovo to read it'}
                </Button>
              </Inline>
              <Inline space="space.100" grow="fill">
                <Stack space="space.050">
                  <Label labelFor="avoid">Rules out</Label>
                  <Textfield id="avoid" value={edit.avoid} onChange={(e) => setEdit({ ...edit, avoid: e.target.value })} />
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="prefer">Prefers</Label>
                  <Textfield id="prefer" value={edit.prefer} onChange={(e) => setEdit({ ...edit, prefer: e.target.value })} />
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="applies">Applies to (projects/components)</Label>
                  <Textfield id="applies" value={edit.appliesTo} placeholder="everywhere" onChange={(e) => setEdit({ ...edit, appliesTo: e.target.value })} />
                </Stack>
              </Inline>
            </Stack>
            <Stack space="space.100">
              <Heading size="xsmall">{`Work items it affects (${d.impacted.length})`}</Heading>
              {d.impacted.length ? (
                d.impacted.map((i) => (
                  <Row key={i.key}>
                    <VerdictLozenge verdict={i.verdict === 'conflict' ? 'conflict' : 'check'} />
                    {siteUrl ? (
                      <Link href={`${siteUrl}/browse/${i.key}`} openNewTab>
                        {i.key}
                      </Link>
                    ) : (
                      <Text>{i.key}</Text>
                    )}
                    <Text>{i.summary}</Text>
                  </Row>
                ))
              ) : (
                <Text color="color.text.subtle">None right now.</Text>
              )}
            </Stack>
          </Stack>
        ) : null}
      </ModalBody>
      <ModalFooter>
        <ButtonGroup>
          <Button appearance="subtle" onClick={onClose}>
            Close
          </Button>
          {d && d.canEdit ? (
            <Button appearance="primary" isDisabled={saving} onClick={save}>
              {saving ? 'Saving…' : 'Save guardrail'}
            </Button>
          ) : null}
        </ButtonGroup>
      </ModalFooter>
    </Modal>
  );
}

function Decisions({ siteUrl }) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    try {
      setRows(await call('decisions.list', { query: query.trim() || null, includeHistory: true }));
    } catch (e) {
      setError(e.message);
    }
  }, [query]);
  useEffect(() => {
    load();
  }, [load]);
  const head = {
    cells: [
      { key: 'id', content: 'ID', isSortable: true, width: 8 },
      { key: 'decision', content: 'Decision', width: 42 },
      { key: 'guard', content: 'Guardrail', width: 26 },
      { key: 'status', content: 'Status', isSortable: true, width: 10 },
      { key: 'decided', content: 'Recorded', isSortable: true, width: 10 },
      { key: 'open', content: '', width: 4 },
    ],
  };
  const noRule = (rows || []).filter((d) => !d.guardrail && d.status === 'active' && d.kind !== 'freeze');
  const tableRows = (rows || []).map((d) => ({
    key: d.id,
    cells: [
      { key: Number(d.id.replace(/\D/g, '')), content: <Text weight="bold">{d.alias ? `${d.id} ${d.alias}` : d.id}</Text> },
      {
        key: 'decision',
        content: (
          <Stack space="space.025">
            <Text>{d.statement}</Text>
            {d.source?.url ? (
              <Link href={d.source.url} openNewTab>
                {d.source.title || 'source'}
              </Link>
            ) : (
              <Text size="small" color="color.text.subtle">
                {d.source?.type || ''}
              </Text>
            )}
            <Text size="small" color="color.text.subtle">{`Applies to: ${d.appliesTo?.text || 'not set'}`}</Text>
          </Stack>
        ),
      },
      {
        key: 'guard',
        content: d.guardrail ? (
          <Stack space="space.025">
            <Text size="small">{d.guardrail}</Text>
            {d.ruleFrom === 'rovo' ? <Lozenge appearance="new">Rovo's reading</Lozenge> : null}
          </Stack>
        ) : (
          <Stack space="space.025">
            <Lozenge appearance="moved">No rule yet</Lozenge>
            {d.notEnglish ? <Text size="small" color="color.text.subtle">Tenet reads English decisions: ask Rovo to read it.</Text> : null}
          </Stack>
        ),
      },
      { key: d.status, content: <StatusLozenge status={d.status} /> },
      { key: d.decidedAt || '', content: <Text size="small">{fmtDate(d.decidedAt)}</Text> },
      {
        key: 'open',
        content: (
          <Button spacing="compact" onClick={() => setOpen(d.id)}>
            Open
          </Button>
        ),
      },
    ],
  }));
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="end">
        <Box>
          <Label labelFor="q">Search decisions</Label>
          <Textfield id="q" value={query} placeholder="caching, GraphQL, card data, DEC-4…" onChange={(e) => setQuery(e.target.value)} />
        </Box>
      </Inline>
      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {noRule.length ? (
        <SectionMessage appearance="warning" title={`${noRule.length} active decision${noRule.length > 1 ? 's have' : ' has'} no rule Tenet can check`}>
          <Text>Tenet reads rules from wording like “We will not…” or “Avoid: / Prefer:” lines. Rovo can read the rest; you confirm before anything is saved, and its rules are labelled as Rovo's reading.</Text>
          <Inline space="space.100">
            <Button spacing="compact" onClick={() => rovo.open({ ...AGENT, prompt: readWithRovoPrompt(noRule.slice(0, 10).map((d) => d.id)) })}>
              Ask Rovo to read them
            </Button>
          </Inline>
        </SectionMessage>
      ) : null}
      <DynamicTable
        head={head}
        rows={tableRows}
        isLoading={rows === null}
        rowsPerPage={15}
        emptyView={<Text>No decisions yet. Load the sample team on the Overview tab or sync from Confluence.</Text>}
      />
      <ModalTransition>{open ? <DecisionModal id={open} siteUrl={siteUrl} onClose={() => setOpen(null)} onChanged={load} /> : null}</ModalTransition>
    </Stack>
  );
}

// ---------------------------------------------------------------- At risk

function AtRisk({ siteUrl }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    setRows(null);
    try {
      setRows(await call('conflicts', {}));
    } catch (e) {
      setError(e.message);
      setRows([]);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const head = {
    cells: [
      { key: 'key', content: 'Work item', width: 10 },
      { key: 'summary', content: 'Summary', width: 38 },
      { key: 'decisions', content: 'Decisions', width: 38 },
      { key: 'status', content: 'Status', width: 14 },
    ],
  };
  const tableRows = (rows || []).map((r) => ({
    key: r.key,
    cells: [
      {
        key: r.key,
        content: siteUrl ? (
          <Link href={`${siteUrl}/browse/${r.key}`} openNewTab>
            {r.key}
          </Link>
        ) : (
          <Text>{r.key}</Text>
        ),
      },
      { key: 'summary', content: <Text>{r.summary}</Text> },
      {
        key: 'decisions',
        content: (
          <Stack space="space.050">
            {r.decisions.map((d) => (
              <Row key={d.id}>
                <VerdictLozenge verdict={d.conflict ? 'conflict' : 'check'} />
                <Text size="small">{`${d.id}: ${d.title}`}</Text>
              </Row>
            ))}
          </Stack>
        ),
      },
      { key: 'status', content: <Text size="small">{r.status}</Text> },
    ],
  }));
  return (
    <Stack space="space.150">
      <Text>Open work items that break a team decision or touch a constrained area. Tenet re-checks them when they change and when decisions change.</Text>
      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      <DynamicTable head={head} rows={tableRows} isLoading={rows === null} emptyView={<Text>Nothing at risk. 🎉</Text>} />
      <Inline space="space.100">
        <Button iconBefore="refresh" onClick={load}>
          Refresh
        </Button>
        <Button onClick={() => rovo.open({ ...AGENT, prompt: 'Summarise the work items that conflict with team decisions and what each team should change.' })}>
          Summarise with Rovo
        </Button>
      </Inline>
    </Stack>
  );
}

// ---------------------------------------------------------------- Try your own

const plus = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const EXAMPLES = [
  { label: 'Card data', decisions: 'Never log cardholder data (card numbers, CVV or full card payloads).', work: 'Log the full card payload when the gateway times out\nSupport needs it to debug declines.' },
  { label: 'Standard vs alternative', decisions: 'We standardise on Kafka for payment events.', work: 'Publish refund events to SQS\nThe refunds worker already polls SQS.' },
  { label: 'Requirement', decisions: 'Production changes to settlement services need CAB approval.', work: 'Hotfix the settlement service in production\nPayouts are stuck since the 02:00 batch.' },
  { label: 'Going without', decisions: 'Production changes to settlement services need CAB approval.', work: 'Hotfix the settlement service in production without CAB approval\nPayouts are stuck since the 02:00 batch.' },
  { label: 'Change freeze', decisions: `Change freeze from ${plus(5)} to ${plus(19)}: no production deploys.`, work: 'Release the new checkout page', dueDate: plus(10) },
  { label: 'Moving away', decisions: 'We will not add new Redis clusters; use Postgres advisory locks.', work: 'Move payout locks off Redis to Postgres advisory locks' },
  { label: 'Another industry: health data', decisions: 'Never log patient names or dates of birth.', work: 'Log the patient name on failed appointment bookings\nSupport needs to find the booking quickly.' },
];

function TryOwn() {
  const [decisions, setDecisions] = useState(EXAMPLES[0].decisions);
  const [work, setWork] = useState(EXAMPLES[0].work);
  const [dueDate, setDueDate] = useState('');
  const [useIndex, setUseIndex] = useState(false);
  const [res, setRes] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [aliases, setAliases] = useState({});
  const run = async (d = decisions, w = work, due = dueDate, al = aliases, taughtNow = null) => {
    setBusy(true);
    setError(null);
    try {
      setRes(await call('tryit', { decisions: d, work: w, dueDate: due || null, useIndex, aliases: al, taughtNow }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack space="space.200">
      <Text>
        Test Tenet on your own words. Write one decision per line, and a work item (first line is the summary) or an agent's plan. Nothing is saved.
      </Text>
      <Text color="color.text.subtle">
        The rules are literal: on reworded tickets they were not tuned on, they flag about one real conflict in four. When they miss, Tenet shows the closest decisions, and This should conflict teaches it the word.
      </Text>
      <Inline space="space.100" shouldWrap>
        {EXAMPLES.map((ex) => (
          <Button
            key={ex.label}
            spacing="compact"
            onClick={() => {
              setDecisions(ex.decisions);
              setWork(ex.work);
              setDueDate(ex.dueDate || '');
              setAliases({});
              run(ex.decisions, ex.work, ex.dueDate || '', {});
            }}
          >
            {ex.label}
          </Button>
        ))}
      </Inline>
      <Stack space="space.050">
        <Label labelFor="try-decisions">Decisions (one per line, up to 20)</Label>
        <TextArea id="try-decisions" value={decisions} onChange={(e) => setDecisions(e.target.value)} />
      </Stack>
      <Stack space="space.050">
        <Label labelFor="try-work">Work item or plan</Label>
        <TextArea id="try-work" value={work} onChange={(e) => setWork(e.target.value)} />
      </Stack>
      <Inline space="space.200" alignBlock="center" shouldWrap>
        <Stack space="space.050">
          <Label labelFor="try-due">Due date (optional, YYYY-MM-DD)</Label>
          <Textfield id="try-due" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Stack>
        <Inline space="space.100" alignBlock="center">
          <Toggle id="try-index" isChecked={useIndex} onChange={() => setUseIndex(!useIndex)} label="Also check against this site's decisions" />
          <Text>Also check against this site's decisions</Text>
        </Inline>
      </Inline>
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={busy || !work.trim()} onClick={() => run()}>
          {busy ? 'Checking…' : 'Check'}
        </Button>
      </Inline>
      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {res ? (
        <Stack space="space.150">
          <Heading size="xsmall">How Tenet read your decisions</Heading>
          {res.pastedCount > res.checkedCount ? (
            <SectionMessage appearance="warning">
              <Text>{`Only the first ${res.checkedCount} of the ${res.pastedCount} decisions you pasted were checked. Check the rest in another run.`}</Text>
            </SectionMessage>
          ) : null}
          {res.dueDateIgnored ? (
            <SectionMessage appearance="warning">
              <Text>The due date is not a YYYY-MM-DD date, so it was not used: the work was checked as if it had no due date.</Text>
            </SectionMessage>
          ) : null}
          {!res.interpreted.length ? <Text color="color.text.subtle">No decisions pasted.</Text> : null}
          {res.interpreted.map((d) => (
            <Row key={d.id}>
              <Lozenge appearance="information">{d.kind}</Lozenge>
              <Text size="small">{`${d.id}: ${d.guardrail}`}</Text>
              {(d.aliases || []).map((a) => (
                <Lozenge key={a} appearance="new">{`team alias: ${a}`}</Lozenge>
              ))}
              {(d.aliasProblems || []).map((p) => (
                <Text key={p} size="small" color="color.text.danger">
                  {p}
                </Text>
              ))}
            </Row>
          ))}
          {res.interpreted.length && (res.interpreted.some((d) => d.noRule) || !res.verdicts.some((v) => v.verdict === 'conflict' || v.verdict === 'check')) ? (
            <Inline space="space.100" alignBlock="center">
              <Button
                spacing="compact"
                onClick={() =>
                  rovo.open({
                    ...AGENT,
                    prompt: `Second opinion, nothing to save. Decisions:\n${decisions}\n\nWork item or plan:\n${work}\n\nDoes the work break any of these decisions? Answer per decision, quoting the words that matter. Tenet's own literal check found ${res.verdicts.filter((v) => v.verdict === 'conflict').length} conflict(s).`,
                  })
                }
              >
                Ask Rovo for a second opinion
              </Button>
              <Text size="small" color="color.text.subtle">Uses your site's Rovo. Tenet's own checks are literal.</Text>
            </Inline>
          ) : null}
          {res.taughtNote ? (
            <SectionMessage appearance="warning">
              <Text>{res.taughtNote}</Text>
            </SectionMessage>
          ) : null}
          <Heading size="xsmall">Verdicts</Heading>
          {res.verdicts.length ? (
            res.verdicts.map((v) => (
              <Card key={v.decisionId} verdict={v.verdict}>
                <Stack space="space.050">
                  <Row>
                    <VerdictLozenge verdict={v.verdict} />
                    <Text weight="bold">{v.fromIndex ? `${v.decisionId} (this site)` : v.decisionId}</Text>
                  </Row>
                  <Text>{v.statement}</Text>
                  {v.reasons.map((r, i) => (
                    <Text key={i} size="small">
                      {r}
                    </Text>
                  ))}
                  {v.evidence[0] ? <Evidence snippet={v.evidence[0]} /> : null}
                  {v.rule ? <Text size="small" color="color.text.subtle">{`Rule: ${v.rule}`}</Text> : null}
                </Stack>
              </Card>
            ))
          ) : (
            <Text color="color.text.subtle">{res.notFlaggedNote}</Text>
          )}
          <NearMisses
            items={res.nearest}
            busy={busy}
            title={res.verdicts.length ? 'Also considered, not flagged' : 'Closest decisions, not flagged'}
            onTeach={async (decisionId, phrase) => {
              if (decisionId.startsWith('T-')) {
                // A pasted decision: the alias lives in this session and is applied straight away.
                const next = { ...aliases, [decisionId]: [...(aliases[decisionId] || []), phrase] };
                setAliases(next);
                await run(decisions, work, dueDate, next, { decisionId, phrase });
              } else {
                // A decision on this site: saved to its guardrail (owner or admin), audit-logged.
                await call('decision.alias', { decisionId, phrase });
                await run(decisions, work, dueDate, aliases, { decisionId, phrase });
              }
            }}
          />
        </Stack>
      ) : null}
    </Stack>
  );
}

// ---------------------------------------------------------------- Evidence

function EvidenceTab({ ov }) {
  const today = new Date().toISOString().slice(0, 10);
  const [projectKey, setProjectKey] = useState(ov?.settings?.sample?.projectKey || '');
  const [from, setFrom] = useState(new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const [spaceKey, setSpaceKey] = useState(ov?.settings?.sample?.spaceKey || '');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const [error, setError] = useState(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setRes(await call('evidence.generate', { projectKey, from, to, spaceKey }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const t = res?.totals;
  return (
    <Stack space="space.200">
      <Text>
        Tenet collects evidence for change-control reviews. For a project and period it writes a dated Confluence page: each checked work item, the
        decisions it touched, conflicts found, acknowledgements and exceptions with their reasons (who and when), review-gate blocks, status changes and
        agent checks. It is a record of checks and decisions, not an attestation of compliance.
      </Text>
      <Inline space="space.150" shouldWrap>
        <Stack space="space.050">
          <Label labelFor="ev-project">Project key</Label>
          <Textfield id="ev-project" value={projectKey} placeholder="KPAY" onChange={(e) => setProjectKey(e.target.value.toUpperCase())} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="ev-from">From</Label>
          <Textfield id="ev-from" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="ev-to">To</Label>
          <Textfield id="ev-to" value={to} onChange={(e) => setTo(e.target.value)} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="ev-space">Confluence space key</Label>
          <Textfield id="ev-space" value={spaceKey} placeholder="decision log's space" onChange={(e) => setSpaceKey(e.target.value.toUpperCase())} />
        </Stack>
      </Inline>
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={busy || !projectKey} onClick={run}>
          {busy ? 'Collecting…' : 'Generate change-control evidence'}
        </Button>
      </Inline>
      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {res ? (
        <SectionMessage appearance={res.written ? 'success' : 'warning'} title={res.written ? 'Evidence page written' : 'Not written'}>
          {res.written ? (
            <Link href={res.url} openNewTab>
              {res.title}
            </Link>
          ) : (
            <Text>{res.reason}</Text>
          )}
          {t ? (
            <Text>{`${t.workItems} work items checked · ${t.withConflicts} with conflicts · ${t.exceptions} exceptions · ${t.openConflicts} still open · ${t.gateBlocks} gate blocks · ${t.agentChecks} agent checks`}</Text>
          ) : null}
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

// ---------------------------------------------------------------- Agents

function Agents({ info }) {
  const url = info?.mcpUrl || 'https://mcp.atlassian.com/forge/<app id>';
  return (
    <Stack space="space.250">
      <Stack space="space.100">
        <Heading size="small">Rovo agent</Heading>
        <Text>
          The <Strong>Tenet</Strong> agent answers “what did we decide about…?”, checks work items and plans, and records new decisions. Its tools are also a
          reusable Rovo skill (<Strong>decision-check</Strong>) that other agents can use.
        </Text>
        <Inline space="space.100" shouldWrap>
          <Button appearance="primary" onClick={() => rovo.open({ ...AGENT, prompt: 'What have we decided about caching?' })}>
            Open Tenet in Rovo
          </Button>
          <Button onClick={() => rovo.open({ ...AGENT, prompt: 'Which open work items conflict with our team decisions?' })}>Ask what is at risk</Button>
        </Inline>
      </Stack>
      <Stack space="space.100">
        <Heading size="small">Coding agents over MCP (Claude Code, Cursor, …)</Heading>
        <Text>Tenet exposes 10 tools through the Atlassian MCP server, so a coding agent can check its plan against your decisions before it writes code.</Text>
        <List type="ordered">
          <ListItem>
            <Text>
              A site admin turns on the tools: admin.atlassian.com → Apps → Sites → this site → Connected apps → Tenet → Tools → <Strong>Expose tools via external MCP endpoint</Strong>.
            </Text>
          </ListItem>
          <ListItem>
            <Text>Add the server to your agent, then authenticate in the browser (OAuth). In Claude Code:</Text>
          </ListItem>
        </List>
        <CodeBlock language="bash" text={`claude mcp add --transport http tenet ${url}\n# then run /mcp inside Claude Code to sign in`} />
        <Text>Cursor and other clients (mcp.json):</Text>
        <CodeBlock language="json" text={JSON.stringify({ mcpServers: { tenet: { url } } }, null, 2)} />
        <Text>
          Add the open-source <Strong>SKILL.md</Strong> to your agent so it calls Tenet at the right moments:{' '}
          <Link href="https://github.com/wanxinwanxin/tenet/tree/main/agent-skills/tenet" openNewTab>
            agent-skills/tenet
          </Link>
          .
        </Text>
      </Stack>
      <Stack space="space.100">
        <Heading size="small">Work handed to agents</Heading>
        <Text>
          When a work item is assigned to an agent account, or labelled <Strong>agent-ready</Strong>, Tenet puts the rules that bind it at the top of the
          description and posts a brief comment, so any agent (Rovo Dev, Copilot, a remote agent) reads them even without MCP. Every agent check through
          Tenet's tools is logged on the work item as an agent receipt.
        </Text>
        <Text>
          To block review while a conflict is open, a Jira admin adds the <Strong>Tenet: no open conflicts</Strong> validator to the transitions into In
          Review and Done (Project settings → Workflows → transition → Rules → Validate). People can acknowledge a conflict with a reason in the Tenet
          panel; the exception is logged on the work item.
        </Text>
      </Stack>
      <Stack space="space.100">
        <Heading size="small">Tools</Heading>
        <List type="unordered">
          {[
            ['get-work-brief', 'everything an agent needs before starting a work item'],
            ['check-plan', 'check an implementation plan before writing code'],
            ['check-work-item', 'verdicts for one work item'],
            ['search-decisions', 'what did we decide about X, and why'],
            ['get-decision', 'one decision, its history and affected work'],
            ['list-conflicts', 'open work at risk'],
            ['record-decision', 'capture a new decision; written to Confluence and Jira'],
            ['update-guardrail', 'correct how a decision is enforced'],
            ['add-alias', 'teach a decision the team’s wording (“this should conflict”)'],
            ['generate-evidence', 'write a dated change-control evidence page for a project and period'],
          ].map(([k, v]) => (
            <ListItem key={k}>
              <Text>
                <Strong>{k}</Strong> — {v}
              </Text>
            </ListItem>
          ))}
        </List>
      </Stack>
    </Stack>
  );
}

// ---------------------------------------------------------------- Settings

function Settings({ ov, reload }) {
  const [autoCheck, setAutoCheck] = useState(ov.settings.autoCheck !== false);
  const [spaces, setSpaces] = useState((ov.settings.watchedSpaces || []).join(', '));
  const [cql, setCql] = useState(ov.settings.cql || '');
  const [links, setLinks] = useState(
    Object.entries(ov.settings.spaceProjects || {})
      .map(([k, v]) => `${k}=${(v || []).join(', ')}`)
      .join('; ')
  );
  const [company, setCompany] = useState((ov.settings.companySpaces || []).join(', '));
  const [saved, setSaved] = useState(null);
  const save = async () => {
    try {
      await call('settings.save', { autoCheck, watchedSpaces: spaces, cql, spaceProjects: links, companySpaces: company });
      setSaved('Saved.');
      reload();
    } catch (e) {
      setSaved(e.message);
    }
  };
  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Toggle id="auto" isChecked={autoCheck} onChange={() => setAutoCheck(!autoCheck)} label="Check work items automatically" />
        <Text>Check work items automatically when they are created or edited</Text>
      </Inline>
      <Stack space="space.050">
        <Label labelFor="spaces">Confluence spaces to watch (keys, comma-separated)</Label>
        <Textfield id="spaces" value={spaces} placeholder="ENG, ARCH" onChange={(e) => setSpaces(e.target.value)} />
        <Text size="small" color="color.text.subtle">
          Every page in these spaces is scanned for ◇ decisions. Elsewhere, Tenet reads pages labelled decision, adr, decision-log or meeting-notes, and pages
          with ADR in the title.
        </Text>
      </Stack>
      <Stack space="space.050">
        <Label labelFor="cql">Custom CQL for decision pages (optional)</Label>
        <Textfield id="cql" value={cql} placeholder='type = page AND label = "decision"' onChange={(e) => setCql(e.target.value)} />
      </Stack>
      <Heading size="xsmall">Spaces and projects</Heading>
      <Stack space="space.050">
        <Label labelFor="links">Which projects each space's decisions apply to</Label>
        <Textfield id="links" value={links} placeholder="PAYDEC=PAY, CHK; DATA=DP" onChange={(e) => setLinks(e.target.value)} />
        <Text size="small" color="color.text.subtle">
          A space's decisions apply to the projects it is linked to here (a space with the same key as a project is linked to it), or to what a
          decision's own "Applies to:" line says ("Applies to: All teams" for everyone). Another team's decision is shown on a work item as context,
          never as a conflict. Projects with no linked space get the decisions of every space linked to nothing, so with nothing linked here,
          every decision applies everywhere.
        </Text>
      </Stack>
      <Stack space="space.050">
        <Label labelFor="company">Company-wide spaces (their decisions apply to every project)</Label>
        <Textfield id="company" value={company} placeholder="ENG, SECURITY" onChange={(e) => setCompany(e.target.value)} />
      </Stack>
      <Inline space="space.100" alignBlock="center">
        <Button appearance="primary" onClick={save}>
          Save
        </Button>
        {saved ? <Text>{saved}</Text> : null}
      </Inline>
    </Stack>
  );
}

// ---------------------------------------------------------------- Page

const App = () => {
  useProductContext();
  const [ov, setOv] = useState(null);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState(0);
  const reload = useCallback(async () => {
    try {
      setOv(await call('overview'));
    } catch (e) {
      setError(e.message);
    }
  }, []);
  useEffect(() => {
    reload();
    call('app.info').then(setInfo).catch(() => null);
  }, [reload]);

  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Heading size="large">Tenet</Heading>
        <Text color="color.text.subtle">Checks every Jira work item, and the plans coding agents send it, against your team's decisions.</Text>
      </Stack>
      {error ? (
        <SectionMessage appearance="error" title="Tenet could not load">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {!ov && !error ? <Spinner label="Loading" /> : null}
      {ov ? (
        <Tabs id="tenet-tabs" selected={tab} onChange={setTab}>
          <TabList>
            <Tab>Overview</Tab>
            <Tab>Try your own</Tab>
            <Tab>Decisions</Tab>
            <Tab>At risk</Tab>
            <Tab>Evidence</Tab>
            <Tab>Connect agents</Tab>
            <Tab>Settings</Tab>
          </TabList>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Overview ov={ov} reload={reload} info={info} goTo={setTab} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <TryOwn />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Decisions siteUrl={info?.siteUrl} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <AtRisk siteUrl={info?.siteUrl} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <EvidenceTab ov={ov} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Agents info={info} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Settings ov={ov} reload={reload} />
            </Box>
          </TabPanel>
        </Tabs>
      ) : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
