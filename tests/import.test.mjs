/*
 * Universal import test: `dock import` opens any file type and produces
 * a clean, verified .docx (Fase: Universal Import).
 *
 * Seams under test, highest first:
 *   - CLI (bin/dock.js): `dock import <file> [out.docx] [--json] [--force]
 *     [--renderer <bin>]` — the only seam for the CLI tests. Every test
 *     drives the command and asserts on exit code, output, and file bytes.
 *   - REST POST /api/v1/import and MCP dock_import exercise the same
 *     lib/import.js through their own seams (tests below).
 *   - Editor file open (tests/editor.test.mjs covers the accept list and
 *     the import-via-API path in the widget).
 *   - lib/import.js: exercised only through the seams above.
 *
 * Verify gate: an import writes its output only when the produced .docx
 * verifies PASS; otherwise it reports the failing checks and writes
 * nothing (unless --force). A missing converter (PDF/ODT/RTF/DOC without
 * LibreOffice) fails with a clear install message, never a silent
 * empty or corrupt document.
 *
 * Run: node tests/import.test.mjs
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
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
const DK = globalThis.DockAnything;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-import-'));
const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-import-empty-'));
const run = (...args) => spawnSync(process.execPath, [DOCK, ...args], { cwd: tmp, encoding: 'utf8' });
const runEnv = (args, env) => spawnSync(process.execPath, [DOCK, ...args], {
  cwd: tmp, encoding: 'utf8', env: { ...process.env, ...env },
});
const ok = (res, msg) => {
  assert.equal(res.status, 0, `${msg} — exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  return res.stdout;
};
const outPath = (name) => path.join(tmp, name);

/** A clean document (no placeholders, no empty cells, no total row) that
 *  must verify PASS — the shared fixture for every import slice. */
const FIXTURE_SPEC = {
  title: 'Laporan Uji Import',
  blocks: [
    { type: 'heading', level: 1, text: 'Ringkasan' },
    { type: 'paragraph', text: 'Dokumen ini dibuat untuk menguji import universal.' },
    { type: 'heading', level: 2, text: 'Daftar' },
    { type: 'list', items: ['Satu', 'Dua', 'Tiga'] },
    { type: 'heading', level: 2, text: 'Tabel' },
    { type: 'table', header: ['Barang', 'Banyak'], rows: [['Kopi', '3'], ['Roti', '2']] },
    { type: 'paragraph', text: 'Penutup yang rapi.' },
  ],
};

async function buildFixtureDocx(name = 'clean.docx') {
  const bytes = await BLOCKS.toDocx(FIXTURE_SPEC);
  fs.writeFileSync(path.join(tmp, name), Buffer.from(bytes));
  return name;
}

before(async () => {
  await buildFixtureDocx();
  const verify = ok(run('verify', 'clean.docx'), 'fixture must verify PASS');
  assert.match(verify, /PASS/, 'fixture clean.docx must verify PASS before import tests run');
  await buildConverterFixtures();
});

// --- slice 4: real converter fixtures (LibreOffice) --------------------------
// The same clean document, converted by LibreOffice into each converter
// format — so the import test proves a genuine round-trip, not a toy file.
// Skipped (with a clear message) when no converter is installed.

const { findRenderer } = require(path.join(ROOT, 'lib', 'pdf.js'));
const { pathToFileURL } = require('node:url');

let hasConverter = false;
// 1x1 PNG (same test image as tests/cli.test.mjs) for the image-only
// "scanned" PDF fixture: a document with a picture and no text at all.
const SCAN_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
async function buildScanPdf(profileDir) {
  const scanDoc = BLOCKS.build({ blocks: [{ type: 'paragraph', text: '' }] });
  DK.ops.insertImage(scanDoc, scanDoc.blocks[0].id, {
    bytes: new Uint8Array(SCAN_PNG), name: 'scan.png', alt: 'hasil scan',
  });
  fs.writeFileSync(path.join(tmp, 'scan.docx'), Buffer.from(await BLOCKS.toDocx(scanDoc)));
  const renderer = findRenderer();
  const res = spawnSync(renderer.command, [
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    '--headless', '--convert-to', 'pdf', '--outdir', tmp,
    path.join(tmp, 'scan.docx'),
  ], { encoding: 'utf8', timeout: 120000 });
  assert.equal(res.status, 0, `LibreOffice must convert scan.docx to pdf\n${res.stdout}\n${res.stderr}`);
  assert.ok(fs.existsSync(path.join(tmp, 'scan.pdf')), 'scan.pdf fixture must exist');
}
async function buildConverterFixtures() {
  const renderer = findRenderer();
  if (!renderer) return;
  const profileDir = path.join(tmp, 'lo-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  for (const fmt of ['pdf', 'odt', 'rtf', 'doc']) {
    const res = spawnSync(renderer.command, [
      `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
      '--headless', '--convert-to', fmt, '--outdir', tmp,
      path.join(tmp, 'clean.docx'),
    ], { encoding: 'utf8', timeout: 120000 });
    assert.equal(res.status, 0, `LibreOffice must convert clean.docx to ${fmt}\n${res.stdout}\n${res.stderr}`);
    assert.ok(fs.existsSync(path.join(tmp, `clean.${fmt}`)), `clean.${fmt} fixture must exist`);
  }
  await buildScanPdf(profileDir);
  hasConverter = true;
}

const skipNoConverter = (t) => {
  if (!hasConverter) {
    t.skip('no converter installed (install LibreOffice to run this test: sudo apt install libreoffice-writer — see README "Import")');
    return true;
  }
  return false;
};

test('import .pdf keeps the text and verifies PASS', (t) => {
  if (skipNoConverter(t)) return;
  const j = importJson('clean.pdf', 'clean-pdf.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'pdf');
  assert.equal(j.via, 'libreoffice');
  assert.equal(j.renderer, 'LibreOffice');
  assert.equal(j.verify.ok, true);
  // A PDF carries no structure: the text survives, but no headings —
  // the documented limitation, pinned so a regression cannot quietly
  // claim headings that do not exist.
  assert.deepEqual(j.structure.headings, { 1: 0, 2: 0, 3: 0 }, 'a PDF import has no headings');
  assert.ok(j.structure.paragraphs > 0, 'a PDF import keeps paragraphs');
  const text = ok(run('text', 'clean-pdf.docx'), 'text of imported pdf');
  for (const s of ['Laporan Uji Import', 'Ringkasan', 'Satu', 'Kopi', 'Penutup yang rapi']) {
    assert.match(text, new RegExp(s), `imported PDF must keep the text ${JSON.stringify(s)}`);
  }
});

test('import sniffs magic bytes, not a misleading extension', (t) => {
  if (skipNoConverter(t)) return;
  fs.copyFileSync(path.join(tmp, 'clean.pdf'), path.join(tmp, 'fake.txt'));
  const j = importJson('fake.txt', 'fake-txt.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'pdf', 'PDF bytes in a .txt file are a PDF');
  assert.equal(j.verify.ok, true);
  assert.match(ok(run('text', 'fake-txt.docx'), 'text of sniffed pdf'), /Laporan Uji Import/);
});

test('import of a scanned (image-only) PDF is refused, not an empty document', (t) => {
  if (skipNoConverter(t)) return;
  const res = run('import', 'scan.pdf', 'scan-out.docx');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /no extractable text/i, 'error must say there is no text to import');
  assert.match(res.stdout + res.stderr, /OCR/i, 'error must say Dock does not OCR');
  assert.ok(!fs.existsSync(outPath('scan-out.docx')), 'no output file may be created for a scanned PDF');
});

test('import .odt keeps headings, list and table, verify PASS', (t) => {
  if (skipNoConverter(t)) return;
  const j = importJson('clean.odt', 'clean-odt.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'odt');
  assert.equal(j.via, 'libreoffice');
  assert.equal(j.verify.ok, true);
  assert.equal(j.structure.headings[1], 1, 'one level-1 heading');
  assert.equal(j.structure.headings[2], 2, 'two level-2 headings');
  assert.equal(j.structure.lists, 1, 'one list');
  assert.equal(j.structure.tables, 1, 'one table');
  const text = ok(run('text', 'clean-odt.docx'), 'text of imported odt');
  assert.match(text, /Ringkasan/);
  assert.match(text, /Kopi/);
});

test('import .rtf keeps headings, list and table, verify PASS', (t) => {
  if (skipNoConverter(t)) return;
  const j = importJson('clean.rtf', 'clean-rtf.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'rtf');
  assert.equal(j.via, 'libreoffice');
  assert.equal(j.verify.ok, true);
  assert.equal(j.structure.headings[1], 1, 'one level-1 heading');
  assert.equal(j.structure.headings[2], 2, 'two level-2 headings');
  assert.equal(j.structure.lists, 1, 'one list');
  assert.equal(j.structure.tables, 1, 'one table');
  const text = ok(run('text', 'clean-rtf.docx'), 'text of imported rtf');
  assert.match(text, /Ringkasan/);
  assert.match(text, /Kopi/);
});

test('import legacy .doc keeps headings, list and table, verify PASS', (t) => {
  if (skipNoConverter(t)) return;
  const j = importJson('clean.doc', 'clean-doc.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'doc');
  assert.equal(j.via, 'libreoffice');
  assert.equal(j.verify.ok, true);
  assert.equal(j.structure.headings[1], 1, 'one level-1 heading');
  assert.equal(j.structure.headings[2], 2, 'two level-2 headings');
  assert.equal(j.structure.lists, 1, 'one list');
  assert.equal(j.structure.tables, 1, 'one table');
  const text = ok(run('text', 'clean-doc.docx'), 'text of imported doc');
  assert.match(text, /Ringkasan/);
  assert.match(text, /Kopi/);
});

// --- slice 1: usage + docx passthrough ---------------------------------------

test('import without arguments shows usage', () => {
  const res = run('import');
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /usage: dock import/);
});

test('import of an unknown extension fails clearly', () => {
  fs.writeFileSync(path.join(tmp, 'foto.xyz'), 'not a document');
  const res = run('import', 'foto.xyz', 'out.docx');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /unsupported import format/i);
  assert.match(res.stdout + res.stderr, /pdf/i, 'error must list the supported formats');
  assert.ok(!fs.existsSync(outPath('out.docx')), 'no output file may be created for an unsupported format');
});

test('import of a missing input fails without output', () => {
  const res = run('import', 'tidak-ada.pdf', 'missing.docx');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /not found/i);
  assert.ok(!fs.existsSync(outPath('missing.docx')));
});

test('import of a .docx passes it through byte-identical with verify PASS', () => {
  const out = ok(run('import', 'clean.docx', 'clean-out.docx'), 'import clean.docx');
  assert.match(out, /verify: PASS/);
  assert.ok(fs.existsSync(outPath('clean-out.docx')), 'output must exist');
  const orig = fs.readFileSync(path.join(tmp, 'clean.docx'));
  const imported = fs.readFileSync(outPath('clean-out.docx'));
  assert.ok(orig.equals(imported), 'docx passthrough must be byte-identical — import must not damage the original');
  const verify = ok(run('verify', 'clean-out.docx'), 'verify imported docx');
  assert.match(verify, /PASS/);
});

test('import --json reports file, format, bytes and verify', () => {
  const json = JSON.parse(ok(run('import', 'clean.docx', 'clean-json.docx', '--json'), 'import --json'));
  assert.equal(json.ok, true);
  assert.equal(json.format, 'docx');
  assert.equal(json.file, path.resolve(tmp, 'clean.docx'));
  assert.equal(json.out, path.resolve(tmp, 'clean-json.docx'));
  assert.equal(json.bytes, fs.statSync(outPath('clean-json.docx')).size);
  assert.equal(json.verify.ok, true);
});

test('import --from reads an extensionless file as the given format', () => {
  fs.writeFileSync(path.join(tmp, 'noext'), '# Laporan Tanpa Ekstensi\n\nIsi paragraf.\n');
  const j = JSON.parse(ok(run('import', 'noext', 'noext.docx', '--from', 'md', '--json'), 'import --from md'));
  assert.equal(j.ok, true);
  assert.equal(j.format, 'md');
  assert.equal(j.verify.ok, true);
  assert.match(ok(run('text', 'noext.docx'), 'text of imported noext'), /Laporan Tanpa Ekstensi/);
});

test('import of an extensionless file without --from fails clearly', () => {
  fs.writeFileSync(path.join(tmp, 'noext'), '# Laporan Tanpa Ekstensi\n\nIsi paragraf.\n');
  const res = run('import', 'noext', 'noext2.docx');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /unsupported import format/i);
  assert.ok(!fs.existsSync(outPath('noext2.docx')));
});

test('import refuses an output equal to its own input', () => {
  fs.writeFileSync(path.join(tmp, 'notes.md'), '# Catatan\n\nJangan ditimpa.\n');
  const before = fs.readFileSync(path.join(tmp, 'notes.md'));
  const res = run('import', 'notes.md', 'notes.md');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /refusing to overwrite the input/i);
  assert.ok(fs.readFileSync(path.join(tmp, 'notes.md')).equals(before), 'the input must be untouched');
});

test('import of an .xls (OLE bytes, not a .doc) fails as unsupported', () => {
  // D0 CF 11 E0 is the generic OLE magic, shared by .doc/.xls/.ppt — an
  // .xls must not be misread as a .doc and sent to the converter.
  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
  fs.writeFileSync(path.join(tmp, 'data.xls'), ole);
  const res = run('import', 'data.xls', 'data.docx');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /unsupported import format/i);
  assert.ok(!fs.existsSync(outPath('data.docx')));
});

test('import without an output name defaults to <base>-imported.docx for .docx input', () => {
  const before = fs.readFileSync(path.join(tmp, 'clean.docx'));
  const out = ok(run('import', 'clean.docx'), 'import clean.docx without out');
  assert.match(out, /clean-imported\.docx/);
  assert.ok(fs.existsSync(outPath('clean-imported.docx')), 'default output must exist');
  assert.ok(before.equals(fs.readFileSync(path.join(tmp, 'clean.docx'))), 'input must be untouched');
  assert.ok(before.equals(fs.readFileSync(outPath('clean-imported.docx'))), 'default output is the passthrough copy');
});

// --- slice 2: native text formats (pure engine, no converter) ---------------

const MD_FIXTURE = [
  '# Laporan Uji',
  '',
  '## Ringkasan',
  '',
  'Paragraf isi untuk import markdown.',
  '',
  '- Satu',
  '- Dua',
  '',
  '| Barang | Banyak |',
  '| --- | --- |',
  '| Kopi | 3 |',
  '| Roti | 2 |',
  '',
].join('\n');

const HTML_FIXTURE = [
  '<h1>Laporan Uji</h1>',
  '<h2>Ringkasan</h2>',
  '<p>Paragraf isi untuk import HTML.</p>',
  '<ul><li>Satu</li><li>Dua</li></ul>',
  '<table><tr><th>Barang</th><th>Banyak</th></tr><tr><td>Kopi</td><td>3</td></tr></table>',
].join('\n');

function importJson(file, out) {
  return JSON.parse(ok(run('import', file, out, '--json'), `import ${file} --json`));
}

test('import .md keeps headings, list and table, verify PASS', () => {
  fs.writeFileSync(path.join(tmp, 'doc.md'), MD_FIXTURE);
  const j = importJson('doc.md', 'doc-md.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'md');
  assert.equal(j.via, 'engine');
  assert.equal(j.verify.ok, true);
  assert.equal(j.structure.headings[2], 1, 'one level-2 heading');
  assert.equal(j.structure.lists, 1, 'one list');
  assert.equal(j.structure.tables, 1, 'one table');
  const text = ok(run('text', 'doc-md.docx'), 'text of imported md');
  assert.match(text, /Ringkasan/);
  assert.match(text, /Kopi/);
});

test('import .txt keeps paragraphs, verify PASS', () => {
  fs.writeFileSync(path.join(tmp, 'doc.txt'), 'Paragraf pertama.\n\nParagraf kedua yang rapi.');
  const j = importJson('doc.txt', 'doc-txt.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'txt');
  assert.equal(j.verify.ok, true);
  assert.ok(j.structure.paragraphs >= 2, 'at least two paragraphs');
  const text = ok(run('text', 'doc-txt.docx'), 'text of imported txt');
  assert.match(text, /Paragraf pertama/);
  assert.match(text, /Paragraf kedua/);
});

test('import .csv becomes one table, verify PASS', () => {
  fs.writeFileSync(path.join(tmp, 'data.csv'), 'Barang,Banyak\nKopi,3\nRoti,2\n');
  const j = importJson('data.csv', 'data-csv.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'csv');
  assert.equal(j.verify.ok, true);
  assert.equal(j.structure.tables, 1, 'one table');
  const text = ok(run('text', 'data-csv.docx'), 'text of imported csv');
  assert.match(text, /Barang/);
  assert.match(text, /Kopi/);
});

test('import .html keeps headings, list and table, verify PASS', () => {
  fs.writeFileSync(path.join(tmp, 'doc.html'), HTML_FIXTURE);
  const j = importJson('doc.html', 'doc-html.docx');
  assert.equal(j.ok, true);
  assert.equal(j.format, 'html');
  assert.equal(j.verify.ok, true);
  assert.equal(j.structure.headings[1], 1, 'h2 becomes a level-1 heading');
  assert.equal(j.structure.lists, 1, 'one list');
  assert.equal(j.structure.tables, 1, 'one table');
  const text = ok(run('text', 'doc-html.docx'), 'text of imported html');
  assert.match(text, /Ringkasan/);
  assert.match(text, /Kopi/);
});

// --- slice 3: converter missing (PDF/ODT/RTF/DOC without LibreOffice) ------

// A minimal PDF by magic bytes only — enough for format detection; the
// test is about the missing-converter path, not about a valid document.
const FAKE_PDF = Buffer.from('%PDF-1.4\n% fake pdf for the missing-converter test\n');

test('import .pdf without a converter fails clearly and writes no file', () => {
  fs.writeFileSync(path.join(tmp, 'fake.pdf'), FAKE_PDF);
  const res = runEnv(['import', 'fake.pdf', 'fake-out.docx'], { PATH: emptyDir, DOCK_PDF_RENDERER: '' });
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  const combined = res.stdout + res.stderr;
  assert.match(combined, /LibreOffice/, 'error must name the converter to install');
  assert.match(combined, /install/i, 'error must tell the user what to install');
  assert.ok(!fs.existsSync(outPath('fake-out.docx')), 'no output file may be created without a converter');
});

test('import .pdf with DOCK_PDF_RENDERER pointing nowhere fails clearly', () => {
  fs.writeFileSync(path.join(tmp, 'fake2.pdf'), FAKE_PDF);
  const res = runEnv(['import', 'fake2.pdf', 'fake2-out.docx'], { DOCK_PDF_RENDERER: path.join(tmp, 'no-such-soffice') });
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /LibreOffice/);
  assert.ok(!fs.existsSync(outPath('fake2-out.docx')), 'no output file may be created');
});

test('import .pdf without a converter reports the failure as JSON', () => {
  fs.writeFileSync(path.join(tmp, 'fake3.pdf'), FAKE_PDF);
  const res = runEnv(['import', 'fake3.pdf', 'fake3-out.docx', '--json'], { PATH: emptyDir, DOCK_PDF_RENDERER: '' });
  assert.equal(res.status, 1);
  const json = JSON.parse(res.stdout);
  assert.equal(json.ok, false);
  assert.equal(json.code, 'CONVERTER_MISSING');
  assert.match(json.error, /LibreOffice/);
  assert.ok(!fs.existsSync(outPath('fake3-out.docx')));
});

test('import .pdf with a renderer that lacks PDF import names the missing filter', () => {
  // A fake soffice that passes the --version probe but answers
  // "no export filter" — a minimal LibreOffice without Writer/PDF import.
  // No real LibreOffice is needed for this test.
  const fake = path.join(tmp, 'fake-soffice.sh');
  fs.writeFileSync(fake,
    '#!/bin/sh\n' +
    'if [ "$1" = "--version" ]; then echo "FakeOffice 1.0"; exit 0; fi\n' +
    'echo "Error: no export filter" >&2\n' +
    'exit 1\n');
  fs.chmodSync(fake, 0o755);
  fs.writeFileSync(path.join(tmp, 'fake4.pdf'), FAKE_PDF);
  const res = run('import', 'fake4.pdf', 'fake4-out.docx', '--renderer', fake);
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /no export filter/i, 'error must surface the converter detail');
  assert.match(res.stdout + res.stderr, /Writer\/PDF import/, 'error must name the missing Writer/PDF import');
  assert.ok(!fs.existsSync(outPath('fake4-out.docx')));
});

// --- slice 5: the verify gate (FAIL refuses, --force overrides) ------------
// A table with an empty cell: the engine's own verify flags "no empty table
// cells", so an import of it must fail the gate.
const BAD_MD = [
  '# Laporan Rusak',
  '',
  '| Barang | Banyak |',
  '| --- | --- |',
  '| Kopi | |',
  '',
].join('\n');

test('import that fails verify writes no file and reports the failing check', () => {
  fs.writeFileSync(path.join(tmp, 'bad.md'), BAD_MD);
  const res = run('import', 'bad.md', 'bad-out.docx');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  const combined = res.stdout + res.stderr;
  assert.match(combined, /verify/i, 'failure must say it is a verify failure');
  assert.match(combined, /empty/i, 'failure must name the failing check (empty table cell)');
  assert.ok(!fs.existsSync(outPath('bad-out.docx')), 'no output file may be created when verify FAILs');
});

test('import that fails verify reports the failure as JSON', () => {
  fs.writeFileSync(path.join(tmp, 'bad2.md'), BAD_MD);
  const res = run('import', 'bad2.md', 'bad2-out.docx', '--json');
  assert.equal(res.status, 1);
  const json = JSON.parse(res.stdout);
  assert.equal(json.ok, false);
  assert.equal(json.code, 'VERIFY_FAILED');
  assert.equal(json.verify.ok, false);
  const failed = json.verify.checks.filter((c) => c.ok === false);
  assert.ok(failed.length > 0, 'JSON must list the failing check');
  assert.match(failed.map((c) => c.name).join(', '), /empty/i, 'failing check must be the empty-cell check');
  assert.ok(!fs.existsSync(outPath('bad2-out.docx')));
});

test('--force writes the output anyway and says so', () => {
  fs.writeFileSync(path.join(tmp, 'bad3.md'), BAD_MD);
  const out = ok(run('import', 'bad3.md', 'bad3-out.docx', '--force'), 'import --force');
  assert.match(out, /forced/i, 'output must say the verify failure was forced');
  assert.ok(fs.existsSync(outPath('bad3-out.docx')), '--force must write the file');
  const verify = run('verify', 'bad3-out.docx');
  assert.equal(verify.status, 1, 'the forced output really does fail verify on its own');
  assert.match(verify.stdout + verify.stderr, /FAIL/);
});
