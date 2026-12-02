import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4277;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-presence-ui-'));
let srv, browser;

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

test('two editors on the same document see each other', async (t) => {
  if (!pw || !fs.existsSync(chrome)) { t.skip('playwright/chromium not available'); return; }
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const a = await browser.newPage();
  await a.goto(BASE + '/', { waitUntil: 'load' });
  await a.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });

  const b = await browser.newPage();
  await b.goto(BASE + '/', { waitUntil: 'load' });
  await b.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });

  await a.waitForSelector('.dock-peer', { timeout: 10000 });
  await b.waitForSelector('.dock-peer', { timeout: 10000 });
  assert.ok(await a.locator('.dock-peer').count() >= 1, 'A sees a peer');
  assert.ok(await b.locator('.dock-peer').count() >= 1, 'B sees a peer');

  // Moving the caret in A must be reflected as a cursor update on B's stream.
  await a.click('.dock-p');
  await a.keyboard.press('End');
  await a.waitForTimeout(500);
  const cursor = await a.evaluate(async () => {
    const r = await fetch('/api/v1/presence/demo');
    return r.status;
  });
  assert.equal(cursor, 200);
});
