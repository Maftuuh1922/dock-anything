import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4286;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-smoke-'));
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
    stdio: 'ignore', cwd: tmp, env: { ...process.env, DOCK_DOCS_DIR: path.join(tmp, 'docs'), DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db') },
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

const panels = `[...document.querySelectorAll('.dock-pop.on, .dock-modal.on, .dock-share-modal.on, .dock-chat.on, .dock-trans.on')].length`;

test('every labelled control opens a real panel (no dead buttons)', async (t) => {
  if (!pw || !fs.existsSync(CHROME)) { t.skip('playwright/chromium not available'); return; }
  browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });

  const cases = [
    ['Navigasi', '.dock-tbtn'],
    ['Menyunting', '.dock-tbtn'],
    ['Komentar', '.dock-tbtn'],
    ['Bagikan', '.dock-tbtn'],
  ];
  for (const [label, sel] of cases) {
    const btn = page.locator(sel, { hasText: label }).first();
    assert.ok(await btn.count(), label + ' button present');
    await btn.click();
    await page.waitForTimeout(350);
    const open = await page.evaluate(panels);
    assert.ok(open > 0, label + ' opens a panel');
    await page.evaluate(() => document.querySelectorAll('.on').forEach((e) => {
      if (/dock-(pop|modal|share-modal|chat|trans)/.test(e.className)) e.classList.remove('on');
    }));
    await page.waitForTimeout(150);
  }

  await page.click('button[title="Draf tersimpan"]');
  await page.waitForTimeout(300);
  assert.ok((await page.evaluate(panels)) > 0, 'Draf opens');
  await page.keyboard.press('Escape');

  await page.click('button[title="Pengaturan"]');
  await page.waitForTimeout(400);
  assert.ok((await page.evaluate(panels)) > 0, 'Settings opens');
  await page.evaluate(() => document.querySelectorAll('.dock-settings-modal.on').forEach((e) => e.classList.remove('on')));

  await page.click('button[title="Riwayat versi"]');
  await page.waitForTimeout(600);
  assert.ok((await page.evaluate(panels)) > 0, 'Versions opens');
});
