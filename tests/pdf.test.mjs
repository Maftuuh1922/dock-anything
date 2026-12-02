/*
 * PDF export test: optional PDF export via an external renderer
 * (ticket #15, Fase 6). The renderer (LibreOffice headless) stays
 * outside the zero-dependency core and out of package.json.
 *
 * Seams under test, highest first:
 *   - CLI (bin/dock.js): `dock export pdf <file.docx> [out.pdf]
 *     [--renderer <bin>] [--json]` — the only seam. Every test drives
 *     the command and asserts on exit code, output, and file bytes.
 *   - Renderer module (lib/pdf.js): detection, headless conversion,
 *     output validation — exercised only through the CLI seam.
 *
 * Renderer availability: the real-PDF test SKIPs with a clear message
 * when no renderer is installed (it must never fail for that reason);
 * the missing-renderer tests force the absence by scrubbing PATH /
 * pointing DOCK_PDF_RENDERER at nothing, so they run everywhere.
 *
 * Run: node tests/pdf.test.mjs
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DOCK = path.join(ROOT, 'bin', 'dock.js');
const require = createRequire(import.meta.url);
const { findRenderer } = require(path.join(ROOT, 'lib', 'pdf.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-pdf-'));
const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-pdf-empty-'));
const run = (...args) => spawnSync(process.execPath, [DOCK, ...args], { cwd: tmp, encoding: 'utf8' });
const runEnv = (args, env) => spawnSync(process.execPath, [DOCK, ...args], {
  cwd: tmp, encoding: 'utf8', env: { ...process.env, ...env },
});
const ok = (res, msg) => {
  assert.equal(res.status, 0, `${msg} — exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  return res.stdout;
};
const pdfPath = (name) => path.join(tmp, name);
const isPdf = (file) => fs.readFileSync(file).subarray(0, 5).toString() === '%PDF-';

// A 1x1 transparent PNG, for the Fase 6 image in the test document.
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Build a document that uses the Fase 6 model features (ticket #14):
 *  header, footer with a real PAGE field, comment, table of contents,
 *  image, heading, table. Returns the .docx file name.
 *
 *  NOTE — no footnote here, deliberately: a document with a footnote
 *  added by `dock footnote add` does not load in LibreOffice 24.2
 *  ("source file could not be loaded"). Bisected 2026-12-02: the engine
 *  writes `<w:footnoteReference w:id="N"/>` inside the footnote's own
 *  paragraph in word/footnotes.xml, where Word/LibreOffice expect
 *  `<w:footnoteRef/>` (verified: patching just that element makes the
 *  same document convert; LibreOffice's own footnote docx uses
 *  footnoteRef there). That is ticket #14's engine scope, not this
 *  ticket's — do not work around it here; re-add the footnote to this
 *  document once #14 fixes the marker. */
function buildFase6Doc() {
  ok(run('template', 'invoice', 'inv.docx'), 'template invoice');
  ok(run('header', 'set', 'inv.docx', 'PT Senja — Kop Surat'), 'header set');
  ok(run('footer', 'set', 'inv.docx', 'Halaman', '--page-number'), 'footer set');
  ok(run('toc', 'update', 'inv.docx'), 'toc update');
  const blocks = JSON.parse(ok(run('writer', 'list', 'inv.docx', '--json'), 'writer list')).blocks;
  const para = blocks.find((b) => b.type === 'paragraph' && b.text);
  assert.ok(para, 'invoice template must have a paragraph block with text');
  ok(run('comment', 'add', 'inv.docx', '--block', para.id, '--text', 'Komentar uji.', '--author', 'Penguji'), 'comment add');
  fs.writeFileSync(path.join(tmp, 'pixel.png'), PIXEL_PNG);
  ok(run('image', 'insert', 'inv.docx', 'pixel.png', '--alt', 'Piksel uji'), 'image insert');
  const verify = ok(run('verify', 'inv.docx'), 'verify Fase 6 doc');
  assert.match(verify, /PASS/, 'Fase 6 document must verify PASS before export');
  return 'inv.docx';
}

before(() => {
  buildFase6Doc();
});

test('export pdf renders a Fase 6 document to a valid PDF', (t) => {
  const renderer = findRenderer();
  if (!renderer) {
    t.skip('no PDF renderer installed (install LibreOffice to run this test: sudo apt install libreoffice-writer — see README "PDF export")');
    return;
  }
  const out = ok(run('export', 'pdf', 'inv.docx', 'inv.pdf'), 'export pdf');
  assert.match(out, /pdf → inv\.pdf/);
  assert.match(out, /LibreOffice/);
  assert.ok(fs.existsSync(pdfPath('inv.pdf')), 'PDF output must exist');
  assert.ok(isPdf(pdfPath('inv.pdf')), 'output must start with the %PDF- magic');
  const bytes = fs.statSync(pdfPath('inv.pdf')).size;
  assert.ok(bytes > 1000, `PDF must have real content, got ${bytes} bytes`);
  assert.match(out, /1 page/);

  const json = JSON.parse(ok(run('export', 'pdf', 'inv.docx', 'inv-json.pdf', '--json'), 'export pdf --json'));
  assert.equal(json.file, path.resolve(tmp, 'inv.docx'));
  assert.equal(json.out, path.resolve(tmp, 'inv-json.pdf'));
  assert.equal(json.bytes, fs.statSync(pdfPath('inv-json.pdf')).size);
  assert.ok(json.pages >= 1, `page count must be readable, got ${json.pages}`);
  assert.equal(json.renderer, 'LibreOffice');
  assert.ok(isPdf(pdfPath('inv-json.pdf')));
});

test('export pdf defaults the output name to <file>.pdf', (t) => {
  if (!findRenderer()) {
    t.skip('no PDF renderer installed (install LibreOffice to run this test)');
    return;
  }
  ok(run('export', 'pdf', 'inv.docx'), 'export pdf with default out');
  assert.ok(fs.existsSync(pdfPath('inv.pdf')));
  assert.ok(isPdf(pdfPath('inv.pdf')));
});

test('export pdf without LibreOffice either fails clearly or falls back to the browser', () => {
  const out = 'no-renderer.pdf';
  const res = runEnv(['export', 'pdf', 'inv.docx', out], { PATH: emptyDir, DOCK_PDF_RENDERER: '' });
  if (res.status === 0) {
    // A local Chromium/Playwright install is the documented fallback renderer.
    assert.match(res.stdout, /renderer: chromium/, 'fallback must name its renderer');
    assert.ok(fs.existsSync(pdfPath(out)), 'fallback must write the PDF');
    assert.ok(isPdf(pdfPath(out)), 'fallback output must start with %PDF');
    return;
  }
  assert.equal(res.status, 1, `unsupported exit\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  const combined = res.stdout + res.stderr;
  assert.match(combined, /LibreOffice/, 'error must name the renderer to install');
  assert.match(combined, /install/i, 'error must tell the user what to install');
  assert.ok(!fs.existsSync(pdfPath(out)), 'no output file may be created without a renderer');
});

test('export pdf with DOCK_PDF_RENDERER pointing nowhere fails clearly', () => {
  const out = 'bad-renderer.pdf';
  const res = runEnv(['export', 'pdf', 'inv.docx', out], { DOCK_PDF_RENDERER: path.join(tmp, 'no-such-soffice') });
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /LibreOffice/);
  assert.ok(!fs.existsSync(pdfPath(out)), 'no output file may be created');
});

test('export pdf with a failing renderer writes no corrupt output', () => {
  const fake = path.join(tmp, 'fake-soffice-fail.sh');
  fs.writeFileSync(fake, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "FakeOffice 0.0"; exit 0; fi\nexit 1\n');
  fs.chmodSync(fake, 0o755);
  const out = 'fake-fail.pdf';
  const res = runEnv(['export', 'pdf', 'inv.docx', out], { DOCK_PDF_RENDERER: fake });
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.ok(!fs.existsSync(pdfPath(out)), 'a failed conversion must not leave an output file');
});

test('export pdf with a renderer that writes garbage writes no corrupt output', () => {
  const fake = path.join(tmp, 'fake-soffice-garbage.sh');
  fs.writeFileSync(fake, '#!/bin/sh\n' +
    'if [ "$1" = "--version" ]; then echo "FakeOffice 0.0"; exit 0; fi\n' +
    'outdir=""; input=""; prev=""\n' +
    'for a in "$@"; do\n' +
    '  if [ "$prev" = "--outdir" ]; then outdir="$a"; fi\n' +
    '  prev="$a"\n' +
    '  case "$a" in *.docx) input="$a";; esac\n' +
    'done\n' +
    '# Builtins only (no basename): the test also runs with PATH scrubbed.\n' +
    'base=${input##*/}\n' +
    'base=${base%.docx}\n' +
    'printf "not a pdf" > "$outdir/$base.pdf"\n' +
    'exit 0\n');
  fs.chmodSync(fake, 0o755);
  const out = 'fake-garbage.pdf';
  const res = runEnv(['export', 'pdf', 'inv.docx', out], { DOCK_PDF_RENDERER: fake });
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /not a valid PDF/i, 'must report the invalid output, not ship it');
  assert.ok(!fs.existsSync(pdfPath(out)), 'garbage renderer output must never reach the destination');
});

test('export pdf on a missing input fails without output', () => {
  const res = run('export', 'pdf', 'tidak-ada.docx', 'missing.pdf');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.ok(!fs.existsSync(pdfPath('missing.pdf')));
});

test('export pdf --dry-run writes nothing', () => {
  const out = ok(run('export', 'pdf', 'inv.docx', 'dry.pdf', '--dry-run'), 'export pdf --dry-run');
  assert.match(out, /DRY-RUN: would export pdf/);
  assert.ok(!fs.existsSync(pdfPath('dry.pdf')), '--dry-run must not write the PDF');
});

test('export pdf without arguments shows usage', () => {
  const res = run('export', 'pdf');
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /usage: dock export pdf/);
});
