// Stills for the no-login fallback cut, into video/build/fallback/cards/:
//   title.png, end.png and every caption-<scene>-<n>.png from video/scenes/card.html (read only);
//   how.png, notshown.png, numbers.png and a slate-<scene>.png per terminal scene from video/fallback/cards.html.
//   node video/fallback/render-cards.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VIDEO = path.join(HERE, '..');
const OUT = path.join(VIDEO, 'build', 'fallback', 'cards');
fs.mkdirSync(OUT, { recursive: true });
const { scenes } = JSON.parse(fs.readFileSync(path.join(HERE, 'narration.json'), 'utf8'));
const shared = pathToFileURL(path.join(VIDEO, 'scenes', 'card.html')).href;
const own = pathToFileURL(path.join(HERE, 'cards.html')).href;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
let count = 0;
async function render(base, name, params, transparent = false) {
  await page.goto(`${base}?${new URLSearchParams(params)}`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), omitBackground: transparent });
  count += 1;
}
for (const card of ['title', 'end']) await render(shared, card, { card });
for (const card of ['how', 'notshown', 'numbers']) await render(own, card, { card });
for (const sc of scenes) {
  if (sc.kind === 'terminal') await render(own, `slate-${sc.id}`, { card: 'slate', title: sc.id });
  for (const [i, line] of sc.lines.entries()) await render(shared, `caption-${sc.id}-${i + 1}`, { card: 'caption', text: line.text }, true);
}
await browser.close();
console.log(`${count} images in ${path.relative(process.cwd(), OUT)}`);
