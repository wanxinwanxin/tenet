// Issue view: "Tenet · Team decisions" panel in the context area of every work item.
import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  EmptyState,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  RadioGroup,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  TextArea,
  Textfield,
  User,
  useProductContext,
} from '@forge/react';
import { rovo, router } from '@forge/bridge';
import { call, Card, Evidence, NearMisses, Row, VerdictLozenge, fmtDate, appPath, AGENT, RULE_FROM } from './shared.jsx';

function Summary({ counts, total }) {
  if (!counts) return null;
  const parts = [];
  if (counts.conflict) parts.push(<Lozenge key="c" appearance="removed" isBold>{`${counts.conflict} conflict${counts.conflict > 1 ? 's' : ''}`}</Lozenge>);
  if (counts.check) parts.push(<Lozenge key="k" appearance="moved">{`${counts.check} to check`}</Lozenge>);
  if (counts.aligned) parts.push(<Lozenge key="a" appearance="success">{`${counts.aligned} aligned`}</Lozenge>);
  if (!total)
    return (
      <Row>
        <Lozenge>Not checked</Lozenge>
        <Text size="small" color="color.text.subtle">no team decisions to check against yet</Text>
      </Row>
    );
  return (
    <Row>
      {parts.length ? parts : <Lozenge appearance="success">No conflicts</Lozenge>}
      <Text size="small" color="color.text.subtle">{`checked against ${total} active decision${total === 1 ? '' : 's'}`}</Text>
    </Row>
  );
}

// One line under every verdict: what to do about it.
function nextStep(v) {
  const ack = v.dismissed;
  if (ack)
    return `${ack.kind === 'exception' ? 'Exception logged' : 'Marked not relevant'}: ${v.decisionId} no longer blocks review of this work item. Click Restore to enforce it again.`;
  const owner = v.ownerLabel ? v.ownerLabel.split(',')[0].trim() : null;
  if (v.verdict === 'conflict')
    return `Next: change the work so it fits ${v.decisionId}${owner ? `, or ask ${owner} about it` : ''}. To go ahead anyway, click Acknowledge… and give a reason.`;
  if (v.verdict === 'check')
    return 'Next: confirm it in the work item (for example, link the approval), then click Re-check. If it does not apply, click Acknowledge… and say why.';
  if (v.verdict === 'aligned') return 'Nothing to do: this work follows the decision.';
  return null;
}

function VerdictCard({ v, onAck, onRestore, busy }) {
  const src = v.source?.url;
  const ack = v.dismissed;
  return (
    <Card verdict={ack ? 'related' : v.verdict}>
      <Stack space="space.075">
        <Row>
          <VerdictLozenge verdict={v.verdict} />
          <Text weight="bold">{v.alias ? `${v.decisionId} · ${v.alias}` : v.decisionId}</Text>
          {ack ? <Lozenge appearance={ack.kind === 'exception' ? 'moved' : 'default'}>{ack.kind === 'exception' ? 'Exception logged' : 'Not relevant'}</Lozenge> : null}
          {v.historical ? <Lozenge>History</Lozenge> : null}
        </Row>
        <Text>{v.statement}</Text>
        {v.reasons.map((r, i) => (
          <Text key={i} size="small">
            {r}
          </Text>
        ))}
        {v.evidence?.[0] ? <Evidence snippet={v.evidence[0].snippet} /> : null}
        {v.ruleFrom === 'rovo' || v.ruleFrom === 'agent' ? (
          <Text size="small" color="color.text.subtle">
            {RULE_FROM[v.ruleFrom]}
          </Text>
        ) : null}
        {ack?.reason ? <Text size="small" color="color.text.subtle">{`Reason: ${ack.reason}`}</Text> : null}
        {nextStep(v) ? <Text size="small">{nextStep(v)}</Text> : null}
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {v.ownerLabel ? <Text size="small">{`Owner: ${v.ownerLabel}`}</Text> : v.owner?.accountId ? <User accountId={v.owner.accountId} /> : null}
          {v.decidedAt ? <Text size="small" color="color.text.subtle">{`recorded ${fmtDate(v.decidedAt)}`}</Text> : null}
          {src ? (
            <Link href={src} openNewTab>
              {v.source?.title ? `Source: ${v.source.title}` : 'Source'}
            </Link>
          ) : null}
          {(v.verdict === 'conflict' || v.verdict === 'check') && !ack ? (
            <Button appearance="subtle" spacing="compact" isDisabled={busy} onClick={() => onAck(v)}>
              Acknowledge…
            </Button>
          ) : null}
          {ack ? (
            <Button appearance="subtle" spacing="compact" isDisabled={busy} onClick={() => onRestore(v)}>
              Restore
            </Button>
          ) : null}
        </Inline>
      </Stack>
    </Card>
  );
}

function AckModal({ v, onClose, onDone }) {
  const [kind, setKind] = useState(v.verdict === 'conflict' ? 'exception' : 'not-relevant');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onDone(await call('issue.dismiss', { decisionId: v.decisionId, kind, reason, on: true }));
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  };
  return (
    <Modal onClose={onClose}>
      <ModalHeader>
        <ModalTitle>{`Acknowledge ${v.decisionId}`}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Text>{v.statement}</Text>
          <RadioGroup
            name="kind"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            options={[
              { name: 'kind', value: 'exception', label: 'Proceed with an exception (logged on this work item)' },
              { name: 'kind', value: 'not-relevant', label: 'Not relevant to this work item' },
            ]}
          />
          <Stack space="space.050">
            <Label labelFor="reason">Reason</Label>
            <TextArea id="reason" value={reason} placeholder="e.g. Approved by the security lead for a 24-hour debug window; logs are redacted at ingest." onChange={(e) => setReason(e.target.value)} />
          </Stack>
          <Text size="small" color="color.text.subtle">An audit comment is added to the work item. Acknowledged conflicts no longer block review.</Text>
          {error ? (
            <SectionMessage appearance="error">
              <Text>{error}</Text>
            </SectionMessage>
          ) : null}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <ButtonGroup>
          <Button appearance="subtle" onClick={onClose}>
            Cancel
          </Button>
          <Button appearance="primary" isDisabled={saving || (kind === 'exception' && reason.trim().length < 5)} onClick={save}>
            {saving ? 'Saving…' : 'Acknowledge'}
          </Button>
        </ButtonGroup>
      </ModalFooter>
    </Modal>
  );
}

function Receipts({ receipts }) {
  if (!receipts?.length) return null;
  return (
    <Stack space="space.075">
      <Heading size="xsmall">Agent checks</Heading>
      {receipts.slice(0, 6).map((r, i) => {
        const passed = !r.counts?.conflict;
        const who = r.agent || r.via || 'Agent';
        const what = r.tool === 'check-plan' ? `plan v${r.version || 1}` : r.tool;
        return (
          <Row key={i}>
            <Lozenge appearance={passed ? 'success' : 'removed'}>{passed ? 'Passed' : `${r.counts.conflict} conflict${r.counts.conflict > 1 ? 's' : ''}`}</Lozenge>
            <Text size="small">{`${who} · ${what}${r.conflictIds?.length ? ` · ${r.conflictIds.join(', ')}` : ''}`}</Text>
            <Text size="small" color="color.text.subtle">{new Date(r.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</Text>
          </Row>
        );
      })}
    </Stack>
  );
}

function GateLog({ gate }) {
  if (!gate?.length) return null;
  const when = (at) => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <Stack space="space.075">
      <Heading size="xsmall">Review gate</Heading>
      {gate.map((b, i) => {
        const unchecked = b.kind === 'not-checked';
        const to = b.toName || 'the next status';
        return (
          <Row key={i}>
            <Lozenge appearance={unchecked ? 'moved' : 'removed'}>{unchecked ? 'Not checked' : 'Blocked'}</Lozenge>
            <Text size="small">{unchecked ? `Move to ${to} allowed: Tenet could not check it (${b.error || 'error'})` : `Move to ${to}${b.conflictIds?.length ? ` · ${b.conflictIds.join(', ')}` : ''}`}</Text>
            <Text size="small" color="color.text.subtle">{when(b.at)}</Text>
          </Row>
        );
      })}
    </Stack>
  );
}

function RecordModal({ issueKey, onClose, onSaved }) {
  const [statement, setStatement] = useState('');
  const [rationale, setRationale] = useState('');
  const [avoid, setAvoid] = useState('');
  const [prefer, setPrefer] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await call('decision.record', { statement, rationale, avoid, prefer, issueKey });
      onSaved(res);
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  };
  return (
    <Modal onClose={onClose}>
      <ModalHeader>
        <ModalTitle>Record a decision</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Text>Tenet adds it to the decision log and checks every work item against it from now on.</Text>
          <Stack space="space.050">
            <Label labelFor="statement">Decision</Label>
            <TextArea id="statement" value={statement} placeholder="We will use SQS for async jobs; do not add new Kafka topics." onChange={(e) => setStatement(e.target.value)} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="rationale">Why (optional)</Label>
            <TextArea id="rationale" value={rationale} onChange={(e) => setRationale(e.target.value)} />
          </Stack>
          <Inline space="space.100" grow="fill">
            <Stack space="space.050">
              <Label labelFor="avoid">Rules out (optional)</Label>
              <Textfield id="avoid" value={avoid} placeholder="Kafka" onChange={(e) => setAvoid(e.target.value)} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="prefer">Prefers (optional)</Label>
              <Textfield id="prefer" value={prefer} placeholder="SQS" onChange={(e) => setPrefer(e.target.value)} />
            </Stack>
          </Inline>
          {error ? <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage> : null}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <ButtonGroup>
          <Button appearance="subtle" onClick={onClose}>
            Cancel
          </Button>
          <Button appearance="primary" isDisabled={saving || statement.trim().length < 8} onClick={save}>
            {saving ? 'Recording…' : 'Record decision'}
          </Button>
        </ButtonGroup>
      </ModalFooter>
    </Modal>
  );
}

const App = () => {
  const ctx = useProductContext();
  const issueKey = ctx?.extension?.issue?.key;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [acking, setAcking] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(
    async (mode = 'stale') => {
      if (!issueKey) return;
      setBusy(true);
      setError(null);
      try {
        setData(await call('issue.evaluate', { key: issueKey, mode }));
      } catch (e) {
        setError(e.message);
      } finally {
        setBusy(false);
      }
    },
    [issueKey]
  );

  useEffect(() => {
    // Paint from the index first, then pick up decisions added since the last sync.
    (async () => {
      await load('fast');
      try {
        const fresh = await call('issue.evaluate', { key: issueKey, mode: 'stale' });
        if (fresh.synced) setData(fresh);
      } catch {
        /* the fast result is still shown */
      }
    })();
  }, [load, issueKey]);

  const onRestore = async (v) => {
    setBusy(true);
    try {
      setData(await call('issue.dismiss', { key: issueKey, decisionId: v.decisionId, on: false }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const sendBrief = async () => {
    setBusy(true);
    try {
      const res = await call('issue.brief', { key: issueKey });
      setData(res);
      setNotice(res.briefResult?.posted ? 'Brief added to the description and posted as a comment for the agent.' : 'The brief is already up to date.');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Second opinion: Rovo's model weighs the flagged decisions and the near misses Tenet returns.
  const askRovo = () =>
    rovo
      .open({
        ...AGENT,
        prompt: `Give me a second opinion on ${issueKey}: call check-work-item, then weigh the decisions Tenet flagged and the candidate decisions it did not flag. Tell me which really apply and why, and what to change before I start.`,
      })
      .catch((e) => setError(e.message));

  const teach = async (decisionId, phrase) => {
    setBusy(true);
    try {
      const res = await call('decision.alias', { decisionId, phrase, issueKey });
      setData(res.panel);
      setNotice(`Learned “${phrase}” for ${decisionId}. Logged on this work item.${res.note ? ` ${res.note}` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  const openRegister = () => {
    const p = appPath(ctx?.localId);
    if (p) router.navigate(p);
  };

  if (!data && !error) {
    return (
      <Inline alignInline="center">
        <Spinner label="Checking decisions" />
      </Inline>
    );
  }

  const live = (data?.verdicts || []).filter((v) => v.verdict !== 'related' && !v.dismissed);
  const dismissed = (data?.verdicts || []).filter((v) => v.dismissed);
  // A decision already listed with "This should conflict" below is not repeated as context.
  const nearIds = new Set((data?.nearest || []).map((n) => n.decisionId));
  const related = (data?.verdicts || []).filter((v) => v.verdict === 'related' && !v.dismissed && (v.historical || v.scoped || !nearIds.has(v.decisionId)));

  return (
    <Stack space="space.150">
      {error ? (
        <SectionMessage appearance="error" title="Tenet could not check this work item">
          <Text>{error}</Text>
          <Text>Click Re-check to try again.</Text>
        </SectionMessage>
      ) : null}
      {notice ? (
        <SectionMessage appearance="success">
          <Text>{notice}</Text>
        </SectionMessage>
      ) : null}
      {data ? <Summary counts={data.counts} total={data.decisionCount} /> : null}

      {data && data.decisionCount === 0 ? (
        <EmptyState
          header="No team decisions yet"
          description="Tenet checks work against decisions your team wrote down in Confluence or recorded in Tenet. Open the Tenet page to load the sample team, or to read the decisions in your Confluence spaces."
          primaryAction={<Button appearance="primary" onClick={openRegister}>Open Tenet</Button>}
        />
      ) : null}

      {live.map((v) => (
        <VerdictCard key={v.decisionId} v={v} onAck={setAcking} onRestore={onRestore} busy={busy} />
      ))}

      {data && data.decisionCount > 0 && !live.length ? (
        <Text color="color.text.subtle">
          {dismissed.length
            ? `No open conflict: ${dismissed.length === 1 ? 'the decision below was' : 'the decisions below were'} acknowledged.${data.nearest?.length ? ' If another decision applies, click This should conflict on it.' : ''}`
            : data.nearest?.length
              ? 'No conflict found. Tenet matches wording, not meaning: if a decision below applies, click This should conflict on it, or ask Rovo for a second opinion.'
              : (data.verdicts || []).length
                ? 'No open conflict found. Tenet matches wording, not meaning: if you think another decision applies, ask Rovo for a second opinion.'
                : 'No conflict found, and no decision that applies here shares a word with this work item (common words such as “add” or “new” aside). Tenet matches wording, not meaning: if you think one applies, ask Rovo for a second opinion.'}
        </Text>
      ) : null}

      {related.length ? (
        <Stack space="space.100">
          <Heading size="xsmall">Related decisions, for context</Heading>
          {related.map((v) => (
            <Box key={v.decisionId}>
              <Text size="small">
                <Strong>{v.decisionId}</Strong> {v.title}
              </Text>
              {v.scoped ? (
                <Lozenge appearance="default">
                  {v.scoped.state === 'out' ? `Another team's decision · applies to ${v.scoped.appliesTo}` : 'Context · scope not set'}
                </Lozenge>
              ) : null}
              <Text size="small" color="color.text.subtle">
                {v.reasons[0]}
              </Text>
            </Box>
          ))}
        </Stack>
      ) : null}

      {dismissed.map((v) => (
        <VerdictCard key={`d-${v.decisionId}`} v={v} onAck={setAcking} onRestore={onRestore} busy={busy} />
      ))}

      <NearMisses
        items={data?.nearest}
        onTeach={teach}
        busy={busy}
        title={live.length ? 'Also considered, not flagged' : 'Closest decisions, not flagged'}
        hint={live.length ? 'If one of these applies too, click This should conflict on it.' : null}
      />

      <Receipts receipts={data?.receipts} />
      <GateLog gate={data?.gate} />
      {data?.brief ? (
        <Text size="small" color="color.text.subtle">{`The description starts with Tenet's brief for coding agents (updated ${fmtDate(data.brief.at)}).`}</Text>
      ) : null}

      <Inline space="space.100" shouldWrap>
        <Button iconBefore="refresh" isDisabled={busy} onClick={() => load('refresh')}>
          {busy ? 'Checking…' : 'Re-check'}
        </Button>
        <Button iconBefore="decision" onClick={() => setRecording(true)}>
          Record decision
        </Button>
        <Button iconBefore="send" isDisabled={busy} onClick={sendBrief}>
          Add brief for coding agents
        </Button>
        <Button appearance="primary" onClick={askRovo}>
          Second opinion (Rovo)
        </Button>
        <Button appearance="subtle" onClick={openRegister}>
          All decisions
        </Button>
      </Inline>

      <ModalTransition>
        {acking ? (
          <AckModal
            v={acking}
            onClose={() => setAcking(null)}
            onDone={(res) => {
              setAcking(null);
              setData(res);
              setNotice('Acknowledged. An audit comment was added to this work item.');
            }}
          />
        ) : null}
      </ModalTransition>
      <ModalTransition>
        {recording ? (
          <RecordModal
            issueKey={issueKey}
            onClose={() => setRecording(false)}
            onSaved={(res) => {
              setRecording(false);
              setNotice(`Recorded ${res.decision.id}. ${res.writeBacks.map((w) => (w.type === 'confluence' ? `Added to “${w.title}” in Confluence.` : 'Commented on this work item.')).join(' ')}`);
              load('fast');
            }}
          />
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
