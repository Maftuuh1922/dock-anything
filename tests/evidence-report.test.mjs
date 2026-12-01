/*
 * Evidence-report test: the verify report is an evidence report
 * (ticket #6, Fase 2).
 *
 *   node tests/evidence-report.test.mjs
 *
 * Seams under test (highest first):
 *   - `dock verify` (CLI, bin/dock.js) — human output and --json: every
 *     check cites its supporting block id(s) and/or source reference(s)
 *   - `dock generate` (CLI) — the verify line on a failing generate cites
 *     the failing check's evidence
 *   - `dock chat` (CLI, server/chat-cli.js) — failing verify lines cite
 *     the failing block
 *   - REST POST /api/v1/chat — a 422 verify failure carries the full
 *     verify report (checks with evidence) and an error naming the block
 *   - server/chat.js verifySummary — the one-line summary cites the
 *     failing check's evidence
 *   - lib/verify-report.js — the single rendering module every seam uses
 *   - lib/verify.js — a passing check cites the blocks it examined, so a
 *     PASS is evidence, not a feeling
 *
 * Vocabulary follows GLOSSARY.md: Verify, Check, Evidence, Block, Source.
 * A failing check's evidence points at the exact block/source that fails it.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
const VERIFY = require(path.join(ROOT, 'lib', 'verify.js'));
const REPORT = require(path.join(ROOT, 'lib', 'verify-report.js'));
const { handleChat, verifySummary } = require(path.join(ROOT, 'server', 'chat.js'));
const DOCK = path.join(ROOT, 'bin', 'dock.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-evidence-'));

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

/**
 * Block ids come from a process-global counter and are not persisted in
 * the .docx, so an id seen in this test process is not the id a spawned
 * CLI process sees for the same file. Tests below therefore never predict
 * an id across processes: they check consistency inside one report (the
 * block a detail names is the block the evidence cites).
 */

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

const WRONG_TOTAL_SPEC = { title: 'FAKTUR', blocks: [invoiceTable('Rp 6.000.000')] };
const GOOD_INVOICE_SPEC = {
  title: 'FAKTUR',
  blocks: [
    { type: 'paragraph', text: 'Tanggal: 1 Desember 2026', align: 'right' },
    { type: 'paragraph', text: 'Jatuh tempo: 15 Desember 2026', align: 'right' },
    invoiceTable('Rp 6.500.000'),
  ],
};

// --- lib/verify-report.js: the rendering module -------------------------------

test('formatEvidence cites blocks and sources in one citation', () => {
  assert.equal(
    REPORT.formatEvidence({ blocks: ['b1', 'b2'], sources: ['po.csv:row 3'] }),
    'blok b1, b2; sumber: po.csv:row 3');
  assert.equal(REPORT.formatEvidence({ blocks: ['b1'], sources: [] }), 'blok b1');
  assert.equal(
    REPORT.formatEvidence({ blocks: [], sources: ['UU 11/2020 Pasal 5'] }),
    'sumber: UU 11/2020 Pasal 5');
});

test('formatEvidence says so when a check has no block or source to cite', () => {
  // Document-level checks (zip parse, page size) cite no block: the report
  // must show the absence, not silently drop the citation.
  assert.equal(REPORT.formatEvidence({ blocks: [], sources: [] }), '—');
  assert.equal(REPORT.formatEvidence(null), '—');
});

test('formatEvidence truncates long block lists for humans, never for machines', () => {
  const many = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8'];
  assert.equal(REPORT.formatEvidence({ blocks: many, sources: [] }),
    'blok b1, b2, b3, b4, b5 (+3 lagi)');
  assert.equal(REPORT.formatEvidence({ blocks: many, sources: [] }, 8),
    'blok b1, b2, b3, b4, b5, b6, b7, b8');
});

test('formatCheck renders one check line with its evidence citation', () => {
  const line = REPORT.formatCheck({
    name: 'table totals match row sums', ok: false,
    detail: 'jumlah baris Rp 6.500.000, total tertulis Rp 6.000.000',
    evidence: { blocks: ['b4'], sources: [] },
  });
  assert.match(line, /FAIL table totals match row sums/);
  assert.match(line, /Rp 6\.500\.000/);
  assert.match(line, /\[bukti: blok b4\]/);
  const pass = REPORT.formatCheck({
    name: 'has content', ok: true, detail: '3 paragraf, 1 tabel',
    evidence: { blocks: ['b1', 'b2', 'b3', 'b4'], sources: [] },
  });
  assert.match(pass, /ok\s+has content/);
  assert.match(pass, /\[bukti: blok b1, b2, b3, b4\]/);
});

test('formatReport renders a PASS and a FAIL report with a citation per check', () => {
  const pass = REPORT.formatReport({
    file: 'inv.docx', ok: true,
    checks: [
      { name: 'has content', ok: true, detail: '2 paragraf', evidence: { blocks: ['b1', 'b2'], sources: [] } },
      { name: 'page size resolves', ok: true, detail: '12240x15840 twips', evidence: { blocks: [], sources: [] } },
    ],
  });
  assert.match(pass, /^PASS inv\.docx\n/);
  assert.match(pass, /ok\s+has content — 2 paragraf \[bukti: blok b1, b2\]/);
  assert.match(pass, /ok\s+page size resolves — 12240x15840 twips \[bukti: —\]/);
  const fail = REPORT.formatReport({
    file: 'bad.docx', ok: false,
    checks: [
      { name: 'table totals match row sums', ok: false, detail: 'tidak cocok',
        evidence: { blocks: ['b4'], sources: ['po.csv:row 3'] } },
    ],
  });
  assert.match(fail, /^FAIL bad\.docx\n/);
  assert.match(fail, /\[bukti: blok b4; sumber: po\.csv:row 3\]/);
});

test('verifySummary keeps "verify: PASS" and cites the failing block on FAIL', () => {
  assert.equal(REPORT.verifySummary({ ok: true, checks: [] }), 'verify: PASS');
  const summary = REPORT.verifySummary({
    ok: false,
    checks: [{
      name: 'table totals match row sums', ok: false,
      detail: 'jumlah baris Rp 6.500.000, total tertulis Rp 6.000.000',
      evidence: { blocks: ['b4'], sources: [] },
    }],
  });
  assert.match(summary, /^verify: FAIL — table totals match row sums/);
  assert.match(summary, /\[bukti: blok b4\]/);
});

// --- lib/verify.js: a passing check cites the blocks it examined -------------

test('a passing check cites the blocks it examined, not an empty list', () => {
  const doc = BLOCKS.build(GOOD_INVOICE_SPEC);
  const result = VERIFY.verifyDoc(doc);
  assert.equal(result.ok, true);
  const tableId = doc.blocks.find((b) => b.type === 'table').id;
  const paraIds = doc.blocks.filter((b) => b.type !== 'table').map((b) => b.id);
  const emptyCells = check(result, 'no empty table cells');
  assert.equal(emptyCells.ok, true);
  assert.ok(emptyCells.evidence.blocks.includes(tableId),
    'passing "no empty table cells" must cite the table it examined');
  const blanks = check(result, 'no unresolved blanks');
  assert.equal(blanks.ok, true);
  for (const id of paraIds) {
    assert.ok(blanks.evidence.blocks.includes(id),
      `passing "no unresolved blanks" must cite paragraph ${id} it examined`);
  }
  const totals = check(result, 'table totals match row sums');
  assert.equal(totals.ok, true);
  assert.ok(totals.evidence.blocks.includes(tableId));
});

test('tracked changes pending cites the blocks with pending changes', () => {
  const doc = BLOCKS.build({
    blocks: [
      { type: 'paragraph', text: 'Apel apel APEL.' },
      { type: 'paragraph', text: 'Penutup.' },
    ],
  });
  BLOCKS.DK.ops.replaceInDoc(doc, 'apel', 'mangga', {
    all: true, trackInsert: true, trackDelete: true, author: 'dock-chat',
  });
  const c = check(VERIFY.verifyDoc(doc), 'tracked changes pending');
  assert.equal(c.ok, true, 'informational check must never FAIL');
  assert.ok(c.evidence.blocks.includes(doc.blocks[0].id),
    'evidence must cite the paragraph with pending tracked changes');
  assert.ok(!c.evidence.blocks.includes(doc.blocks[1].id),
    'evidence must not cite the untouched paragraph');
});

// --- CLI: dock verify, human output -------------------------------------------

test('CLI: dock verify (human) cites evidence on every check line — PASS', async () => {
  const file = await writeDocx('good-invoice.docx', GOOD_INVOICE_SPEC);
  const res = spawnSync(process.execPath, [DOCK, 'verify', file], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`^PASS ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'));
  const lines = res.stdout.trim().split('\n').slice(1);
  assert.ok(lines.length >= 10, `expected one line per check, got ${lines.length}`);
  for (const line of lines) {
    assert.match(line, /\[bukti: /, `check line cites no evidence: ${line}`);
  }
  // The totals check cites a real block of this same report: the block it
  // cites must be one of the blocks the 'has content' check cites.
  const contentIds = /\[bukti: blok ([^\]]+)\]/.exec(
    lines.find((l) => l.includes('has content')))[1].split(', ').map((s) => s.replace(/ \(\+\d+ lagi\)$/, ''));
  const totalsLine = lines.find((l) => l.includes('table totals match row sums'));
  const cited = /\[bukti: blok ([^\]]+)\]/.exec(totalsLine)[1].split(', ')[0];
  assert.ok(contentIds.includes(cited),
    `passing totals line must cite a block of the document (${cited} not in ${contentIds}): ${totalsLine}`);
  assert.doesNotMatch(totalsLine, /\[bukti: —\]/, 'passing totals check must cite a block');
});

test('CLI: dock verify (human) cites the exact failing block — FAIL, exit 1', async () => {
  const file = await writeDocx('wrong-total.docx', WRONG_TOTAL_SPEC);
  const res = spawnSync(process.execPath, [DOCK, 'verify', file], { encoding: 'utf8' });
  assert.equal(res.status, 1, 'exit code must stay 1 on FAIL');
  assert.match(res.stdout, /^FAIL /m);
  const totalsLine = res.stdout.split('\n')
    .find((l) => l.includes('table totals match row sums'));
  assert.ok(totalsLine, 'totals check line missing');
  assert.match(totalsLine, /FAIL/);
  // The detail names the failing block; the evidence must cite that same block.
  const tableId = /\(blok (\S+)\)/.exec(totalsLine)[1];
  assert.match(totalsLine, new RegExp(`\\[bukti: blok ${tableId}\\]`),
    `failing totals line must cite the exact block ${tableId}: ${totalsLine}`);
});

// --- CLI: dock verify --json ----------------------------------------------------

test('CLI: dock verify --json cites evidence for passing and failing checks', async () => {
  const file = await writeDocx('wrong-total-json.docx', WRONG_TOTAL_SPEC);
  const res = spawnSync(process.execPath, [DOCK, 'verify', file, '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 1, 'exit code must stay 1 on FAIL');
  const j = JSON.parse(res.stdout);
  assert.equal(j.ok, false);
  for (const c of j.checks) {
    assert.ok(Array.isArray(c.evidence.blocks), `check "${c.name}" must cite evidence.blocks`);
    assert.ok(Array.isArray(c.evidence.sources), `check "${c.name}" must cite evidence.sources`);
  }
  const totals = check(j, 'table totals match row sums');
  assert.equal(totals.ok, false);
  // The detail names the failing block; the evidence must cite that same block.
  const tableId = /\(blok (\S+)\)/.exec(totals.detail)[1];
  assert.ok(totals.evidence.blocks.includes(tableId),
    'failing totals check must cite the exact failing block');
  // A passing check in the same failing report still cites its evidence,
  // and the blocks it cites are real blocks of the document.
  const content = check(j, 'has content');
  assert.equal(content.ok, true);
  assert.ok(content.evidence.blocks.length >= 1);
  for (const id of totals.evidence.blocks) {
    assert.ok(content.evidence.blocks.includes(id),
      `cited block ${id} must be a block of the document`);
  }
});

test('verifyDoc cites the source behind a check', () => {
  // In-process: the proof store is keyed by the build's block ids, so the
  // totals check cites the source of the number it verified.
  // NOTE (found while implementing #6, #5's territory, not fixed here):
  // after a .docx save/load round-trip the parsed doc gets fresh block
  // ids while dock/proof.json keeps the build-time ids, so
  // `dock verify` on a file currently cites no sources. See the ticket
  // report for the probe; the REST test below covers sources end to end
  // through the in-process chat build.
  const doc = BLOCKS.build({
    title: 'FAKTUR',
    blocks: [{
      type: 'table',
      header: ['No', 'Deskripsi', 'Jumlah'],
      rows: [[
        '1',
        'Desain dokumen',
        { value: 'Rp 1.500.000', source: { kind: 'data-row', ref: 'po.csv:row 3' } },
      ], ['Total', '—', 'Rp 1.500.000']],
    }],
  });
  const result = VERIFY.verifyDoc(doc);
  assert.equal(result.ok, true);
  const totals = check(result, 'table totals match row sums');
  assert.equal(totals.ok, true);
  assert.ok(totals.evidence.sources.includes('po.csv:row 3'),
    'totals check must cite the source of the number it verified: ' + JSON.stringify(totals.evidence));
});

// --- CLI: dock generate verify line ---------------------------------------------

test('CLI: dock generate on a failing doc cites the failing evidence', () => {
  const specFile = path.join(tmp, 'wrong-gen.json');
  fs.writeFileSync(specFile, JSON.stringify(WRONG_TOTAL_SPEC));
  const res = spawnSync(process.execPath,
    [DOCK, 'generate', specFile, path.join(tmp, 'wrong-gen.docx')], { encoding: 'utf8' });
  assert.equal(res.status, 1, 'exit code must stay 1 on FAIL');
  assert.match(res.stdout, /verify: FAIL — table totals match row sums/);
  assert.match(res.stdout, /\[bukti: blok [A-Za-z0-9_-]+\]/,
    'generate verify line must cite the failing evidence: ' + res.stdout);
});

// --- chat: verifySummary + handleChat --------------------------------------------

test('chat: verifySummary in the chat error names the exact failing block', async () => {
  // A read-only chat on a failing doc reports verify FAIL but succeeds
  // (nothing is saved); the error path needs an edit, which verify
  // refuses to save. So the message adds a paragraph.
  const r = await handleChat({ spec: WRONG_TOTAL_SPEC, message: 'tambah paragraf: Catatan tambahan.' });
  assert.equal(r.ok, false);
  assert.equal(r.verify.ok, false);
  const c = r.verify.checks.find((x) => x.name === 'table totals match row sums');
  assert.ok(c && !c.ok);
  // The detail names the failing block; the evidence must cite that
  // same block, and the error string must carry it too.
  const tableId = /\(blok (\S+)\)/.exec(c.detail)[1];
  assert.ok(c.evidence.blocks.includes(tableId),
    `evidence must cite the block the detail names (${tableId})`);
  assert.match(r.error, new RegExp(tableId),
    'chat error must name the exact failing block: ' + r.error);
  assert.match(r.error, /\[bukti: blok /);
  assert.equal(verifySummary(r.verify), r.error.replace(' — nothing was saved.', ''),
    'chat error is the verify summary plus the not-saved note');
});

test('CLI: dock chat on a failing doc prints the failing block', async () => {
  const file = await writeDocx('chat-wrong-total.docx', WRONG_TOTAL_SPEC);
  const res = spawnSync(process.execPath,
    [DOCK, 'chat', file, '-m', 'tambah paragraf: Catatan tambahan.'], { encoding: 'utf8' });
  assert.equal(res.status, 1, 'chat on a failing doc must exit 1: ' + res.stdout);
  assert.match(res.stdout, /verify: FAIL/);
  const totalsLine = res.stdout.split('\n')
    .find((l) => l.includes('table totals match row sums'));
  assert.ok(totalsLine, 'failing totals line missing from chat output');
  // The detail names the failing block; the evidence must cite that same block.
  const tableId = /\(blok (\S+)\)/.exec(totalsLine)[1];
  assert.match(totalsLine, new RegExp(`\\[bukti: blok ${tableId}\\]`),
    `chat FAIL line must cite the exact block ${tableId}: ${totalsLine}`);
});

// --- REST: POST /api/v1/chat -------------------------------------------------------

const API_PORT = 4259;
const API_BASE = `http://127.0.0.1:${API_PORT}`;
let apiSrv;

before(async () => {
  apiSrv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(API_PORT)], {
    cwd: tmp, stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(API_BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
});

after(() => { if (apiSrv) apiSrv.kill(); });

test('REST: POST /api/v1/chat verify failure carries evidence in the report and the error', async () => {
  const r = await fetch(API_BASE + '/api/v1/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // An edit is needed: a read-only chat reports verify FAIL in the
    // payload but returns 200, since nothing is saved.
    body: JSON.stringify({ spec: WRONG_TOTAL_SPEC, message: 'tambah paragraf: Catatan tambahan.' }),
  });
  assert.equal(r.status, 422);
  const j = await r.json();
  assert.equal(j.verify.ok, false);
  const totals = check(j.verify, 'table totals match row sums');
  assert.equal(totals.ok, false);
  // The detail names the failing block; the evidence must cite that
  // same block, and the error string must carry it too.
  const tableId = /\(blok (\S+)\)/.exec(totals.detail)[1];
  assert.ok(totals.evidence.blocks.includes(tableId),
    'REST verify report must cite the exact failing block');
  assert.match(j.error, new RegExp(tableId),
    'REST error must name the exact failing block: ' + j.error);
});

test('REST: POST /api/v1/chat on a passing doc returns verify with evidence', async () => {
  // Sourced numbers: the server builds the doc in-process, so the proof
  // store matches and the totals check cites the source end to end.
  const sourcedSpec = {
    title: 'FAKTUR',
    blocks: [
      { type: 'paragraph', text: 'Tanggal: 1 Desember 2026', align: 'right' },
      { type: 'paragraph', text: 'Jatuh tempo: 15 Desember 2026', align: 'right' },
      {
        type: 'table',
        header: ['No', 'Deskripsi', 'Jumlah'],
        rows: [[
          '1',
          'Desain dokumen',
          { value: 'Rp 1.500.000', source: { kind: 'data-row', ref: 'po.csv:row 3' } },
        ], ['Total', '—', 'Rp 1.500.000']],
      },
    ],
  };
  const r = await fetch(API_BASE + '/api/v1/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spec: sourcedSpec, message: 'ringkas dokumen ini' }),
  });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json().catch(() => null)));
  const j = await r.json();
  assert.equal(j.verify.ok, true);
  for (const c of j.verify.checks) {
    assert.ok(Array.isArray(c.evidence.blocks), `check "${c.name}" must cite evidence.blocks`);
    assert.ok(Array.isArray(c.evidence.sources), `check "${c.name}" must cite evidence.sources`);
  }
  const totals = check(j.verify, 'table totals match row sums');
  assert.ok(totals.evidence.blocks.length >= 1);
  assert.ok(totals.evidence.sources.includes('po.csv:row 3'),
    'REST verify report must cite the source behind the totals check: ' + JSON.stringify(totals.evidence));
});
