import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4281;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-drafts-'));
const CHROME = process.env.DOCK_CHROME || '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';
let srv, browser;

async function loadPlaywright() {
  for (const p of ['/data/home/flower-web/node_modules/playwright-core/index.mjs', 'playwright-core']) {
    try { return await import(p); } catch {}
  }
  return null;
}
const pw = await loadPlaywright();

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore', cwd: tmp, env: { ...process.env, DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db') },
  });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
});
after(async () => {
  if (browser) await browser.close().catch(() => {});
  if (srv) srv.kill();
});

test('home toolbar exposes new / template / drafts, and a blank page offers a start card', async (t) => {
  if (!pw || !fs.existsSync(CHROME)) { t.skip('playwright/chromium not available'); return; }
  browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });

  const quick = page.locator('.dock-ribbon button:visible', { hasText: /^(Baru|New)$/ });
  assert.ok(await quick.count() >= 1, 'new button visible on the default tab');

  await quick.first().click();
  await page.waitForSelector('.dock-empty', { timeout: 5000 });
  assert.match(await page.locator('.dock-empty-title').textContent(), /Kanvas kosong|Empty/);

  await page.click('.dock-empty-actions button');
  await page.keyboard.type('Catatan pertama', { delay: 15 });
  const text = await page.evaluate(() => document.querySelector('.dock-p').textContent);
  assert.match(text, /Catatan pertama/);
  assert.equal(await page.locator('.dock-empty').count(), 0, 'start card disappears once there is text');
});

test('typing autosaves a draft that can be reopened', async (t) => {
  if (!pw || !fs.existsSync(CHROME)) { t.skip('playwright/chromium not available'); return; }
  browser = browser || await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });
  await page.locator('.dock-p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' DRAFT-MARKER', { delay: 15 });
  await page.waitForTimeout(2600);

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('dock.drafts.v1') || '[]'));
  assert.ok(saved.length >= 1, 'draft in storage');
  assert.ok(JSON.stringify(saved[0].doc).includes('DRAFT-MARKER'), 'draft holds the text');

  await page.click('button[title="Draf tersimpan"]');
  await page.waitForSelector('.dock-draft-row', { timeout: 5000 });
  assert.ok(await page.locator('.dock-draft-row').count() >= 1);
});
