/*
 * Landing page test: build output renders, demo editor mounts, tabs/copy work.
 * Run: node tests/site.test.mjs
 */
import { chromium } from '/data/home/flower-web/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8301;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

// static server over the repo root so ../engine/* resolves like GitHub Pages
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1',
  '--directory', ROOT], { stdio: 'ignore' });
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${BASE}/docs/index.html`)).ok) break; } catch { /* retry */ }
  await sleep(200);
}

let browser;
try {
  browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if ((m.location().url || '').includes('favicon')) return;
    errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(`${BASE}/docs/index.html`, { waitUntil: 'load' });

  const meta = await page.evaluate(() => ({
    title: document.title,
    description: (document.querySelector('meta[name=description]') || {}).content || '',
    keywords: (document.querySelector('meta[name=keywords]') || {}).content || '',
    ld: !!document.querySelector('script[type="application/ld+json"]'),
    sections: Array.from(document.querySelectorAll('section[id]')).map((s) => s.id),
    version: (document.querySelector('.frame-bar .right') || {}).textContent || '',
  }));
  check('page title mentions DOCX + MCP',
    /DOCX/.test(meta.title) && /MCP/.test(meta.title), meta.title.slice(0, 70));
  check('meta description + keywords present',
    meta.description.length > 60 && /docx|ooxml/i.test(meta.keywords),
    `${meta.description.length} chars, ${meta.keywords.split(',').length} keywords`);
  check('schema.org JSON-LD present', meta.ld);
  check('all sections render',
    ['fitur', 'demo', 'install', 'mcp', 'build'].every((s) => meta.sections.includes(s)),
    meta.sections.join(','));
  check('version stamped (not a placeholder)',
    /v\d+\.\d+\.\d+/.test(meta.version), meta.version.trim());

  // demo editor inside the page
  const ready = await page.waitForSelector('#editor[data-dock-state="ready"]', { timeout: 30000 })
    .then(() => true).catch(() => false);
  check('embedded demo editor mounts', ready);
  const demo = await page.evaluate(() => ({
    tabs: document.querySelectorAll('#editor .dock-tab').length,
    paragraphs: document.querySelectorAll('#editor .dock-p').length,
    pages: document.querySelectorAll('#editor .dock-page').length,
  }));
  check('demo shows a real document',
    demo.tabs === 6 && demo.paragraphs > 50 && demo.pages >= 1,
    `${demo.tabs} tabs, ${demo.paragraphs} paragraphs, ${demo.pages} pages`);

  // tabs switch panes
  await page.click('.tab[data-pane="p3"]');
  const paneSwitch = await page.evaluate(() =>
    !document.getElementById('p3').hidden && document.getElementById('p1').hidden);
  check('install tabs switch panes', paneSwitch);

  // copy button uses clipboard API
  const copyWorks = await page.evaluate(async () => {
    const btn = document.querySelector('#p1 .copy');
    btn.click();
    await new Promise((r) => setTimeout(r, 120));
    return btn.textContent === 'copied';
  });
  check('copy button copies snippet', copyWorks);

  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  // reload at the top so the hero screenshot is not affected by scroll state
  await page.goto(`${BASE}/docs/index.html`, { waitUntil: 'load' });
  await page.waitForSelector('#editor[data-dock-state="ready"]', { timeout: 30000 }).catch(() => {});
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(() => window.scrollY === 0, null, { timeout: 5000 }).catch(() => {});
  await sleep(300);
  await page.screenshot({ path: path.join(ROOT, 'tests', 'site-hero.png') });
  await page.screenshot({ path: path.join(ROOT, 'tests', 'site-full.png'), fullPage: true });
  console.log('shots: tests/site-hero.png, tests/site-full.png');
} catch (err) {
  check('site run', false, String((err && err.stack) || err).slice(0, 600));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

const failed = results.filter((r) => !r.ok);
console.log(`=== SITE: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);