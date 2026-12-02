import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4263;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-ui-'));
let srv, browser, page;

async function loadPlaywright() {
  for (const p of ['/data/home/flower-web/node_modules/playwright-core/index.mjs', 'playwright-core']) {
    try { return await import(p); } catch {}
  }
  return null;
}
const pw = await loadPlaywright();
const chrome = process.env.DOCK_CHROME || '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore', cwd: tmp,
    env: { ...process.env, DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db') },
  });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
});

after(async () => {
  if (browser) await browser.close().catch(() => {});
  if (srv) srv.kill();
});

test('a signed-in account writes a comment that survives a reload', async (t) => {
  if (!pw || !fs.existsSync(chrome)) { t.skip('playwright/chromium not available'); return; }
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });
  await page.click('.dock-tbtn:has-text("Komentar")');
  await page.waitForSelector('.dock-auth-input', { timeout: 8000 });

  const email = `ui${Date.now()}@example.com`;
  await page.fill('.dock-auth-input[type=email]', email);
  await page.fill('.dock-auth-input[type=password]', 'rahasia123');
  await page.fill('input[placeholder^="nama"]', 'UI Tester');
  await page.click('button:has-text("Daftar")');
  await page.waitForSelector('.dock-cloud-who', { timeout: 10000 });
  assert.equal((await page.textContent('.dock-cloud-who')).trim(), 'UI Tester');

  const body = 'Komentar dari akun ' + email;
  await page.fill('.dock-cloud-row .dock-auth-input', body);
  await page.press('.dock-cloud-row .dock-auth-input', 'Enter');
  await page.waitForSelector('.dock-cloud-item', { timeout: 10000 });
  assert.match(await page.textContent('.dock-cloud-item'), /UI Tester/);

  // Reload: the session cookie persists and the comment comes back from SQLite.
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });
  await page.click('.dock-tbtn:has-text("Komentar")');
  await page.waitForSelector('.dock-cloud-item', { timeout: 10000 });
  assert.match(await page.textContent('.dock-cloud-item'), /Komentar dari akun/);
  assert.deepEqual(errors, []);
});
