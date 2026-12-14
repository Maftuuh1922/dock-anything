#!/usr/bin/env node
/*
 * HTML → PDF.
 *
 * Preferred path: Playwright's Chromium (it manages the browser lifecycle and
 * works inside containers where a raw `chrome --print-to-pdf` hangs).
 * Fallback: a raw Chrome/Chromium binary via --print-to-pdf, with a hard timeout.
 * No npm dependency is added; both are discovered at runtime.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const CHROME_CANDIDATES = [
  process.env.DOCK_CHROME,
  '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

const PW_CANDIDATES = [
  process.env.DOCK_PLAYWRIGHT,
  'playwright-core',
  'playwright',
  '/data/home/flower-web/node_modules/playwright-core',
  '/usr/lib/node_modules/playwright-core',
].filter(Boolean);

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* ignore */ }
  }
  return null;
}

function loadPlaywright() {
  for (const p of PW_CANDIDATES) {
    try {
      const mod = require(p);
      if (mod && mod.chromium) return mod.chromium;
    } catch (e) { /* try next */ }
  }
  return null;
}

async function viaPlaywright(html, opts) {
  const chromium = loadPlaywright();
  if (!chromium) return null;
  const launchOpts = { args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  const exe = findChrome();
  if (exe) launchOpts.executablePath = exe;
  const browser = await chromium.launch(launchOpts);
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
    await page.setContent(html, { waitUntil: 'load' });
    if (opts && opts.png) {
      return await page.screenshot({ type: 'png', fullPage: true });
    }
    return await page.pdf({
      format: opts && opts.format ? opts.format : 'A4',
      printBackground: true,
      margin: { top: '18mm', right: '16mm', bottom: '18mm', left: '16mm' },
    });
  } finally {
    await browser.close();
  }
}

function viaChrome(html) {
  return new Promise((resolve, reject) => {
    const chrome = findChrome();
    if (!chrome) {
      const err = new Error('no Chrome/Chromium found for PDF (set DOCK_CHROME or install playwright-core)');
      err.code = 'NO_CHROME';
      reject(err);
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-pdf-'));
    const htmlPath = path.join(dir, 'document.html');
    const pdfPath = path.join(dir, 'document.pdf');
    const profile = path.join(dir, 'profile');
    fs.writeFileSync(htmlPath, html);
    const args = [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
      '--no-first-run', '--user-data-dir=' + profile,
      '--no-pdf-header-footer', '--print-to-pdf=' + pdfPath,
      'file://' + htmlPath,
    ];
    execFile(chrome, args, { timeout: 25000, killSignal: 'SIGKILL' }, (err) => {
      const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ } };
      if (!fs.existsSync(pdfPath)) { cleanup(); reject(new Error('chrome print failed: ' + (err ? err.message : 'no output'))); return; }
      try {
        const bytes = fs.readFileSync(pdfPath);
        cleanup();
        if (bytes.slice(0, 4).toString() !== '%PDF') { reject(new Error('chrome produced no PDF')); return; }
        resolve(bytes);
      } catch (e) { cleanup(); reject(e); }
    });
  });
}

function viaChromePng(html) {
  return new Promise((resolve, reject) => {
    const chrome = findChrome();
    if (!chrome) {
      const err = new Error('no Chrome/Chromium found for PNG export (set DOCK_CHROME or install playwright-core)');
      err.code = 'NO_CHROME';
      reject(err);
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-png-'));
    const htmlPath = path.join(dir, 'document.html');
    const pngPath = path.join(dir, 'document.png');
    const profile = path.join(dir, 'profile');
    fs.writeFileSync(htmlPath, html);
    const args = [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
      '--no-first-run', '--user-data-dir=' + profile,
      '--window-size=900,1200', '--hide-scrollbars',
      '--screenshot=' + pngPath,
      'file://' + htmlPath,
    ];
    execFile(chrome, args, { timeout: 25000, killSignal: 'SIGKILL' }, (err) => {
      const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ } };
      if (!fs.existsSync(pngPath)) { cleanup(); reject(new Error('chrome screenshot failed: ' + (err ? err.message : 'no output'))); return; }
      try {
        const bytes = fs.readFileSync(pngPath);
        cleanup();
        if (bytes.subarray(1, 4).toString() !== 'PNG') { reject(new Error('chrome produced no PNG')); return; }
        resolve(bytes);
      } catch (e) { cleanup(); reject(e); }
    });
  });
}

/** Rasterise the HTML render to a PNG (whole page), through the same browser. */
async function htmlToPng(html) {
  const chromium = loadPlaywright();
  if (chromium) {
    try {
      const launchOpts = { args: ['--no-sandbox', '--disable-dev-shm-usage'] };
      const exe = findChrome();
      if (exe) launchOpts.executablePath = exe;
      const browser = await chromium.launch(launchOpts);
      try {
        const page = await browser.newPage({ viewport: { width: 900, height: 1200 }, deviceScaleFactor: 2 });
        await page.setContent(html, { waitUntil: 'load' });
        return await page.screenshot({ type: 'png', fullPage: true });
      } finally {
        await browser.close();
      }
    } catch (e) { /* fall through to raw chrome */ }
  }
  return viaChromePng(html);
}

async function htmlToPdf(html, opts) {
  try {
    const buf = await viaPlaywright(html, opts || {});
    if (buf && buf.length) return buf;
  } catch (e) { /* fall through to the raw binary */ }
  return viaChrome(html);
}

module.exports = { htmlToPdf, htmlToPng, findChrome, loadPlaywright };
