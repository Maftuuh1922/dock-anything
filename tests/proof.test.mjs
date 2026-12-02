/*
 * Proof-chain test: provenance + cross-consistency verify (ticket #5, Fase 2).
 *
 *   node tests/proof.test.mjs
 *
 * Seams under test (highest first):
 *   - `dock verify` (CLI, bin/dock.js) — the observable verdict on a .docx file
 *   - lib/verify.js verifyDoc / verifyFile — the single source of truth for verify
 *   - server/blocks.js build — provenance from spec into the block model
 *   - server/chat.js handleChat — chat delegates to lib/verify.js; insert_table
 *     fills new cells with a visible placeholder instead of leaving them empty
 *
 * Vocabulary follows GLOSSARY.md: Verify, Proof, Evidence, Block, Source.
 * Every check cites its Evidence: `evidence: { blocks: [block ids], sources: [refs] }`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
const VERIFY = require(path.join(ROOT, 'lib', 'verify.js'));
const PROOF = require(path.join(ROOT, 'lib', 'proof.js'));
const { handleChat, docToSpec } = require(path.join(ROOT, 'server', 'chat.js'));
const DOCK = path.join(ROOT, 'bin', 'dock.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-proof-'));

const check = (result, name) => {
  const c = (result.checks || []).find((x) => x.name === name);
  assert.ok(c, `check "${name}" missing in: ` + (result.checks || []).map((x) => x.name).join(', '));
  return c;
};

async function writeDocx(name, specOrDoc) {
  const bytes = await BLOCKS.toDocx(specOrDoc);
  const file = path.join(tmp, name);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

/** Invoice-style table: rows sum to Rp 6.500.000 in the "Jumlah" column. */
function invoiceTable(totalText) {
  const rows = [
    ['1', 'Desain dokumen', '1', 'Rp 1.500.000', 'Rp 1.500.000'],
    ['2', 'Implementasi editor', '1', 'Rp 3.500.000', 'Rp 3.500.000'],
    ['3', 'Integrasi MCP', '2', 'Rp 750.000', 'Rp 1.500.000'],
  ];
  if (totalText !== undefined) rows.push(['Total', '—', '—', '—', totalText]);
  return { type: 'table', header: ['No', 'Deskripsi', 'Qty', 'Harga', 'Jumlah'], rows };
}

const DATE_BLOCKS = [
  { type: 'paragraph', text: 'Tanggal: 1 Desember 2026', align: 'right' },
  { type: 'paragraph', text: 'Jatuh tempo: 15 Desember 2026', align: 'right' },
];

// --- provenance ---------------------------------------------------------------

test('provenance: table cell {value, source} and clause source land in the proof store', () => {
  const spec = {
    title: 'FAKTUR',
    blocks: [
      { type: 'paragraph', text: 'Nomor: INV/2026/12/014' },
      {
        type: 'table',
        header: ['No', 'Deskripsi', 'Jumlah'],
        rows: [[
          '1',
          'Desain dokumen',
          { value: 'Rp 1.500.000', source: { kind: 'data-row', ref: 'po.csv:row 3' } },
        ]],
      },
      {
        type: 'paragraph',
        text: 'Pihak yang wanprestasi wajib membayar denda.',
        source: { kind: 'law', ref: 'UU 11/2020 Pasal 5' },
      },
    ],
  };
  const doc = BLOCKS.build(spec);
  assert.ok(doc.proof, 'build must attach a proof store to the doc model');
  assert.equal(doc.proof.version, 1);
  const refs = Object.values(doc.proof.refs);
  assert.equal(refs.length, 2);
  const cellRef = refs.find((r) => r.source.kind === 'data-row');
  assert.equal(cellRef.source.ref, 'po.csv:row 3');
  assert.equal(typeof cellRef.row, 'number');
  assert.equal(typeof cellRef.col, 'number');
  const clauseRef = refs.find((r) => r.source.kind === 'law');
  assert.equal(clauseRef.source.ref, 'UU 11/2020 Pasal 5');
  // The rendered text is the value only — proof is data, not prose.
  assert.match(BLOCKS.DK.ops.docText(doc), /Rp 1\.500\.000/);
  assert.doesNotMatch(BLOCKS.DK.ops.docText(doc), /po\.csv/);
});

test('provenance: a plain-string source normalizes to a reference source', () => {
  const doc = BLOCKS.build({
    blocks: [{ type: 'paragraph', text: 'Sesuai kesepakatan.', source: 'Perjanjian 12/2025' }],
  });
  const refs = Object.values(doc.proof.refs);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].source.kind, 'reference');
  assert.equal(refs[0].source.ref, 'Perjanjian 12/2025');
});

test('provenance survives a docx save/load round-trip', async () => {
  const spec = {
    title: 'FAKTUR',
    blocks: [
      {
        type: 'table',
        header: ['No', 'Jumlah'],
        rows: [[
          '1',
          { value: 'Rp 1.500.000', source: { kind: 'file', ref: 'po.csv:row 3' } },
        ]],
      },
      {
        type: 'paragraph',
        text: 'Denda mengikuti undang-undang.',
        source: { kind: 'law', ref: 'UU 11/2020 Pasal 5' },
      },
    ],
  };
  const file = await writeDocx('proof-roundtrip.docx', spec);
  const bytes = fs.readFileSync(file);
  const doc2 = await BLOCKS.DK.docx.parseDocx(new Uint8Array(bytes));
  assert.ok(doc2.proof, 'parsed doc must carry the proof store back');
  const refs = Object.values(doc2.proof.refs);
  assert.equal(refs.length, 2);
  assert.ok(refs.some((r) => r.source.ref === 'po.csv:row 3'));
  assert.ok(refs.some((r) => r.source.ref === 'UU 11/2020 Pasal 5'));
  // The proof rides in its own package part, not in the visible text.
  const entries = await BLOCKS.DK.zip.readZip(new Uint8Array(bytes));
  assert.ok(entries.get('dock/proof.json'), 'dock/proof.json part missing from the package');
  const result = await VERIFY.verifyFile(file);
  assert.equal(result.ok, true);
});

test('provenance survives a spec round-trip through docToSpec', () => {
  const doc = BLOCKS.build({
    blocks: [
      {
        type: 'table',
        header: ['No', 'Jumlah'],
        rows: [[
          '1',
          { value: 'Rp 1.500.000', source: { kind: 'data-row', ref: 'po.csv:row 3' } },
        ]],
      },
      {
        type: 'paragraph',
        text: 'Denda mengikuti undang-undang.',
        source: { kind: 'law', ref: 'UU 11/2020 Pasal 5' },
      },
    ],
  });
  const spec = docToSpec(doc);
  const cell = spec.blocks.find((b) => b.type === 'table').rows[0][1];
  assert.equal(cell.value, 'Rp 1.500.000');
  assert.deepEqual(cell.source, { kind: 'data-row', ref: 'po.csv:row 3' });
  const clause = spec.blocks.find((b) => b.type === 'paragraph' && /Denda/.test(b.text));
  assert.deepEqual(clause.source, { kind: 'law', ref: 'UU 11/2020 Pasal 5' });
  // And a rebuilt doc keeps the same proof (block ids are fresh per build,
  // so compare the sources, not the keys).
  const doc2 = BLOCKS.build(spec);
  const sourcesOf = (proof) => Object.values(proof.refs)
    .map((r) => ({ source: r.source, row: r.row ?? null, col: r.col ?? null }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  assert.deepEqual(sourcesOf(doc2.proof), sourcesOf(doc.proof));
});

test('proof store: unknown source kinds and empty refs are rejected, not stored', () => {
  assert.equal(PROOF.normalizeSource({ kind: 'telepati', ref: 'x' }).kind, 'reference');
  assert.equal(PROOF.normalizeSource({ kind: 'law' }), null);
  assert.equal(PROOF.normalizeSource(''), null);
  assert.equal(PROOF.normalizeSource(null), null);
});

// --- cross-consistency: table totals ------------------------------------------

test('verify catches a wrong table total and names the exact block', () => {
  const doc = BLOCKS.build({
    title: 'FAKTUR',
    blocks: [invoiceTable('Rp 6.000.000')],
  });
  const tableId = doc.blocks.find((b) => b.type === 'table').id;
  const result = VERIFY.verifyDoc(doc);
  const c = check(result, 'table totals match row sums');
  assert.equal(result.ok, false);
  assert.equal(c.ok, false);
  assert.match(c.detail, /Rp 6\.500\.000/, 'detail must show the computed row sum');
  assert.match(c.detail, /Rp 6\.000\.000/, 'detail must show the written total');
  assert.match(c.detail, new RegExp(tableId), 'detail must name the failing block');
  assert.ok(c.evidence.blocks.includes(tableId), 'evidence must cite the failing block');
});

test('verify passes a correct table total', () => {
  const doc = BLOCKS.build({
    title: 'FAKTUR',
    blocks: [invoiceTable('Rp 6.500.000')],
  });
  const result = VERIFY.verifyDoc(doc);
  assert.equal(check(result, 'table totals match row sums').ok, true);
  assert.equal(result.ok, true);
});

test('verify catches a wrong paragraph subtotal against the table sum', () => {
  const doc = BLOCKS.build({
    title: 'FAKTUR',
    blocks: [
      invoiceTable(),
      { type: 'paragraph', text: 'Subtotal: Rp 6.000.000', align: 'right' },
    ],
  });
  const result = VERIFY.verifyDoc(doc);
  const c = check(result, 'table totals match row sums');
  assert.equal(c.ok, false);
  assert.match(c.detail, /Subtotal/);
  assert.match(c.detail, /Rp 6\.500\.000/);
  assert.ok(c.evidence.blocks.length >= 2, 'evidence must cite the table and the subtotal block');
});

test('verify passes a correct paragraph subtotal (invoice-style)', () => {
  const doc = BLOCKS.build({
    title: 'FAKTUR',
    blocks: [
      invoiceTable(),
      { type: 'paragraph', text: 'Subtotal: Rp 6.500.000', align: 'right' },
    ],
  });
  const result = VERIFY.verifyDoc(doc);
  assert.equal(check(result, 'table totals match row sums').ok, true);
  assert.equal(result.ok, true);
});

test('verify skips the total check when no table carries a total', () => {
  const doc = BLOCKS.build({
    title: 'PROPOSAL',
    blocks: [invoiceTable()],
  });
  const c = check(VERIFY.verifyDoc(doc), 'table totals match row sums');
  assert.equal(c.ok, true);
  assert.equal(c.applicable, false);
  assert.match(c.detail, /tidak ada total/i);
});

// --- cross-consistency: dates --------------------------------------------------

test('verify catches a due date that is not after the issue date, naming the block', () => {
  const doc = BLOCKS.build({
    title: 'FAKTUR',
    blocks: [
      { type: 'paragraph', text: 'Tanggal: 15 Desember 2026', align: 'right' },
      { type: 'paragraph', text: 'Jatuh tempo: 1 Desember 2026', align: 'right' },
    ],
  });
  const dueId = doc.blocks.find((b) => /Jatuh tempo/.test(BLOCKS.DK.ops.paragraphText(b))).id;
  const result = VERIFY.verifyDoc(doc);
  const c = check(result, 'due date after issue date');
  assert.equal(result.ok, false);
  assert.equal(c.ok, false);
  assert.match(c.detail, /1 Desember 2026/);
  assert.match(c.detail, /15 Desember 2026/);
  assert.match(c.detail, new RegExp(dueId), 'detail must name the failing block');
  assert.ok(c.evidence.blocks.includes(dueId));
});

test('verify passes a due date after the issue date', () => {
  const doc = BLOCKS.build({ title: 'FAKTUR', blocks: DATE_BLOCKS });
  const result = VERIFY.verifyDoc(doc);
  assert.equal(check(result, 'due date after issue date').ok, true);
  assert.equal(result.ok, true);
});

test('verify passes equal-looking ISO and slash dates when due is later', () => {
  const doc = BLOCKS.build({
    blocks: [
      { type: 'paragraph', text: 'Issue date: 2026-12-01' },
      { type: 'paragraph', text: 'Due date: 15/12/2026' },
    ],
  });
  assert.equal(check(VERIFY.verifyDoc(doc), 'due date after issue date').ok, true);
});

test('verify skips the date check when no date pair exists', () => {
  const doc = BLOCKS.build({
    blocks: [{ type: 'paragraph', text: 'Ditandatangani pada 1 Desember 2026.' }],
  });
  const c = check(VERIFY.verifyDoc(doc), 'due date after issue date');
  assert.equal(c.ok, true);
  assert.equal(c.applicable, false);
});

// --- cross-consistency: party names --------------------------------------------

test('verify catches an inconsistent party name, naming both blocks', () => {
  const doc = BLOCKS.build({
    title: 'PERJANJIAN',
    blocks: [
      { type: 'paragraph', text: 'PIHAK PERTAMA: PT Senja Jaya, berkedudukan di Bandung.' },
      { type: 'paragraph', text: 'PT Senja wajib membayar tepat waktu.' },
      { type: 'paragraph', text: 'PT Maju menjadi saksi dalam perjanjian ini.' },
    ],
  });
  const firstId = doc.blocks[1].id;
  const secondId = doc.blocks[2].id;
  const result = VERIFY.verifyDoc(doc);
  const c = check(result, 'party names consistent');
  assert.equal(result.ok, false);
  assert.equal(c.ok, false);
  assert.match(c.detail, /PT Senja Jaya/);
  assert.match(c.detail, /PT Senja\b/);
  assert.match(c.detail, new RegExp(firstId));
  assert.match(c.detail, new RegExp(secondId));
  assert.ok(c.evidence.blocks.includes(firstId));
  assert.ok(c.evidence.blocks.includes(secondId));
  // A genuinely different party (PT Maju) must not be blamed.
  assert.doesNotMatch(c.detail, /PT Maju/);
});

test('verify passes consistent party names, including case variants', () => {
  const doc = BLOCKS.build({
    title: 'PERJANJIAN',
    blocks: [
      { type: 'paragraph', text: 'PIHAK PERTAMA: PT Senja Jaya, berkedudukan di Bandung.' },
      { type: 'paragraph', text: 'PT Senja Jaya wajib membayar tepat waktu.' },
      { type: 'paragraph', text: 'PT Maju menjadi saksi dalam perjanjian ini.' },
    ],
  });
  const result = VERIFY.verifyDoc(doc);
  assert.equal(check(result, 'party names consistent').ok, true);
  assert.equal(result.ok, true);
});

// --- cross-consistency: reference numbers --------------------------------------

test('verify catches a duplicate reference number, naming the blocks', () => {
  const doc = BLOCKS.build({
    title: 'FAKTUR',
    blocks: [
      { type: 'paragraph', text: 'Nomor: INV/2026/12/014', align: 'right' },
      { type: 'paragraph', text: 'Faktur ini merujuk Nomor INV/2026/12/014.' },
    ],
  });
  const result = VERIFY.verifyDoc(doc);
  const c = check(result, 'reference numbers not duplicated');
  assert.equal(result.ok, false);
  assert.equal(c.ok, false);
  assert.match(c.detail, /INV\/2026\/12\/014/);
  assert.equal(c.evidence.blocks.length, 2);
  assert.match(c.detail, new RegExp(doc.blocks[1].id));
  assert.match(c.detail, new RegExp(doc.blocks[2].id));
});

test('verify catches duplicate clause numbers', () => {
  const doc = BLOCKS.build({
    title: 'PERJANJIAN',
    blocks: [
      { type: 'heading', level: 2, text: 'Pasal 1 — Ruang lingkup' },
      { type: 'paragraph', text: 'Isi pasal satu.' },
      { type: 'heading', level: 2, text: 'Pasal 1 — Pembayaran' },
    ],
  });
  const c = check(VERIFY.verifyDoc(doc), 'reference numbers not duplicated');
  assert.equal(c.ok, false);
  assert.match(c.detail, /Pasal 1/i);
});

test('verify passes unique reference numbers and clause numbers', () => {
  const doc = BLOCKS.build({
    title: 'PERJANJIAN',
    blocks: [
      { type: 'paragraph', text: 'Nomor: INV/2026/12/014', align: 'right' },
      { type: 'heading', level: 2, text: 'Pasal 1 — Ruang lingkup' },
      { type: 'heading', level: 2, text: 'Pasal 2 — Jangka waktu' },
      { type: 'heading', level: 2, text: 'Pasal 3 — Pembayaran' },
    ],
  });
  const result = VERIFY.verifyDoc(doc);
  assert.equal(check(result, 'reference numbers not duplicated').ok, true);
  assert.equal(result.ok, true);
});

// Regression (ticket #21): ordinary words must not be read as reference
// numbers. "Nota" contains "No" and "Kontrak" is itself a label word —
// neither makes the following word a reference number, so two identical
// "Nota Kontrak …" lines must not fail verify as a duplicate reference.
test('verify does not treat "Nota" or "Kontrak" as reference-number labels', () => {
  const doc = BLOCKS.build({
    title: 'NOTA',
    blocks: [
      { type: 'paragraph', text: 'Nota Kontrak Kerja Sama' },
      { type: 'paragraph', text: 'Nota Kontrak Kerja Sama' },
    ],
  });
  const c = check(VERIFY.verifyDoc(doc), 'reference numbers not duplicated');
  assert.equal(c.ok, true);
  assert.doesNotMatch(c.detail, /"TA"|"KERJA"/);
});

test('verify still catches a real duplicate written as "No. 123"', () => {
  const doc = BLOCKS.build({
    title: 'SURAT',
    blocks: [
      { type: 'paragraph', text: 'No. 123' },
      { type: 'paragraph', text: 'No. 123' },
    ],
  });
  const c = check(VERIFY.verifyDoc(doc), 'reference numbers not duplicated');
  assert.equal(c.ok, false);
  assert.match(c.detail, /"123"/);
});

// Regression (ticket #21): the table spec field is "header", not
// "headers" — a plural must fail loudly with a hint, never silently
// produce an empty header row.
test('build throws a helpful error when a table spec uses "headers"', () => {
  assert.throws(
    () => BLOCKS.build({
      title: 'T',
      blocks: [{ type: 'table', headers: ['A'], rows: [['1']] }],
    }),
    /did you mean "header"/,
  );
});

// --- existing checks + evidence -------------------------------------------------

test('existing checks still catch empty cells and placeholders, with evidence', () => {
  const doc = BLOCKS.build({
    blocks: [
      { type: 'paragraph', text: 'Nama: ________________' },
      { type: 'table', header: ['A', 'B'], rows: [['x', '']] },
    ],
  });
  const result = VERIFY.verifyDoc(doc);
  assert.equal(result.ok, false);
  assert.equal(check(result, 'no empty table cells').ok, false);
  assert.equal(check(result, 'no unresolved blanks').ok, false);
  for (const c of result.checks) {
    assert.ok(c.evidence && Array.isArray(c.evidence.blocks),
      `check "${c.name}" must cite evidence.blocks`);
    assert.ok(Array.isArray(c.evidence.sources),
      `check "${c.name}" must cite evidence.sources`);
  }
});

test('tracked changes pending is informational: never FAIL, but reported', () => {
  const doc = BLOCKS.build({
    blocks: [
      { type: 'paragraph', text: 'Apel apel APEL.' },
      { type: 'paragraph', text: 'Penutup.' },
    ],
  });
  BLOCKS.DK.ops.replaceInDoc(doc, 'apel', 'mangga', {
    all: true, trackInsert: true, trackDelete: true, author: 'dock-chat',
  });
  const result = VERIFY.verifyDoc(doc);
  const c = check(result, 'tracked changes pending');
  assert.equal(c.ok, true, 'informational check must never FAIL');
  assert.match(c.detail, /3 penyisipan, 3 penghapusan/);
  assert.equal(result.ok, true, 'pending tracked changes alone must not fail verify');
});

test('verify reads effective text: a tracked deletion of a placeholder counts as resolved', () => {
  const doc = BLOCKS.build({
    blocks: [{ type: 'paragraph', text: 'Nama: ________________' }],
  });
  BLOCKS.DK.ops.replaceInDoc(doc, '________________', 'Tanda tangan', {
    all: true, trackInsert: true, trackDelete: true, author: 'dock-chat',
  });
  const result = VERIFY.verifyDoc(doc);
  assert.equal(check(result, 'no unresolved blanks').ok, true);
  assert.equal(result.ok, true);
});

// --- CLI seam --------------------------------------------------------------------

test('CLI: dock verify fails on a wrong-total docx and names the block', async () => {
  const file = await writeDocx('wrong-total.docx', {
    title: 'FAKTUR',
    blocks: [invoiceTable('Rp 6.000.000')],
  });
  const res = spawnSync(process.execPath, [DOCK, 'verify', file, '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  const j = JSON.parse(res.stdout);
  assert.equal(j.ok, false);
  const c = j.checks.find((x) => x.name === 'table totals match row sums');
  assert.ok(c && !c.ok);
  assert.match(c.detail, /Rp 6\.500\.000/);
  assert.ok(c.evidence.blocks.length >= 1);
});

test('CLI: dock verify on the invoice template passes and carries the cross-checks', async () => {
  const res = spawnSync(process.execPath, [DOCK, 'template', 'invoice', path.join(tmp, 'inv.docx')], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const ver = spawnSync(process.execPath,
    [DOCK, 'verify', path.join(tmp, 'inv.docx'), '--json'], { encoding: 'utf8' });
  assert.equal(ver.status, 0, ver.stdout);
  const j = JSON.parse(ver.stdout);
  assert.equal(j.ok, true);
  for (const name of ['table totals match row sums', 'due date after issue date',
    'party names consistent', 'reference numbers not duplicated', 'tracked changes pending']) {
    assert.ok(j.checks.some((x) => x.name === name), `missing check: ${name}`);
  }
  assert.equal(check(j, 'due date after issue date').ok, true);
  assert.equal(check(j, 'table totals match row sums').ok, true);
});

// --- proof refs survive a .docx save/load round-trip (ticket #23) ---------
//
// The bug: dock/proof.json locks block ids at build time (dk2, dk3/r1c2),
// but block ids are not preserved inside the .docx — on parse, fresh ids
// come from a per-process counter (dk13, dk24), so PROOF.refsForBlock
// never matches after save/load and `dock verify` on a file always yields
// evidence.sources: []. The seams under test: verifyFile (CLI `dock
// verify`), parseDocx (ids restored), docToSpec (chat seam).

/** Invoice with provenance on two table cells and one clause. */
function sourcedInvoice() {
  return {
    title: 'FAKTUR',
    blocks: [
      {
        type: 'table',
        header: ['No', 'Deskripsi', 'Jumlah'],
        rows: [
          ['1', 'Desain dokumen', { value: 'Rp 1.500.000', source: { kind: 'data-row', ref: 'po.csv:row 3' } }],
          ['2', 'Implementasi editor', { value: 'Rp 3.500.000', source: { kind: 'data-row', ref: 'po.csv:row 4' } }],
          ['Total', '—', { value: 'Rp 5.000.000', source: { kind: 'file', ref: 'po.csv' } }],
        ],
      },
      {
        type: 'paragraph',
        text: 'Denda mengikuti undang-undang.',
        source: { kind: 'law', ref: 'UU 11/2020 Pasal 5' },
      },
    ],
  };
}

const allSources = (result) => [...new Set(
  (result.checks || []).flatMap((c) => (c.evidence && c.evidence.sources) || []))];

test('proof refs survive save/load: dock verify on a file cites the build sources', async () => {
  const spec = sourcedInvoice();
  // In-process verify cites the sources (this already works).
  const inProc = VERIFY.verifyDoc(BLOCKS.build(spec));
  assert.ok(allSources(inProc).includes('po.csv:row 3'), 'in-process verify must cite po.csv:row 3');
  assert.ok(allSources(inProc).includes('UU 11/2020 Pasal 5'), 'in-process verify must cite UU 11/2020 Pasal 5');
  // After .docx save + load, the same sources must be cited — not [].
  const file = await writeDocx('proof-verify-roundtrip.docx', spec);
  const result = await VERIFY.verifyFile(file);
  assert.equal(result.ok, true);
  const sources = allSources(result);
  assert.ok(sources.includes('po.csv:row 3'), `verify on file must cite po.csv:row 3, got: ${JSON.stringify(sources)}`);
  assert.ok(sources.includes('po.csv:row 4'), `verify on file must cite po.csv:row 4, got: ${JSON.stringify(sources)}`);
  assert.ok(sources.includes('UU 11/2020 Pasal 5'), `verify on file must cite UU 11/2020 Pasal 5, got: ${JSON.stringify(sources)}`);
  // The totals check in particular cites the table's cell sources.
  const totals = check(result, 'table totals match row sums');
  assert.ok(totals.evidence.sources.includes('po.csv:row 3'));
});

test('round-trip restores block ids, so proof refs match the parsed blocks', async () => {
  const spec = sourcedInvoice();
  const built = BLOCKS.build(spec);
  const tableId = built.blocks.find((b) => b.type === 'table').id;
  const clauseId = built.blocks.find((b) => b.type === 'paragraph' && /Denda/.test(BLOCKS.DK.ops.paragraphText(b))).id;
  const file = await writeDocx('proof-ids-roundtrip.docx', built);
  const parsed = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  const parsedTable = parsed.blocks.find((b) => b.type === 'table');
  const parsedClause = parsed.blocks.find((b) => b.type === 'paragraph' && /Denda/.test(BLOCKS.DK.ops.paragraphText(b)));
  assert.equal(parsedTable.id, tableId, 'parsed table must keep its build-time id');
  assert.equal(parsedClause.id, clauseId, 'parsed clause paragraph must keep its build-time id');
  assert.ok(PROOF.refsForBlock(parsed.proof, parsedTable.id).length >= 3,
    'refsForBlock must find the table cell refs on the parsed doc');
  assert.equal(PROOF.blockSource(parsed.proof, parsedClause.id).ref, 'UU 11/2020 Pasal 5');
});

test('CLI: dock verify --json on a saved file cites the build sources', async () => {
  const file = await writeDocx('proof-cli-roundtrip.docx', sourcedInvoice());
  const res = spawnSync(process.execPath, [DOCK, 'verify', file, '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const j = JSON.parse(res.stdout);
  const sources = [...new Set(j.checks.flatMap((c) => c.evidence.sources || []))];
  assert.ok(sources.includes('po.csv:row 3'), `CLI verify must cite po.csv:row 3, got: ${JSON.stringify(sources)}`);
  assert.ok(sources.includes('UU 11/2020 Pasal 5'), `CLI verify must cite UU 11/2020 Pasal 5, got: ${JSON.stringify(sources)}`);
});

test('docToSpec on a parsed doc recovers the sources (chat seam)', async () => {
  const file = await writeDocx('proof-doctospec-roundtrip.docx', sourcedInvoice());
  const parsed = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  const spec = docToSpec(parsed);
  const table = spec.blocks.find((b) => b.type === 'table');
  assert.equal(table.rows[0][2].value, 'Rp 1.500.000');
  assert.deepEqual(table.rows[0][2].source, { kind: 'data-row', ref: 'po.csv:row 3' });
  const clause = spec.blocks.find((b) => b.type === 'paragraph' && /Denda/.test(b.text));
  assert.deepEqual(clause.source, { kind: 'law', ref: 'UU 11/2020 Pasal 5' });
});

test('anchors follow the block, not its position: deleting an earlier paragraph keeps the sources', async () => {
  const file = await writeDocx('proof-delete-shift.docx', {
    title: 'FAKTUR',
    blocks: [
      { type: 'paragraph', text: 'Pengantar yang akan dihapus.' },
      {
        type: 'paragraph',
        text: 'Denda mengikuti undang-undang.',
        source: { kind: 'law', ref: 'UU 11/2020 Pasal 5' },
      },
    ],
  });
  // Simulate a Word edit: load, delete the first paragraph, save again.
  const doc2 = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  doc2.blocks.shift();
  const file2 = path.join(tmp, 'proof-delete-shift-2.docx');
  fs.writeFileSync(file2, Buffer.from(await BLOCKS.DK.docx.serializeDocx(doc2)));
  const result = await VERIFY.verifyFile(file2);
  assert.ok(allSources(result).includes('UU 11/2020 Pasal 5'),
    `sources must survive deleting an earlier block, got: ${JSON.stringify(allSources(result))}`);
});

test('a second save/load round-trip keeps the same block ids (anchors are stable)', async () => {
  const file = await writeDocx('proof-double-roundtrip.docx', sourcedInvoice());
  const once = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  const onceIds = once.blocks.map((b) => b.id);
  const file2 = path.join(tmp, 'proof-double-roundtrip-2.docx');
  fs.writeFileSync(file2, Buffer.from(await BLOCKS.DK.docx.serializeDocx(once)));
  const twice = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file2)));
  assert.deepEqual(twice.blocks.map((b) => b.id), onceIds, 'ids must be identical after a second round-trip');
  const result = await VERIFY.verifyFile(file2);
  assert.ok(allSources(result).includes('po.csv:row 3'));
});

test('old proof.json without anchors still parses: refs present, no crash, graceful loss', async () => {
  // A document saved before anchors existed: strip the anchors field out
  // of dock/proof.json and re-zip, then parse it.
  const file = await writeDocx('proof-old-no-anchors.docx', sourcedInvoice());
  const entries = await BLOCKS.DK.zip.readZip(new Uint8Array(fs.readFileSync(file)));
  const proof = JSON.parse(new TextDecoder().decode(entries.get('dock/proof.json').data));
  assert.ok(proof.anchors, 'setup: the fresh save must carry anchors');
  delete proof.anchors;
  // writeZip takes raw Uint8Array values, while readZip returns {data}
  // objects — unwrap first.
  const raw = new Map([...entries].map(([k, v]) => [k, v && v.data ? v.data : v]));
  raw.set('dock/proof.json', new TextEncoder().encode(JSON.stringify(proof)));
  const oldFile = path.join(tmp, 'proof-old-no-anchors-stripped.docx');
  fs.writeFileSync(oldFile, Buffer.from(await BLOCKS.DK.zip.writeZip(raw)));
  const parsed = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(oldFile)));
  assert.ok(parsed.proof, 'old proof store must still load');
  assert.equal(Object.keys(parsed.proof.refs).length, 4, 'old refs must still be present');
  // Without anchors there is nothing to restore from: ids are fresh, so
  // refs do not match (the pre-#23 behaviour) — but parsing must not fail.
  const result = await VERIFY.verifyFile(oldFile);
  assert.equal(result.ok, true, 'a doc with unmatchable old proof must still verify');
});

test('a document without proof gets no anchors stamped into its XML', async () => {
  const file = await writeDocx('proof-no-proof.docx', {
    title: 'POLOS',
    blocks: [{ type: 'paragraph', text: 'Dokumen tanpa sumber.' }],
  });
  const entries = await BLOCKS.DK.zip.readZip(new Uint8Array(fs.readFileSync(file)));
  assert.ok(!entries.get('dock/proof.json'), 'no proof part for a sourceless document');
  const xml = new TextDecoder().decode(entries.get('word/document.xml').data);
  assert.doesNotMatch(xml, /w14:paraId/, 'no anchor attributes on a proof-less document');
});

// --- chat unification -------------------------------------------------------------

test('chat delegates to lib/verify: the chat report carries the cross-consistency checks', async () => {
  const r = await handleChat({
    spec: { title: 'FAKTUR', blocks: DATE_BLOCKS },
    message: 'ringkas dokumen ini',
  });
  assert.equal(r.ok, true);
  assert.equal(r.verify.ok, true);
  for (const name of ['table totals match row sums', 'due date after issue date',
    'party names consistent', 'reference numbers not duplicated', 'tracked changes pending']) {
    assert.ok(r.verify.checks.some((x) => x.name === name), `missing check: ${name}`);
  }
});

test('chat: a wrong total found through chat fails verify the same way as the CLI', async () => {
  const r = await handleChat({
    spec: { title: 'FAKTUR', blocks: [invoiceTable('Rp 6.000.000')] },
    message: 'ringkas dokumen ini',
  });
  assert.equal(r.verify.ok, false);
  const c = r.verify.checks.find((x) => x.name === 'table totals match row sums');
  assert.ok(c && !c.ok);
});

test('chat insert_table now saves: new cells carry the [isi sel] placeholder', async () => {
  const r = await handleChat({
    spec: {
      title: 'Dokumen Uji',
      blocks: [{ type: 'paragraph', text: 'Pendahuluan.' }],
    },
    message: 'tambah tabel 2x3',
  });
  assert.equal(r.ok, true, JSON.stringify(r.verify));
  assert.equal(r.actions_applied[0].op, 'insert_table');
  assert.equal(r.verify.ok, true);
  const text = BLOCKS.DK.ops.docText(
    await BLOCKS.DK.docx.parseDocx(new Uint8Array(Buffer.from(r.docx_base64, 'base64'))));
  assert.equal((text.match(/\[isi sel\]/g) || []).length, 6, '2x3 new cells must each carry the placeholder');
  assert.match(r.reply, /\[isi sel\]/);
});

test('chat insert_table with cells fills real content, no placeholders', async () => {
  const r = await handleChat({
    spec: {
      title: 'Dokumen Uji',
      blocks: [{ type: 'paragraph', text: 'Pendahuluan.' }],
    },
    message: 'tambah tabel 2x2',
  });
  assert.equal(r.ok, true);
  // Direct action path with supplied cell content.
  const { applyActions } = require(path.join(ROOT, 'server', 'chat.js'));
  const doc = BLOCKS.build({
    title: 'Dokumen Uji',
    blocks: [{ type: 'paragraph', text: 'Pendahuluan.' }],
  });
  const applied = applyActions(doc, [{
    op: 'insert_table',
    args: { rows: 2, cols: 2, cells: [['A1', 'B1'], ['A2', 'B2']] },
  }]);
  assert.equal(applied.length, 1);
  const text = BLOCKS.DK.ops.docText(doc);
  assert.match(text, /A1/);
  assert.match(text, /B2/);
  assert.doesNotMatch(text, /\[isi sel\]/);
  assert.equal(VERIFY.verifyDoc(doc).ok, true);
});
