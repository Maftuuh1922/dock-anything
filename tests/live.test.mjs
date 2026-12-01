/*
 * Live check: the published GitHub Pages site loads and its demo editor mounts.
 * Run: node tests/live.test.mjs
 */
import { chromium } from '/data/home/flower-web/node_modules/playwright-core/index.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const URL = 'https://maftuuh1922.github.io/dock-anything/';
const CHROME = '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const failed = [];
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().includes('favicon')) failed.push(`${r.status()} ${r.url()}`);
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });

  check('live page title', /DOCX/.test(await page.title()), (await page.title()).slice(0, 60));

  const ready = await page.waitForSelector('#editor[data-dock-state="ready"]', { timeout: 40000 })
    .then(() => true).catch(() => false);
  check('live demo editor reaches ready', ready);

  const info = await page.evaluate(() => ({
    paragraphs: document.querySelectorAll('#editor .dock-p').length,
    pages: document.querySelectorAll('#editor .dock-page').length,
    tabs: document.querySelectorAll('#editor .dock-tab').length,
    groups: Array.from(document.querySelectorAll('#editor .dock-panel.on .dock-glabel'))
      .map((g) => g.textContent),
  }));
  check('live document renders', info.paragraphs > 50 && info.pages >= 1,
    `${info.paragraphs} paragraphs, ${info.pages} pages`);
  check('live ribbon present', info.tabs === 6 && info.groups.length === 5,
    `${info.tabs} tabs · ${info.groups.join('/')}`);
  check('all live assets load', failed.length === 0, failed.slice(0, 3).join(' | '));

  await page.screenshot({ path: path.join(ROOT, 'tests', 'live-site.png') });
  console.log('shot: tests/live-site.png');
} catch (err) {
  check('live run', false, String((err && err.stack) || err).slice(0, 500));
} finally {
  await browser.close().catch(() => {});
}

const bad = results.filter((r) => !r.ok);
console.log(`=== LIVE: ${results.length - bad.length}/${results.length} passed ===`);
process.exit(bad.length ? 1 : 0);