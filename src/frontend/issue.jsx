// Issue view: "Precedent · Team decisions" panel in the context area of every work item.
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
import { call, Card, Evidence, Row, VerdictLozenge, fmtDate, appPath, AGENT } from './shared.jsx';

function Summary({ counts, total }) {
  if (!counts) return null;
  const parts = [];
  if (counts.conflict) parts.push(<Lozenge key="c" appearance="removed" isBold>{`${counts.conflict} conflict${counts.conflict > 1 ? 's' : ''}`}</Lozenge>);
  if (counts.check) parts.push(<Lozenge key="k" appearance="moved">{`${counts.check} to check`}</Lozenge>);
  if (counts.aligned) parts.push(<Lozenge key="a" appearance="success">{`${counts.aligned} aligned`}</Lozenge>);
  return (
    <Row>
      {parts.length ? parts : <Lozenge appearance="success">No conflicts</Lozenge>}
      <Text size="small" color="color.text.subtle">{`checked against ${total} active decision${total === 1 ? '' : 's'}`}</Text>
    </Row>
  );
}

function VerdictCard({ v, onDismiss, busy }) {
  const src = v.source?.url;
  return (
    <Card verdict={v.dismissed ? 'related' : v.verdict}>
      <Stack space="space.075">
        <Row>
          <VerdictLozenge verdict={v.verdict} />
          <Text weight="bold">{v.alias ? `${v.decisionId} · ${v.alias}` : v.decisionId}</Text>
          {v.dismissed ? <Lozenge>Marked not relevant</Lozenge> : null}
          {v.historical ? <Lozenge>History</Lozenge> : null}
        </Row>
        <Text>{v.statement}</Text>
        {v.reasons.map((r, i) => (
          <Text key={i} size="small">
            {r}
          </Text>
        ))}
        {v.evidence?.[0] ? <Evidence snippet={v.evidence[0].snippet} /> : null}
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {v.owner?.accountId ? <User accountId={v.owner.accountId} /> : null}
          {v.decidedAt ? <Text size="small" color="color.text.subtle">{`decided ${fmtDate(v.decidedAt)}`}</Text> : null}
          {src ? (
            <Link href={src} openNewTab>
              {v.source?.title ? `Source: ${v.source.title}` : 'Source'}
            </Link>
          ) : null}
          {v.verdict === 'conflict' || v.verdict === 'check' ? (
            <Button appearance="subtle" spacing="compact" isDisabled={busy} onClick={() => onDismiss(v.decisionId, !v.dismissed)}>
              {v.dismissed ? 'Restore' : 'Not relevant'}
            </Button>
          ) : null}
        </Inline>
      </Stack>
    </Card>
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
          <Text>Precedent adds it to the decision log and checks every work item against it from now on.</Text>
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

  const onDismiss = async (decisionId, on) => {
    setBusy(true);
    try {
      setData(await call('issue.dismiss', { key: issueKey, decisionId, on }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const askRovo = () =>
    rovo.open({ ...AGENT, prompt: `Check ${issueKey} against our team decisions and tell me what to change before I start.` }).catch((e) => setError(e.message));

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
  const related = (data?.verdicts || []).filter((v) => v.verdict === 'related' && !v.dismissed);

  return (
    <Stack space="space.150">
      {error ? (
        <SectionMessage appearance="error" title="Precedent could not check this work item">
          <Text>{error}</Text>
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
          header="No decisions indexed yet"
          description="Open the Precedent page to load the sample team, or sync decisions from Confluence."
          primaryAction={<Button appearance="primary" onClick={openRegister}>Open Precedent</Button>}
        />
      ) : null}

      {live.map((v) => (
        <VerdictCard key={v.decisionId} v={v} onDismiss={onDismiss} busy={busy} />
      ))}

      {data && data.decisionCount > 0 && !live.length ? (
        <Text color="color.text.subtle">No recorded decision blocks this work item.</Text>
      ) : null}

      {related.length ? (
        <Stack space="space.100">
          <Heading size="xsmall">Background</Heading>
          {related.map((v) => (
            <Box key={v.decisionId}>
              <Text size="small">
                <Strong>{v.decisionId}</Strong> {v.title}
              </Text>
              <Text size="small" color="color.text.subtle">
                {v.reasons[0]}
              </Text>
            </Box>
          ))}
        </Stack>
      ) : null}

      {dismissed.map((v) => (
        <VerdictCard key={`d-${v.decisionId}`} v={v} onDismiss={onDismiss} busy={busy} />
      ))}

      <Inline space="space.100" shouldWrap>
        <Button iconBefore="refresh" isDisabled={busy} onClick={() => load('refresh')}>
          {busy ? 'Checking…' : 'Re-check'}
        </Button>
        <Button iconBefore="decision" onClick={() => setRecording(true)}>
          Record decision
        </Button>
        <Button appearance="primary" onClick={askRovo}>
          Ask Precedent in Rovo
        </Button>
        <Button appearance="subtle" onClick={openRegister}>
          All decisions
        </Button>
      </Inline>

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
