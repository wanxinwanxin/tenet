// Writes the SAMPLE transcript for the terminal scene (video/transcripts/kpay14.sample.jsonl), in Claude Code's
// stream-json format. The tool result is real Tenet output: the MCP tool handler get-work-brief, run on the sample
// team against the in-memory fake Jira and Confluence used by the tests (no site, no login). Claude's lines are
// hand-written placeholders; the recorded session replaces the whole file after the login.
//   node --import ./test/mocks/register.mjs video/brief-fixture.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { site } from '@forge/api';
import * as seed from '../src/lib/seed.js';
import * as actions from '../src/actions.js';

const VIDEO = path.dirname(fileURLToPath(import.meta.url));
await seed.stepDecisions();
await seed.stepWorkItems({ accountId: site.me });
await seed.stepIndex();
const brief = await actions.getWorkBrief({ issueKey: 'KPAY-14', agent: 'Claude Code', context: { accountId: site.me } });
const conflict = brief.decisions.find((d) => d.verdict === 'conflict');
const rows = [
  { type: 'tenet_prompt', prompt: 'Implement KPAY-14: add a MongoDB cache for card-token lookups in payments-api.', _note: 'SAMPLE: hand-written Claude lines; the tool result is real Tenet output on the sample team.' },
  { type: 'assistant', message: { content: [{ type: 'text', text: "I'll check KPAY-14 against the team's decisions before writing any code." }, { type: 'tool_use', id: 'toolu_1', name: 'mcp__tenet__get-work-brief', input: { issueKey: 'KPAY-14' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: JSON.stringify(brief) }] }] } },
  { type: 'assistant', message: { content: [{ type: 'text', text: `KPAY-14 conflicts with ${conflict.decisionId} (owner: ${conflict.owner}): "${conflict.decision}" A MongoDB cache in the CDE would add a second database engine to PCI DSS scope, so I'm stopping before writing code. I can cache the token lookups in Postgres or in process instead, or you can ask the owner to supersede ${conflict.decisionId}. Which do you want?` }] } },
  { type: 'result', subtype: 'success', num_turns: 2 },
];
const out = path.join(VIDEO, 'transcripts', 'kpay14.sample.jsonl');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`${path.relative(process.cwd(), out)}: ${conflict.decisionId} ${conflict.verdict}`);
