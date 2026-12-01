/*
 * DockAnything — editorial board (Fase 4, ticket #10): a drafter, a fact
 * checker, a legal checker, and a style checker review the same document.
 * Every finding is a block + reason + evidence (GLOSSARY.md "Finding" —
 * the same shape as the proof chain), and a human only approves the final
 * diff with `dock review`, like negotiation (lib/negotiate.js).
 *
 *   runBoard({ file, out, reviewers, fetchImpl, onLog })
 *     -> report { ok, status, file, out, reportFile, bytes, mode, roles,
 *          findings, fixes, blocks, verify: {input, output}, counts }
 *
 * The four roles (local rules — deterministic, explainable, no network,
 * no key; each rule is one sentence in the reviewer below):
 *   - drafter: missing Title, unresolved "___" placeholders, heading
 *     levels skipped, paragraphs over 250 words. Report-only: a drafter
 *     never rewrites the document.
 *   - fact: the verify cross-consistency checks that fail (wrong table
 *     total, impossible due date, inconsistent party name, duplicate
 *     reference), each re-expressed as a finding citing the check's own
 *     evidence — plus table numbers with no recorded source, when the
 *     document carries a proof store at all. One safe fix: a wrong total
 *     is corrected to the row sum (the value verify itself expects);
 *     the reason says to check which row is wrong before approving.
 *   - legal: clause numbers that skip, and — for a contract — a missing
 *     governing-law clause, dispute-resolution clause, or signature
 *     block. Report-only: changing legal text automatically would be the
 *     board deciding law.
 *   - style: double spaces, repeated words (tracked fixes), trailing
 *     whitespace, sentences without terminal punctuation, mixed date
 *     formats (report-only).
 *
 * Fixes are tracked changes with the role's author (dock-board-drafter,
 * dock-board-fact, dock-board-legal, dock-board-style), applied with the
 * engine's replaceInParagraph — the same tracked-change mechanism as
 * negotiation and chat. A fix whose span cannot be found (already changed
 * by another role) is recorded as not applied, never forced.
 *
 * Verify is the gate (ADR 0002), as a regression gate: after each role's
 * fixes, verify runs on the working document. A role whose fixes introduce
 * a NEW verify failure has all its fixes reverted — the findings stay
 * (the issues are real), the unsafe diff is never presented. Pre-existing
 * failures the board cannot fix (a placeholder, an inconsistent party
 * name) stay visible in verify.input/verify.output; the board reports
 * them, it does not hide them. The board's own exit status is about the
 * run completing, not about the document being clean — finding issues is
 * the board's job.
 *
 * Brains (the reviewers' reasoning):
 *   - local (deterministic): the rules above. Used when no provider is
 *     configured, and as the baseline under a provider.
 *   - provider (server/chat.js handleChat, mode 'provider'): each role
 *     asks the configured provider for additional findings as JSON
 *     (quote + reason + suggestion). A quote must match exactly one block
 *     of the document or it is discarded; a suggestion is applied only as
 *     a tracked replace of that exact span, through the same validator
 *     and the same verify gate as every local fix. A provider that
 *     errors, returns nothing usable, or returns no usable findings
 *     falls back to the local rules for that role — recorded in the
 *     report as fallback, never silently.
 *   - custom (reviewers: {role} functions, for tests): a function
 *     returning { findings: [...] } (or an array). Its findings go through
 *     the same validation and the same verify gate; a rogue reviewer is
 *     how the gate's negative test works.
 *
 * Block ids are per-parse handles (the engine assigns fresh ids on every
 * parse), so the report carries a `blocks` index — the document's blocks
 * as the board saw them — and every finding also carries the block's
 * text, so a finding stays locatable after a re-parse changes the ids.
 *
 * Zero runtime dependencies; core engine untouched.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VERIFY = require('./verify.js');
const REPORT = require('./verify-report.js');
const PROOF = require('./proof.js');
const CHAT = require(path.join(__dirname, '..', 'server', 'chat.js'));

// Load the browser-style engine into this process (same pattern as lib/verify.js).
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const ROLES = ['drafter', 'fact', 'legal', 'style'];
const AUTHORS = {
  drafter: 'dock-board-drafter',
  fact: 'dock-board-fact',
  legal: 'dock-board-legal',
  style: 'dock-board-style',
};
const SEVERITIES = new Set(['error', 'warning', 'info']);
const LONG_PARAGRAPH_WORDS = 250;
const FACT_CHECKS = [
  'table totals match row sums',
  'due date after issue date',
  'party names consistent',
  'reference numbers not duplicated',
];

/* ------------------------------------------------------------------ */
/* text helpers                                                        */
/* ------------------------------------------------------------------ */

/** Text of a paragraph as it will read once tracked changes are accepted. */
function effParaText(p) {
  return (p.runs || []).filter((r) => !r.delAuthor).map((r) => r.text || '').join('');
}

function truncate(s, n) {
  const t = String(s == null ? '' : s);
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function snippet(text, index, radius) {
  const r = radius || 24;
  const start = Math.max(0, index - r);
  const end = Math.min(text.length, index + r);
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

const fmtRp = (n) => 'Rp ' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** An amount in the Indonesian format verify uses (dots for thousands). */
function formatAmount(v) {
  const neg = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (Number.isInteger(abs)) return neg + String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const [ip, dp] = abs.toFixed(2).split('.');
  return neg + ip.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + dp;
}

/**
 * Replace the longest number run in `text` with the expected amount.
 * The amount is the longest numeric token in a total cell / subtotal
 * line; a label number ("Pasal 2", "2 item") is shorter and survives.
 * Returns null when the text holds no number at all.
 */
function replaceNumberInText(text, expected) {
  const runs = [...String(text).matchAll(/[\d][\d.,]*/g)];
  if (!runs.length) return null;
  let best = runs[0];
  for (const run of runs) {
    if (run[0].length > best[0].length) best = run;
  }
  return text.slice(0, best.index) + formatAmount(expected)
    + text.slice(best.index + best[0].length);
}

/** Source refs the proof store records for one block (ADR 0003). */
function proofRefs(doc, blockId) {
  if (!doc || !doc.proof) return [];
  return PROOF.refsForBlock(doc.proof, blockId)
    .map((r) => r.source && r.source.ref)
    .filter(Boolean);
}

/**
 * The source of one table cell, resolved by table POSITION, not by block
 * id: proof keys hold the ids from when the document was built, while a
 * parse assigns fresh ids — so a cell ref `<oldTableId>/r<row>c<col>`
 * never matches the parsed table's id. Tables keep their document order
 * through a round-trip, and BLOCKS.build records cell refs in that same
 * order, so the k-th table in the document is the k-th table-id prefix
 * in the proof store. That is the assumption; a proof store hand-edited
 * out of order would misattribute a source, and the finding's reason
 * says which cell it is about so a human can see that.
 */
function tableProofPrefixes(doc) {
  const prefixes = [];
  const refs = (doc && doc.proof && doc.proof.refs) || {};
  for (const key of Object.keys(refs)) {
    const m = /^(.+)\/r\d+c\d+$/.exec(key);
    if (m && !prefixes.includes(m[1])) prefixes.push(m[1]);
  }
  return prefixes;
}

function cellSourceByPosition(doc, tableIndex, row, col) {
  if (!doc || !doc.proof) return null;
  const prefixes = tableProofPrefixes(doc);
  const prefix = prefixes[tableIndex];
  if (!prefix) return null;
  const direct = PROOF.cellSource(doc.proof, prefix, row, col);
  return direct || null;
}

/** All block ids the current doc knows: paragraphs (incl. table cells) + tables. */
function collectBlockIds(doc) {
  const ids = new Set(DK.ops.allParagraphs(doc).map((e) => e.block.id));
  for (const b of doc.blocks || []) ids.add(b.id);
  return ids;
}

/** The document's blocks as the board saw them (the report's index). */
function blockIndex(doc) {
  const out = [];
  const pushPara = (b) => out.push({
    id: b.id, type: 'paragraph', style: b.style || null, text: effParaText(b),
  });
  for (const b of doc.blocks || []) {
    if (b.type === 'table') {
      const grid = VERIFY.tableGrid(b);
      out.push({ id: b.id, type: 'table', style: null, text: `Tabel: ${(grid[0] || []).join(' | ')}` });
      for (const row of b.rows || []) {
        for (const cell of row || []) {
          for (const pb of cell.blocks || []) pushPara(pb);
        }
      }
    } else if (b.type === 'paragraph') {
      pushPara(b);
    } else {
      out.push({ id: b.id, type: b.type || 'block', style: null, text: '' });
    }
  }
  return out;
}

function blockTextOf(doc, blockId) {
  const hit = DK.ops.allParagraphs(doc).find((e) => e.block.id === blockId);
  if (hit) return truncate(effParaText(hit.block), 120);
  const table = (doc.blocks || []).find((b) => b.id === blockId && b.type === 'table');
  if (table) return truncate(`Tabel: ${(VERIFY.tableGrid(table)[0] || []).join(' | ')}`, 120);
  return '';
}

/* ------------------------------------------------------------------ */
/* reviewer context + finding validation                               */
/* ------------------------------------------------------------------ */

/** What a reviewer sees: the working doc, its paragraphs, and verify. */
function buildCtx(doc, role) {
  return {
    role,
    doc,
    paragraphs: DK.ops.allParagraphs(doc).map((e) => ({
      block: e.block,
      text: effParaText(e.block),
      style: e.block.style || null,
      numId: e.block.numId,
    })),
    tables: (doc.blocks || []).filter((b) => b.type === 'table'),
    text: DK.ops.docText(doc),
    verify: VERIFY.verifyDoc(doc),
  };
}

/**
 * A raw finding is valid only when it is a finding by the glossary's
 * definition: a block that exists, a reason, and evidence citing blocks
 * that exist. Anything else is rejected and recorded, never presented
 * as a finding.
 */
function validateRawFinding(raw, role, knownIds) {
  const bad = (why) => ({ ok: false, reason: why });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('temuan bukan objek');
  if (typeof raw.check !== 'string' || !raw.check.trim()) return bad('temuan tanpa nama aturan (check)');
  if (typeof raw.block !== 'string' || !raw.block) return bad(`temuan "${raw.check}" tanpa blok`);
  if (!knownIds.has(raw.block)) return bad(`temuan "${raw.check}" menunjuk blok yang tidak ada: ${raw.block}`);
  if (typeof raw.reason !== 'string' || !raw.reason.trim()) return bad(`temuan "${raw.check}" tanpa alasan (reason)`);
  const ev = raw.evidence;
  if (!ev || typeof ev !== 'object' || !Array.isArray(ev.blocks) || !ev.blocks.length) {
    return bad(`temuan "${raw.check}" tanpa bukti (evidence.blocks kosong) — temuan tanpa blok dan bukti bukan temuan`);
  }
  for (const b of ev.blocks) {
    if (!knownIds.has(b)) return bad(`temuan "${raw.check}" menunjuk blok bukti yang tidak ada: ${b}`);
  }
  if (ev.sources !== undefined && !Array.isArray(ev.sources)) return bad(`temuan "${raw.check}": evidence.sources harus berupa daftar`);
  if (raw.severity !== undefined && !SEVERITIES.has(raw.severity)) {
    return bad(`temuan "${raw.check}": severity tidak dikenal: ${raw.severity}`);
  }
  if (raw.fix !== undefined && raw.fix !== null) {
    const fd = raw.fix;
    if (typeof fd !== 'object' || typeof fd.find !== 'string' || !fd.find
      || typeof fd.replace !== 'string') {
      return bad(`temuan "${raw.check}": perbaikan (fix) harus berupa {find, replace}`);
    }
  }
  return { ok: true };
}

/** A reviewer's return value is { findings: [...] } or a bare array. */
function normalizeReviewerResult(res, role) {
  if (Array.isArray(res)) return res;
  if (res && Array.isArray(res.findings)) return res.findings;
  throw new Error(`reviewer ${role} mengembalikan bentuk yang tidak dikenal — harus {findings: [...]}`);
}

/* ------------------------------------------------------------------ */
/* applying fixes (tracked changes, one role at a time)                */
/* ------------------------------------------------------------------ */

/**
 * Validate a role's raw findings and apply the ones with a fix as
 * tracked changes on the working doc. A raw finding's `fix` is the
 * descriptor {find, replace, all?}; the finalized finding's `fix` is the
 * outcome {applied, ...}. Returns the finalized findings, the applied
 * fixes, and the rejections.
 */
function applyFixes(working, role, rawFindings) {
  const known = collectBlockIds(working);
  const findings = [];
  const fixes = [];
  const rejected = [];
  for (const raw of rawFindings) {
    const v = validateRawFinding(raw, role, known);
    if (!v.ok) {
      rejected.push({ check: (raw && raw.check) || null, block: (raw && raw.block) || null, reason: v.reason });
      continue;
    }
    let fix = null;
    if (raw.fix) {
      const hit = DK.ops.allParagraphs(working).find((e) => e.block.id === raw.block);
      if (!hit) {
        fix = { applied: false, reason: `blok ${raw.block} tidak ditemukan saat menerapkan perbaikan` };
      } else {
        const n = DK.ops.replaceInParagraph(hit.block, raw.fix.find, raw.fix.replace, {
          all: !!raw.fix.all,
          trackInsert: true,
          trackDelete: true,
          author: AUTHORS[role],
        });
        if (n > 0) {
          fix = {
            applied: true,
            from: raw.fix.find,
            to: raw.fix.replace,
            replacements: n,
            author: AUTHORS[role],
          };
          fixes.push({
            role, check: raw.check, block: raw.block,
            from: raw.fix.find, to: raw.fix.replace,
            replacements: n, author: AUTHORS[role],
          });
        } else {
          // The engine searches untracked runs only: a span that overlaps
          // a tracked change another role already wrote cannot be found.
          fix = {
            applied: false,
            reason: `teks "${truncate(raw.fix.find, 60)}" tidak ditemukan di blok ${raw.block} — ` +
              'mungkin sudah diubah peran lain; setujui dulu diff ini, lalu jalankan ulang dewan',
          };
        }
      }
    }
    findings.push({
      role,
      check: raw.check,
      block: raw.block,
      blockText: raw.blockText || blockTextOf(working, raw.block),
      reason: raw.reason,
      evidence: {
        blocks: [...raw.evidence.blocks],
        sources: [...(raw.evidence.sources || [])],
      },
      severity: raw.severity || 'warning',
      source: raw.source || 'local',
      suggestion: raw.suggestion !== undefined
        ? raw.suggestion
        : (raw.fix ? raw.fix.replace : null),
      fix,
    });
  }
  return { findings, fixes, rejected };
}

/* ------------------------------------------------------------------ */
/* local reviewers                                                     */
/* ------------------------------------------------------------------ */

const MONTHS_ID = 'januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember';
const WRITTEN_DATE_RE = new RegExp(`\\d{1,2}\\s+(?:${MONTHS_ID})\\s+\\d{4}`, 'i');
const SLASH_DATE_RE = /\d{1,2}\/\d{1,2}\/\d{4}/;
const LABEL_START_RE = /^(nomor|harga|jatuh tempo|jangka waktu|denda|tanggal|pihak|total|subtotal|catatan|dibuat)\b/i;

function reviewDrafter(ctx) {
  const findings = [];
  const paras = ctx.paragraphs;
  const ev = (blockId) => ({ blocks: [blockId], sources: proofRefs(ctx.doc, blockId) });
  if (paras.length && !paras.some((p) => p.style === 'Title')) {
    findings.push({
      check: 'missing title',
      block: paras[0].block.id,
      reason: 'dokumen tidak punya blok Title — pembaca tidak langsung tahu ini dokumen apa',
      evidence: ev(paras[0].block.id),
      severity: 'warning',
    });
  }
  for (const p of paras) {
    if (/_{3,}/.test(p.text)) {
      findings.push({
        check: 'unresolved placeholder',
        block: p.block.id,
        reason: 'blok ini masih berisi placeholder "___" — isi sebelum dokumen dikirim',
        evidence: ev(p.block.id),
        severity: 'error',
      });
    }
  }
  const headings = paras
    .filter((p) => p.style === 'Title' || /^Heading[1-3]$/.test(p.style || ''))
    .map((p) => ({ level: p.style === 'Title' ? 0 : Number(p.style.slice(-1)), block: p.block, text: p.text }));
  for (let i = 1; i < headings.length; i++) {
    if (headings[i].level - headings[i - 1].level > 1) {
      findings.push({
        check: 'heading level skipped',
        block: headings[i].block.id,
        reason: `heading "${truncate(headings[i].text, 60)}" (H${headings[i].level}) loncat dari ` +
          `H${headings[i - 1].level} — tingkat heading yang dilewati membingungkan daftar isi`,
        evidence: ev(headings[i].block.id),
        severity: 'warning',
      });
    }
  }
  for (const p of paras) {
    if (p.style && p.style !== 'Normal') continue;
    if (p.numId != null) continue;
    const words = p.text.trim() ? p.text.trim().split(/\s+/).length : 0;
    if (words > LONG_PARAGRAPH_WORDS) {
      findings.push({
        check: 'long paragraph',
        block: p.block.id,
        reason: `paragraf ini ${words} kata (batas ${LONG_PARAGRAPH_WORDS}) — pertimbangkan memecahnya agar mudah dibaca`,
        evidence: ev(p.block.id),
        severity: 'info',
      });
    }
  }
  return { findings };
}

function reviewFact(ctx) {
  const findings = [];
  const doc = ctx.doc;
  const mismatches = VERIFY.tableTotalMismatches(doc).mismatches;
  for (const c of ctx.verify.checks) {
    if (!FACT_CHECKS.includes(c.name) || c.ok) continue;
    if (c.name === 'table totals match row sums') {
      // One finding per wrong total, citing the exact total cell — the
      // check's own evidence covers the table; the finding names the cell.
      for (const m of mismatches) {
        const corrected = replaceNumberInText(m.totalCellText, m.expected);
        const fixable = corrected && corrected !== m.totalCellText && m.cellBlockIds.length === 1;
        findings.push({
          check: c.name,
          block: m.totalBlockId,
          reason: `${m.detail} — diusulkan: ubah total menjadi ${fmtRp(m.expected)} ` +
            '(periksa dulu baris mana yang salah sebelum menyetujui)',
          evidence: { blocks: [...c.evidence.blocks], sources: [...c.evidence.sources] },
          severity: 'error',
          suggestion: fixable ? corrected : null,
          fix: fixable ? { find: m.totalCellText, replace: corrected, all: false } : null,
        });
      }
      continue;
    }
    const block = c.name === 'due date after issue date'
      ? (c.evidence.blocks[1] || c.evidence.blocks[0])
      : c.evidence.blocks[0];
    if (!block) continue; // a finding without its block is not a finding
    findings.push({
      check: c.name,
      block,
      reason: c.detail,
      evidence: { blocks: [...c.evidence.blocks], sources: [...c.evidence.sources] },
      severity: 'error',
    });
  }
  // Numbers without a source — only when the document carries a proof
  // store at all (partial provenance is the meaningful gap; a document
  // with no proof store yet is not flagged cell by cell).
  const proof = doc.proof;
  if (proof && Object.keys(proof.refs || {}).length > 0) {
    for (let ti = 0; ti < ctx.tables.length; ti++) {
      const t = ctx.tables[ti];
      const grid = VERIFY.tableGrid(t);
      if (grid.length < 2) continue;
      const col = VERIFY.amountColumn(grid);
      if (col === -1) continue;
      for (let i = 1; i < grid.length; i++) {
        if (VERIFY.isTotalRow(grid, i)) continue; // a total is derived, not sourced
        const text = grid[i][col];
        if (VERIFY.parseNumber(text) == null) continue;
        if (cellSourceByPosition(doc, ti, i, col)) continue;
        const cell = (t.rows[i] || [])[col];
        const cellBlockId = cell && cell.blocks && cell.blocks[0] ? cell.blocks[0].id : null;
        if (!cellBlockId) continue;
        findings.push({
          check: 'number without source',
          block: cellBlockId,
          reason: `angka ${text.trim()} di tabel ini tidak menunjuk sumber — tambahkan sumber ` +
            '(baris data / file / input) agar bisa dilacak',
          evidence: { blocks: [cellBlockId, t.id], sources: [] },
          severity: 'info',
        });
      }
    }
  }
  return { findings };
}

function reviewLegal(ctx) {
  const findings = [];
  const paras = ctx.paragraphs;
  const ev = (blockId) => ({ blocks: [blockId], sources: proofRefs(ctx.doc, blockId) });
  // Clause numbering gaps ("Pasal 1" then "Pasal 3").
  const clauses = [];
  for (const p of paras) {
    const m = /^\s*(pasal|clause)\s+(\d+)\b/i.exec(p.text);
    if (m) clauses.push({ n: Number(m[2]), blockId: p.block.id, label: m[0].trim() });
  }
  for (let i = 1; i < clauses.length; i++) {
    if (clauses[i].n > clauses[i - 1].n + 1) {
      findings.push({
        check: 'clause number gap',
        block: clauses[i].blockId,
        reason: `penomoran pasal loncat: setelah Pasal ${clauses[i - 1].n} langsung ${clauses[i].label} — ` +
          `Pasal ${clauses[i - 1].n + 1} hilang`,
        evidence: ev(clauses[i].blockId),
        severity: 'warning',
      });
    }
  }
  // Document-level clauses of a contract: the finding cites the first
  // (or last) block as the document's anchor and says so in its reason.
  const isContract = /pasal/i.test(ctx.text) || /\bkontrak\b/i.test(ctx.text)
    || /\bperjanjian\b/i.test(ctx.text);
  if (isContract && paras.length) {
    const first = paras[0].block.id;
    const last = paras[paras.length - 1].block.id;
    if (!/hukum yang berlaku|hukum yang mengatur|governing law/i.test(ctx.text)) {
      findings.push({
        check: 'missing governing law',
        block: first,
        reason: 'kontrak ini tidak menyebut hukum yang berlaku — tambahkan klausul hukum yang berlaku ' +
          '(dicari di seluruh dokumen)',
        evidence: ev(first),
        severity: 'warning',
      });
    }
    if (!/penyelesaian sengketa|sengketa diselesaikan|arbitrase|arbitration|pengadilan/i.test(ctx.text)) {
      findings.push({
        check: 'missing dispute resolution',
        block: first,
        reason: 'kontrak ini tidak menyebut cara penyelesaian sengketa — tambahkan klausul sengketa ' +
          '(dicari di seluruh dokumen)',
        evidence: ev(first),
        severity: 'warning',
      });
    }
    if (!/ditandatangani|tanda tangan|tandatangan|materai|dibuat dalam rangkap/i.test(ctx.text)) {
      findings.push({
        check: 'missing signature block',
        block: last,
        reason: 'kontrak ini tidak punya blok tanda tangan — tambahkan bagian penandatanganan para pihak ' +
          '(dicari di seluruh dokumen)',
        evidence: ev(last),
        severity: 'warning',
      });
    }
  }
  return { findings };
}

function reviewStyle(ctx) {
  const findings = [];
  const ev = (blockId) => ({ blocks: [blockId], sources: proofRefs(ctx.doc, blockId) });
  for (const p of ctx.paragraphs) {
    const text = p.text;
    if (!text.trim()) continue;
    const dm = / {2,}/.exec(text);
    if (dm) {
      const collapsed = text.replace(/ {2,}/g, ' ');
      findings.push({
        check: 'double space',
        block: p.block.id,
        reason: `spasi ganda di "${snippet(text, dm.index)}" — satu spasi cukup`,
        evidence: ev(p.block.id),
        severity: 'info',
        suggestion: collapsed,
        fix: { find: '  ', replace: ' ', all: true },
      });
    }
    const wm = /\b([A-Za-zÀ-ÿ]{2,})[ \t]+\1\b/i.exec(text);
    if (wm) {
      const collapsed = text.replace(new RegExp(`\\b${wm[1]}[ \\t]+${wm[1]}\\b`, 'gi'), wm[1]);
      findings.push({
        check: 'repeated word',
        block: p.block.id,
        reason: `kata "${wm[1]}" tertulis dua kali berturut-turut ("${wm[0]}")`,
        evidence: ev(p.block.id),
        severity: 'info',
        suggestion: collapsed,
        fix: { find: wm[0], replace: wm[1], all: true },
      });
    }
    if (/[ \t]+$/.test(text)) {
      findings.push({
        check: 'trailing whitespace',
        block: p.block.id,
        reason: 'paragraf diakhiri spasi — hapus spasi di ujung paragraf',
        evidence: ev(p.block.id),
        severity: 'info',
      });
    }
    const trimmed = text.trim();
    const words = trimmed.split(/\s+/).length;
    if ((p.style === null || p.style === 'Normal') && p.numId == null
      && words >= 10 && !LABEL_START_RE.test(trimmed)
      && !/[.!?:;,…"”'")\]$]/.test(trimmed.slice(-1))) {
      findings.push({
        check: 'missing terminal punctuation',
        block: p.block.id,
        reason: 'kalimat ini tidak diakhiri tanda baca — tambahkan titik atau tanda baca penutup',
        evidence: ev(p.block.id),
        severity: 'info',
      });
    }
  }
  // Mixed date formats across the document.
  const written = ctx.paragraphs.filter((p) => WRITTEN_DATE_RE.test(p.text));
  const slashed = ctx.paragraphs.filter((p) => SLASH_DATE_RE.test(p.text));
  if (written.length && slashed.length) {
    findings.push({
      check: 'mixed date format',
      block: slashed[0].block.id,
      reason: 'dokumen memakai dua format tanggal: tertulis ("1 Desember 2026") dan garis miring ' +
        '("01/12/2026") — pilih satu format agar konsisten',
      evidence: { blocks: [written[0].block.id, slashed[0].block.id], sources: [] },
      severity: 'info',
    });
  }
  return { findings };
}

const localReviewers = {
  drafter: reviewDrafter,
  fact: reviewFact,
  legal: reviewLegal,
  style: reviewStyle,
};

/* ------------------------------------------------------------------ */
/* provider brain                                                      */
/* ------------------------------------------------------------------ */

const PROVIDER_ROLE_BRIEFS = {
  drafter: 'Drafter (penyusun): kelengkapan dan struktur dokumen — judul yang hilang, placeholder "___" yang belum diisi, tingkat heading yang loncat, paragraf yang terlalu panjang.',
  fact: 'Fact checker (pemeriksa fakta): angka, tanggal, nama, dan referensi — total tabel yang tidak cocok dengan jumlah baris, tanggal jatuh tempo yang mustahil, nama pihak yang tidak konsisten, nomor referensi yang duplikat. Periksa angka terhadap data dokumen itu sendiri; jangan menebak fakta dari luar.',
  legal: 'Legal checker: kontrak — penomoran pasal yang loncat, hukum yang berlaku yang tidak disebut, penyelesaian sengketa yang tidak disebut, blok tanda tangan yang tidak ada.',
  style: 'Style checker (gaya bahasa): spasi ganda, kata yang terulang, tanda baca akhir kalimat yang hilang, format tanggal/angka yang tidak konsisten.',
};

function providerPrompt(role) {
  return [
    `You are the ${role} reviewer of an editorial board reviewing a DOCX document.`,
    PROVIDER_ROLE_BRIEFS[role],
    '',
    'Reply with STRICT JSON only, no markdown fences, no extra text:',
    '{"reply": "<findings as a JSON string>", "actions": []}',
    'Put your findings INSIDE the reply string as JSON:',
    '{"findings": [{"quote": "<exact text span copied from the document>", "reason": "<why this is an issue, in Indonesian>", "severity": "error|warning|info", "suggestion": "<replacement text for the quoted span, or null when a human must decide>"}]}',
    'Rules:',
    '- Quote EXACT text from the document, character for character. A quote that does not match the document exactly is discarded.',
    '- Only quote spans from the document structure below. Never invent text or block ids.',
    '- suggestion is the replacement text for the quoted span, or null when the fix needs a human decision.',
    '- At most 8 findings, the most important first. No findings means {"findings": []}.',
    '- Do NOT return any actions: the board applies suggestions itself as tracked changes.',
  ].join('\n');
}

function stripFences(s) {
  const t = String(s || '').trim();
  const m = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(t);
  return m ? m[1].trim() : t;
}

/**
 * Parse the provider's reply into findings. A malformed envelope throws
 * (the caller falls back to the local rules); a well-formed finding that
 * fails its own validation is rejected, not fatal.
 */
function parseProviderFindings(reply, role) {
  let data;
  try {
    data = JSON.parse(stripFences(reply));
  } catch (e) {
    throw new Error(`provider ${role}: balasan bukan JSON temuan yang bisa dipakai (${e.message})`);
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.findings)) {
    throw new Error(`provider ${role}: balasan harus berupa {"findings": [...]}`);
  }
  const findings = [];
  const rejected = [];
  for (const f of data.findings) {
    if (!f || typeof f.quote !== 'string' || !f.quote.trim()
      || typeof f.reason !== 'string' || !f.reason.trim()) {
      rejected.push({ check: 'provider', block: null, reason: 'temuan provider tanpa kutipan atau alasan' });
      continue;
    }
    findings.push({
      quote: f.quote,
      reason: f.reason,
      severity: SEVERITIES.has(f.severity) ? f.severity : 'warning',
      suggestion: typeof f.suggestion === 'string' ? f.suggestion : null,
    });
  }
  return { findings, rejected };
}

/**
 * Provider brain for one role: the local rules run first (the
 * deterministic baseline), then the provider's findings are added on
 * top. A provider finding is kept only when its quote matches exactly
 * one block; its suggestion becomes a tracked fix through the same
 * validator and verify gate as every local fix.
 */
async function providerReviewer(role, ctx, env) {
  const local = localReviewers[role](ctx);
  const spec = CHAT.docToSpec(env.working);
  const r = await CHAT.handleChat({
    spec, message: providerPrompt(role), mode: 'provider', fetchImpl: env.fetchImpl,
  });
  const parsed = parseProviderFindings(r.reply, role);
  const providerFindings = [];
  const rejected = [...parsed.rejected];
  for (const pf of parsed.findings) {
    const hits = ctx.paragraphs.filter((p) => p.text.includes(pf.quote));
    const distinct = [...new Set(hits.map((p) => p.block.id))];
    if (distinct.length === 0) {
      rejected.push({ check: 'provider', block: null, reason: `kutipan provider tidak ditemukan di dokumen: "${truncate(pf.quote, 60)}"` });
      continue;
    }
    if (distinct.length > 1) {
      rejected.push({ check: 'provider', block: null, reason: `kutipan provider cocok di ${distinct.length} blok — ambigu: "${truncate(pf.quote, 60)}"` });
      continue;
    }
    const block = hits[0];
    if (local.findings.some((f) => f.block === block.block.id && f.reason === pf.reason)) continue;
    providerFindings.push({
      check: 'provider',
      block: block.block.id,
      blockText: truncate(block.text, 120),
      reason: pf.reason,
      evidence: { blocks: [block.block.id], sources: proofRefs(ctx.doc, block.block.id) },
      severity: pf.severity,
      source: 'provider',
      suggestion: pf.suggestion,
      fix: (typeof pf.suggestion === 'string' && pf.suggestion && pf.suggestion !== pf.quote)
        ? { find: pf.quote, replace: pf.suggestion, all: false }
        : null,
    });
  }
  return { findings: [...local.findings, ...providerFindings], providerFindings: providerFindings.length, rejected };
}

/* ------------------------------------------------------------------ */
/* the run                                                             */
/* ------------------------------------------------------------------ */

function withParseCheck(v) {
  return {
    ok: v.ok,
    checks: [{ name: 'zip + document.xml parse', ok: true, evidence: { blocks: [], sources: [] } }, ...v.checks],
  };
}

/**
 * Run the editorial board over one document. Returns the report:
 *   { ok, status, file, out, reportFile, bytes, mode, roles, findings,
 *     fixes, blocks, verify: {input, output}, counts }
 * status is always 'complete' when the run finishes: all four roles ran.
 * `ok` is about the run completing, not about the document being clean —
 * finding issues is the board's job. Throws when the file cannot be read.
 */
async function runBoard(opts) {
  const o = opts || {};
  if (!o.file) throw new Error('board butuh file — dock board <file.docx>');
  const inputFile = path.resolve(o.file);
  const bytes = fs.readFileSync(inputFile); // throws ENOENT when missing
  // One parse for the whole run: analysis, fixes, and the input verify
  // all cite this parse's block ids (ids are per-parse handles).
  let working = await DK.docx.parseDocx(new Uint8Array(bytes));
  const out = path.resolve(o.out
    || inputFile.replace(/\.docx$/i, '') + '.board.docx');
  // The report sidecar sits next to the reviewed docx and shares its
  // stem: <stem>.board.docx -> <stem>.board.json (negotiation's
  // <stem>.negotiated.docx -> <stem>.negotiation.json pattern).
  const reportFile = /\.board\.docx$/i.test(out)
    ? out.replace(/\.board\.docx$/i, '.board.json')
    : out.replace(/\.docx$/i, '.board.json');
  const onLog = typeof o.onLog === 'function' ? o.onLog : () => {};

  const verifyInput = withParseCheck(VERIFY.verifyDoc(working));
  const blocksSnapshot = blockIndex(working);

  const providerMode = CHAT.getCapabilities().mode === 'provider';
  const customReviewers = o.reviewers || {};
  const roles = [];
  const allFindings = [];
  const allFixes = [];

  onLog(`dewan redaksi: ${path.basename(inputFile)} (mode ${providerMode ? 'provider' : 'local'})`);

  for (const role of ROLES) {
    const snapshot = structuredClone(working);
    const beforeFailed = new Set(
      VERIFY.verifyDoc(working).checks.filter((c) => !c.ok).map((c) => c.name));
    const ctx = buildCtx(working, role);
    let mode = 'local';
    let fallbackFrom = null;
    let fallbackReason = '';
    let providerCount = 0;
    let rejected = [];
    let raw;
    if (typeof customReviewers[role] === 'function') {
      raw = normalizeReviewerResult(await customReviewers[role](ctx, { working, fetchImpl: o.fetchImpl }), role);
    } else if (providerMode) {
      mode = 'provider';
      try {
        const res = await providerReviewer(role, ctx, { working, fetchImpl: o.fetchImpl });
        raw = res.findings;
        providerCount = res.providerFindings;
        rejected = res.rejected;
      } catch (e) {
        // The provider is unusable for this role: fall back to the local
        // rules, recorded — never silent, never faked.
        mode = 'local';
        fallbackFrom = 'provider';
        fallbackReason = e.message;
        raw = localReviewers[role](ctx).findings;
      }
    } else {
      raw = localReviewers[role](ctx).findings;
    }

    const applied = applyFixes(working, role, raw);
    rejected = rejected.concat(applied.rejected);

    // Verify gate (ADR 0002) as a regression gate: a role whose fixes
    // introduce a NEW verify failure has all its fixes reverted.
    let reverted = null;
    if (applied.fixes.length) {
      const after = VERIFY.verifyDoc(working);
      const newFailures = after.checks.filter((c) => !c.ok && !beforeFailed.has(c.name));
      if (newFailures.length) {
        working = snapshot;
        for (const f of applied.findings) {
          if (f.fix && f.fix.applied) {
            f.fix = {
              applied: false,
              reason: `dibatalkan: perbaikan ini membuat verify gagal (${newFailures.map((c) => c.name).join(', ')})`,
            };
          }
        }
        reverted = {
          fixes: applied.fixes.length,
          reason: `verify gagal setelah perbaikan peran ${role}: ` +
            newFailures.map((c) => `${c.name}${c.detail ? ` (${c.detail})` : ''}`).join('; '),
          newFailures: newFailures.map((c) => c.name),
        };
      }
    }

    if (!reverted) allFixes.push(...applied.fixes);
    allFindings.push(...applied.findings);
    const roleRecord = {
      role,
      mode,
      findings: applied.findings.length,
      fixes: reverted ? 0 : applied.fixes.length,
    };
    if (providerCount) roleRecord.providerFindings = providerCount;
    if (fallbackFrom) {
      roleRecord.fallbackFrom = fallbackFrom;
      roleRecord.fallbackReason = fallbackReason;
    }
    if (reverted) roleRecord.reverted = reverted;
    if (rejected.length) roleRecord.rejected = rejected;
    roles.push(roleRecord);
    onLog(`  ${role}: ${applied.findings.length} temuan` +
      (reverted ? ` (perbaikan dibatalkan: ${reverted.newFailures.join(', ')})` : ''));
  }

  const verifyOutput = withParseCheck(VERIFY.verifyDoc(working));
  const finalBytes = await DK.docx.serializeDocx(working);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(finalBytes));

  const counts = { findings: allFindings.length, fixes: allFixes.length, byRole: {}, bySeverity: {} };
  for (const role of ROLES) counts.byRole[role] = allFindings.filter((f) => f.role === role).length;
  for (const s of ['error', 'warning', 'info']) {
    counts.bySeverity[s] = allFindings.filter((f) => f.severity === s).length;
  }

  const report = {
    ok: true,
    status: 'complete',
    file: inputFile,
    out,
    reportFile,
    bytes: finalBytes.length,
    mode: providerMode ? 'provider' : 'local',
    roles,
    findings: allFindings,
    fixes: allFixes,
    blocks: blocksSnapshot,
    verify: { input: verifyInput, output: verifyOutput },
    counts,
  };
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  return report;
}

/* ------------------------------------------------------------------ */
/* human report                                                        */
/* ------------------------------------------------------------------ */

function formatReport(r) {
  const lines = [];
  lines.push(`dewan redaksi: ${path.basename(r.file)} (mode ${r.mode})`);
  for (const role of r.roles) {
    const extra = [];
    if (role.fallbackFrom) extra.push(`fallback dari ${role.fallbackFrom}: ${role.fallbackReason}`);
    if (role.reverted) extra.push(`perbaikan dibatalkan — ${role.reverted.reason}`);
    lines.push(`  ${role.role}: ${role.findings} temuan (${role.fixes} perbaikan tracked)` +
      (extra.length ? ` — ${extra.join('; ')}` : ''));
  }
  lines.push(`temuan (${r.findings.length}):`);
  for (const f of r.findings) {
    const fixNote = f.fix && f.fix.applied
      ? ` [diperbaiki: "${truncate(f.fix.from, 40)}" → "${truncate(f.fix.to, 40)}"]`
      : (f.fix ? ` [perbaikan tidak diterapkan: ${f.fix.reason}]` : '');
    lines.push(`  [${f.role}] ${f.check} — ${f.reason} [bukti: ${REPORT.formatEvidence(f.evidence)}]${fixNote}`);
  }
  const autoFixed = r.findings.filter((f) => f.fix && f.fix.applied).length;
  lines.push(`temuan tanpa perbaikan otomatis: ${r.findings.length - autoFixed} (perlu keputusan manusia)`);
  const outFailed = (r.verify.output.checks || []).filter((c) => !c.ok);
  lines.push(`verify: ${r.verify.input.ok ? 'PASS' : 'FAIL'} sebelum dewan → ` +
    `${r.verify.output.ok ? 'PASS' : 'FAIL'} setelah dewan` +
    (outFailed.length ? ` — masih gagal: ${outFailed.map((c) => c.name).join(', ')}` : ''));
  lines.push(`diff akhir (tracked changes) → ${path.relative(process.cwd(), r.out)}` +
    ` — setujui dengan: dock review accept ${path.relative(process.cwd(), r.out)}`);
  lines.push(`laporan → ${path.relative(process.cwd(), r.reportFile)}`);
  return lines.join('\n');
}

module.exports = {
  runBoard,
  formatReport,
  parseProviderFindings,
  providerReviewer,
  localReviewers,
  ROLES,
  AUTHORS,
  LONG_PARAGRAPH_WORDS,
};
