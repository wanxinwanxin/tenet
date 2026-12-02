// Renders the coding-agent scene (s07) from a Claude Code transcript:
//   node video/render-terminal.mjs <transcript.jsonl> [--prompt "…"] [--sample]
// The transcript is Claude Code's own output: `claude -p "<prompt>" --output-format stream-json --verbose > t.jsonl`.
// Replays the session's text (its reply, the Tenet tool call, an excerpt of the tool result) in a terminal,
// timed to the scene's narration (video/build/timeline.json, from assemble.py), and records it with Playwright.
// A real transcript writes video/raw/s07-agent.mp4, which assemble.py uses. --sample (the hand-written fixture in
// video/transcripts/) writes video/build/s07-agent.sample.mp4 with a "Sample transcript" badge, for previews only.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VIDEO = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const sample = args.includes('--sample');
if (!file) throw new Error('usage: node video/render-terminal.mjs <transcript.jsonl> [--prompt "…"] [--sample]');
const SCENE = 's07-agent';

// Claude Code stream-json → what the terminal shows.
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const prompt = opt('prompt') || rows.find((r) => r.type === 'tenet_prompt')?.prompt || 'Implement KPAY-14.';
const shown = [];
for (const r of rows) {
  const content = r.message?.content;
  if (!Array.isArray(content)) continue;
  for (const c of content) {
    if (r.type === 'assistant' && c.type === 'text' && c.text.trim()) shown.push({ kind: 'say', text: c.text.trim() });
    if (r.type === 'assistant' && c.type === 'tool_use') {
      const [, server = '', name = c.name] = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(c.name) || [];
      shown.push({ kind: 'tool', server, name, args: Object.entries(c.input || {}).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ') });
    }
    if (r.type === 'user' && c.type === 'tool_result') {
      const text = Array.isArray(c.content) ? c.content.map((x) => x.text || '').join('\n') : String(c.content || '');
      shown.push({ kind: 'result', lines: excerpt(text) });
    }
  }
}

/** The tool result as Claude Code received it, cut to the lines that carry the verdict; dropped lines are marked. */
function excerpt(text) {
  let lines;
  try {
    lines = JSON.stringify(JSON.parse(text), null, 1).split('\n');
  } catch {
    lines = text.split('\n');
  }
  const keep = /"(key|verdict|decisionId|decision|owner)":/;
  const out = [];
  let skipped = 0;
  let decisions = 0;
  for (const l of lines) {
    if (/"verdict":/.test(l)) decisions += 1;
    if (decisions <= 1 && keep.test(l) && out.length < 10) {
      if (skipped) out.push(`… ${skipped} line${skipped > 1 ? 's' : ''}`);
      skipped = 0;
      out.push(l.trim().replace(/,$/, ''));
    } else skipped += 1;
  }
  if (skipped) out.push(`… ${skipped} more lines`);
  return out;
}

// Timing: events follow the narration lines of this scene when the timeline exists.
const tl = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(VIDEO, 'build', 'timeline.json'), 'utf8')).find((s) => s.id === SCENE);
  } catch {
    return null;
  }
})();
const at = tl?.lines?.map((l) => l.at) || [0.6, 5.2, 9.6, 17.0];
const seconds = tl?.seconds || 23;
const firstSay = shown.findIndex((e) => e.kind === 'say');
const toolIdx = shown.findIndex((e) => e.kind === 'tool');
let t = Math.max(at[1] - 1.6, 3.2);
for (const [i, e] of shown.entries()) {
  if (e.kind === 'tool') t = Math.max(t, at[1]);
  if (e.kind === 'result') t = Math.max(t, at[2] - 0.6);
  const afterTool = e.kind === 'say' && i > toolIdx && toolIdx >= 0;
  if (afterTool) t = Math.max(t, Math.min(at[3] - 1.5, at[2] + 3));
  e.at = Number(t.toFixed(2));
  e.cps = afterTool ? 150 : 90;
  t += e.kind === 'say' ? 0.8 + e.text.length / e.cps : 1.4;
}
if (firstSay < 0 || toolIdx < 0) console.warn('warning: no reply or no tool call in this transcript');

const outMp4 = sample ? path.join(VIDEO, 'build', `${SCENE}.sample.mp4`) : path.join(VIDEO, 'raw', `${SCENE}.mp4`);
const tmp = path.join(VIDEO, 'build', 'terminal-rec');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
fs.mkdirSync(path.dirname(outMp4), { recursive: true });

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: tmp, size: { width: 1280, height: 720 } } });
const page = await ctx.newPage();
await page.addInitScript((s) => { window.__SESSION__ = s; }, { prompt, cwd: '~/payments-api', sample, events: shown });
await page.goto(pathToFileURL(path.join(VIDEO, 'scenes', 'terminal.html')).href);
await page.waitForFunction(() => window.__DONE__ === true, null, { timeout: 120000 });
const end = Math.max(seconds, t + 2.5);
await page.waitForTimeout(Math.max(0, end * 1000 - (await page.evaluate(() => performance.now()))));
const webm = await page.video().path();
await ctx.close();
await browser.close();
const ff = process.env.FFMPEG || execFileSync(path.join(VIDEO, '..', '.venv', 'bin', 'python'), ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())']).toString().trim();
execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-i', webm, '-t', String(end), '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-r', '30', '-pix_fmt', 'yuv420p', '-an', outMp4]);
console.log(`${path.relative(process.cwd(), outMp4)} (${end.toFixed(1)} s, ${shown.length} events${sample ? ', SAMPLE' : ''})`);
