// Which decisions apply to which work. Pure functions; the service supplies the links.
//
// A decision applies to:
//   1. the projects on an explicit "Applies to:" line, or every project when that line says
//      "All teams" (or "company-wide", "all projects", ...);
//   2. every project, when its Confluence space is marked company-wide in Settings;
//   3. the Jira project(s) its Confluence space is linked to: a link in Settings, the sample
//      space's link to the sample project, or a project with the same key as the space;
//   4. the project of the Jira work item it was decided on (a "Decision:" comment, or a decision
//      recorded from a work item).
// Otherwise its scope is unknown. An unknown decision still applies when it cannot belong to
// another team: the site has one team (one linked group of projects, or one space with unlinked
// decisions), or the work item's project has no linked space and the decision comes from the only
// space with unlinked decisions. Anything else is unsure,
// and an unsure or out-of-scope decision is shown as context, never as a conflict.

const ALL_TEAMS = /^(all|all teams|all projects|all products|every team|every project|everyone|company[- ]wide|org[- ]wide|organi[sz]ation[- ]wide|whole company|the whole company|global|engineering[- ]wide)$/i;

export function isAllTeams(value) {
  return ALL_TEAMS.test(String(value || '').trim().replace(/[.!]+$/, ''));
}

const projectOf = (issueKey) => (/^([A-Z][A-Z0-9_]{0,9})-\d+$/.exec(String(issueKey || '')) || [])[1] || null;

/** Where a decision was written: { space, project } (either may be null). */
export function homeOf(d, links = {}) {
  const s = d?.source || {};
  if (s.type === 'confluence') {
    const space = s.spaceKey || (s.spaceId ? `#${s.spaceId}` : null);
    return { space, project: null };
  }
  if (s.type === 'sample') return { space: null, project: links.sampleProject || null };
  if (s.type === 'jira') return { space: null, project: projectOf(s.issueKey) };
  if (s.issueKey) return { space: null, project: projectOf(s.issueKey) };
  return { space: null, project: null };
}

/**
 * The projects a decision applies to: { all: true, how } | { projects: [...], how } | null (unknown).
 * @param {object} links { spaceProjects: {SPACE: [PROJ]}, companySpaces: [SPACE], projectKeys: [PROJ], sampleProject }
 */
export function resolveScope(d, links = {}) {
  const sc = d?.scope || {};
  if (sc.all) return { all: true, how: 'applies-to' };
  if (sc.projects?.length) return { projects: sc.projects.map((p) => p.toUpperCase()), how: 'applies-to' };
  const home = homeOf(d, links);
  if (home.space) {
    const company = (links.companySpaces || []).map((k) => k.toUpperCase());
    if (company.includes(home.space.toUpperCase())) return { all: true, how: 'company-space', space: home.space };
    const linked = (links.spaceProjects || {})[home.space] || (links.spaceProjects || {})[home.space.toUpperCase()];
    if (linked?.length) return { projects: linked.map((p) => p.toUpperCase()), how: 'linked-space', space: home.space };
    if ((links.projectKeys || []).includes(home.space.toUpperCase())) return { projects: [home.space.toUpperCase()], how: 'same-key', space: home.space };
    return null;
  }
  if (home.project) return { projects: [home.project], how: d?.source?.type === 'sample' ? 'linked-space' : 'work-item' };
  return null;
}

/** Everything evaluate() needs to scope a register. Build once per register and links. */
export function scopeContext(decisions, links = {}) {
  const scopes = new Map();
  const claimed = new Set();
  const unknownHomes = new Set();
  const teams = new Set(); // one entry per group of projects, and per space with unlinked decisions
  for (const d of decisions || []) {
    if (d.status && d.status !== 'active') continue;
    const s = resolveScope(d, links);
    scopes.set(d.id, s);
    // Only a space linked to projects tells us which space is a project's team space. A decision
    // scoped by its own "Applies to:" line or by the work item it was made on does not.
    if (s?.projects && (s.how === 'linked-space' || s.how === 'same-key')) {
      for (const p of s.projects) claimed.add(p);
      teams.add([...s.projects].sort().join(','));
    }
    if (!s) {
      const home = homeOf(d, links).space;
      if (home) {
        unknownHomes.add(home);
        teams.add(`space:${home}`);
      }
    }
  }
  return { scopes, claimed, unknownHomes, teams, links };
}

/**
 * 'in' (enforce), 'out' (another team's decision) or 'unsure' (cannot tell) for one decision on
 * work in `projectKey`. Work with no project (a plan, "Try your own") is checked against all.
 */
export function appliesTo(d, projectKey, ctx) {
  if (!projectKey) return 'in';
  const p = String(projectKey).toUpperCase();
  const s = ctx?.scopes?.has(d.id) ? ctx.scopes.get(d.id) : resolveScope(d, ctx?.links || {});
  if (s?.all) return 'in';
  if (s?.projects) return s.projects.includes(p) ? 'in' : 'out';
  const claimed = ctx?.claimed || new Set();
  const unknown = ctx?.unknownHomes || new Set();
  // One team on the site: its decisions apply everywhere, as before scoping existed.
  if ((ctx?.teams?.size ?? 0) <= 1) return 'in';
  // The work item's project has no decisions of its own, and this decision comes from the only
  // space whose decisions are not linked to a project: that space is this team's.
  const home = homeOf(d, ctx?.links || {}).space;
  if (!claimed.has(p) && unknown.size <= 1 && (!home || unknown.has(home))) return 'in';
  return 'unsure';
}

/** Words for where a decision applies, for the register and the panel. */
export function scopeLabel(d, ctx) {
  const s = ctx?.scopes?.has(d.id) ? ctx.scopes.get(d.id) : resolveScope(d, ctx?.links || {});
  if (!s) return { text: 'Not set', how: 'unknown' };
  if (s.all) return { text: 'All teams', how: s.how };
  return { text: s.projects.join(', '), how: s.how };
}

/** "PAYDEC=PAY; DATA=DP, DW" → { PAYDEC: ['PAY'], DATA: ['DP', 'DW'] } */
export function parseSpaceLinks(text) {
  const out = {};
  for (const part of String(text || '').split(/[;\n]+/)) {
    const m = /^\s*([A-Za-z0-9~_-]+)\s*(?:=|→|->|:)\s*(.+)$/.exec(part);
    if (!m) continue;
    const projects = m[2].split(/[\s,]+/).map((p) => p.trim().toUpperCase()).filter((p) => /^[A-Z][A-Z0-9_]{0,9}$/.test(p));
    if (projects.length) out[m[1].toUpperCase()] = [...new Set(projects)];
  }
  return out;
}

export function formatSpaceLinks(map) {
  return Object.entries(map || {})
    .map(([k, v]) => `${k}=${(v || []).join(', ')}`)
    .join('; ');
}
