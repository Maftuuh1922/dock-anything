/*
 * Precedent test (Fase 5, ticket #12): precedent warnings + cross-document
 * audit — the index put to work.
 *
 * Seams under test (TDD): the `dock precedent` and `dock audit` CLI
 * commands, the precedent engine `lib/precedent.js` (`findWarnings`,
 * `auditIndex`), and the warning surface inside `dock goal` / `dock
 * template`. A warning must name the clause and the past case and suggest
 * a clause that previously passed verification; silence is required when
 * the index holds no matching precedent.
 * Hermetic: all files live under os.tmpdir(); no network, no provider key.
 * Run: node tests/precedent.test.mjs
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
const PRECEDENT = require(path.join(ROOT, 'lib', 'precedent.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-precedent-'));
// Clean env: no provider key, so `dock goal` runs the local brain.
const cleanEnv = { ...process.env };
delete cleanEnv.DOCK_AI_API_KEY;
delete cleanEnv.DOCK_AI_BASE_URL;
delete cleanEnv.DOCK_AI_MODEL;
const runIn = (cwd, ...args) => spawnSync(process.execPath, [DOCK, ...args],
  { cwd, encoding: 'utf8', env: cleanEnv });
const ok = (res, msg) => {
  assert.equal(res.status, 0, `${msg} — exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  return res.stdout;
};

const PAST = {
  title: 'Kontrak Kerja Sama 2025',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja dan PT Maju.' },
    { type: 'paragraph', text: 'Tanggal terbit: 1 Januari 2025' },
    { type: 'paragraph', text: 'Jatuh tempo: 15 November 2025' },
    { type: 'paragraph', text: 'Pasal 1 Ruang Lingkup: PT Senja menyediakan jasa.' },
    { type: 'paragraph', text: 'Pasal 7 Denda: keterlambatan dikenakan denda sebesar ___ per hari.' },
  ],
};
const PAST2 = {
  title: 'Kontrak Kerja Sama 2024',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja.' },
    { type: 'paragraph', text: 'Tanggal terbit: 1 Januari 2024' },
    { type: 'paragraph', text: 'Jatuh tempo: 1 Oktober 2025' },
    { type: 'paragraph', text: 'Pasal 1 Ruang Lingkup: PT Senja menyediakan jasa.' },
    { type: 'paragraph', text: 'Pasal 7 Denda: keterlambatan dikenakan denda sebesar ___ dari nilai kontrak.' },
  ],
};
const GOOD = {
  title: 'Kontrak Kerja Sama Baik',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja dan PT Maju.' },
    { type: 'paragraph', text: 'Pasal 1 Ruang Lingkup: PT Senja menyediakan jasa.' },
    { type: 'paragraph', text: 'Pasal 7 Denda: keterlambatan dikenakan denda sebesar 0,1% per hari dari nilai kontrak.' },
  ],
};
const NEW = {
  title: 'Kontrak Kerja Sama Baru',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja dan PT Maju.' },
    { type: 'paragraph', text: 'Pasal 1 Ruang Lingkup: PT Senja menyediakan jasa.' },
    { type: 'paragraph', text: 'Pasal 7 Denda: keterlambatan dikenakan denda sesuai kesepakatan para pihak.' },
  ],
};
const SENJA9 = {
  title: 'Kontrak Tambahan',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja.' },
    { type: 'paragraph', text: 'Pasal 9 Penutup: perjanjian ini berlaku sejak ditandatangani.' },
  ],
};
const OTHER = {
  title: 'Surat untuk PT Lain',
  blocks: [
    { type: 'paragraph', text: 'Surat ini ditujukan kepada PT Lain.' },
    { type: 'paragraph', text: 'Pasal 9 Penutup: surat ini berlaku sejak diterbitkan.' },
  ],
};
const LAMA = {
  title: 'Kontrak Kerja Sama 2023',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja dan PT Maju.' },
    { type: 'paragraph', text: 'Pasal 1 Ruang Lingkup: PT Senja menyediakan jasa.' },
    { type: 'paragraph', text: 'Pasal 2 Jangka waktu: pekerjaan berlangsung ___ hari sejak perjanjian ditandatangani.' },
  ],
};
const BAIK = {
  title: 'Kontrak Kerja Sama Lolos',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja dan PT Maju.' },
    { type: 'paragraph', text: 'Pasal 1 Ruang Lingkup: PT Senja menyediakan jasa.' },
    { type: 'paragraph', text: 'Pasal 2 Jangka waktu: pekerjaan berlangsung 60 hari sejak perjanjian ditandatangani.' },
  ],
};
const BERSIH1 = {
  title: 'Kontrak Bersih Satu',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Senja.' },
    { type: 'paragraph', text: 'Pasal 7 Denda: keterlambatan dikenakan denda sebesar 0,1% per hari.' },
  ],
};
const BERSIH2 = {
  title: 'Kontrak Bersih Dua',
  blocks: [
    { type: 'paragraph', text: 'Perjanjian ini dibuat oleh PT Maju.' },
    { type: 'paragraph', text: 'Pasal 7 Denda: keterlambatan dikenakan denda sebesar 0,1% per hari.' },
  ],
};

function generate(dir, spec, out) {
  const specFile = path.join(dir, out.replace(/\.docx$/i, '') + '.spec.json');
  fs.writeFileSync(specFile, JSON.stringify(spec, null, 2));
  const res = runIn(dir, 'generate', path.basename(specFile), out);
  assert.ok(fs.existsSync(path.join(dir, out)), `generate must write ${out}: ${res.stdout}${res.stderr}`);
  return res;
}

function buildWs() {
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  generate(ws, PAST, 'past.docx');
  generate(ws, PAST2, 'past2.docx');
  generate(ws, GOOD, 'good.docx');
  generate(ws, NEW, 'new.docx');
  generate(ws, SENJA9, 'senja9.docx');
  generate(ws, OTHER, 'other.docx');
  ok(runIn(ws, 'index', '.'), 'dock index ws');
  return ws;
}

function buildGoalWs() {
  const ws = path.join(tmp, 'ws-goal');
  fs.mkdirSync(ws, { recursive: true });
  generate(ws, LAMA, 'lama.docx');
  generate(ws, BAIK, 'baik.docx');
  ok(runIn(ws, 'index', '.'), 'dock index ws-goal');
  return ws;
}

function buildEmptyWs() {
  const ws = path.join(tmp, 'ws-empty');
  fs.mkdirSync(ws, { recursive: true });
  generate(ws, BERSIH1, 'bersih1.docx');
  generate(ws, BERSIH2, 'bersih2.docx');
  ok(runIn(ws, 'index', '.'), 'dock index ws-empty');
  return ws;
}

const ws = buildWs();
const goalWs = buildGoalWs();
const emptyWs = buildEmptyWs();
const store = loadIndex(path.join(ws, '.dock-index.json'));
const byPath = (p) => store.documents.find((d) => d.path === p);

/* ------------------------------------------------------------------ */
/* engine: matching rules                                              */
/* ------------------------------------------------------------------ */

test('findWarnings: a new contract like the bad ones warns at Pasal 7, naming the past case and the problem', () => {
  const warnings = PRECEDENT.findWarnings(store, byPath('new.docx'));
  assert.equal(warnings.length, 2, 'one warning per past problem document: ' + JSON.stringify(warnings));
  assert.deepEqual(warnings.map((w) => w.precedent.document), ['past.docx', 'past2.docx']);
  for (const w of warnings) {
    assert.equal(w.clause.number, '7');
    assert.equal(w.clause.kind, 'pasal');
    assert.equal(w.precedent.problem.check, 'no unresolved blanks');
    assert.match(w.precedent.problem.detail, /placeholder/);
    assert.equal(w.match.sharedKind, true);
    assert.match(w.message, /Pasal 7/);
    assert.match(w.message, new RegExp(w.precedent.document.replace('.', '\\.')));
  }
  assert.deepEqual(warnings[0].match.sharedParties, ['PT Senja', 'PT Maju']);
  assert.deepEqual(warnings[1].match.sharedParties, ['PT Senja']);
});

test('findWarnings: the warning suggests a clause that previously passed verification', () => {
  const warnings = PRECEDENT.findWarnings(store, byPath('new.docx'));
  for (const w of warnings) {
    assert.ok(w.suggestion, 'a warning must carry a suggestion');
    assert.equal(w.suggestion.document, 'good.docx');
    assert.equal(w.suggestion.clause.number, '7');
    assert.match(w.suggestion.clause.text, /0,1% per hari/);
    assert.match(w.message, /0,1% per hari/);
  }
});

test('findWarnings: no warning when the clause does not match, even with the same party', () => {
  assert.deepEqual(PRECEDENT.findWarnings(store, byPath('senja9.docx')), [],
    'PT Senja matches, but Pasal 9 never failed — party alone is not a precedent');
});

test('findWarnings: no warning for a different party, kind and clause', () => {
  assert.deepEqual(PRECEDENT.findWarnings(store, byPath('other.docx')), []);
});

test('findWarnings: a document never warns about itself', () => {
  const warnings = PRECEDENT.findWarnings(store, byPath('past.docx'));
  assert.ok(warnings.length >= 1, 'past2.docx is still a precedent for past.docx');
  assert.ok(warnings.every((w) => w.precedent.document !== 'past.docx'),
    'no warning may name the queried document as its own precedent');
  assert.ok(warnings.some((w) => w.precedent.document === 'past2.docx'));
});

test('findWarnings: an index with no problems warns about nothing', () => {
  const empty = loadIndex(path.join(emptyWs, '.dock-index.json'));
  const entry = empty.documents.find((d) => d.path === 'bersih1.docx');
  assert.deepEqual(PRECEDENT.findWarnings(empty, entry), []);
});

test('inferKind: title and clauses decide the kind; unknown stays null', () => {
  assert.equal(PRECEDENT.inferKind({ title: 'Faktur', content: '', clauses: [] }), 'invoice');
  assert.equal(PRECEDENT.inferKind({ title: 'Kontrak Kerja Sama', content: '', clauses: [] }), 'kontrak');
  assert.equal(PRECEDENT.inferKind({ title: 'Memo', content: '', clauses: [{ number: '1', kind: 'pasal' }] }), 'kontrak');
  assert.equal(PRECEDENT.inferKind({ title: 'Memo', content: '', clauses: [] }), null);
});

/* ------------------------------------------------------------------ */
/* CLI: dock precedent                                                 */
/* ------------------------------------------------------------------ */

test('dock precedent: warns for the new contract, naming clause, past case and suggestion', () => {
  const out = ok(runIn(ws, 'precedent', 'new.docx'), 'dock precedent new.docx');
  assert.match(out, /Peringatan preseden/);
  assert.match(out, /Pasal 7/);
  assert.match(out, /past\.docx/);
  assert.match(out, /past2\.docx/);
  assert.match(out, /no unresolved blanks/);
  assert.match(out, /good\.docx/);
  assert.match(out, /0,1% per hari/);
});

test('dock precedent --json: warnings carry clause, precedent, match and suggestion', () => {
  const res = runIn(ws, 'precedent', 'new.docx', '--json');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const j = JSON.parse(res.stdout);
  assert.equal(j.file, 'new.docx');
  assert.equal(j.warnings.length, 2);
  assert.equal(j.warnings[0].precedent.document, 'past.docx');
  assert.equal(j.warnings[0].suggestion.document, 'good.docx');
  assert.equal(j.warnings[0].suggestion.clause.text,
    'Pasal 7 Denda: keterlambatan dikenakan denda sebesar 0,1% per hari dari nilai kontrak.');
});

test('dock precedent: silence when nothing matches (same party, other clause)', () => {
  const out = ok(runIn(ws, 'precedent', 'senja9.docx'), 'dock precedent senja9.docx');
  assert.match(out, /tidak ada preseden/);
  assert.doesNotMatch(out, /Peringatan preseden/);
});

test('dock precedent --json: no warning about the queried document itself', () => {
  const j = JSON.parse(ok(runIn(ws, 'precedent', 'past.docx', '--json'), 'dock precedent past.docx --json'));
  assert.ok(j.warnings.length >= 1);
  assert.ok(j.warnings.every((w) => w.precedent.document !== 'past.docx'));
});

test('dock precedent without an index fails clearly instead of warning from nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-noindex-'));
  const res = runIn(dir, 'precedent', 'new.docx');
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /indeks tidak ditemukan/i);
  assert.match(res.stdout + res.stderr, /dock index/);
});

/* ------------------------------------------------------------------ */
/* CLI: dock goal + dock template surface the warning                  */
/* ------------------------------------------------------------------ */

test('dock goal: a kontrak goal warns from precedent at Pasal 2 and suggests the passing clause', () => {
  const res = runIn(goalWs, 'goal', 'buatkan kontrak kerja sama dengan PT Senja', 'kontrak.docx', '--max-iterations', '1');
  assert.equal(res.status, 1, 'goal kontrak still fails verify (address placeholder) — the warning rides along');
  assert.match(res.stdout, /Peringatan preseden/);
  assert.match(res.stdout, /Pasal 2/);
  assert.match(res.stdout, /lama\.docx/);
  assert.match(res.stdout, /no unresolved blanks/);
  assert.match(res.stdout, /baik\.docx/);
  assert.match(res.stdout, /60 hari/);
});

test('dock goal --json: precedentWarnings ride in the report', () => {
  const res = runIn(goalWs, 'goal', 'buatkan kontrak kerja sama dengan PT Senja', 'kontrak-json.docx', '--max-iterations', '1', '--json');
  assert.equal(res.status, 1);
  const j = JSON.parse(res.stdout);
  assert.equal(j.precedentWarnings.length, 1);
  assert.equal(j.precedentWarnings[0].clause.number, '2');
  assert.equal(j.precedentWarnings[0].precedent.document, 'lama.docx');
  assert.equal(j.precedentWarnings[0].suggestion.document, 'baik.docx');
  assert.match(j.precedentWarnings[0].suggestion.clause.text, /60 hari/);
});

test('dock template: rendering the kontrak template warns at Pasal 2 (kind + clause match)', () => {
  const out = ok(runIn(goalWs, 'template', 'kontrak', 'kontrak-template.docx'), 'dock template kontrak');
  assert.match(out, /Peringatan preseden/);
  assert.match(out, /Pasal 2/);
  assert.match(out, /lama\.docx/);
  assert.match(out, /baik\.docx/);
  assert.match(out, /60 hari/);
});

/* ------------------------------------------------------------------ */
/* CLI: dock audit — cross-document queries from the index             */
/* ------------------------------------------------------------------ */

test('dock audit: contracts with party X past due come from the index', () => {
  const res = runIn(ws, 'audit', '--party', 'PT Senja', '--past-due', '--before', '2026-12-02', '--json');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const j = JSON.parse(res.stdout);
  assert.deepEqual(j.documents.map((d) => d.path), ['past.docx', 'past2.docx']);
  assert.equal(j.documents[0].due, '2025-11-15');
  assert.equal(j.documents[1].due, '2025-10-01');
  assert.equal(j.documents[0].problems[0].check, 'no unresolved blanks');
  // Repeated-problem patterns: the same clause failed in both documents.
  const clause = j.patterns.find((p) => p.type === 'clause');
  assert.ok(clause, 'audit must report the repeated clause pattern');
  assert.equal(clause.clause, 'Pasal 7');
  assert.equal(clause.count, 2);
  assert.deepEqual(clause.documents, ['past.docx', 'past2.docx']);
  const problem = j.patterns.find((p) => p.type === 'problem');
  assert.ok(problem);
  assert.equal(problem.check, 'no unresolved blanks');
  assert.equal(problem.count, 2);
});

test('dock audit: text report lists the past-due contracts and the repeated pattern', () => {
  const out = ok(runIn(ws, 'audit', '--party', 'PT Senja', '--past-due', '--before', '2026-12-02'), 'dock audit text');
  assert.match(out, /past\.docx/);
  assert.match(out, /past2\.docx/);
  assert.match(out, /2025-11-15/);
  assert.match(out, /Pasal 7/);
  assert.doesNotMatch(out, /good\.docx/);
});

test('auditIndex: --before is the reference date, so an earlier cutoff finds nothing past due', () => {
  const j = JSON.parse(ok(runIn(ws, 'audit', '--party', 'PT Senja', '--past-due', '--before', '2025-09-01', '--json'), 'audit before cutoff'));
  assert.deepEqual(j.documents, []);
  assert.deepEqual(j.patterns, []);
});

test('dock audit: party and kind filters narrow the answer from the index', () => {
  const byParty = JSON.parse(ok(runIn(ws, 'audit', '--party', 'PT Maju', '--json'), 'audit PT Maju'));
  assert.deepEqual(byParty.documents.map((d) => d.path), ['good.docx', 'new.docx', 'past.docx']);
  const byKind = JSON.parse(ok(runIn(ws, 'audit', '--kind', 'surat', '--json'), 'audit kind surat'));
  assert.deepEqual(byKind.documents.map((d) => d.path), ['other.docx']);
  const byProblem = JSON.parse(ok(runIn(ws, 'audit', '--problem', 'no unresolved blanks', '--json'), 'audit by problem'));
  assert.deepEqual(byProblem.documents.map((d) => d.path), ['past.docx', 'past2.docx']);
});

test('dock audit: no match says so instead of inventing an answer', () => {
  const out = ok(runIn(ws, 'audit', '--party', 'PT Tidak Ada', '--json'), 'audit no match');
  const j = JSON.parse(out);
  assert.deepEqual(j.documents, []);
  const text = ok(runIn(ws, 'audit', '--party', 'PT Tidak Ada'), 'audit no match text');
  assert.match(text, /tidak ada dokumen/);
});

test('dock audit without an index fails clearly instead of scanning files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-noindex-'));
  const res = runIn(dir, 'audit', '--party', 'PT Senja');
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /indeks tidak ditemukan/i);
  assert.match(res.stdout + res.stderr, /dock index/);
});

test('auditIndex is pure: it reads the store, never the .docx files', () => {
  const docsBefore = fs.readdirSync(ws).filter((f) => f.endsWith('.docx')).sort();
  const r = PRECEDENT.auditIndex(store, { party: 'PT Senja', pastDue: true, before: '2026-12-02' });
  assert.deepEqual(r.documents.map((d) => d.path), ['past.docx', 'past2.docx']);
  assert.deepEqual(fs.readdirSync(ws).filter((f) => f.endsWith('.docx')).sort(), docsBefore);
});
