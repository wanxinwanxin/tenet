// Renders the video's still images from scenes/card.html with Playwright (no login needed):
//   node video/render-cards.mjs
// Writes video/build/cards/: title.png, numbers.png, end.png, a placeholder slate for every browser or
// terminal scene (slate-<scene>.png), and a transparent caption overlay for every narration line
// (caption-<scene>-<n>.png). video/assemble.py puts them together.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VIDEO = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(VIDEO, 'build', 'cards');
fs.mkdirSync(OUT, { recursive: true });
const { scenes } = JSON.parse(fs.readFileSync(path.join(VIDEO, 'narration.json'), 'utf8'));
const base = pathToFileURL(path.join(VIDEO, 'scenes', 'card.html')).href;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
async function render(name, params, transparent = false) {
  await page.goto(`${base}?${new URLSearchParams(params)}`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), omitBackground: transparent });
}

const assignOn = scenes.some((s) => s.id === 's07b-assign' && s.enabled !== false);
await render('title', { card: 'title' });
await render('numbers', { card: 'numbers' });
await render('end', assignOn ? { card: 'end', extra: 'Assign it to Tenet' } : { card: 'end' });
let n = 0;
let count = 3;
for (const sc of scenes) {
  if (sc.enabled === false) continue;
  n += 1;
  if (sc.kind !== 'card') {
    await render(`slate-${sc.id}`, { card: 'slate', n, title: sc.title, shot: sc.shot });
    count += 1;
  }
  for (const [i, line] of sc.lines.entries()) {
    await render(`caption-${sc.id}-${i + 1}`, { card: 'caption', text: line.text }, true);
    count += 1;
  }
}
await browser.close();
console.log(`${count} images in ${path.relative(process.cwd(), OUT)}`);
