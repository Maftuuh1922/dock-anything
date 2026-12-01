/*
 * Index test (Fase 5, ticket #11): `dock index` builds the organisational
 * memory index — a local JSON store of facts extracted from every document
 * in a workspace — and re-indexing keeps it fresh.
 *
 * Seams under test (TDD): the `dock index` CLI command, and the store file
 * itself read back through lib/index.js `loadIndex` — the same file the
 * next ticket's audit queries will read, never a scan of raw files.
 * Hermetic: all files live under os.tmpdir(); no network, no fixtures.
 * Run: node tests/index.test.mjs
 */
import { test } from 'node:test';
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
const { loadIndex } = require(path.join(ROOT, 'lib', 'index.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-index-'));
const run = (...args) => spawnSync(process.execPath, [DOCK, ...args], { cwd: tmp, encoding: 'utf8' });
const ok = (res, msg) => {
  assert.equal(res.status, 0, `${msg} — exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  return res.stdout;
};
const store = (ws) => loadIndex(path.join(tmp, ws, '.dock-index.json'));
const byPath = (docs, p) => docs.find((d) => d.path === p);

const CONTRACT = {
  title: 'Kontrak Kerja Sama',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja dan PT Maju.' },
    { type: 'paragraph', text: 'Tanggal terbit: 1 Desember 2026' },
    { type: 'paragraph', text: 'Jatuh tempo: 15 Desember 2026' },
    { type: 'paragraph', text: 'Nomor: KTR/2026/001' },
    { type: 'paragraph', text: 'Pasal 1 Ruang Lingkup: PT Senja menyediakan jasa.' },
    { type: 'paragraph', text: 'Pasal 2 Harga: PT Maju membayar sesuai faktur.' },
  ],
};
const INVOICE = {
  title: 'Faktur',
  blocks: [
    { type: 'paragraph', text: 'Faktur untuk PT Senja.' },
    { type: 'paragraph', text: 'Tanggal faktur: 2 Desember 2026' },
    { type: 'paragraph', text: 'Jatuh tempo: 16 Desember 2026' },
    { type: 'table', header: ['Item', 'Jumlah'], rows: [['Kopi', '100000'], ['Gula', '50000'], ['Total', '150000']] },
  ],
};
const MEMO = {
  title: 'Memo Internal',
  blocks: [
    { type: 'paragraph', text: 'Memo dari PT Senja untuk semua tim.' },
    { type: 'paragraph', text: 'Berlaku mulai 3 Desember 2026.' },
  ],
};
const BAD_INVOICE = {
  title: 'Faktur Salah Total',
  blocks: [
    { type: 'paragraph', text: 'Faktur untuk PT Senja.' },
    { type: 'paragraph', text: 'Tanggal faktur: 2 Desember 2026' },
    { type: 'paragraph', text: 'Jatuh tempo: 16 Desember 2026' },
    { type: 'table', header: ['Item', 'Jumlah'], rows: [['Kopi', '100000'], ['Total', '999999']] },
  ],
};

function generate(spec, out) {
  const specFile = out.replace(/\.docx$/i, '') + '.spec.json';
  fs.writeFileSync(path.join(tmp, specFile), JSON.stringify(spec, null, 2));
  return run('generate', specFile, out);
}

test('index builds a store from a small workspace and its facts read back', () => {
  fs.mkdirSync(path.join(tmp, 'ws', 'arsip'), { recursive: true });
  ok(generate(CONTRACT, 'ws/kontrak.docx'), 'generate kontrak');
  ok(generate(INVOICE, 'ws/faktur.docx'), 'generate faktur');
  ok(generate(MEMO, 'ws/arsip/lama.docx'), 'generate memo in subdir');
  const out = ok(run('index', 'ws'), 'dock index ws');
  assert.match(out, /index: 3 document\(s\) → .*\.dock-index\.json \(3 indexed, 0 unchanged, 0 removed, 0 errors\)/);

  const s = store('ws');
  assert.equal(s.version, 1);
  assert.equal(s.documents.length, 3);
  assert.deepEqual(s.documents.map((d) => d.path), ['arsip/lama.docx', 'faktur.docx', 'kontrak.docx']);

  const kontrak = byPath(s.documents, 'kontrak.docx');
  assert.equal(kontrak.title, 'Kontrak Kerja Sama');
  assert.match(kontrak.content, /PT Senja/);
  assert.match(kontrak.content, /Pasal 1 Ruang Lingkup/);
  assert.ok(kontrak.parties.some((p) => p.name === 'PT Senja'), 'parties include PT Senja');
  assert.ok(kontrak.parties.some((p) => p.name === 'PT Maju'), 'parties include PT Maju');
  assert.ok(kontrak.dates.some((d) => d.date === '2026-12-01' && d.label === 'issue'), 'issue date recorded');
  assert.ok(kontrak.dates.some((d) => d.date === '2026-12-15' && d.label === 'due'), 'due date recorded');
  assert.deepEqual(kontrak.clauses.map((c) => c.number), ['1', '2']);
  assert.ok(kontrak.clauses.every((c) => c.kind === 'pasal'));
  assert.ok(kontrak.references.some((r) => r.value === 'KTR/2026/001'), 'reference number recorded');
  assert.equal(kontrak.verify.ok, true);
  assert.deepEqual(kontrak.problems, []);
  assert.equal(typeof kontrak.sha256, 'string');
  assert.equal(kontrak.sha256.length, 64);

  const faktur = byPath(s.documents, 'faktur.docx');
  assert.equal(faktur.verify.ok, true);
  assert.ok(faktur.dates.some((d) => d.date === '2026-12-02' && d.label === 'issue'));
  assert.ok(faktur.dates.some((d) => d.date === '2026-12-16' && d.label === 'due'));

  const lama = byPath(s.documents, 'arsip/lama.docx');
  assert.equal(lama.title, 'Memo Internal');
  assert.ok(lama.dates.some((d) => d.date === '2026-12-03'));
});

test('re-indexing updates changed files, drops removed files, keeps unchanged entries', () => {
  const before = store('ws');
  const lamaBefore = byPath(before.documents, 'arsip/lama.docx');

  const changed = JSON.parse(JSON.stringify(CONTRACT));
  changed.blocks[0].text = 'Perjanjian ini dibuat oleh PT Senja Jaya dan PT Maju.';
  changed.blocks[4].text = 'Pasal 1 Ruang Lingkup Baru: PT Senja Jaya menyediakan jasa.';
  ok(generate(changed, 'ws/kontrak.docx'), 'regenerate changed kontrak');
  fs.unlinkSync(path.join(tmp, 'ws', 'faktur.docx'));

  const out = ok(run('index', 'ws'), 'dock index again');
  assert.match(out, /index: 2 document\(s\) → .* \(1 indexed, 1 unchanged, 1 removed, 0 errors\)/);

  const after = store('ws');
  assert.equal(after.documents.length, 2);
  assert.equal(byPath(after.documents, 'faktur.docx'), undefined, 'removed file leaves no stale entry');
  const kontrak = byPath(after.documents, 'kontrak.docx');
  assert.match(kontrak.content, /PT Senja Jaya/);
  assert.ok(kontrak.parties.some((p) => p.name === 'PT Senja Jaya'), 'changed party recorded');
  assert.notEqual(kontrak.sha256, byPath(before.documents, 'kontrak.docx').sha256);
  assert.notEqual(kontrak.indexedAt, byPath(before.documents, 'kontrak.docx').indexedAt);
  assert.deepEqual(byPath(after.documents, 'arsip/lama.docx'), lamaBefore, 'unchanged entry kept verbatim');
});

test('re-index with no changes reports everything unchanged', () => {
  const before = store('ws');
  const out = ok(run('index', 'ws'), 'dock index with no changes');
  assert.match(out, /index: 2 document\(s\) → .* \(0 indexed, 2 unchanged, 0 removed, 0 errors\)/);
  assert.deepEqual(store('ws').documents, before.documents);
});

test('verify failures are recorded as past problems on the document', () => {
  fs.mkdirSync(path.join(tmp, 'ws2'), { recursive: true });
  const res = generate(BAD_INVOICE, 'ws2/buruk.docx');
  assert.equal(res.status, 1, 'bad invoice still fails dock verify on generate');
  assert.ok(fs.existsSync(path.join(tmp, 'ws2/buruk.docx')));
  const out = ok(run('index', 'ws2'), 'dock index ws2');
  assert.match(out, /buruk\.docx — verify FAIL \(1 masalah\)/);
  const entry = store('ws2').documents[0];
  assert.equal(entry.verify.ok, false);
  assert.equal(entry.problems.length, 1);
  assert.equal(entry.problems[0].check, 'table totals match row sums');
  assert.match(entry.problems[0].detail, /100\.000/);
});

test('an unreadable docx is recorded with a parse error, not a crash', () => {
  fs.mkdirSync(path.join(tmp, 'ws3'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'ws3/rusak.docx'), Buffer.from('bukan docx sama sekali'));
  ok(generate(MEMO, 'ws3/baik.docx'), 'generate good doc in ws3');
  const out = ok(run('index', 'ws3'), 'dock index ws3');
  assert.match(out, /index: 2 document\(s\) → .* \(2 indexed, 0 unchanged, 0 removed, 1 errors\)/);
  const s = store('ws3');
  const rusak = byPath(s.documents, 'rusak.docx');
  assert.equal(rusak.verify, null);
  assert.match(rusak.parseError, /DOCX|zip|XML/i);
  assert.equal(rusak.problems[0].check, 'parse');
  assert.equal(byPath(s.documents, 'baik.docx').verify.ok, true);
});

test('--json prints the summary and --out writes the store elsewhere', () => {
  const out = ok(run('index', 'ws2', '--out', 'ws2/custom-index.json', '--json'), 'dock index --json --out');
  const j = JSON.parse(out);
  assert.equal(j.summary.total, 1);
  assert.equal(j.summary.indexed, 1);
  assert.equal(j.summary.unchanged, 0);
  assert.match(j.summary.out, /custom-index\.json$/);
  assert.equal(j.documents.length, 1);
  assert.equal(j.documents[0].path, 'buruk.docx');
  assert.equal(j.documents[0].verifyOk, false);
  assert.ok(fs.existsSync(path.join(tmp, 'ws2/custom-index.json')));
});

test('--force re-indexes everything and --dry-run writes nothing', () => {
  const before = store('ws');
  const out = ok(run('index', 'ws', '--force'), 'dock index --force');
  assert.match(out, /index: 2 document\(s\) → .* \(2 indexed, 0 unchanged, 0 removed, 0 errors\)/);
  assert.notDeepEqual(store('ws').documents, before.documents, 'forced entries get fresh indexedAt');

  const mtime = fs.statSync(path.join(tmp, 'ws', '.dock-index.json')).mtimeMs;
  const dry = ok(run('index', 'ws', '--dry-run'), 'dock index --dry-run');
  assert.match(dry, /DRY-RUN: would index 2 document\(s\) in ws → .*\.dock-index\.json/);
  assert.equal(fs.statSync(path.join(tmp, 'ws', '.dock-index.json')).mtimeMs, mtime);
});

test('loadIndex rejects a store with the wrong version', () => {
  const bad = path.join(tmp, 'bad-index.json');
  fs.writeFileSync(bad, JSON.stringify({ version: 99, documents: [] }));
  assert.throws(() => loadIndex(bad), /version/);
  assert.throws(() => loadIndex(path.join(tmp, 'does-not-exist.json')), /not found/);
});
