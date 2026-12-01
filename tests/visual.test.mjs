/*
 * Visual smoke: load the demo, wait for ready, screenshot.
 * Run: node tests/visual.test.mjs
 */
import { chromium } from '/data/home/flower-web/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8293;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';

const server = spawn('node', [path.join(ROOT, 'server/http.js'), String(PORT)], { stdio: 'ignore' });
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`${BASE}/doc`)).ok) break; } catch { /* retry */ }
  await sleep(200);
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#editor[data-dock-state="ready"]', { timeout: 30000 }).catch(() => {});
await sleep(400);

const info = await page.evaluate(() => ({
  state: document.querySelector('#editor').getAttribute('data-dock-state'),
  tabs: Array.from(document.querySelectorAll('.dock-tab')).map((b) => b.textContent),
  groups: Array.from(document.querySelectorAll('.dock-panel.on .dock-glabel')).map((g) => g.textContent),
  pages: document.querySelectorAll('.dock-page').length,
  paragraphs: document.querySelectorAll('.dock-p').length,
  status: document.querySelector('.dock-statusbar')?.textContent,
}));
console.log(JSON.stringify(info, null, 2));
if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

await page.screenshot({ path: path.join(ROOT, 'tests', 'visual-home.png') });
console.log('shots: tests/visual-home.png');

for (const tab of ['insert', 'layout', 'review']) {
  await page.click(`.dock-tab[data-tab="${tab}"]`);
  await sleep(150);
  await page.screenshot({ path: path.join(ROOT, 'tests', `visual-${tab}.png`) });
}

await browser.close();
server.kill('SIGTERM');