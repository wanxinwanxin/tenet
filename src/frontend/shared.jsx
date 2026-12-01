// Small UI pieces shared by the issue panel and the Precedent page.
import React from 'react';
import { Box, Inline, Lozenge, Strong, Text, xcss } from '@forge/react';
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

export const AGENT = { type: 'forge', agentKey: 'precedent-agent', agentName: 'Precedent' };
