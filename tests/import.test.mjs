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
    { type: 'title', text: 'Laporan Uji Import' },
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

test('import without an output name defaults to <base>-imported.docx for .docx input', () => {
  const before = fs.readFileSync(path.join(tmp, 'clean.docx'));
  const out = ok(run('import', 'clean.docx'), 'import clean.docx without out');
  assert.match(out, /clean-imported\.docx/);
  assert.ok(fs.existsSync(outPath('clean-imported.docx')), 'default output must exist');
  assert.ok(before.equals(fs.readFileSync(path.join(tmp, 'clean.docx'))), 'input must be untouched');
  assert.ok(before.equals(fs.readFileSync(outPath('clean-imported.docx'))), 'default output is the passthrough copy');
});
