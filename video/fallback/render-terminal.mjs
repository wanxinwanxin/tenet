// Renders the fallback cut's terminal scenes (video/fallback/narration.json) to video/build/fallback/raw/<scene>.mp4:
//   node video/fallback/render-terminal.mjs all | <scene id> …
// A shell scene types each command and prints the output its run saved (video/fallback/capture.mjs). The agent
// scene replays a Claude Code stream-json transcript: its prompt, its text, the Tenet tool call and an excerpt of
// the tool result; dropped lines are marked with …, nothing is reworded. Events are paced to the narration with
// video/build/fallback/timeline.json (video/fallback/cut.py plan).
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.join(HERE, '..', 'build', 'fallback');
const CAP = path.join(BUILD, 'captures');
const { scenes } = JSON.parse(fs.readFileSync(path.join(HERE, 'narration.json'), 'utf8'));
const timeline = JSON.parse(fs.readFileSync(path.join(BUILD, 'timeline.json'), 'utf8'));
const want = process.argv.slice(2);
const todo = scenes.filter((s) => s.kind === 'terminal' && (want.includes('all') || want.includes(s.id)));
if (!todo.length) throw new Error('usage: node video/fallback/render-terminal.mjs all | <scene id> …');

const CMD_CPS = 60;
const lines = (name) => fs.readFileSync(path.join(CAP, `${name}.txt`), 'utf8').replace(/^\n+/, '').trimEnd().split('\n');

function shellEvents(sc, at) {
  const events = [];
  let t = 0;
  for (const e of sc.terminal.events) {
    const start = Math.max(t, at[e.line - 1] + (e.delay || 0));
    events.push({ at: start, kind: 'cmd', text: e.cmd, cps: CMD_CPS });
    const out = start + e.cmd.length / CMD_CPS + 0.5;
    const printed = lines(e.capture);
    if (printed.some((l) => l.trim())) events.push({ at: out, kind: 'out', lines: printed }); // a "# …" comment prints nothing
    t = out + 0.4;
  }
  return { events, end: t };
}

/** The tool result as Claude Code received it, cut to the lines that carry the verdict; dropped lines are marked. */
function resultExcerpt(text) {
  let all;
  try {
    all = JSON.stringify(JSON.parse(text), null, 1).split('\n');
  } catch {
    all = text.split('\n');
  }
  const keep = /"(key|summary|verdict|decisionId|decision|source|owner)":/;
  const out = [];
  let skipped = 0;
  let verdicts = 0;
  for (const l of all) {
    if (/"verdict":/.test(l)) verdicts += 1;
    if (verdicts <= 1 && keep.test(l) && out.length < 12) {
      if (skipped) out.push(`… ${skipped} line${skipped > 1 ? 's' : ''}`);
      skipped = 0;
      out.push(l.trim().replace(/,$/, ''));
    } else skipped += 1;
  }
  if (skipped) out.push(`… ${skipped} more lines`);
  return out;
}

/** Claude's final reply, cut at paragraph boundaries: the opening, the conflict, and the closing line. */
function replyExcerpt(text) {
  const paras = text.trim().split(/\n\s*\n/);
  const pick = new Set([0, 1, 2, 3, paras.length - 1]);
  const out = [];
  let skipped = 0;
  for (const [i, p] of paras.entries()) {
    if (pick.has(i)) {
      if (skipped) out.push(`… ${skipped} more lines: two related decisions, options, questions`);
      skipped = 0;
      if (out.length) out.push('');
      out.push(...p.split('\n'));
    } else skipped += p.split('\n').length;
  }
  return out;
}

function agentEvents(sc, at) {
  const rows = fs.readFileSync(path.join(CAP, sc.terminal.claude), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const says = [];
  let tool = null;
  let result = null;
  for (const r of rows) {
    for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
      if (r.type === 'assistant' && c.type === 'text' && c.text.trim()) says.push(c.text.trim());
      if (r.type === 'assistant' && c.type === 'tool_use' && !tool) {
        const [, server = '', name = c.name] = /^mcp__(.+?)__(.+)$/.exec(c.name) || [];
        tool = { server, name, args: Object.entries(c.input || {}).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ') };
      }
      if (r.type === 'user' && c.type === 'tool_result' && !result) {
        result = Array.isArray(c.content) ? c.content.map((x) => x.text || '').join('\n') : String(c.content || '');
      }
    }
  }
  if (!tool || !result || says.length < 2) throw new Error(`${sc.id}: the transcript needs a reply, a tool call and a final answer`);
  const a = sc.terminal.anchors;
  const events = [
    { at: 0.3, kind: 'prompt', text: sc.terminal.prompt },
    { at: at[a.tool - 1] + 1.2, kind: 'say', lines: [says[0]], cps: 90 },
    { at: at[a.tool - 1] + 3.6, kind: 'tool', ...tool },
    { at: at[a.result - 1] + 0.2, kind: 'result', lines: resultExcerpt(result) },
    { at: at[a.reply - 1] - 1.5, kind: 'say', lines: replyExcerpt(says[says.length - 1]), cps: 220 },
  ];
  return { events, end: at[a.reply - 1] + 6 };
}

const ff = process.env.FFMPEG || execFileSync(path.join(HERE, '..', '..', '.venv', 'bin', 'python'), ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())']).toString().trim();
fs.mkdirSync(path.join(BUILD, 'raw'), { recursive: true });
const browser = await chromium.launch({ args: ['--no-sandbox'] });
for (const sc of todo) {
  const tl = timeline.find((s) => s.id === sc.id);
  if (!tl) throw new Error(`${sc.id} is not in the timeline: run video/fallback/cut.py plan`);
  const at = tl.lines.map((l) => l.at);
  const { events, end } = sc.terminal.claude ? agentEvents(sc, at) : shellEvents(sc, at);
  const seconds = Math.max(tl.seconds, end + 1.5);
  const tmp = path.join(BUILD, 'terminal-rec', sc.id);
  fs.rmSync(tmp, { recursive: true, force: true });
  const opened = Date.now();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: tmp, size: { width: 1280, height: 720 } } });
  const page = await ctx.newPage();
  await page.addInitScript((s) => { window.__SESSION__ = s; }, { title: sc.terminal.title, badge: sc.terminal.badge, label: sc.terminal.label, events });
  await page.goto(pathToFileURL(path.join(HERE, 'terminal.html')).href);
  await page.waitForFunction(() => window.__DONE__ === true, null, { timeout: 180000 });
  const lead = ((await page.evaluate(() => window.__T0__)) - opened) / 1000; // video frames before the replay starts
  const ran = await page.evaluate(() => performance.now() / 1000);
  await page.waitForTimeout(Math.max(0, (seconds + 0.3 - ran) * 1000));
  const webm = await page.video().path();
  await ctx.close();
  const out = path.join(BUILD, 'raw', `${sc.id}.mp4`);
  execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', lead.toFixed(2), '-i', webm, '-t', seconds.toFixed(2), '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-r', '30', '-pix_fmt', 'yuv420p', '-an', out]);
  console.log(`${path.relative(process.cwd(), out)} (${seconds.toFixed(1)} s, ${events.length} events, lead ${lead.toFixed(2)} s trimmed)`);
}
await browser.close();
