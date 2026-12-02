import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4282;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-settings-'));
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

test('every feature has a switch that persists and takes effect', async (t) => {
  if (!pw || !fs.existsSync(CHROME)) { t.skip('playwright/chromium not available'); return; }
  browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 950 } });
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });

  await page.click('button[title="Pengaturan"]');
  await page.waitForSelector('.dock-feature-row', { timeout: 5000 });
  const rows = await page.locator('.dock-feature-row').count();
  assert.equal(rows, 8);

  // turn off comments and outline
  await page.locator('.dock-feature-row', { hasText: 'Komentar' }).locator('input').uncheck();
  await page.locator('.dock-feature-row', { hasText: 'Navigasi' }).locator('input').uncheck();
  await page.waitForTimeout(250);

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('dock.features.v1')));
  assert.equal(stored.comments, false);
  assert.equal(stored.outline, false);
  assert.ok(await page.locator('button[title="Komentar"]').isHidden());
  assert.ok(await page.locator('button[title="Navigasi"]').isHidden());

  // survives a reload
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });
  assert.ok(await page.locator('button[title="Komentar"]').isHidden());
  assert.ok(await page.locator('button[title="Navigasi"]').isHidden());
});
