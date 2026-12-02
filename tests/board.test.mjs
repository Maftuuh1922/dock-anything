/*
 * Editorial board test: `dock board` — a drafter, a fact checker, a legal
 * checker, and a style checker review the same document (Fase 4,
 * ticket #10). Every finding is a block + reason + evidence (the same
 * finding shape as the proof chain); findings with a safe mechanical fix
 * are written as tracked changes with the role's author, and a human
 * approves the final diff with `dock review`.
 *
 * Seams (highest first):
 *   - the CLI command `dock board <file.docx>`
 *   - the board module `lib/board.js` (runBoard)
 * Hermetic: all files live under os.tmpdir(); no network, no provider key
 * (the child env has DOCK_AI_* removed, so the local rules run) except
 * the provider tests, which stub fetch and set a fake key in-process.
 * Run: node tests/board.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DOCK = path.join(ROOT, 'bin', 'dock.js');
const BOARD = require(path.join(ROOT, 'lib', 'board.js'));
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-board-'));
// Clean env: no provider key/base-url/model, so the CLI runs the local rules.
const cleanEnv = { ...process.env };
delete cleanEnv.DOCK_AI_API_KEY;
delete cleanEnv.DOCK_AI_BASE_URL;
delete cleanEnv.DOCK_AI_MODEL;
const run = (...args) => spawnSync(process.execPath, [DOCK, ...args],
  { cwd: tmp, encoding: 'utf8', env: cleanEnv });

/** One document carrying one issue per role (and several per role). */
const longPara = Array.from({ length: 260 }, (_, i) => `kata${i}`).join(' ') + '.';
const boardSpec = () => ({
  title: 'KONTRAK KERJA SAMA',
  blocks: [
    { type: 'paragraph', text: 'Nomor: KTR/2026/001' },
    { type: 'paragraph', text: 'PIHAK PERTAMA: PT Senja' },
    { type: 'paragraph', text: 'PIHAK KEDUA: PT Maju' },
    { type: 'heading', level: 1, text: 'Pasal 1' },
    { type: 'paragraph', text: 'Pihak  pertama wajib membayar harga yang yang disepakati tepat waktu.' },
    { type: 'paragraph', text: 'Harga: Rp 10.000.000' },
    { type: 'paragraph', text: 'Tanggal terbit: 1 Desember 2026' },
    { type: 'paragraph', text: 'Jatuh tempo: 1 November 2026' },
    { type: 'paragraph', text: 'PT Senja Jaya berkedudukan di Jakarta.' },
    { type: 'paragraph', text: 'Nomor: KTR/2026/001' },
    { type: 'paragraph', text: 'Catatan: ___' },
    { type: 'paragraph', text: 'Paragraf ini diakhiri spasi. ' },
    { type: 'paragraph', text: 'Dokumen ini disusun dengan itikad baik oleh kedua pihak yang telah membaca seluruh isi perjanjian ini' },
    { type: 'paragraph', text: 'Dibuat pada 01/12/2026 di Jakarta.' },
    {
      type: 'table',
      header: ['Uraian', 'Jumlah'],
      rows: [
        ['Jasa A', 'Rp 4.000.000'],
        ['Jasa B', 'Rp 2.500.000'],
        ['Total', 'Rp 6.000.000'],
      ],
    },
    { type: 'heading', level: 1, text: 'Pasal 3' },
    { type: 'heading', level: 3, text: 'Ketentuan Tambahan' },
    { type: 'paragraph', text: longPara },
  ],
});

/** A document with nothing for any role to flag. */
const cleanSpec = () => ({
  title: 'FAKTUR',
  blocks: [
    { type: 'paragraph', text: 'Nomor: INV/2026/007' },
    { type: 'heading', level: 1, text: 'Rincian' },
    { type: 'paragraph', text: 'Faktur ini diterbitkan untuk pekerjaan yang telah selesai dilaksanakan.' },
    { type: 'paragraph', text: 'Tanggal terbit: 1 Desember 2026' },
    { type: 'paragraph', text: 'Jatuh tempo: 15 Desember 2026' },
    {
      type: 'table',
      header: ['Uraian', 'Jumlah'],
      rows: [
        ['Jasa A', 'Rp 4.000.000'],
        ['Jasa B', 'Rp 2.500.000'],
        ['Total', 'Rp 6.500.000'],
      ],
    },
  ],
});

async function writeDoc(name, spec) {
  const bytes = await BLOCKS.toDocx(spec);
  fs.writeFileSync(path.join(tmp, name), Buffer.from(bytes));
  return path.join(tmp, name);
}

async function docText(file) {
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  // Effective text: what the document reads as once tracked changes are
  // accepted (tracked deletions excluded) — the same view verify uses.
  // (DK.ops.docText joins every run, deletions included, so it shows the
  // old and the new text side by side after a tracked replace.)
  return BLOCKS.DK.ops.allParagraphs(doc)
    .map(({ block }) => (block.runs || []).filter((r) => !r.delAuthor)
      .map((r) => r.text || '').join(''))
    .join('\n');
}

async function trackedAuthors(file) {
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  const authors = new Set();
  let ins = 0;
  let del = 0;
  for (const { block } of BLOCKS.DK.ops.allParagraphs(doc)) {
    for (const r of block.runs || []) {
      if (r.insAuthor) { ins++; authors.add(r.insAuthor); }
      if (r.delAuthor) { del++; authors.add(r.delAuthor); }
    }
  }
  return { ins, del, total: ins + del, authors: [...authors] };
}

/* ------------------------------------------------------------------ */
/* finding shape + each role finding its own kind of issue (CLI seam)  */
/* ------------------------------------------------------------------ */

test('happy path: all four roles review one document, findings are block + reason + evidence', async () => {
  await writeDoc('kontrak.docx', boardSpec());
  const res = run('board', 'kontrak.docx', '--out', 'kontrak.board.docx', '--json');
  assert.equal(res.status, 0, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  const j = JSON.parse(res.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.status, 'complete');
  assert.equal(j.mode, 'local');
  assert.deepEqual(j.roles.map((r) => r.role), ['drafter', 'fact', 'legal', 'style']);

  // Every finding carries the finding shape: block + reason + evidence.
  // Block ids are per-parse handles (the engine assigns fresh ids on
  // every parse), so the report also carries a `blocks` index — the
  // document's blocks as the board saw them — and each finding cites
  // the block it was made against, not a re-parse.
  const ids = new Set(j.blocks.map((b) => b.id));
  assert.ok(j.findings.length >= 10, `expected many findings, got ${j.findings.length}`);
  for (const f of j.findings) {
    assert.ok(['drafter', 'fact', 'legal', 'style'].includes(f.role), `role ${f.role}`);
    assert.equal(typeof f.check, 'string');
    assert.ok(f.check.length > 0, 'check names the rule that fired');
    assert.equal(typeof f.block, 'string');
    assert.ok(ids.has(f.block), `finding block ${f.block} must be a real block in the document`);
    assert.equal(typeof f.reason, 'string');
    assert.ok(f.reason.length > 0, 'reason must say why');
    assert.ok(f.evidence && Array.isArray(f.evidence.blocks) && f.evidence.blocks.length > 0,
      `finding ${f.check} must cite evidence blocks: ${JSON.stringify(f)}`);
    assert.ok(Array.isArray(f.evidence.sources), 'evidence.sources must be an array');
    assert.ok(f.evidence.blocks.every((b) => ids.has(b)), 'evidence blocks must be real blocks');
    assert.ok(['error', 'warning', 'info'].includes(f.severity), `severity ${f.severity}`);
    assert.equal(f.source, 'local');
  }

  // Drafter finds its own kind: placeholder, heading skip, overlong paragraph.
  const drafter = j.findings.filter((f) => f.role === 'drafter');
  assert.ok(drafter.some((f) => f.check === 'unresolved placeholder'), JSON.stringify(drafter));
  assert.ok(drafter.some((f) => f.check === 'heading level skipped'), JSON.stringify(drafter));
  assert.ok(drafter.some((f) => f.check === 'long paragraph'), JSON.stringify(drafter));

  // Fact checker finds its own kind: wrong total, impossible due date,
  // inconsistent party name, duplicate reference number — each citing the
  // exact block and the evidence behind it.
  const fact = j.findings.filter((f) => f.role === 'fact');
  assert.ok(fact.some((f) => f.check === 'table totals match row sums'
    && /6\.500\.000/.test(f.reason) && /6\.000\.000/.test(f.reason)), JSON.stringify(fact));
  assert.ok(fact.some((f) => f.check === 'due date after issue date'), JSON.stringify(fact));
  assert.ok(fact.some((f) => f.check === 'party names consistent'
    && /Senja Jaya/.test(f.reason)), JSON.stringify(fact));
  assert.ok(fact.some((f) => f.check === 'reference numbers not duplicated'
    && /KTR\/2026\/001/.test(f.reason)), JSON.stringify(fact));

  // Legal finds its own kind: clause gap, missing governing law, missing
  // dispute resolution, missing signature block.
  const legal = j.findings.filter((f) => f.role === 'legal');
  assert.ok(legal.some((f) => f.check === 'clause number gap' && /Pasal 2/.test(f.reason)), JSON.stringify(legal));
  assert.ok(legal.some((f) => f.check === 'missing governing law'), JSON.stringify(legal));
  assert.ok(legal.some((f) => f.check === 'missing dispute resolution'), JSON.stringify(legal));
  assert.ok(legal.some((f) => f.check === 'missing signature block'), JSON.stringify(legal));

  // Style finds its own kind: double space, repeated word, trailing
  // whitespace, missing terminal punctuation, mixed date format.
  const style = j.findings.filter((f) => f.role === 'style');
  assert.ok(style.some((f) => f.check === 'double space'), JSON.stringify(style));
  assert.ok(style.some((f) => f.check === 'repeated word'), JSON.stringify(style));
  assert.ok(style.some((f) => f.check === 'trailing whitespace'), JSON.stringify(style));
  assert.ok(style.some((f) => f.check === 'missing terminal punctuation'), JSON.stringify(style));
  assert.ok(style.some((f) => f.check === 'mixed date format'), JSON.stringify(style));

  // The report is on disk as a sidecar, next to the reviewed docx.
  assert.ok(fs.existsSync(path.join(tmp, 'kontrak.board.docx')), 'reviewed docx must be written');
  assert.ok(fs.existsSync(path.join(tmp, 'kontrak.board.json')), 'board report sidecar must be written');
  const sidecar = JSON.parse(fs.readFileSync(path.join(tmp, 'kontrak.board.json'), 'utf8'));
  assert.equal(sidecar.status, 'complete');
  assert.deepEqual(sidecar.findings, j.findings);

  // Verify is the gate, as information: the board's fixes must not make
  // verify worse — the output fails only on the pre-existing issues the
  // board cannot fix by itself (placeholder, dates, parties, refs).
  assert.equal(j.verify.input.ok, false);
  assert.equal(j.verify.output.ok, false);
  const outFailed = j.verify.output.checks.filter((c) => !c.ok).map((c) => c.name);
  const inFailed = j.verify.input.checks.filter((c) => !c.ok).map((c) => c.name);
  assert.deepEqual(outFailed.sort(), inFailed.filter((n) => n !== 'table totals match row sums').sort(),
    'no new verify failure may appear; the fixed total must leave the failing set');
});

test('fixes are tracked changes with the role author, for human review', async () => {
  const text = await docText(path.join(tmp, 'kontrak.board.docx'));
  // Fact fix: the total is corrected to the row sum (effective text).
  assert.match(text, /Rp 6\.500\.000/);
  // Style fixes: single space, single "yang".
  assert.match(text, /Pihak pertama wajib membayar harga yang disepakati tepat waktu\./);
  assert.doesNotMatch(text, /Pihak  pertama/);
  assert.doesNotMatch(text, /yang yang/);
  // Each fix is a tracked change carrying its role's author.
  const tracked = await trackedAuthors(path.join(tmp, 'kontrak.board.docx'));
  assert.ok(tracked.total > 0, 'fixes must be tracked changes for dock review');
  assert.ok(tracked.authors.includes('dock-board-fact'), `fact author missing: ${tracked.authors}`);
  assert.ok(tracked.authors.includes('dock-board-style'), `style author missing: ${tracked.authors}`);
  // Legal and drafter propose, never rewrite: their findings carry no
  // tracked change (their author never appears).
  assert.ok(!tracked.authors.includes('dock-board-legal'), 'legal must not rewrite the document');
  assert.ok(!tracked.authors.includes('dock-board-drafter'), 'drafter must not rewrite the document');
  // The original is untouched: the input file still has the wrong total.
  assert.match(await docText(path.join(tmp, 'kontrak.docx')), /Rp 6\.000\.000/);
});

test('human review: accept applies the board diff, reject restores the original', async () => {
  const accept = run('review', 'accept', 'kontrak.board.docx');
  assert.equal(accept.status, 0, accept.stdout + accept.stderr);
  assert.match(await docText(path.join(tmp, 'kontrak.board.docx')), /Rp 6\.500\.000/);
  assert.equal((await trackedAuthors(path.join(tmp, 'kontrak.board.docx'))).total, 0,
    'accept must clear all tracked changes');

  const ok = run('board', 'kontrak.docx', '--out', 'kontrak-tolak.board.docx', '--json');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const reject = run('review', 'reject', 'kontrak-tolak.board.docx');
  assert.equal(reject.status, 0, reject.stdout + reject.stderr);
  const rejectedText = await docText(path.join(tmp, 'kontrak-tolak.board.docx'));
  assert.match(rejectedText, /Rp 6\.000\.000/);
  assert.match(rejectedText, /Pihak  pertama/);
});

test('human text: report names the findings per role and the review step', async () => {
  const res = run('board', 'kontrak.docx', '--out', 'kontrak-teks.board.docx');
  assert.equal(res.status, 0, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /dewan redaksi|editorial board/i);
  assert.match(res.stdout, /drafter.*\d+ temuan|drafter/s);
  assert.match(res.stdout, /fact.*\d+ temuan|fact/s);
  assert.match(res.stdout, /dock review accept kontrak-teks\.board\.docx/);
  assert.match(res.stdout, /verify: FAIL/);
  assert.match(res.stdout, /temuan tanpa perbaikan otomatis: \d+/);
});

test('clean document: no findings, no fixes, verify PASS', async () => {
  await writeDoc('bersih.docx', cleanSpec());
  const res = run('board', 'bersih.docx', '--out', 'bersih.board.docx', '--json');
  assert.equal(res.status, 0, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  const j = JSON.parse(res.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.status, 'complete');
  assert.deepEqual(j.findings, []);
  assert.deepEqual(j.fixes, []);
  assert.equal(j.verify.input.ok, true);
  assert.equal(j.verify.output.ok, true);
  assert.equal((await trackedAuthors(path.join(tmp, 'bersih.board.docx'))).total, 0,
    'a clean document carries no tracked changes');
});

/* ------------------------------------------------------------------ */
/* fact checker: numbers without a source (proof chain)                */
/* ------------------------------------------------------------------ */

test('fact checker flags a table number with no recorded source (proof)', async () => {
  const spec = {
    title: 'FAKTUR',
    blocks: [
      { type: 'paragraph', text: 'Nomor: INV/2026/008' },
      { type: 'heading', level: 1, text: 'Rincian' },
      { type: 'paragraph', text: 'Faktur ini diterbitkan untuk pekerjaan yang telah selesai dilaksanakan.' },
      {
        type: 'table',
        header: ['Uraian', 'Jumlah'],
        rows: [
          ['Jasa A', { value: 'Rp 4.000.000', source: { kind: 'data-row', ref: 'po.csv:row 3' } }],
          ['Jasa B', 'Rp 2.500.000'],
          ['Total', 'Rp 6.500.000'],
        ],
      },
    ],
  };
  const file = await writeDoc('bukti.docx', spec);
  const r = await BOARD.runBoard({ file, out: path.join(tmp, 'bukti.board.docx'), onLog: () => {} });
  const fact = r.findings.filter((f) => f.role === 'fact');
  // The sourced cell is fine; the unsourced amount cell is flagged, with
  // the table as its evidence — the total row is derived, not flagged.
  assert.equal(fact.filter((f) => f.check === 'number without source').length, 1,
    JSON.stringify(fact));
  const f = fact.find((x) => x.check === 'number without source');
  assert.match(f.reason, /2\.500\.000/);
  assert.match(f.reason, /tidak menunjuk sumber|sumber/i);
  assert.equal(f.fix, null, 'an unsourced number has no safe automatic fix — a human decides');
  assert.equal(r.verify.output.ok, true, 'an informational finding must not fail verify');
});

// Regression (ticket #21): cell sources resolve by the table's own block
// id (stable since #23), never by table position. The first table has an
// unsourced amount and the second table has a sourced amount at the same
// row/column — the first table's number must still be flagged, not
// mis-attributed to the second table's source.
test('fact: an unsourced number is flagged even when a later table has a sourced cell at the same position', async () => {
  const spec = {
    title: 'DUA TABEL',
    blocks: [
      {
        type: 'table',
        header: ['Item', 'Jumlah'],
        rows: [
          ['Jasa', '100000'],
          ['Total', '100000'],
        ],
      },
      {
        type: 'table',
        header: ['Item', 'Jumlah'],
        rows: [
          ['Barang', { value: '200000', source: { kind: 'data-row', ref: 'po.csv:row 3' } }],
          ['Total', '200000'],
        ],
      },
    ],
  };
  const file = await writeDoc('duatabel.docx', spec);
  const r = await BOARD.runBoard({ file, out: path.join(tmp, 'duatabel.board.docx'), onLog: () => {} });
  const fact = r.findings.filter((f) => f.role === 'fact' && f.check === 'number without source');
  assert.equal(fact.length, 1, JSON.stringify(r.findings));
  assert.match(fact[0].reason, /100000/);
  assert.equal(r.verify.output.ok, true);
});

/* ------------------------------------------------------------------ */
/* the verify gate: a fix that would break verify is reverted          */
/* ------------------------------------------------------------------ */

test('verify gate: a reviewer fix that introduces a new verify failure is reverted, not presented', async () => {
  await writeDoc('bersih2.docx', cleanSpec());
  // The rogue fix targets the total cell: replace the correct total with
  // a placeholder — that would newly fail verify ("no unresolved blanks").
  // The reviewer finds the block itself from the ctx doc it is given, so
  // the block id it cites is one the board run actually knows.
  const rogue = (ctx) => {
    const table = ctx.doc.blocks.find((b) => b.type === 'table');
    const totalRow = table.rows.find((row) =>
      /^(total|jumlah)\b/i.test((row[0].blocks || []).map((b) => BLOCKS.DK.ops.paragraphText(b)).join('').trim()));
    const totalCell = totalRow[1];
    const totalBlockId = totalCell.blocks[0].id;
    return {
      findings: [{
        check: 'rogue rewrite',
        block: totalBlockId,
        reason: 'rogue: replaces the correct total with a placeholder',
        evidence: { blocks: [totalBlockId], sources: [] },
        severity: 'warning',
        suggestion: '___',
        fix: { find: 'Rp 6.500.000', replace: '___' },
      }],
    };
  };
  const r = await BOARD.runBoard({
    file: path.join(tmp, 'bersih2.docx'),
    out: path.join(tmp, 'bersih2.board.docx'),
    reviewers: { style: rogue },
    onLog: () => {},
  });
  assert.equal(r.ok, true, 'the board still completes');
  const styleRole = r.roles.find((x) => x.role === 'style');
  assert.ok(styleRole.reverted, 'the rogue role must be recorded as reverted');
  assert.match(styleRole.reverted.reason, /verify|blanks/i, JSON.stringify(styleRole));
  // The finding stays (the issue is real) but its fix is not applied.
  const rogueFinding = r.findings.find((f) => f.check === 'rogue rewrite');
  assert.ok(rogueFinding, 'the finding itself is kept');
  assert.equal(rogueFinding.fix.applied, false);
  // The written document does not carry the rogue change.
  const text = await docText(path.join(tmp, 'bersih2.board.docx'));
  assert.doesNotMatch(text, /___/);
  assert.match(text, /Rp 6\.500\.000/);
  assert.equal(r.verify.output.ok, true);
});

/* ------------------------------------------------------------------ */
/* provider brain through the chat provider path (stubbed fetch)        */
/* ------------------------------------------------------------------ */

test('provider brain adds findings per role (stubbed provider)', async () => {
  const spec = {
    title: 'LAPORAN',
    blocks: [
      { type: 'paragraph', text: 'Laporan ini sangat penting untuk dibaca semua pihak.' },
      { type: 'paragraph', text: 'Seluruh isi laporan telah diperiksa dengan teliti.' },
    ],
  };
  const file = await writeDoc('laporan.docx', spec);
  // The stub answers only the style role (its prompt names the role) with
  // one finding + one suggested rewording; other roles get no findings.
  const stubFetch = async (_url, opts) => {
    const body = String((opts && opts.body) || '');
    const isStyle = /style checker|style/i.test(body) && /gaya/i.test(body);
    const findings = isStyle ? [{
      quote: 'Laporan ini sangat penting untuk dibaca semua pihak.',
      reason: 'Kalimat pembuka bisa lebih tegas: ganti dengan ajakan langsung.',
      severity: 'info',
      suggestion: 'Laporan ini sangat penting dan harus dibaca semua pihak.',
    }] : [];
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { role: 'assistant', content: JSON.stringify({
          reply: JSON.stringify({ findings }),
          actions: [],
        }) } }],
      }),
    };
  };
  const saved = {};
  for (const k of ['DOCK_AI_API_KEY', 'DOCK_AI_BASE_URL', 'DOCK_AI_MODEL']) saved[k] = process.env[k];
  process.env.DOCK_AI_API_KEY = 'fake-key-xyz';
  process.env.DOCK_AI_BASE_URL = 'http://127.0.0.1:1/v1';
  process.env.DOCK_AI_MODEL = 'gpt-4o-mini-test';
  try {
    const r = await BOARD.runBoard({
      file,
      out: path.join(tmp, 'laporan.board.docx'),
      fetchImpl: stubFetch,
      onLog: () => {},
    });
    assert.equal(r.mode, 'provider');
    const styleRole = r.roles.find((x) => x.role === 'style');
    assert.equal(styleRole.mode, 'provider');
    assert.ok(!styleRole.fallbackFrom, 'a working provider must not fall back');
    const providerFindings = r.findings.filter((f) => f.source === 'provider');
    assert.equal(providerFindings.length, 1, JSON.stringify(r.findings));
    const f = providerFindings[0];
    assert.equal(f.role, 'style');
    assert.match(f.reason, /lebih tegas/);
    assert.equal(f.fix.applied, true, 'the provider suggestion must be a tracked change');
    assert.equal(f.fix.author, 'dock-board-style');
    assert.match(await docText(path.join(tmp, 'laporan.board.docx')),
      /Laporan ini sangat penting dan harus dibaca semua pihak\./);
    const tracked = await trackedAuthors(path.join(tmp, 'laporan.board.docx'));
    assert.ok(tracked.authors.includes('dock-board-style'));
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test('provider failure falls back to the local rules for that role, recorded', async () => {
  const file = path.join(tmp, 'laporan.docx');
  const failingFetch = async () => { throw new Error('provider down'); };
  const saved = {};
  for (const k of ['DOCK_AI_API_KEY', 'DOCK_AI_BASE_URL', 'DOCK_AI_MODEL']) saved[k] = process.env[k];
  process.env.DOCK_AI_API_KEY = 'fake-key-xyz';
  process.env.DOCK_AI_BASE_URL = 'http://127.0.0.1:1/v1';
  process.env.DOCK_AI_MODEL = 'gpt-4o-mini-test';
  try {
    const r = await BOARD.runBoard({
      file,
      out: path.join(tmp, 'laporan-fallback.board.docx'),
      fetchImpl: failingFetch,
      onLog: () => {},
    });
    assert.equal(r.mode, 'provider', 'the run is a provider run even when every role falls back');
    for (const role of r.roles) {
      assert.equal(role.mode, 'local', `role ${role.role} must fall back to local`);
      assert.equal(role.fallbackFrom, 'provider');
      assert.match(role.fallbackReason, /provider down/);
    }
    // Local rules still ran: the clean report has no findings, but the
    // board completed and wrote its files.
    assert.equal(r.ok, true);
    assert.ok(fs.existsSync(path.join(tmp, 'laporan-fallback.board.docx')));
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

/* ------------------------------------------------------------------ */
/* CLI errors + --dry-run                                              */
/* ------------------------------------------------------------------ */

test('CLI usage error without a file, and missing file exits 1', () => {
  const noArg = run('board');
  assert.equal(noArg.status, 1);
  assert.match(noArg.stdout + noArg.stderr, /usage: dock board/);
  const missing = run('board', 'tidak-ada.docx');
  assert.equal(missing.status, 1);
  assert.match(missing.stdout + missing.stderr, /tidak-ada\.docx|ENOENT|no such file/i);
  assert.ok(!fs.existsSync(path.join(tmp, 'tidak-ada.board.docx')));
});

test('--dry-run prints the plan and writes nothing', async () => {
  await writeDoc('kering.docx', cleanSpec());
  const res = run('board', 'kering.docx', '--out', 'kering.board.docx', '--dry-run');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /DRY-RUN: would review/);
  assert.ok(!fs.existsSync(path.join(tmp, 'kering.board.docx')));
  assert.ok(!fs.existsSync(path.join(tmp, 'kering.board.json')));
});

/* ------------------------------------------------------------------ */
/* module seam: local reviewers                                        */
/* ------------------------------------------------------------------ */

test('module: runBoard on the kitchen-sink doc returns all four roles in order', async () => {
  const file = path.join(tmp, 'kontrak.docx');
  const r = await BOARD.runBoard({ file, out: path.join(tmp, 'modul.board.docx'), onLog: () => {} });
  assert.equal(r.status, 'complete');
  assert.deepEqual(r.roles.map((x) => x.role), ['drafter', 'fact', 'legal', 'style']);
  assert.ok(r.roles.every((x) => x.mode === 'local'));
  assert.ok(r.findings.length >= 10);
  assert.equal(r.file, file);
  assert.ok(r.bytes > 1000);
  assert.ok(fs.existsSync(path.join(tmp, 'modul.board.json')));
});

test('module: ROLES and AUTHORS name the four reviewers and their tracked-change identity', () => {
  assert.deepEqual(BOARD.ROLES, ['drafter', 'fact', 'legal', 'style']);
  assert.equal(BOARD.AUTHORS.drafter, 'dock-board-drafter');
  assert.equal(BOARD.AUTHORS.fact, 'dock-board-fact');
  assert.equal(BOARD.AUTHORS.legal, 'dock-board-legal');
  assert.equal(BOARD.AUTHORS.style, 'dock-board-style');
});
