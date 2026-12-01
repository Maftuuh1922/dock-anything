/*
 * Web editor E2E: real Chromium, own engine, own renderer.
 * Proves the page renders a real DOCX, accepts edits, and saves back.
 * Run: node tests/e2e.test.mjs
 */
import { chromium } from '/data/home/flower-web/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8291;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

async function waitServer(url, ms = 10000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if ((await fetch(url)).ok) return true; } catch { /* retry */ }
    await sleep(200);
  }
  return false;
}

const server = spawn('node', [path.join(ROOT, 'server/http.js'), String(PORT)], { stdio: 'ignore' });
let browser;

try {
  check('http server up', await waitServer(`${BASE}/doc`));

  browser = await chromium.launch({
    executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  const errors = [];
  const bad = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location().url || '';
    if (url.includes('favicon')) return; // browser auto-requests it; harmless
    errors.push(m.text() + ' @ ' + url);
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().includes('favicon')) bad.push(`${r.status()} ${r.url()}`);
  });

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });

  // 1. globals loaded in order
  const globals = await page.evaluate(() => ({
    zip: !!globalThis.DockAnything?.zip,
    xml: !!globalThis.DockAnything?.xml,
    docx: !!globalThis.DockAnything?.docx,
    ops: !!globalThis.DockAnything?.ops,
    editor: !!globalThis.DockAnythingEditor,
  }));
  check('all engine + editor globals present',
    Object.values(globals).every(Boolean), JSON.stringify(globals));

  // 2. auto-mount + ready
  const st = await page.waitForSelector('#editor[data-dock-state="ready"]', { timeout: 30000 })
    .then(() => true).catch(() => false);
  check('editor reaches ready state', st);

  // 3. real DOCX content rendered as editable paragraphs
  const rendered = await page.evaluate(() => {
    const ps = document.querySelectorAll('#editor .dock-p');
    const text = Array.from(ps).map((p) => p.textContent).join('\n');
    return { paragraphs: ps.length, textLen: text.length, preview: text.slice(0, 80),
      editable: ps[0] && ps[0].isContentEditable };
  });
  check('DOCX rendered into editable paragraphs',
    rendered.paragraphs > 10 && rendered.textLen > 500 && rendered.editable,
    `${rendered.paragraphs} paragraphs, ${rendered.textLen} chars, editable=${rendered.editable}`);

  // 4. tables rendered
  const tables = await page.evaluate(() => document.querySelectorAll('#editor table.dock-table').length);
  check('tables rendered', tables >= 1, `${tables} tables`);

  // 5. typing updates the DOM (our renderer, contenteditable)
  await page.click('#editor .dock-p');
  await page.keyboard.press('End');
  await page.keyboard.type(' DOCK-E2E');
  const typed = await page.evaluate(() =>
    document.querySelector('#editor .dock-page').textContent.includes('DOCK-E2E'));
  check('typing into document', typed);

  // 6. bold button applies formatting. Track the target paragraph by its text
  //    (rerender() replaces the DOM nodes, so an attribute marker would vanish).
  const targetText = await page.evaluate(() => {
    const walker = document.createTreeWalker(
      document.querySelector('#editor .dock-page'), NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && node.textContent.trim().length < 5) node = walker.nextNode();
    if (!node) return null;
    const p = node.parentElement.closest('.dock-p');
    if (!p) return null;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 5);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return p.textContent.slice(0, 30);
  });
  check('selection prepared for bold', Boolean(targetText), targetText || '');
  await page.evaluate(() => {
    Array.from(document.querySelectorAll('#editor .dock-btn'))
      .find((b) => b.textContent === 'B').click();
  });
  const boldApplied = await page.evaluate((prefix) => {
    const p = Array.from(document.querySelectorAll('#editor .dock-p'))
      .find((el) => el.textContent.startsWith(prefix));
    if (!p) return false;
    return /font-weight:\s*700/.test(p.outerHTML) || p.innerHTML.includes('<b');
  }, targetText);
  check('bold toolbar applies formatting', boldApplied);

  // 7. save -> POST -> server stores real zip
  const savedDir = path.join(ROOT, 'server', 'saved');
  if (fs.existsSync(savedDir)) fs.rmSync(savedDir, { recursive: true });
  const saveEvent = await page.evaluate(async () => {
    const el = document.getElementById('editor');
    const got = new Promise((resolve, reject) => {
      el.addEventListener('dock:save', (e) => resolve(e.detail.response), { once: true });
      el.addEventListener('dock:error', (e) =>
        reject(new Error(e.detail.phase + ': ' + (e.detail.error && e.detail.error.message))), { once: true });
    });
    Array.from(el.querySelectorAll('.dock-btn')).find((b) => b.textContent === 'Simpan').click();
    return got;
  });
  check('save round-trip', saveEvent && saveEvent.ok === true, JSON.stringify(saveEvent));

  const files = fs.existsSync(savedDir) ? fs.readdirSync(savedDir) : [];
  const savedFile = files[0] ? path.join(savedDir, files[0]) : null;
  const magic = savedFile ? fs.readFileSync(savedFile).subarray(0, 2).toString() : '';
  check('file stored on disk (zip magic)', magic === 'PK', savedFile ? files[0] : 'no file');

  // 8. saved file: valid zip + contains our typed text (python cross-check)
  if (savedFile) {
    const py = execFileSync('python3', ['-c', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None, 'corrupt'
x = z.read('word/document.xml').decode('utf-8')
xml.dom.minidom.parseString(x)
assert 'DOCK-E2E' in x, 'typed text not in saved docx'
print('valid zip + typed text present, %d entries' % len(z.namelist()))
`, savedFile], { encoding: 'utf8' }).trim();
    check('saved DOCX valid + contains edit (python)', true, py);
  } else {
    check('saved DOCX valid + contains edit (python)', false, 'no file');
  }

  // 9. save state attribute
  const saveAttr = await page.getAttribute('#editor', 'data-dock-save');
  check('data-dock-save=saved', saveAttr === 'saved', saveAttr);

  // 10. no console errors / no 4xx
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  check('no 4xx/5xx responses', bad.length === 0, bad.slice(0, 3).join(' | '));

  const shot = path.join(ROOT, 'tests', 'e2e-screenshot.png');
  await page.screenshot({ path: shot });
  console.log('screenshot:', shot);
} catch (err) {
  check('e2e run', false, String(err && err.stack || err).slice(0, 700));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

const failed = results.filter((r) => !r.ok);
console.log(`=== WEB E2E: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
