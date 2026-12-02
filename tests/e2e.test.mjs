/*
 * Web E2E: Word-style editor in real Chromium.
 * Run: node tests/e2e.test.mjs
 * Skips cleanly (exit 0) when Playwright / the Chromium binary is absent.
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8293;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';

let chromium = null;
try {
  ({ chromium } = await import('/data/home/flower-web/node_modules/playwright-core/index.mjs'));
} catch {
  chromium = null;
}
if (!chromium || !fs.existsSync(CHROME)) {
  console.log('SKIP web e2e: playwright/chromium not available in this environment');
  process.exit(0);
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

const server = spawn('node', [path.join(ROOT, 'server/http.js'), String(PORT)], { stdio: 'ignore' });
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${BASE}/doc`)).ok) break; } catch { /* retry */ }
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

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });

  // 1. ready + shell
  const ready = await page.waitForSelector('#editor[data-dock-state="ready"]', { timeout: 30000 })
    .then(() => true).catch(() => false);
  check('editor ready', ready);

  const shell = await page.evaluate(() => ({
    tabs: Array.from(document.querySelectorAll('.dock-tab')).map((b) => b.textContent.trim()),
    groups: Array.from(document.querySelectorAll('.dock-panel.on .dock-glabel')).map((g) => g.textContent.trim()),
    pages: document.querySelectorAll('.dock-page').length,
    paragraphs: document.querySelectorAll('.dock-p').length,
    tables: document.querySelectorAll('.dock-table').length,
    status: document.querySelector('.dock-statusbar').textContent,
  }));
  check('Word tabs present',
    shell.tabs.join(',') === 'File,Beranda,Sisipkan,Tata Letak,Tinjau,Bantuan', shell.tabs.join(','));
  check('Home groups present',
    shell.groups.join(',') === 'Buat,Papan Klip,Font,Paragraf,Gaya,Pengeditan', shell.groups.join(','));
  check('document paginated', shell.pages >= 2 && shell.paragraphs > 50,
    `${shell.pages} pages, ${shell.paragraphs} paragraphs`);
  check('tables rendered', shell.tables >= 1, `${shell.tables} tables`);
  check('status bar has page + words',
    /Halaman\s+\d+\s+dari\s+\d+/.test(shell.status) && /Kata/.test(shell.status),
    shell.status.replace(/\s+/g, ' '));

  // 2. typing
  await page.click('.dock-p');
  await page.keyboard.press('End');
  await page.keyboard.type(' DOCK-E2E');
  const typed = await page.evaluate(() =>
    document.querySelector('.dock-pagebody').textContent.includes('DOCK-E2E'));
  check('typing writes into the page', typed);

  // 3. bold on selection
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector('.dock-pagebody'),
      NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && node.textContent.trim().length < 6) node = walker.nextNode();
    const r = document.createRange();
    r.setStart(node, 0);
    r.setEnd(node, Math.min(5, node.textContent.length));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.click('[aria-label="Tebal"]');
  const bolded = await page.evaluate(() => {
    const spans = Array.from(document.querySelectorAll('.dock-p span'));
    return spans.some((s) => s.style.fontWeight === '700');
  });
  check('Bold button applies bold', bolded);

  // 4. font family
  await page.selectOption('select.dock-select.font', 'Georgia');
  const fontApplied = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.dock-p span'))
      .some((s) => (s.style.fontFamily || '').includes('Georgia')));
  check('font family select applies font', fontApplied);

  // 5. alignment
  await page.click('.dock-p');
  await page.click('[aria-label="Tengah"]');
  const centered = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.dock-p')).some((p) => p.dataset.jc === 'center'));
  check('Center alignment applies', centered);

  // 6. bullets
  await page.click('[aria-label="Poin"]');
  const bulleted = await page.evaluate(() => document.querySelectorAll('.dock-listmark').length > 0);
  check('Bullets create list items', bulleted);

  // 7. insert table via Insert tab
  const beforeTables = await page.evaluate(() => document.querySelectorAll('.dock-table').length);
  await page.click('.dock-tab[data-tab="insert"]');
  await page.click('[aria-label="Tabel"]');
  await page.waitForSelector('.dock-pop.on .dock-grid i');
  await page.click('.dock-pop.on .dock-grid i[data-r="1"][data-c="2"]');
  await sleep(150);
  const afterTables = await page.evaluate(() => document.querySelectorAll('.dock-table').length);
  check('Insert table adds a table', afterTables === beforeTables + 1,
    `${beforeTables} → ${afterTables}`);

  // 7b. insert picture via Insert tab (same op as CLI `dock image insert`)
  const pngPath = path.join(os.tmpdir(), 'dock-e2e-1x1.png');
  fs.writeFileSync(pngPath, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64'));
  await page.click('.dock-tab[data-tab="insert"]');
  await page.setInputFiles('input[type="file"][accept*="image"]', pngPath);
  const imgShown = await page.waitForSelector('.dock-p img.dock-img', { timeout: 5000 })
    .then(() => true).catch(() => false);
  check('Insert picture renders an image', imgShown);

  // 7c. typing, then a DOM→model flush (Ctrl+A), keeps the picture in the model
  await page.click('.dock-p');
  await page.keyboard.press('End');
  await page.keyboard.type(' KEEP-IMG');
  await page.keyboard.press('Control+A');
  const kept = await page.evaluate(() => {
    const doc = document.getElementById('editor').__dock.document;
    let n = 0, typed = false;
    const walk = (blocks) => blocks.forEach((b) => {
      if (b.type === 'paragraph') {
        (b.runs || []).forEach((r) => { if (r.image) n++; });
        if ((b.runs || []).map((r) => r.text || '').join('').includes('KEEP-IMG')) typed = true;
      } else if (b.type === 'table') b.rows.forEach((row) => row.forEach((c) => walk(c.blocks)));
    });
    walk(doc.blocks);
    return { n, typed };
  });
  check('Typing + flush keeps the picture in the model', kept.n === 1 && kept.typed, JSON.stringify(kept));

  // 8. find & replace
  await page.click('.dock-tab[data-tab="home"]');
  await page.evaluate(() => {
    const ed = document.getElementById('editor');
    ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true }));
  });
  const dialogOpen = await page.evaluate(() =>
    !!document.querySelector('.dock-dialog.on'));
  check('Ctrl+H opens Find & Replace', dialogOpen);
  await page.fill('.dock-dialog .find-in', 'DOCK-E2E');
  await page.fill('.dock-dialog .repl-in', 'DOCK-REPLACED');
  await page.click('.dock-dialog button[data-act="all"]');
  const replaced = await page.evaluate(() =>
    document.querySelector('.dock-pagebody').textContent.includes('DOCK-REPLACED'));
  check('Replace All rewrites text', replaced);

  // 9. undo restores
  await page.evaluate(() => document.querySelector('.dock-dialog').classList.remove('on'));
  await page.click('[aria-label="Urungkan"]');
  const undone = await page.evaluate(() =>
    document.querySelector('.dock-pagebody').textContent.includes('DOCK-E2E'));
  check('Undo restores previous state', undone);

  // 10. redo
  await page.click('[aria-label="Ulangi"]');
  const redone = await page.evaluate(() =>
    document.querySelector('.dock-pagebody').textContent.includes('DOCK-REPLACED'));
  check('Redo reapplies the change', redone);

  // 11. zoom
  await page.evaluate(() => {
    const r = document.querySelector('.dock-zoom input[type=range]');
    r.value = '130';
    r.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const zoomed = await page.evaluate(() =>
    (document.querySelector('.dock-pages').style.transform || '').includes('scale(1.3)'));
  check('Zoom slider scales pages', zoomed);
  await page.evaluate(() => {
    const r = document.querySelector('.dock-zoom input[type=range]');
    r.value = '100';
    r.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // 11a. outline / navigation panel
  await page.click('.dock-tbtn:has-text("Navigasi")');
  await page.waitForSelector('.dock-outline-item', { timeout: 5000 });
  const headings = await page.locator('.dock-outline-item').count();
  await page.locator('.dock-outline-item').first().click();
  const flashed = await page.waitForSelector('.dock-flash', { timeout: 4000 }).then(() => true).catch(() => false);
  check('outline lists headings and jumps to one', headings >= 2 && flashed, `${headings} heading(s)`);

  // 11b. drag selection across paragraphs (each block is its own editable host)
  const dragSel = await page.evaluate(() => {
    const ps = [...document.querySelectorAll('.dock-p')].slice(0, 3);
    if (ps.length < 3) return { ok: false, why: 'need 3 paragraphs' };
    return { ok: true, boxes: ps.map((p) => { const r = p.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }) };
  });
  if (dragSel.ok) {
    const [a, , c] = dragSel.boxes;
    await page.mouse.move(a.x + 20, a.y + a.h / 2);
    await page.mouse.down();
    await page.mouse.move(c.x + 320, c.y + c.h / 2, { steps: 20 });
    await page.mouse.up();
    const painted = await page.evaluate(() => {
      const hl = window.CSS && CSS.highlights && CSS.highlights.get('dock-drag');
      const dt = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      return { ranges: hl ? hl.size : 0, text: dt.getData('text/plain') || '' };
    });
    check('drag selection spans paragraphs', painted.ranges >= 2 && painted.text.length > 20,
      `${painted.ranges} range(s), ${painted.text.length} chars`);
    await page.mouse.click(10, 10);
  }

  // 12. save
  const savedDir = path.join(ROOT, 'server', 'saved');
  if (fs.existsSync(savedDir)) fs.rmSync(savedDir, { recursive: true });
  const saveEvent = await page.evaluate(async () => {
    const el = document.getElementById('editor');
    const got = new Promise((resolve, reject) => {
      el.addEventListener('dock:save', (e) => resolve(e.detail.response), { once: true });
      el.addEventListener('dock:error', (e) =>
        reject(new Error(e.detail.phase + ': ' + e.detail.error.message)), { once: true });
    });
    document.querySelector('[aria-label="Simpan"]').click();
    return got;
  });
  check('save round-trip', saveEvent && saveEvent.ok === true, JSON.stringify(saveEvent));

  const files = fs.existsSync(savedDir) ? fs.readdirSync(savedDir) : [];
  const savedFile = files[0] ? path.join(savedDir, files[0]) : null;
  check('saved file on disk', !!savedFile && fs.readFileSync(savedFile).subarray(0, 2).toString() === 'PK',
    files[0] || 'none');

  if (savedFile) {
    const py = execFileSync('python3', ['-c', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
d = z.read('word/document.xml').decode('utf-8')
xml.dom.minidom.parseString(d)
assert 'DOCK-REPLACED' in d or 'DOCK-E2E' in d, 'typed text missing'
assert d.count('<w:drawing') == 1, 'inserted drawing lost on save'
assert 'word/media/image1.png' in z.namelist(), 'image media lost on save'
num = 'word/numbering.xml' in z.namelist()
print('valid docx, entries=%d, numbering=%s' % (len(z.namelist()), num))
`, savedFile], { encoding: 'utf8' }).trim();
    check('saved DOCX valid with edits (python)', py.startsWith('valid docx'), py);
  }

  // 13. tabs switch panels
  await page.click('.dock-tab[data-tab="review"]');
  const reviewShown = await page.evaluate(() =>
    document.querySelector('.dock-panel[data-panel="review"]').classList.contains('on'));
  check('Tab switching shows Review panel', reviewShown);

  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  await page.click('.dock-tab[data-tab="home"]');
  try {
    const shotDir = process.env.DOCK_TEST_TMP || path.join(ROOT, 'tests');
    await page.screenshot({ path: path.join(shotDir, 'e2e-screenshot.png') });
  } catch (e) { /* screenshot is a debugging aid, not an assertion */ }
} catch (err) {
  check('e2e run', false, String((err && err.stack) || err).slice(0, 700));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

const failed = results.filter((r) => !r.ok);
console.log(`=== WEB E2E: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);