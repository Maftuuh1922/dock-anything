/*
 * Screenshot the resume inside the editor (proof artifact).
 * Run: node tests/resume-visual.mjs
 */
import { chromium } from '/data/home/flower-web/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8302;
const CHROME = '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome';

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1',
  '--directory', ROOT], { stdio: 'ignore' });
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/demo/index.html`)).ok) break; } catch {}
  await sleep(200);
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
await page.goto(`http://127.0.0.1:${PORT}/demo/index.html`, { waitUntil: 'load' });
// demo page maps /dock-anything.js through the Node server; add it explicitly here
await page.addScriptTag({ url: '/editor/dock-anything.js' });

await page.evaluate(() => {
  const host = document.createElement('div');
  host.id = 'resume-host';
  host.style.cssText = 'position:fixed;inset:0;z-index:9999;height:100vh';
  document.body.appendChild(host);
  DockAnythingEditor.mount(host, { src: '../examples/resume.docx', locale: 'id',
    fileName: 'resume.docx', userName: 'Rina' });
});
await page.waitForSelector('#resume-host[data-dock-state="ready"]', { timeout: 30000 });
await sleep(500);
await page.screenshot({ path: path.join(ROOT, 'tests', 'resume-editor.png') });
console.log('shot: tests/resume-editor.png');

await browser.close();
server.kill('SIGTERM');