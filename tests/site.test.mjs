/*
 * Landing page test: build output renders, demo editor mounts, tabs/copy work.
 * Run: node tests/site.test.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8301;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';

let chromium = null;
try {
  ({ chromium } = await import('/data/home/flower-web/node_modules/playwright-core/index.mjs'));
} catch {
  chromium = null;
}
if (!chromium || !fs.existsSync(CHROME)) {
  console.log('SKIP site test: playwright/chromium not available in this environment');
  process.exit(0);
}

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
    ['fitur', 'demo', 'install', 'mcp', 'build', 'platform', 'how'].every((s) => meta.sections.includes(s)),
    meta.sections.join(','));
  check('version stamped (not a placeholder)',
    /v\d+\.\d+\.\d+/.test(meta.version), meta.version.trim());

  // ticket #19: Hermes hero — two-column grid, GPT portrait art 1200x1800
  const hero = await page.evaluate(() => {
    const img = document.querySelector('.hero .art-img');
    const grid = document.querySelector('.hero .grid');
    return {
      src: img ? img.getAttribute('src') : '',
      natural: img ? [img.naturalWidth, img.naturalHeight] : [0, 0],
      complete: !!img && img.complete && img.naturalWidth > 0,
      cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      lang: document.documentElement.lang,
    };
  });
  check('hero uses the GPT portrait art (1200x1800)',
    hero.complete && hero.natural[0] === 1200 && hero.natural[1] === 1800,
    `${hero.src} ${hero.natural.join('x')}`);
  check('hero is two columns on desktop', hero.cols === 2, `${hero.cols} columns`);
  check('page copy is English', hero.lang === 'en', `lang=${hero.lang}`);

  // ticket #19: six feature cards, each with its own landscape art 760x507
  const feats = await page.evaluate(() => Array.from(document.querySelectorAll('#fitur .card')).map((c) => {
    const img = c.querySelector('img');
    return {
      src: img ? img.getAttribute('src') : '',
      natural: img ? [img.naturalWidth, img.naturalHeight] : [0, 0],
      ok: !!img && img.complete && img.naturalWidth > 0,
      title: (c.querySelector('h3') || {}).textContent || '',
    };
  }));
  check('six feature cards, each with its own art',
    feats.length === 6 && feats.every((f) => f.ok && f.natural[0] === 760 && f.natural[1] === 507),
    feats.map((f) => `${f.src.split('/').pop()} ${f.natural.join('x')}`).join(', '));
  check('feature art is distinct per card',
    new Set(feats.map((f) => f.src)).size === 6, feats.map((f) => f.src).join(','));

  // ticket #19: Platform section shows a screenshot of the real editor UI
  const platform = await page.evaluate(() => {
    const img = document.querySelector('#platform img');
    return {
      src: img ? img.getAttribute('src') : '',
      ok: !!img && img.complete && img.naturalWidth >= 1000,
      natural: img ? [img.naturalWidth, img.naturalHeight] : [0, 0],
      copy: (document.querySelector('#platform') || {}).innerText || '',
    };
  });
  check('platform section shows a real editor screenshot',
    platform.ok && /editor-ui\.jpg/.test(platform.src),
    `${platform.src} ${platform.natural.join('x')}`);
  check('platform names the one package',
    /CLI/.test(platform.copy) && /MCP/.test(platform.copy) && /REST/.test(platform.copy) &&
    /AI chat/.test(platform.copy) && /SDK/.test(platform.copy) && /prompt pack/.test(platform.copy),
    platform.copy.slice(0, 120).replace(/\n/g, ' '));

  // ticket #19: three how-it-works steps, each with art or a screenshot
  const steps = await page.evaluate(() => Array.from(document.querySelectorAll('#how .step')).map((s) => {
    const img = s.querySelector('img');
    return {
      ok: !!img && img.complete && img.naturalWidth > 0,
      title: (s.querySelector('h3') || {}).textContent || '',
    };
  }));
  check('three how-it-works steps, each with art',
    steps.length === 3 && steps.every((s) => s.ok),
    steps.map((s) => s.title).join(' / '));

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

  // maker: chip + free-text prompt must produce a real document in the editor
  await page.click('#makerChips [data-tpl="invoice"]');
  await page.waitForFunction(
    () => document.querySelectorAll('#editor table').length > 0 &&
          /FAKTUR/i.test(document.getElementById('editor').innerText),
    { timeout: 15000 });
  const made = await page.evaluate(() => ({
    rows: document.querySelectorAll('#editor table tr').length,
    name: (document.querySelector('.frame-bar .name') || {}).textContent || '',
    status: (document.getElementById('makerStatus') || {}).textContent || '',
  }));
  check('maker: chip builds a real invoice', made.rows >= 3 && /FAKTUR/i.test(made.name), made.status.trim().slice(0, 70));

  await page.fill('#makerInput', 'surat izin sakit untuk Budi');
  await page.press('#makerInput', 'Enter');
  await page.waitForFunction(
    () => /SURAT KETERANGAN/i.test(document.getElementById('editor').innerText),
    { timeout: 15000 });
  const promptOut = await page.evaluate(() => ({
    text: document.getElementById('editor').innerText,
    status: document.getElementById('makerStatus').textContent.trim(),
  }));
  check('maker: free-text prompt picks the right template',
    /SURAT KETERANGAN/i.test(promptOut.text) && /Budi/i.test(promptOut.text), promptOut.status.slice(0, 70));
  await page.screenshot({ path: path.join(ROOT, 'tests', 'site-maker.png') });

  // ribbon popovers must escape the ribbon's overflow clip (regression)
  const pop = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.dock-ribbon button')].find((b) => (b.getAttribute('title') || '') === 'Warna Font');
    if (!btn) return { found: false };
    btn.click();
    const p = document.querySelector('.dock-pop.on');
    const d = document.querySelector('.dock');
    if (!p || !d) return { found: true, opened: false };
    const pr = p.getBoundingClientRect(), dr = d.getBoundingClientRect();
    const inside = pr.top >= dr.top - 1 && pr.bottom <= dr.bottom + 1 && pr.left >= dr.left - 1 && pr.right <= dr.right + 1;
    btn.click();
    return { found: true, opened: true, inside, size: [Math.round(pr.width), Math.round(pr.height)] };
  });
  check('ribbon popover is not clipped', pop.found && pop.opened && pop.inside, JSON.stringify(pop.size || {}));

  // responsive
  for (const vp of [{ w: 390, h: 844, name: 'mobile' }, { w: 768, h: 1024, name: 'tablet' }]) {
    const p2 = await browser.newPage({ viewport: { width: vp.w, height: vp.h } });
    await p2.goto(`${BASE}/docs/index.html`, { waitUntil: 'load' });
    await p2.waitForSelector('#editor[data-dock-state="ready"]', { timeout: 30000 }).catch(() => {});
    await sleep(300);
    const m = await p2.evaluate(() => {
      const img = document.querySelector('.art-img');
      const art = document.querySelector('.hero .art');
      const h1 = document.querySelector('.hero h1');
      const ar = art.getBoundingClientRect(), hr = h1.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        artOk: !!img && img.complete && img.naturalWidth > 0,
        navHidden: getComputedStyle(document.querySelector('.nav nav')).display === 'none',
        h1: parseFloat(getComputedStyle(document.querySelector('h1')).fontSize),
        tableScroll: getComputedStyle(document.querySelector('.table-wrap')).overflowX,
        // ticket #19: on narrow screens the art sits below the headline, full-width
        artBelow: ar.top >= hr.bottom - 1,
        artWidth: Math.round(ar.width),
        viewport: window.innerWidth,
      };
    });
    check(`${vp.name}: no horizontal overflow`, m.overflow <= 1, `${m.overflow}px`);
    check(`${vp.name}: hero art loads`, m.artOk);
    check(`${vp.name}: layout adapts`, m.h1 < 70 && m.tableScroll === 'auto',
      `h1 ${m.h1}px`);
    check(`${vp.name}: hero art below the headline`, m.artBelow,
      `art top vs h1 bottom`);
    check(`${vp.name}: hero art is full-width`, m.artWidth >= m.viewport - 44,
      `${m.artWidth}px of ${m.viewport}px`);
    await p2.screenshot({ path: path.join(ROOT, 'tests', `site-${vp.name}.png`) });
    await p2.close();
  }
} catch (err) {
  check('site run', false, String((err && err.stack) || err).slice(0, 600));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

const failed = results.filter((r) => !r.ok);
console.log(`=== SITE: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);