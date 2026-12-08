// Small UI pieces shared by the issue panel and the Tenet page.
import React, { useState } from 'react';
import { Box, Button, Inline, Lozenge, Stack, Strong, Text, Textfield, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';

/** Call a resolver; resolvers return { ok, data } | { ok: false, error }. */
export async function call(name, payload) {
  const res = await invoke(name, payload || {});
  if (!res?.ok) throw new Error(res?.error || `${name} failed`);
  return res.data;
}

export const VERDICT = {
  conflict: { label: 'Conflict', appearance: 'removed' },
  check: { label: 'Check', appearance: 'moved' },
  aligned: { label: 'Aligned', appearance: 'success' },
  related: { label: 'Related', appearance: 'default' },
};

export const STATUS = {
  active: { label: 'Active', appearance: 'success' },
  superseded: { label: 'Superseded', appearance: 'default' },
  retired: { label: 'Retired', appearance: 'removed' },
  proposed: { label: 'Proposed', appearance: 'new' },
};

export function VerdictLozenge({ verdict }) {
  const v = VERDICT[verdict] || VERDICT.related;
  return (
    <Lozenge appearance={v.appearance} isBold={verdict === 'conflict'}>
      {v.label}
    </Lozenge>
  );
}

export function StatusLozenge({ status }) {
  const s = STATUS[status] || STATUS.active;
  return <Lozenge appearance={s.appearance}>{s.label}</Lozenge>;
}

/** Render an evidence snippet, bolding the «matched» part. */
export function Evidence({ snippet }) {
  if (!snippet) return null;
  const m = String(snippet).match(/^(.*?)«(.*?)»(.*)$/);
  if (!m) return <Text color="color.text.subtle">“{snippet}”</Text>;
  return (
    <Text color="color.text.subtle">
      “{m[1]}
      <Strong>{m[2]}</Strong>
      {m[3]}”
    </Text>
  );
}

export const cardStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
  backgroundColor: 'elevation.surface',
});

export const conflictCardStyle = xcss({
  borderColor: 'color.border.danger',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
  backgroundColor: 'color.background.danger',
});

export const checkCardStyle = xcss({
  borderColor: 'color.border.warning',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
  backgroundColor: 'color.background.warning',
});

export const tileStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
  minWidth: '150px',
  backgroundColor: 'elevation.surface.raised',
});

export function Card({ verdict, children }) {
  const style = verdict === 'conflict' ? conflictCardStyle : verdict === 'check' ? checkCardStyle : cardStyle;
  return <Box xcss={style}>{children}</Box>;
}

export function Row({ children, space = 'space.100' }) {
  return (
    <Inline space={space} alignBlock="center" shouldWrap>
      {children}
    </Inline>
  );
}

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** Parse "ari:cloud:ecosystem::extension/<appId>/<envId>/static/<module>" for page URLs. */
export function appPath(localId) {
  const m = String(localId || '').match(/extension\/([0-9a-f-]{36})\/([0-9a-f-]{36})\//i);
  return m ? `/jira/apps/${m[1]}/${m[2]}` : null;
}

export const AGENT = { type: 'forge', agentKey: 'tenet-agent', agentName: 'Tenet' };

/** Where a decision's rule came from (service.ruleFrom), as shown next to it. */
export const RULE_FROM = {
  rovo: "Rule from Rovo's reading of the decision",
  agent: "Rule from a coding agent's reading of the decision",
  person: 'Rule set by a person in Tenet',
  pack: "Rule from Tenet's starter guardrails: review and adapt it",
  page: "Rule from the decision page's Guardrail section",
  wording: "Rule read from the decision's wording",
};

/** Prompt for the Tenet agent to read decisions and propose their rules (saved only on confirmation). */
export function readWithRovoPrompt(ids) {
  const list = [].concat(ids).filter(Boolean);
  return (
    `Read ${list.length === 1 ? `decision ${list[0]}` : `decisions ${list.join(', ')}`} with get-decision. ` +
    'For each, propose the rule Tenet should enforce: what it rules out (avoid), what it prefers (prefer), and any requirement (requiresWhen / requiresMust). ' +
    'Include the words people would use in tickets: synonyms, product names and abbreviations. Show me the proposal, and after I confirm, save each with update-guardrail.'
  );
}

/** "Shared words: …" for a closest decision; bare numbers (a date's "18") are left out when there are words. */
function sharedWords(matched) {
  const all = matched || [];
  const words = all.filter((w) => !/^[0-9.:]+$/.test(w));
  const shown = (words.length ? words : all).slice(0, 4);
  return shown.length ? `Shared words: ${shown.join(', ')}` : 'No shared words: shown so you can teach Tenet.';
}

/**
 * "Closest decisions, not flagged" with a "This should conflict" control: a miss is never a
 * blank screen, and one click teaches Tenet the team's wording.
 * onTeach(decisionId, phrase) returns a promise.
 */
export function NearMisses({ items, onTeach, busy, title = 'Closest decisions, not flagged', hint = null }) {
  const [open, setOpen] = useState(null);
  const [phrase, setPhrase] = useState('');
  const [error, setError] = useState(null);
  if (!items?.length) return null;
  return (
    <Stack space="space.100">
      <Text weight="bold">{title}</Text>
      {hint ? <Text size="small" color="color.text.subtle">{hint}</Text> : null}
      {items.map((n) => (
        <Box key={n.decisionId} xcss={cardStyle}>
          <Stack space="space.050">
            <Row>
              <Lozenge>Related</Lozenge>
              <Text weight="bold">{n.alias ? `${n.decisionId} · ${n.alias}` : n.decisionId}</Text>
            </Row>
            <Text size="small">{n.statement}</Text>
            <Text size="small" color="color.text.subtle">
              {sharedWords(n.matched)}
            </Text>
            {open === n.decisionId ? (
              <Stack space="space.050">
                <Text size="small">Which word or phrase in the work item should count against this decision?</Text>
                <Inline space="space.050" shouldWrap>
                  {(n.suggest || []).map((w) => (
                    <Button key={w} spacing="compact" appearance={phrase === w ? 'primary' : 'default'} onClick={() => setPhrase(w)}>
                      {w}
                    </Button>
                  ))}
                </Inline>
                <Textfield value={phrase} onChange={(e) => setPhrase(e.target.value)} />
                {error ? <Text color="color.text.danger">{error}</Text> : null}
                <Inline space="space.050">
                  <Button
                    appearance="primary"
                    spacing="compact"
                    isDisabled={busy || phrase.trim().length < 2}
                    onClick={async () => {
                      setError(null);
                      try {
                        await onTeach(n.decisionId, phrase.trim());
                        setOpen(null);
                      } catch (e) {
                        setError(e.message);
                      }
                    }}
                  >
                    Save as team alias
                  </Button>
                  <Button spacing="compact" appearance="subtle" onClick={() => setOpen(null)}>
                    Cancel
                  </Button>
                </Inline>
              </Stack>
            ) : (
              <Inline space="space.050">
                <Button
                  spacing="compact"
                  onClick={() => {
                    setOpen(n.decisionId);
                    setPhrase(n.suggest?.[0] || '');
                    setError(null);
                  }}
                >
                  This should conflict
                </Button>
              </Inline>
            )}
          </Stack>
        </Box>
      ))}
    </Stack>
  );
}

// Where a decision applies (see src/engine/scope.js), in words.
const SCOPE_HOW = {
  'applies-to': 'from its "Applies to" line',
  'company-space': 'its space is company-wide',
  'linked-space': 'its space is linked to this project',
  'same-key': 'its space has the same key as the project',
  'work-item': 'decided on a work item in this project',
};
export function appliesToText(a) {
  if (!a || a.how === 'unknown')
    return a?.space
      ? 'Applies to: not set. Its space is linked to no project, so it applies to every project with no linked space, and is shown as context in projects that have one. Link the space in Settings, or add an "Applies to:" line.'
      : 'Applies to: every project (recorded with no space or project). Add an "Applies to:" line to narrow it.';
  return `Applies to: ${a.text} (${SCOPE_HOW[a.how] || a.how}).`;
}
