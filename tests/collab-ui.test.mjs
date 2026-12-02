import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4279;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-collab-ui-'));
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

async function ready(page) {
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForSelector('[data-dock-state="ready"]', { timeout: 25000 });
}

test('typing in one browser appears in the other without a reload', async (t) => {
  if (!pw || !fs.existsSync(CHROME)) { t.skip('playwright/chromium not available'); return; }
  browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const a = await browser.newPage();
  await ready(a);
  const b = await browser.newPage();
  await ready(b);
  await a.waitForTimeout(700);

  await a.click('.dock-p');
  await a.keyboard.press('End');
  await a.keyboard.type(' ALPHA-FROM-A', { delay: 20 });
  await a.waitForTimeout(1400);

  const textB = await b.evaluate(() => document.querySelector('.dock-p').textContent);
  assert.match(textB, /ALPHA-FROM-A/);
});

test('two people typing in different paragraphs keep both edits', async (t) => {
  if (!pw || !fs.existsSync(CHROME)) { t.skip('playwright/chromium not available'); return; }
  browser = browser || await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const a = await browser.newPage();
  const b = await browser.newPage();
  await ready(a);
  await ready(b);
  await a.waitForTimeout(700);

  const ids = await a.evaluate(() => [...document.querySelectorAll('.dock-p')].slice(0, 4).map((p) => p.dataset.blockId));
  const thirdId = ids[2];

  await a.click(`[data-block-id="${ids[0]}"]`);
  await a.keyboard.press('End');
  const typeA = a.keyboard.type(' EDIT-A', { delay: 15 });

  await b.click(`[data-block-id="${thirdId}"]`);
  await b.keyboard.press('End');
  const typeB = b.keyboard.type(' EDIT-B', { delay: 15 });
  await Promise.all([typeA, typeB]);
  await a.waitForTimeout(1800);

  const textA = await a.evaluate((id) => document.querySelector(`[data-block-id="${id}"]`).textContent, ids[0]);
  const textB = await a.evaluate((id) => document.querySelector(`[data-block-id="${id}"]`).textContent, thirdId);
  const textB0 = await b.evaluate((id) => document.querySelector(`[data-block-id="${id}"]`).textContent, ids[0]);
  const textB2 = await b.evaluate((id) => document.querySelector(`[data-block-id="${id}"]`).textContent, thirdId);

  assert.match(textA, /EDIT-A/);
  assert.match(textB, /EDIT-B/);
  assert.match(textB0, /EDIT-A/);
  assert.match(textB2, /EDIT-B/);
});

test('two people typing in the same paragraph merge both edits', async (t) => {
  if (!pw || !fs.existsSync(CHROME)) { t.skip('playwright/chromium not available'); return; }
  if (browser) await browser.close().catch(() => {});
  browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const a = await browser.newPage();
  const b = await browser.newPage();
  await ready(a);
  await ready(b);
  await a.waitForTimeout(700);

  const id = await a.evaluate(() => document.querySelectorAll('.dock-p')[1].dataset.blockId);

  await a.click(`[data-block-id="${id}"]`);
  await a.keyboard.press('End');
  await a.keyboard.type(' TAIL-A', { delay: 20 });

  await b.click(`[data-block-id="${id}"]`);
  await b.keyboard.press('Home');
  await b.keyboard.type('HEAD-B ', { delay: 20 });
  await a.waitForTimeout(3200);

  const textA = await a.evaluate((x) => document.querySelector(`[data-block-id="${x}"]`).textContent, id);
  const textB = await b.evaluate((x) => document.querySelector(`[data-block-id="${x}"]`).textContent, id);

  const countA = (textA.match(/TAIL-A/g) || []).length;
  const countB = (textB.match(/TAIL-A/g) || []).length;
  assert.match(textA, /HEAD-B/);
  assert.match(textA, /TAIL-A/);
  assert.match(textB, /HEAD-B/);
  assert.match(textB, /TAIL-A/);
  assert.equal(countA, 1, 'no duplicated tail insert');
  assert.equal(countB, 1, 'no duplicated tail insert');
});
